from typing import Annotated, Any
from typing_extensions import TypedDict
from langgraph.graph.message import add_messages
from langchain_core.messages import AnyMessage


class RefundState(TypedDict):
    thread_id: str
    active_customer_id: str | None
    messages: Annotated[list[AnyMessage], add_messages]
    ai_recommendation: str | None
    pending_hitl_order_id: str | None
    is_refund_processed: bool
    admin_action: str | None  # "approve" | "deny" — set by /api/admin/resume before graph resumes
