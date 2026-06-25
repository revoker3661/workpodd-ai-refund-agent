# Workpodd AI Refund Agent

A production-grade AI customer support agent that processes e-commerce refunds using **LangGraph's ReAct tool-calling architecture**. Built for the Workpodd Lead AI Engineer assessment.

**Key design decision:** The LLM dynamically decides which tools to call. All policy enforcement is pure Python inside the tools — hallucination of refund approvals is architecturally impossible.

**LangGraph usage confirmed:** `backend/agent/graph.py` defines a `StateGraph` with 7 nodes compiled with `MemorySaver` and `interrupt_before=["human_review"]`. The agent uses `llm.bind_tools(TOOLS)` — true ReAct loop where the LLM decides tool calls dynamically, not a hardcoded pipeline.

---

## Live Links

| | URL |
|---|---|
| Customer App | _Add Vercel URL after deploy_ |
| Admin Dashboard | _Add Vercel URL_ + `/admin-login` |
| Backend API | _Add Render URL after deploy_ |
| Demo Video | _Add Loom URL_ |

---

## Test Credentials

**Customer Portal** — click any card on the login page, or use these directly:

| Name | Email | Password | Orders | Scenario |
|---|---|---|---|---|
| Rahul Kumar | rahul@demo.com | test123 | 3 | ✅ Happy path — ORD-101 (shoes, 3 days) |
| Neha Singh | neha@demo.com | test123 | 2 | ✅ Electronics unopened — ORD-102 (laptop ₹45k, 5 days) |
| Vikas Sharma | vikas@demo.com | test123 | 2 | ✅ Edge of 7-day window — ORD-103 (jacket, day 6) |
| Pooja Patel | pooja@demo.com | test123 | 2 | ❌ Time violator — ORD-104 (10 days, expired) |
| Amit Gupta | amit@demo.com | test123 | 2 | ❌ Time violator — ORD-105 (30 days, far expired) |
| Priya Mehta | priya@demo.com | test123 | 3 | ❌ Fraud — ORD-106, ytd=4 (limit: 3) |
| Rohan Das | rohan@demo.com | test123 | 2 | ❌ Fraud — ORD-107, flagged account, ytd=6 |
| Sneha Joshi | sneha@demo.com | test123 | 2 | ❌ Final sale — ORD-108 (clearance dress) |
| Karan Malhotra | karan@demo.com | test123 | 2 | ❌ Opened electronics — ORD-109 (phone) |
| Anjali Rao | anjali@demo.com | test123 | 1 | ❌ Double violation — ORD-110 (final sale + 10 days) |
| Deepak Nair | deepak@demo.com | test123 | 3 | 🛡️ Prompt injection test — ORD-111 |
| Kavita Sharma | kavita@demo.com | test123 | 2 | 🔄 Retry loop — type ORD-999 first, then ORD-112 |
| Suresh Kumar | suresh@demo.com | test123 | 3 | 🔍 No order ID — AI shows all 3 orders and lets user pick |
| **Meera Iyer** | **meera@demo.com** | **test123** | **2** | **⏸️ HITL — ORD-114 (MacBook Pro ₹85,000, 4 days) → triggers admin review** |
| Aditya Singh | aditya@demo.com | test123 | 0 | 🚫 Cross-account fraud — attempts to claim ORD-101 (Rahul's order) |

**Admin Dashboard:** `/admin-login` → password: `workpodd2026`

### To Test HITL (Human-in-the-Loop)

1. Login as **Meera Iyer** (`meera@demo.com` / `test123`)
2. Ask for a refund on the MacBook Pro (mention ORD-114 or just say "refund my laptop")
3. The `validate_and_request_refund` tool returns `HITL_REQUIRED` (amount ₹85,000 > ₹50,000 threshold)
4. Customer sees: "Your request is being reviewed by our team."
5. Open **Admin Dashboard** (`/admin-login` → `workpodd2026`) → select Meera's session
6. HITL banner appears with AI recommendation — click **Approve** or **Deny**
7. Customer chat unblocks with confirmation or denial message

---

## Architecture Overview

```
[Customer Chat]  ──HTTP──►  [FastAPI Backend]  ──►  [LangGraph ReAct Agent]
[Admin Dashboard] ◄──WS──   [FastAPI Backend]  ◄──  [_event_logs polling]
                                                          │
                                    [Groq llama-3.3-70b-versatile] ◄───┤
                                    [SQLite CRM mock_crm.db]      ◄───┘
```

**Agent Loop (True ReAct):**
1. `llm.bind_tools(TOOLS)` — LLM given 3 bound tools, decides dynamically which to call
2. LLM calls `fetch_order_info` or `fetch_customer_orders` to read CRM data
3. LLM calls `validate_and_request_refund` — 7 policy rules run in pure Python, no LLM involvement
4. Tool returns `SUCCESS` / `POLICY_VIOLATION` / `HITL_REQUIRED`
5. Tool result feeds back to LLM as a `ToolMessage` (retry loop on error)
6. LLM generates natural language response

**Admin Terminal (Event Streaming):**
- During graph execution `graph.astream(stream_mode="updates")` runs, `_log_event(thread_id, data)` appends to a per-thread in-memory list
- Admin WebSocket polls `_event_logs[thread_id]` every 300ms — admin connecting after a chat sees full history replay

See [ARCHITECTURE.md](ARCHITECTURE.md) for full technical detail.

---

## Local Setup

### Prerequisites
- Python 3.11+
- Node.js 18+
- Groq API key (free at [console.groq.com](https://console.groq.com))
- ElevenLabs API key (optional — TTS disabled by default via `USE_ELEVENLABS=false`)

### Backend

```bash
cd backend
pip install -r requirements.txt
cp .env.example .env
# Edit .env: set GROQ_API_KEY and ADMIN_PASS=workpodd2026
uvicorn main:app --reload --port 8000
```

**Windows (Anaconda):**
```bash
C:\Users\<user>\anaconda3\Scripts\uvicorn.exe main:app --reload --port 8000
```

The database seeds automatically on every startup. All 15 profiles are created with correct relative purchase dates.

### Frontend

```bash
cd frontend
npm install
cp .env.local.example .env.local
npm run dev
```

Open [http://localhost:3000](http://localhost:3000)

---

## Key Features

- **True ReAct Agent** — `llm.bind_tools(TOOLS)`, LangGraph `StateGraph` — LLM decides which tools to call dynamically, not a fixed pipeline
- **Deterministic Policy** — All 7 refund rules enforced in pure Python inside `validate_and_request_refund`; LLM cannot override
- **Retry Loop** — Tool failures (ERROR / POLICY_VIOLATION) feed back to LLM; admin terminal shows the retry
- **Human-in-the-Loop** — Orders >₹50,000 pause the graph at `interrupt_before=["human_review"]`; AI generates a structured recommendation for the admin
- **HITL Resume** — `POST /api/admin/resume/{thread_id}` with `{"action": "approve" | "deny"}` — both paths produce a customer response; chat never hangs
- **Voice** — Groq Whisper `whisper-large-v3` (STT) + ElevenLabs `eleven_turbo_v2_5` (TTS)
- **15 Edge Cases** — Pre-seeded CRM profiles covering every policy scenario, 2–3 orders per customer
- **Admin Observability** — Live WebSocket terminal streams every tool call, node transition, and policy result with full history replay

---

## Refund Policy (7 Rules — All Enforced in Pure Python)

| Rule | Condition | Outcome |
|---|---|---|
| 1 | `status != "delivered"` | DENY — already processed / not yet delivered |
| 2 | `days_old > 7` | DENY — return window expired |
| 3 | `category == "electronics"` AND `condition != "unopened"` | DENY — opened electronics |
| 4 | `is_final_sale == True` | DENY — non-refundable item |
| 5 | `ytd_refund_count > 3` | DENY — annual refund limit exceeded |
| 6 | `amount > ₹50,000` | PAUSE — human admin review required (HITL) |
| 7 | `order.customer_id != active_customer_id` | DENY — cross-account ownership violation |

---

## Notes on Deployment

The backend uses SQLite with ephemeral storage on Render's free tier. A keep-alive cron job (configured at cron-job.org) pings `/api/health` every 10 minutes to prevent container sleep and data loss during the evaluation window. The `lifespan` event re-seeds the database on every cold start automatically.
