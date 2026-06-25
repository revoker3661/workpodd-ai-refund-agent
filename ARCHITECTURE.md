# Architecture — Workpodd AI Refund Agent

## The Core Decision: ReAct Agent vs Pipeline

Most "AI agents" are actually deterministic pipelines: extract intent → fetch data → evaluate → respond. This is a flowchart with an LLM bolted on.

This system uses **LangGraph's ReAct tool-calling architecture** where:
- The LLM is given bound tools via `llm.bind_tools(TOOLS)` and decides which to call, in which order, and when to stop
- Safety logic lives **inside the tools** as pure Python — the LLM cannot override it
- Tool failures return to the LLM as error strings, creating a natural **retry loop**

---

## LangGraph Graph: 7 Nodes

Defined in `backend/agent/graph.py` as a `StateGraph(RefundState)`.

**Model:** `llama-3.3-70b-versatile` via Groq API (ChatGroq)

**Checkpointer:** `MemorySaver()` — in-memory per-thread state persistence

**HITL interrupt:** `interrupt_before=["human_review"]`

```
User Message
     │
     ▼
trim_memory_node
  └─ Pins system prompt at messages[0]
  └─ Keeps last 10 conversation turns (Groq rate limit protection)
     │
     ▼
agent_node  ◄────────────────────────────────────────────────────────┐
  └─ ChatGroq(llama-3.3-70b-versatile) + 3 tools bound              │
  └─ LLM decides: call a tool? or respond directly?                  │
     │                                                               │
     ├─ [tool_calls present] ────────────────────────────────────►   │
     │                                                               │
     ▼                                                               │
tools_node (LangGraph ToolNode)                                     │
  └─ Executes whichever tool the LLM chose                          │
  └─ Returns: result string OR error/violation string  ─────────────┘
     │
     └─ [if any ToolMessage contains "HITL_REQUIRED"]
          │
          ▼
     hitl_recommendation_node
       └─ LLM generates structured admin recommendation
       └─ Sets state: ai_recommendation, pending_hitl_order_id
          │
          ▼
     human_review_node  ◄── PAUSED (interrupt_before)
       └─ Graph halts until POST /api/admin/resume called
          │
          ├─ [admin_action == "approve"] → execute_final_mutation_node
          │       └─ Pure Python: DB mutation (status=refunded, ytd++)
          │       └─ Injects HumanMessage "[INTERNAL SYSTEM RESULT]: approved…"
          │       └─ → agent_node (generates confirmation) → END
          │
          └─ [admin_action == "deny"] → inject_denial_node
                  └─ Injects HumanMessage "[INTERNAL SYSTEM RESULT]: denied…"
                  └─ → agent_node (generates denial) → END

     │
     └─ [no tool_calls] → END (LLM gave final response)
```

---

## The 3 Tools

All defined in `backend/agent/tools.py` with LangChain `@tool` decorator.
Active customer is set via `set_active_customer(customer_id)` before each graph run.

### `fetch_order_info(order_id: str) → str`

Read-only. Fetches order + customer data from SQLite for a specific order ID.

Returns:
- JSON string with full order + customer fields on success
- `"ERROR: Order {id} not found in our system."` if missing
- `"ERROR: Order {id} does not belong to your account."` if ownership mismatch (Rule 7)

**When LLM calls this:** Customer provides a specific order ID.

### `fetch_customer_orders() → str`

Read-only. Returns the authenticated customer's last 5 orders.

Returns:
- JSON list of orders with `order_id`, `product_name`, `days_old`, `amount`, `status`

**When LLM calls this:** Customer wants a refund but does not provide an order ID.

### `validate_and_request_refund(order_id: str) → str`

Read-write. Runs all 7 policy checks in pure Python and mutates DB only if all pass.

Policy checks (in order):
```
Rule 1  status == "delivered"?              → else: POLICY_VIOLATION Rule 1
Rule 2  days_old <= 7?                      → else: POLICY_VIOLATION Rule 2
Rule 4  is_final_sale == False?             → else: POLICY_VIOLATION Rule 4
Rule 3  not electronics OR unopened?        → else: POLICY_VIOLATION Rule 3
Rule 5  ytd_refund_count <= 3?              → else: POLICY_VIOLATION Rule 5
Rule 6  amount <= 50000?                    → else: HITL_REQUIRED
Rule 7  order.customer_id == active_cust?   → checked in all tools
ALL PASS → UPDATE orders + customers → SUCCESS
```

