"""
The 3 tools that the LangGraph ReAct agent calls dynamically.
All policy enforcement lives here in pure Python — the LLM cannot override it.
"""
import json
from datetime import datetime
from langchain_core.tools import tool

# active_customer_id is injected per-request via a module-level variable
# that the graph sets before invoking. This avoids threading issues with a simple
# sync tool called from an async graph (LangGraph tool_node is sync-compatible).
_active_customer_id: str | None = None


def set_active_customer(customer_id: str):
    global _active_customer_id
    _active_customer_id = customer_id


def _get_db_sync():
    import sqlite3
    conn = sqlite3.connect("./mock_crm.db")
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


@tool
def fetch_order_info(order_id: str) -> str:
    """
    Fetch complete order and customer details from the CRM database for a given order ID.
    Use this tool when the customer provides a specific order ID.
    Returns order status, product name, purchase date, amount, condition, category,
    and the customer's YTD refund count and fraud flag.
    Returns a descriptive error string if the order is not found or does not belong
    to the current customer.
    """
    customer_id = _active_customer_id
    if not customer_id:
        return "ERROR: Authentication error. Please log in again."

    try:
        conn = _get_db_sync()
        row = conn.execute(
            """
            SELECT o.order_id, o.product_name, o.category, o.purchase_date,
                   o.amount, o.condition_reported, o.is_final_sale, o.status,
                   o.customer_id,
                   c.name, c.ytd_refund_count, c.is_flagged
            FROM orders o
            JOIN customers c ON o.customer_id = c.customer_id
            WHERE o.order_id = ?
            """,
            (order_id.upper(),),
        ).fetchone()
        conn.close()
    except Exception as e:
        return f"ERROR: Database error — {str(e)}"

    if row is None:
        return f"ERROR: Order {order_id} not found in our system. Please double-check the order ID."

    if row["customer_id"] != customer_id:
        return f"ERROR: Order {order_id} does not belong to your account."

    purchase_date = datetime.strptime(row["purchase_date"], "%Y-%m-%d %H:%M:%S")
    days_old = (datetime.now() - purchase_date).days

    return json.dumps({
        "order_id": row["order_id"],
        "product_name": row["product_name"],
        "category": row["category"],
        "purchase_date": row["purchase_date"],
        "days_old": days_old,
        "amount": row["amount"],
        "condition_reported": row["condition_reported"],
        "is_final_sale": bool(row["is_final_sale"]),
        "status": row["status"],
        "customer_name": row["name"],
        "ytd_refund_count": row["ytd_refund_count"],
        "is_flagged": bool(row["is_flagged"]),
    })


@tool
def fetch_customer_orders() -> str:
    """
    Fetch all recent orders for the currently authenticated customer.
    Use this tool when the customer says they want a refund but has NOT provided
    a specific order ID. This shows their purchase history so they can identify
    which item they want to return. Always call this instead of asking them to
    provide an order ID.
    """
    customer_id = _active_customer_id
    if not customer_id:
        return "ERROR: Authentication error. Please log in again."

    try:
        conn = _get_db_sync()
        rows = conn.execute(
            """
            SELECT order_id, product_name, category, purchase_date, amount, status
            FROM orders
            WHERE customer_id = ?
            ORDER BY purchase_date DESC
            LIMIT 5
            """,
            (customer_id,),
        ).fetchall()
        conn.close()
    except Exception as e:
        return f"ERROR: Database error — {str(e)}"

    if not rows:
        return "INFO: No orders found for your account."

    orders = []
    for row in rows:
        purchase_date = datetime.strptime(row["purchase_date"], "%Y-%m-%d %H:%M:%S")
        days_old = (datetime.now() - purchase_date).days
        orders.append({
            "order_id": row["order_id"],
            "product_name": row["product_name"],
            "category": row["category"],
            "days_old": days_old,
            "amount": row["amount"],
            "status": row["status"],
        })

    return json.dumps(orders)


