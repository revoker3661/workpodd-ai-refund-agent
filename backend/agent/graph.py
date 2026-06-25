"""
LangGraph ReAct agent graph.
Retry loop: tools_node → agent_node (every tool result, including errors, feeds back to LLM).
HITL: detected when any tool message contains "HITL_REQUIRED".
"""
import re
from typing import Literal

from langchain_core.messages import SystemMessage, HumanMessage, AIMessage, ToolMessage  # ToolMessage used by ToolNode internally
from langchain_groq import ChatGroq
from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import StateGraph, END
from langgraph.prebuilt import ToolNode

from agent.guardrails import SYSTEM_PROMPT
from agent.state import RefundState
from agent.tools import fetch_order_info, fetch_customer_orders, validate_and_request_refund
from config import settings

# ── LLM + tools ────────────────────────────────────────────────────────────────
_llm = ChatGroq(
    model="llama-3.3-70b-versatile",
    temperature=0,
    api_key=settings.groq_api_key,
)

TOOLS = [fetch_order_info, fetch_customer_orders, validate_and_request_refund]
_llm_with_tools = _llm.bind_tools(TOOLS)


# ── Nodes ──────────────────────────────────────────────────────────────────────

def trim_memory_node(state: RefundState) -> dict:
    """Keep system prompt at index 0, trim old turns to avoid token limits."""
    messages = state.get("messages", [])
    if not messages:
        return {}
    if isinstance(messages[0], SystemMessage):
        conversation = messages[1:]
        if len(conversation) <= 10:
            return {}
        return {"messages": [messages[0]] + conversation[-10:]}
    if len(messages) > 10:
        return {"messages": messages[-10:]}
    return {}


def agent_node(state: RefundState) -> dict:
    """LLM decides which tool to call (if any) or composes final response."""
    messages = state.get("messages", [])
    if not messages or not isinstance(messages[0], SystemMessage):
        messages = [SystemMessage(content=SYSTEM_PROMPT)] + list(messages)
    response = _llm_with_tools.invoke(messages)
    return {"messages": [response]}


def _find_hitl_in_recent_tools(state: RefundState) -> dict | None:
    """Check if the most recent batch of ToolMessages contains HITL_REQUIRED."""
    messages = state.get("messages", [])
    for msg in reversed(messages):
        if isinstance(msg, AIMessage):
            break
        if isinstance(msg, ToolMessage) and "HITL_REQUIRED" in str(msg.content):
            content = msg.content
            order_id = re.search(r"order_id=([^,]+)", content)
            amount = re.search(r"amount=([\d.]+)", content)
            product = re.search(r"product=([^,]+)", content)
            days_old = re.search(r"days_old=(\d+)", content)
            ytd = re.search(r"ytd_refund_count=(\d+)", content)
            return {
                "order_id": order_id.group(1) if order_id else "",
                "amount": float(amount.group(1)) if amount else 0,
                "product": product.group(1) if product else "",
                "days_old": int(days_old.group(1)) if days_old else 0,
                "ytd": int(ytd.group(1)) if ytd else 0,
            }
    return None


def generate_ai_recommendation_node(state: RefundState) -> dict:
    """Generate admin recommendation when HITL is required."""
    hitl = _find_hitl_in_recent_tools(state)
    if not hitl:
        return {"ai_recommendation": "Unable to generate recommendation — missing order data."}

    prompt = (
        f"You are an impartial AI reviewer for Workpodd's refund team.\n\n"
        f"A customer has requested a high-value refund requiring admin approval.\n\n"
        f"Order: {hitl['order_id']} — {hitl['product']}\n"
        f"Amount: ₹{hitl['amount']:,.0f}\n"
        f"Days since purchase: {hitl['days_old']} (limit: 7)\n"
        f"Customer YTD refunds: {hitl['ytd']}/3\n\n"
        f"All standard policy rules (Rules 1–5) PASSED. Only Rule 6 (amount > ₹50,000) triggered this review.\n\n"
        f"Provide a brief recommendation:\n"
        f"RECOMMENDATION: [APPROVE or DENY]\n"
        f"CONFIDENCE: [HIGH / MEDIUM / LOW]\n"
        f"REASONING: [2-3 sentences]"
    )
    response = _llm.invoke([HumanMessage(content=prompt)])
    return {
        "ai_recommendation": response.content,
        "pending_hitl_order_id": hitl["order_id"],
    }


def human_review_node(state: RefundState) -> dict:
    """Pause point — graph halts here until /api/admin/resume is called."""
    return {}