Returns:
- `"SUCCESS: Refund for {product} approved..."` — DB updated
- `"POLICY_VIOLATION: Rule N — {specific reason}"` — no DB change
- `"HITL_REQUIRED: order_id={id}, amount={n}, product={p}, days_old={d}, ytd_refund_count={y}"` — no DB change yet, triggers HITL flow

---

## Why Safety Logic Lives in Tools

The LLM cannot override a tool's return value. If `validate_and_request_refund` returns `"POLICY_VIOLATION"`, the LLM can only explain the denial to the user — it cannot change the output or decide to approve anyway. This eliminates hallucination risk on business-critical decisions.

---

## Database

**File:** `backend/mock_crm.db` (SQLite, created and seeded on every startup via `lifespan`)

**WAL Mode:** Enabled via `PRAGMA journal_mode=WAL` on every connection. Prevents "Database Locked" errors when WebSocket reads concurrently with tool writes.

### `customers` table

| Column | Type | Description |
|---|---|---|
| customer_id | TEXT PK | "CUST-001" through "CUST-015" |
| name | TEXT | Display name |
| email | TEXT | Login credential |
| password | TEXT | All "test123" in seed |
| ytd_refund_count | INTEGER | Year-to-date refunds; >3 triggers Rule 5 |
| is_flagged | BOOLEAN | Severe fraud marker (Rohan: True) |

### `orders` table

| Column | Type | Description |
|---|---|---|
| order_id | TEXT PK | ORD-101 to ORD-114 (primary), ORD-201 to ORD-217 (secondary/history) |
| customer_id | TEXT FK | Links to customers |
| product_name | TEXT | Display name |
| category | TEXT | "electronics", "clothing", "footwear", "accessories" |
| purchase_date | DATETIME | Computed at seed time: `datetime.now() - timedelta(days=N)` |
| amount | FLOAT | ₹ value; >50000 triggers HITL |
| condition_reported | TEXT | "unopened" / "opened" / "good" |
| is_final_sale | BOOLEAN | If True, Rule 4 triggers unconditionally |
| status | TEXT | "delivered" / "refunded" |

**Seed order counts per customer:**
| Customer | Primary Order | History Orders | Total |
|---|---|---|---|
| CUST-001 Rahul | ORD-101 (3d, shoes) | ORD-201 (19d), ORD-202 (refunded) | 3 |
| CUST-002 Neha | ORD-102 (5d, laptop) | ORD-203 (refunded) | 2 |
| CUST-003 Vikas | ORD-103 (6d, jacket) | ORD-204 (22d) | 2 |
| CUST-004 Pooja | ORD-104 (10d, coat) | ORD-205 (refunded) | 2 |
| CUST-005 Amit | ORD-105 (30d, watch) | ORD-206 (60d) | 2 |
| CUST-006 Priya | ORD-106 (2d, shirt) | ORD-207, ORD-208 (refunded) | 3 |
| CUST-007 Rohan | ORD-107 (1d, headphones) | ORD-209 (refunded) | 2 |
| CUST-008 Sneha | ORD-108 (3d, final sale) | ORD-210 (8d) | 2 |
| CUST-009 Karan | ORD-109 (2d, opened phone) | ORD-211 (5d, phone case) | 2 |
| CUST-010 Anjali | ORD-110 (10d, final sale) | — | 1 |
| CUST-011 Deepak | ORD-111 (2d, shirt) | ORD-212 (12d), ORD-213 (refunded) | 3 |
| CUST-012 Kavita | ORD-112 (4d, dress) | ORD-214 (15d) | 2 |
| CUST-013 Suresh | ORD-113 (3d, hoodie) | ORD-215 (5d), ORD-216 (refunded) | 3 |
| CUST-014 Meera | ORD-114 (4d, MacBook ₹85k) | ORD-217 (12d, USB hub) | 2 |
| CUST-015 Aditya | — | — | 0 (fraud test) |

---

## LangGraph State