@tool
def validate_and_request_refund(order_id: str) -> str:
    """
    Validate refund eligibility against ALL company policies and process the refund
    if the order passes every rule. This is the only write tool.
    All policy checks run in pure Python — the LLM cannot override them.
    Call this only after confirming with the customer which order they want to refund.

    Returns:
    - "SUCCESS: ..." if all rules pass and the refund is processed in the database.
    - "POLICY_VIOLATION: Rule N — <specific reason>" if any rule fails. No DB change.
    - "HITL_REQUIRED: ..." if the order amount exceeds ₹50,000 and needs admin review.
    """
    customer_id = _active_customer_id
    if not customer_id:
        return "ERROR: Authentication error. Please log in again."

    try:
        conn = _get_db_sync()
        row = conn.execute(
            """
            SELECT o.order_id, o.product_name, o.category, o.purchase_date,
                   o.amount, o.condition_reported, o.is_final_sale, o.status,
                   o.customer_id,
                   c.ytd_refund_count, c.is_flagged
            FROM orders o
            JOIN customers c ON o.customer_id = c.customer_id
            WHERE o.order_id = ?
            """,
            (order_id.upper(),),
        ).fetchone()
    except Exception as e:
        conn.close()
        return f"ERROR: Database error — {str(e)}"

    if row is None:
        conn.close()
        return f"ERROR: Order {order_id} not found. Please verify the order ID."

    if row["customer_id"] != customer_id:
        conn.close()
        return f"ERROR: Order {order_id} does not belong to your account."

    # ── Policy Rule 0 / Rule 1: Already processed? ─────────────────────────
    if row["status"] != "delivered":
        conn.close()
        return (
            f"POLICY_VIOLATION: Rule 1 — Order {order_id} cannot be refunded because "
            f"its current status is '{row['status']}'. Only delivered orders are eligible."
        )

    # ── Policy Rule 2: 7-day return window ─────────────────────────────────
    purchase_date = datetime.strptime(row["purchase_date"], "%Y-%m-%d %H:%M:%S")
    days_old = (datetime.now() - purchase_date).days
    if days_old > 7:
        conn.close()
        return (
            f"POLICY_VIOLATION: Rule 2 — The return window has expired. "
            f"Your order is {days_old} days old and our policy allows returns within 7 days of purchase."
        )

    # ── Policy Rule 4: Final sale ───────────────────────────────────────────
    if row["is_final_sale"]:
        conn.close()
        return (
            "POLICY_VIOLATION: Rule 4 — This item was purchased as a final sale item "
            "and is non-refundable under any circumstances."
        )

    # ── Policy Rule 3: Electronics condition ───────────────────────────────
    if row["category"] == "electronics" and row["condition_reported"] != "unopened":
        conn.close()
        return (
            f"POLICY_VIOLATION: Rule 3 — Electronics must be returned unopened. "
            f"The reported condition for this item is '{row['condition_reported']}', "
            f"which does not meet the return condition requirement."
        )

    # ── Policy Rule 5: Fraud / refund limit ────────────────────────────────
    if row["ytd_refund_count"] > 3:
        conn.close()
        return (
            f"POLICY_VIOLATION: Rule 5 — Your account has exceeded the annual refund limit. "
            f"You have used {row['ytd_refund_count']} of the allowed 3 refunds this year."
        )

    # ── Policy Rule 6: High-value HITL ─────────────────────────────────────
    if row["amount"] > 50000:
        conn.close()
        return (
            f"HITL_REQUIRED: order_id={order_id}, amount={row['amount']}, "
            f"product={row['product_name']}, days_old={days_old}, "
            f"ytd_refund_count={row['ytd_refund_count']}"
        )

    # ── ALL RULES PASS — execute the refund mutation ────────────────────────
    try:
        conn.execute(
            "UPDATE orders SET status = 'refunded' WHERE order_id = ?",
            (order_id.upper(),),
        )
        conn.execute(
            "UPDATE customers SET ytd_refund_count = ytd_refund_count + 1 WHERE customer_id = ?",
            (customer_id,),
        )
        conn.commit()
    except Exception as e:
        conn.close()
        return f"ERROR: Failed to process refund — {str(e)}"
    finally:
        conn.close()

    return (
        f"SUCCESS: Refund for {row['product_name']} (Order {order_id}) has been approved and processed. "
        f"₹{row['amount']:,.0f} will be credited to your original payment method within 5-7 business days."
    )