def execute_final_mutation_node(state: RefundState) -> dict:
    """Called after admin approves HITL — directly mutates the DB."""
    import sqlite3
    order_id = state.get("pending_hitl_order_id")
    customer_id = state.get("active_customer_id")
    if not order_id or not customer_id:
        return {"messages": [HumanMessage(content=(
            "[INTERNAL SYSTEM RESULT]: Could not complete refund — missing order or customer ID. "
            "Please inform the customer that an error occurred and ask them to contact support."
        ))]}
    try:
        conn = sqlite3.connect("./mock_crm.db")
        conn.execute("PRAGMA journal_mode=WAL")
        row = conn.execute(
            "SELECT product_name, amount FROM orders WHERE order_id = ?", (order_id,)
        ).fetchone()
        conn.execute("UPDATE orders SET status = 'refunded' WHERE order_id = ?", (order_id,))
        conn.execute(
            "UPDATE customers SET ytd_refund_count = ytd_refund_count + 1 WHERE customer_id = ?",
            (customer_id,),
        )
        conn.commit()
        conn.close()
        product = row[0] if row else order_id
        amount = row[1] if row else 0
        return {
            "is_refund_processed": True,
            "messages": [HumanMessage(content=(
                f"[INTERNAL SYSTEM RESULT]: Admin has approved the refund for {product} "
                f"(Order {order_id}). The database has been updated — status set to 'refunded' "
                f"and ₹{amount:,.0f} will be credited within 5-7 business days. "
                f"Please now compose a warm confirmation message for the customer."
            ))],
        }
    except Exception as e:
        return {"messages": [HumanMessage(content=(
            f"[INTERNAL SYSTEM RESULT]: Database error while processing admin-approved refund: {e}. "
            f"Please apologise to the customer and ask them to contact support."
        ))]}


def inject_denial_node(state: RefundState) -> dict:
    """Called when admin clicks Deny — injects a HumanMessage so agent composes polite denial."""
    order_id = state.get("pending_hitl_order_id", "your order")
    return {
        "messages": [HumanMessage(content=(
            f"[INTERNAL SYSTEM RESULT]: Admin has reviewed order {order_id} after manual inspection "
            f"and decided not to approve the refund. Please compose a polite denial message for the "
            f"customer, acknowledge the review was done, and suggest they contact our support team "
            f"if they have further questions."
        ))],
    }


# ── Routing ────────────────────────────────────────────────────────────────────

def route_after_agent(state: RefundState) -> Literal["tools", "end"]:
    messages = state.get("messages", [])
    for msg in reversed(messages):
        if isinstance(msg, AIMessage):
            return "tools" if getattr(msg, "tool_calls", None) else "end"
    return "end"


def route_after_tools(state: RefundState) -> Literal["hitl_recommendation", "agent"]:
    if _find_hitl_in_recent_tools(state):
        return "hitl_recommendation"
    return "agent"


def route_after_human_review(state: RefundState) -> Literal["execute_final_mutation", "inject_denial"]:
    return "execute_final_mutation" if state.get("admin_action") == "approve" else "inject_denial"


# ── Build ──────────────────────────────────────────────────────────────────────

def build_graph():
    workflow = StateGraph(RefundState)

    workflow.add_node("trim_memory", trim_memory_node)
    workflow.add_node("agent", agent_node)
    workflow.add_node("tools", ToolNode(TOOLS))
    workflow.add_node("hitl_recommendation", generate_ai_recommendation_node)
    workflow.add_node("human_review", human_review_node)
    workflow.add_node("execute_final_mutation", execute_final_mutation_node)
    workflow.add_node("inject_denial", inject_denial_node)

    workflow.set_entry_point("trim_memory")
    workflow.add_edge("trim_memory", "agent")
    workflow.add_conditional_edges("agent", route_after_agent, {"tools": "tools", "end": END})
    workflow.add_conditional_edges(
        "tools", route_after_tools,
        {"hitl_recommendation": "hitl_recommendation", "agent": "agent"},
    )
    workflow.add_edge("hitl_recommendation", "human_review")
    workflow.add_conditional_edges(
        "human_review",
        route_after_human_review,
        {"execute_final_mutation": "execute_final_mutation", "inject_denial": "inject_denial"},
    )
    workflow.add_edge("execute_final_mutation", "agent")
    workflow.add_edge("inject_denial", "agent")

    checkpointer = MemorySaver()
    return workflow.compile(
        checkpointer=checkpointer,
        interrupt_before=["human_review"],
    )


graph = build_graph()