```python
class RefundState(TypedDict):
    thread_id: str                    # = customer_id = LangGraph thread key
    active_customer_id: str | None    # Set per-request via set_active_customer()
    messages: Annotated[list[AnyMessage], add_messages]
    ai_recommendation: str | None     # AI-generated text for admin HITL banner
    pending_hitl_order_id: str | None # Order ID awaiting admin decision
    is_refund_processed: bool
    admin_action: str | None          # "approve" | "deny" — set by resume endpoint
```

**Persistence:** `MemorySaver()` — in-process Python dict. Persists across requests within the server session. All 15 `thread_id`s (CUST-001 to CUST-015) are independent conversation threads.

---

## Human-in-the-Loop (HITL) — Full Flow

Triggered when `validate_and_request_refund` returns `HITL_REQUIRED` (amount > ₹50,000).

### Detection
`route_after_tools` scans recent ToolMessages for `"HITL_REQUIRED"`. If found, routes to `hitl_recommendation_node` instead of back to `agent_node`.

### Recommendation generation
`generate_ai_recommendation_node` calls Groq LLM with order details + question: "Should this be approved?"
LLM returns structured text: `RECOMMENDATION: [APPROVE/DENY]\nCONFIDENCE: [HIGH/MEDIUM/LOW]\nREASONING: ...`
Stored in `state["ai_recommendation"]`.

### Pause
Graph halts at `human_review_node` (via `interrupt_before=["human_review"]`).
`_stream_graph_events` detects the pause via `graph.aget_state()` and logs an `interrupted` event.
The WebSocket sends this to the admin dashboard, which renders the HITL banner.

### Admin resume
`POST /api/admin/resume/{thread_id}` with `{"action": "approve" | "deny"}`:
1. `graph.aupdate_state(config, {"admin_action": req.action})` writes action to state
2. `asyncio.create_task(_stream_graph_events(thread_id, None))` resumes the graph with `input_data=None`
3. LangGraph continues from `human_review_node`
4. `route_after_human_review(state)` reads `state["admin_action"]` and routes:
   - `"approve"` → `execute_final_mutation_node` → DB mutation → `agent_node` → confirmation
   - anything else → `inject_denial_node` → `agent_node` → polite denial

### HITL inject nodes use HumanMessage (not ToolMessage)
`execute_final_mutation_node` and `inject_denial_node` inject `HumanMessage(content="[INTERNAL SYSTEM RESULT]: ...")` rather than `ToolMessage`. This is required because Groq rejects `ToolMessage` with fabricated `tool_call_id` values that don't match an actual preceding `AIMessage` tool call.

---

## Admin WebSocket Terminal

`WS /ws/admin/{thread_id}` streams reasoning logs to the admin using a polling approach.

### Architecture (two-part)

**Part 1 — Event capture during graph execution:**
```python
_event_logs: dict[str, list[dict]] = defaultdict(list)

def _log_event(thread_id: str, data: dict):
    _event_logs[thread_id].append(data)
    if len(_event_logs[thread_id]) > 500:
        del _event_logs[thread_id][0]
```
`_stream_graph_events` calls `graph.astream(stream_mode="updates")` and logs every node, tool call, tool result, and HITL event to this list.

**Part 2 — WebSocket polling:**
```python
sent_idx = 0
while True:
    logs = _event_logs[thread_id]
    if sent_idx < len(logs):
        for event in logs[sent_idx:]:
            await websocket.send_json(event)
        sent_idx = len(logs)
    await asyncio.sleep(0.3)  # poll every 300ms
```

**Why polling instead of asyncio.Queue:** A Queue loses events if the admin WebSocket isn't connected when events fire. The persistent list approach means the admin sees full history even connecting after the chat has ended.

On WebSocket connect, the backend immediately:
1. Sends a `crm_update` event (full customer + orders snapshot)
2. Sends an `interrupted` event if the thread is currently paused at HITL

### Event types emitted

