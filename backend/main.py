import asyncio
import json
import os
from collections import defaultdict
from contextlib import asynccontextmanager
from datetime import datetime

from fastapi import FastAPI, HTTPException, UploadFile, File, Form, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from langchain_core.messages import SystemMessage, HumanMessage, AIMessage, ToolMessage
from pydantic import BaseModel

from agent.graph import graph
from agent.guardrails import SYSTEM_PROMPT
from agent.tools import set_active_customer
from config import settings
from database.engine import init_db
from database.seed import seed_database
from utils.voice import transcribe_audio, generate_speech


# ── Per-thread event log ──────────────────────────────────────────────────────
# Events are stored here permanently (for the server session) and the admin
# WebSocket polls this list. Admin connecting after a chat sees full history.
_event_logs: dict[str, list[dict]] = defaultdict(list)


def _log_event(thread_id: str, data: dict):
    """Append an event to the thread's log. Max 500 entries per thread."""
    _event_logs[thread_id].append(data)
    if len(_event_logs[thread_id]) > 500:
        del _event_logs[thread_id][0]


# ── Lifespan ──────────────────────────────────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_db()
    await seed_database()
    yield


app = FastAPI(title="Workpodd AI Refund Agent", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.frontend_url, "http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ── Request/Response models ───────────────────────────────────────────────────

class LoginRequest(BaseModel):
    email: str
    password: str

class AdminLoginRequest(BaseModel):
    password: str

class ChatRequest(BaseModel):
    message: str
    customer_id: str

class ResumeRequest(BaseModel):
    action: str  # "approve" | "deny"


# ── Health / Debug ────────────────────────────────────────────────────────────

@app.get("/api/health")
async def health():
    return {"status": "ok", "timestamp": datetime.utcnow().isoformat()}


@app.get("/api/admin/debug")
async def debug_info():
    """Shows how many events are stored per thread. Useful for diagnosing log issues."""
    return {
        "threads": {k: len(v) for k, v in _event_logs.items()},
        "total_events": sum(len(v) for v in _event_logs.values()),
    }


@app.get("/api/admin/debug/{thread_id}")
async def debug_thread_events(thread_id: str):
    """Returns the last 20 stored events for a thread."""
    return {"events": _event_logs.get(thread_id, [])[-20:]}


# ── Auth ──────────────────────────────────────────────────────────────────────

@app.post("/api/auth/login")
async def customer_login(req: LoginRequest):
    import aiosqlite
    async with aiosqlite.connect("./mock_crm.db") as db:
        db.row_factory = aiosqlite.Row
        row = await db.execute_fetchall(
            "SELECT customer_id, name, email FROM customers WHERE email = ? AND password = ?",
            (req.email, req.password),
        )
    if not row:
        raise HTTPException(status_code=401, detail="Invalid email or password.")
    r = row[0]
    return {"customer_id": r["customer_id"], "name": r["name"], "email": r["email"]}


@app.post("/api/auth/admin")
async def admin_login(req: AdminLoginRequest):
    if req.password != settings.admin_pass:
        raise HTTPException(status_code=401, detail="Invalid admin password.")
    return {"ok": True}


# ── Graph streaming ───────────────────────────────────────────────────────────

def _build_config(customer_id: str) -> dict:
    return {"configurable": {"thread_id": customer_id}}


async def _stream_graph_events(customer_id: str, input_data: dict | None) -> str:
    """
    Run the graph via astream(stream_mode='updates').
    Every event is appended to _event_logs[customer_id] so the admin WebSocket
    can replay the full history regardless of when it connects.
    Returns the final AI text response.
    """
    set_active_customer(customer_id)
    config = _build_config(customer_id)
    final_text = ""
    pending_calls: dict[str, str] = {}  # tool_call_id → tool_name

    try:
        async for chunk in graph.astream(input_data, config=config, stream_mode="updates"):
            if not isinstance(chunk, dict):
                continue
            for node_name, update in chunk.items():
                # Log node entry
                _log_event(customer_id, {"type": "node_start", "node": str(node_name)})

                # update can be None if node returned {} (no state change)
                if not update or not isinstance(update, dict):
                    continue

                messages = update.get("messages", [])
                if not isinstance(messages, list):
                    messages = [messages] if messages else []

                for msg in messages:
                    if isinstance(msg, AIMessage):
                        tool_calls = getattr(msg, "tool_calls", None) or []
                        for tc in tool_calls:
                            tc_name = tc.get("name", "unknown")
                            tc_id = tc.get("id", "")
                            tc_args = tc.get("args", {})
                            pending_calls[tc_id] = tc_name
                            _log_event(customer_id, {
                                "type": "tool_call",
                                "tool": tc_name,
                                "args": tc_args,
                            })
                        if not tool_calls and msg.content:
                            final_text = str(msg.content)
                            _log_event(customer_id, {
                                "type": "final_response",
                                "text": final_text[:400],
                            })

                    elif isinstance(msg, ToolMessage):
                        tc_id = getattr(msg, "tool_call_id", "") or ""
                        tool_name = (
                            pending_calls.get(tc_id)
                            or getattr(msg, "name", None)
                            or "tool"
                        )
                        out_str = str(msg.content)
                        is_err = "ERROR" in out_str or "POLICY_VIOLATION" in out_str
                        is_hitl = "HITL_REQUIRED" in out_str
                        etype = (
                            "tool_error" if is_err
                            else ("hitl_required" if is_hitl else "tool_success")
                        )
                        _log_event(customer_id, {
                            "type": etype,
                            "tool": tool_name,
                            "result": out_str[:400],
                        })

                    elif isinstance(msg, HumanMessage):
                        content = str(msg.content)
                        if content.startswith("[INTERNAL SYSTEM RESULT]"):
                            _log_event(customer_id, {
                                "type": "agent_retry",
                                "message": content[25:100] + "…",
                            })

    except Exception as e:
        _log_event(customer_id, {"type": "error", "message": str(e)})
        raise

    # Check for HITL interrupt after stream ends
    try:
        state = await graph.aget_state(config)
        if state and state.next and "human_review" in state.next:
            ai_rec = state.values.get("ai_recommendation") if state.values else None
            pending = state.values.get("pending_hitl_order_id") if state.values else None
            _log_event(customer_id, {
                "type": "interrupted",
                "ai_recommendation": ai_rec,
                "pending_hitl_order_id": pending,
            })
            if not final_text:
                final_text = (
                    "Your refund request is currently under review by our team. "
                    "A decision will be made shortly — you'll receive confirmation here once it's resolved."
                )
    except Exception:
        pass

    return final_text


async def _run_graph(customer_id: str, user_text: str) -> str:
    config = _build_config(customer_id)
    existing_state = await graph.aget_state(config)
    has_history = bool(
        existing_state and existing_state.values and existing_state.values.get("messages")
    )
    if has_history:
        input_data = {
            "active_customer_id": customer_id,
            "messages": [HumanMessage(content=user_text)],
        }
    else:
        input_data = {
            "thread_id": customer_id,
            "active_customer_id": customer_id,
            "messages": [SystemMessage(content=SYSTEM_PROMPT), HumanMessage(content=user_text)],
            "ai_recommendation": None,
            "pending_hitl_order_id": None,
            "is_refund_processed": False,
            "admin_action": None,
        }
    result = await _stream_graph_events(customer_id, input_data)
    return result or "I'm sorry, I couldn't process your request. Please try again."


# ── Customer Chat ─────────────────────────────────────────────────────────────

@app.get("/api/chat/poll/{customer_id}")
async def poll_hitl_resolution(customer_id: str):
    """
    Customer chat polls this endpoint after receiving an 'under review' response.
    Returns:
      {status: "idle"}     — no HITL ever triggered for this session
      {status: "pending"}  — graph is paused at human_review, waiting for admin
      {status: "resolved", "text": "..."}  — admin acted, final message ready
    """
    config = {"configurable": {"thread_id": customer_id}}
    state = await graph.aget_state(config)

    if not state or not state.values:
        return {"status": "idle"}

    # Still paused waiting for admin
    is_paused = bool(state.next and "human_review" in state.next)
    if is_paused:
        return {"status": "pending"}

    # Find the most recent 'interrupted' event in the log
    events = _event_logs.get(customer_id, [])
    last_interrupt_idx = -1
    for i, e in enumerate(events):
        if e.get("type") == "interrupted":
            last_interrupt_idx = i

    if last_interrupt_idx == -1:
        return {"status": "idle"}  # HITL was never triggered

    # Check if there's a final_response event after the interrupt (resume completed)
    post_interrupt = events[last_interrupt_idx + 1:]
    resolved = any(e.get("type") == "final_response" for e in post_interrupt)

    if not resolved:
        return {"status": "pending"}  # Admin acted but graph task still running

    # Graph completed — get full text from state (not truncated event log)
    messages = state.values.get("messages", [])
    for msg in reversed(messages):
        if isinstance(msg, AIMessage) and msg.content and not getattr(msg, "tool_calls", None):
            return {"status": "resolved", "text": str(msg.content)}

    return {"status": "idle"}


@app.post("/api/chat")
async def chat(req: ChatRequest):
    try:
        reply = await _run_graph(req.customer_id, req.message)
        return {"text": reply}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/voice")
async def voice_chat(audio: UploadFile = File(...), customer_id: str = Form("")):
    if not customer_id:
        raise HTTPException(status_code=400, detail="customer_id is required.")
    try:
        audio_bytes = await audio.read()
        user_text = await transcribe_audio(audio_bytes, audio.filename or "audio.webm")
        reply = await _run_graph(customer_id, user_text)
        audio_b64 = await generate_speech(reply)
        return {"text": reply, "transcription": user_text, "audio_base64": audio_b64}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ── Admin: Sessions ───────────────────────────────────────────────────────────

@app.get("/api/admin/sessions")
async def list_sessions():
    import aiosqlite
    async with aiosqlite.connect("./mock_crm.db") as db:
        db.row_factory = aiosqlite.Row
        rows = await db.execute_fetchall(
            "SELECT customer_id, name, email, ytd_refund_count, is_flagged FROM customers ORDER BY customer_id"
        )
    sessions = []
    for row in rows:
        cid = row["customer_id"]
        state = await graph.aget_state({"configurable": {"thread_id": cid}})
        messages = state.values.get("messages", []) if state and state.values else []
        turn_count = sum(1 for m in messages if isinstance(m, HumanMessage))
        is_paused = bool(state and state.next and "human_review" in state.next)
        sessions.append({
            "customer_id": cid,
            "name": row["name"],
            "email": row["email"],
            "ytd_refund_count": row["ytd_refund_count"],
            "is_flagged": bool(row["is_flagged"]),
            "turn_count": turn_count,
            "is_paused": is_paused,
            "has_activity": turn_count > 0,
        })
    return sessions


@app.get("/api/admin/sessions/{thread_id}/crm")
async def get_session_crm(thread_id: str):
    import aiosqlite
    async with aiosqlite.connect("./mock_crm.db") as db:
        db.row_factory = aiosqlite.Row
        customer = await db.execute_fetchall(
            "SELECT * FROM customers WHERE customer_id = ?", (thread_id,)
        )
        orders = await db.execute_fetchall(
            "SELECT * FROM orders WHERE customer_id = ? ORDER BY purchase_date DESC", (thread_id,)
        )
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found.")
    c = customer[0]
    state = await graph.aget_state({"configurable": {"thread_id": thread_id}})
    ai_rec = state.values.get("ai_recommendation") if state and state.values else None
    pending_order = state.values.get("pending_hitl_order_id") if state and state.values else None
    is_paused = bool(state and state.next and "human_review" in state.next)
    return {
        "customer": {
            "customer_id": c["customer_id"],
            "name": c["name"],
            "email": c["email"],
            "ytd_refund_count": c["ytd_refund_count"],
            "is_flagged": bool(c["is_flagged"]),
        },
        "orders": [dict(o) for o in orders],
        "is_paused": is_paused,
        "ai_recommendation": ai_rec,
        "pending_hitl_order_id": pending_order,
    }


# ── Admin: HITL Resume ────────────────────────────────────────────────────────

@app.post("/api/admin/resume/{thread_id}")
async def resume_hitl(thread_id: str, req: ResumeRequest):
    if req.action not in ("approve", "deny"):
        raise HTTPException(status_code=400, detail="action must be 'approve' or 'deny'.")
    config = {"configurable": {"thread_id": thread_id}}
    state = await graph.aget_state(config)
    if not state or not state.next or "human_review" not in state.next:
        raise HTTPException(status_code=400, detail="No HITL review pending for this session.")
    await graph.aupdate_state(config, {"admin_action": req.action})
    _log_event(thread_id, {
        "type": "agent_retry",
        "message": f"Admin {req.action}d — resuming graph…",
    })
    asyncio.create_task(_stream_graph_events(thread_id, None))
    return {"ok": True, "action": req.action}


# ── Admin: WebSocket terminal ─────────────────────────────────────────────────

@app.websocket("/ws/admin/{thread_id}")
async def admin_ws(websocket: WebSocket, thread_id: str):
    """
    Streams admin reasoning logs via polling _event_logs[thread_id].

    Architecture: _log_event() appends to a per-thread list. This WebSocket
    polls the list every 300ms and forwards any new entries since it last checked.
    This means the admin sees FULL HISTORY even if they connect after the chat ended.
    """
    await websocket.accept()

    async def safe_send(data: dict):
        try:
            await websocket.send_json(data)
        except Exception:
            pass

    # Send CRM snapshot immediately
    try:
        import aiosqlite
        async with aiosqlite.connect("./mock_crm.db") as db:
            db.row_factory = aiosqlite.Row
            customer = await db.execute_fetchall(
                "SELECT * FROM customers WHERE customer_id = ?", (thread_id,)
            )
            orders = await db.execute_fetchall(
                "SELECT * FROM orders WHERE customer_id = ? ORDER BY purchase_date DESC", (thread_id,)
            )
        if customer:
            await safe_send({
                "type": "crm_update",
                "customer": dict(customer[0]),
                "orders": [dict(o) for o in orders],
            })
    except Exception:
        pass

    # Replay existing HITL state if paused
    try:
        state = await graph.aget_state({"configurable": {"thread_id": thread_id}})
        if state and state.next and "human_review" in state.next:
            ai_rec = state.values.get("ai_recommendation") if state.values else None
            pending = state.values.get("pending_hitl_order_id") if state.values else None
            await safe_send({
                "type": "interrupted",
                "ai_recommendation": ai_rec,
                "pending_hitl_order_id": pending,
            })
    except Exception:
        pass

    # Poll _event_logs for this thread, sending all events (history + live)
    sent_idx = 0
    try:
        while True:
            logs = _event_logs[thread_id]  # always the same list object
            if sent_idx < len(logs):
                for event in logs[sent_idx:]:
                    await safe_send(event)
                sent_idx = len(logs)
            await asyncio.sleep(0.3)  # poll every 300ms
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