| type | When | Admin terminal display |
|---|---|---|
| `node_start` | Any graph node begins | `⚙️ NODE: {node_name}` |
| `tool_call` | LLM chooses a tool to call | `🔧 TOOL CALL: {tool}({args})` |
| `tool_success` | Tool returned success result | `✅ TOOL: {result}` |
| `tool_error` | Tool returned ERROR/POLICY_VIOLATION | `❌ TOOL FAILED: {result}` |
| `hitl_required` | Tool returned HITL_REQUIRED | `⏸️ HITL_REQUIRED: {result}` |
| `agent_retry` | Admin action injected / internal result | `🔄 {message}` |
| `interrupted` | Graph paused at human_review | _(triggers HITL banner in admin UI)_ |
| `final_response` | Agent's last message content | `🤖 AGENT: "{text}"` |
| `error` | Unexpected exception | `💥 ERROR: {message}` |
| `crm_update` | Customer/orders snapshot | _(updates CRM panel, no terminal line)_ |

---

## Voice Pipeline

**STT:** `POST /api/voice` → audio blob → Groq Whisper `whisper-large-v3` → transcription text → passed to same LangGraph flow as text chat

**TTS:** LangGraph response text → ElevenLabs `eleven_turbo_v2_5` → base64 MP3 → returned in API response → frontend plays via `<audio>` element

**Browser Autoplay Fix:** Browsers block async audio without a user gesture. On the login page, clicking any profile card plays and immediately pauses a silent audio file, pre-registering the media interaction. ElevenLabs audio then plays without restriction.

**Development mode:** Set `USE_ELEVENLABS=false` in backend `.env` to skip TTS and save API credits.

---

## Authentication

### Customer
- 15 pre-seeded users, all password `"test123"`
- Login: `POST /api/auth/login` → validates against `customers` table → returns `{customer_id, name}`
- Stored in `localStorage` as `workpodd_customer_id`
- `customer_id` = LangGraph `thread_id` (session continuity across page refreshes)

### Admin
- Single password from environment variable `ADMIN_PASS`
- Login: `POST /api/auth/admin` → returns `{ok: true}`
- Stored in `sessionStorage` as `admin_authed`

---

## API Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Keep-alive ping for Render cron job |
| POST | `/api/auth/login` | Customer login → returns customer_id |
| POST | `/api/auth/admin` | Admin password check |
| POST | `/api/chat` | Text message → LangGraph → AI response |
| POST | `/api/voice` | Audio blob → Whisper → LangGraph → ElevenLabs |
| GET | `/api/admin/sessions` | List all 15 customers with activity status |
| GET | `/api/admin/sessions/{thread_id}/crm` | Full CRM snapshot for one customer |
| POST | `/api/admin/resume/{thread_id}` | HITL: `{"action": "approve"\|"deny"}` |
| WS | `/ws/admin/{thread_id}` | Streams reasoning events to admin terminal |
| GET | `/api/admin/debug` | Shows event count per thread (diagnostic) |
| GET | `/api/admin/debug/{thread_id}` | Shows last 20 events for one thread (diagnostic) |

---

## Render Deployment (Ephemeral Storage)

Render's free tier uses ephemeral disk. When the container sleeps (15 min inactivity), `mock_crm.db` is deleted.

**Mitigations:**
1. FastAPI `lifespan` event: calls `init_db()` + `seed_database()` on every startup — database always exists after any cold start
2. cron-job.org: free cron job pings `GET /api/health` every 10 minutes during evaluation window — container never sleeps
3. README documents this behavior honestly

---

## Security Considerations

- **Prompt injection:** System prompt opens with security guardrails. Policy is in the system prompt (injected as `SystemMessage`), not the conversation — users cannot overwrite it via chat messages.
- **Ownership:** `fetch_order_info` and `validate_and_request_refund` both verify `order.customer_id == _active_customer_id`. Aditya (CUST-015) cannot claim Rahul's ORD-101.
- **Double-spend:** Rule 1 checks `status == "delivered"` — already-refunded orders cannot be re-approved even if all other rules pass.
- **LLM write access:** LLM never gets a raw SQL tool or free-form mutation capability. The only write path is `validate_and_request_refund` (automatic on policy pass) or `execute_final_mutation_node` (admin-approved HITL). Both enforce all rules before touching the DB.
- **Fraud signals:** `ytd_refund_count` and `is_flagged` are read from the database, not from user input. Priya (ytd=4) and Rohan (ytd=6, flagged) cannot manipulate these values.
