"use client";
import { useState, useEffect, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { RefreshCw, LogOut, Check, X, AlertTriangle, Terminal, Users, ExternalLink } from "lucide-react";
import api from "@/lib/api";

interface Session {
  customer_id: string; name: string; email: string;
  ytd_refund_count: number; is_flagged: boolean;
  turn_count: number; is_paused: boolean; has_activity: boolean;
}
interface Order {
  order_id: string; product_name: string; category: string;
  purchase_date: string; amount: number; condition_reported: string;
  is_final_sale: number; status: string;
}
interface CrmData {
  customer: { customer_id: string; name: string; email: string; ytd_refund_count: number; is_flagged: boolean };
  orders: Order[];
  is_paused: boolean;
  ai_recommendation: string | null;
  pending_hitl_order_id: string | null;
}
interface LogEntry {
  type: string; node?: string; tool?: string; args?: unknown; result?: string;
  text?: string; message?: string; ai_recommendation?: string;
  pending_hitl_order_id?: string; timestamp: Date;
}

const LOG_COLOR: Record<string, string> = {
  node_start:     "text-zinc-500",
  tool_call:      "text-cyan-400",
  tool_success:   "text-emerald-400",
  tool_error:     "text-red-400",
  agent_retry:    "text-amber-400",
  hitl_required:  "text-amber-300",
  final_response: "text-indigo-400",
  interrupted:    "text-amber-300",
  error:          "text-red-500",
};

const LOG_PREFIX: Record<string, string> = {
  node_start:     "NODE  ",
  tool_call:      "CALL  ",
  tool_success:   "OK    ",
  tool_error:     "FAIL  ",
  agent_retry:    "RETRY ",
  hitl_required:  "HITL  ",
  final_response: "REPLY ",
  interrupted:    "PAUSE ",
  error:          "ERROR ",
};

function renderLog(e: LogEntry): string {
  const ts = e.timestamp.toLocaleTimeString("en-US", { hour12: false });
  const prefix = LOG_PREFIX[e.type] || "INFO  ";
  switch (e.type) {
    case "node_start":     return `${ts}  ${prefix}${e.node}`;
    case "tool_call":      return `${ts}  ${prefix}${e.tool}(${JSON.stringify(e.args ?? {}).slice(0, 60)})`;
    case "tool_success":   return `${ts}  ${prefix}${String(e.result ?? "").slice(0, 120)}`;
    case "tool_error":     return `${ts}  ${prefix}${String(e.result ?? "").slice(0, 120)}`;
    case "agent_retry":    return `${ts}  ${prefix}${e.message ?? ""}`;
    case "final_response": return `${ts}  ${prefix}"${String(e.text ?? "").slice(0, 120)}"`;
    case "interrupted":    return `${ts}  ${prefix}human_review_node — awaiting admin`;
    case "error":          return `${ts}  ${prefix}${e.message}`;
    default:               return `${ts}  INFO  ${JSON.stringify(e).slice(0, 80)}`;
  }
}

const daysAgo = (d: string) => Math.floor((Date.now() - new Date(d).getTime()) / 86400000);

export default function AdminPage() {
  const router = useRouter();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [crm, setCrm] = useState<CrmData | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [hitlActive, setHitlActive] = useState(false);
  const [hitlData, setHitlData] = useState<{ rec: string; orderId: string } | null>(null);
  const [resumeLoading, setResumeLoading] = useState(false);
  const [wsKey, setWsKey] = useState(0);
  const logsEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!sessionStorage.getItem("admin_authed")) router.replace("/admin-login");
  }, [router]);

  const loadSessions = useCallback(async () => {
    try { const r = await api.get("/api/admin/sessions"); setSessions(r.data); } catch {}
  }, []);

  useEffect(() => { loadSessions(); const t = setInterval(loadSessions, 8000); return () => clearInterval(t); }, [loadSessions]);
  useEffect(() => { logsEndRef.current?.scrollIntoView({ behavior: "smooth" }); }, [logs]);

  // WebSocket — remount on thread switch
  useEffect(() => {
    if (!active) return;
    setLogs([]);
    setHitlActive(false);
    setHitlData(null);

    const ws = new WebSocket(`${process.env.NEXT_PUBLIC_WS_URL || "ws://localhost:8000"}/ws/admin/${active}`);
    ws.onmessage = e => {
      const ev = JSON.parse(e.data) as LogEntry;
      ev.timestamp = new Date();
      // Skip internal / non-display events
      if (ev.type === "ping" || ev.type === "crm_update") {
        if (ev.type === "crm_update") {
          api.get(`/api/admin/sessions/${active}/crm`).then(r => setCrm(r.data)).catch(() => {});
        }
        return;
      }
      if (ev.type === "interrupted") {
        setHitlActive(true);
        if (ev.ai_recommendation) setHitlData({ rec: ev.ai_recommendation, orderId: ev.pending_hitl_order_id ?? "" });
      }
      setLogs(prev => [...prev, ev]);
    };
    ws.onerror = () => setTimeout(() => setWsKey(k => k + 1), 3000);
    return () => ws.close();
  }, [active, wsKey]);

  const selectThread = async (id: string) => {
    setActive(id);
    try {
      const r = await api.get(`/api/admin/sessions/${id}/crm`);
      setCrm(r.data);
      if (r.data.is_paused && r.data.ai_recommendation) {
        setHitlActive(true);
        setHitlData({ rec: r.data.ai_recommendation, orderId: r.data.pending_hitl_order_id ?? "" });
      }
    } catch {}
  };

  const resume = async (action: "approve" | "deny") => {
    if (!active) return;
    setResumeLoading(true);
    try {
      await api.post(`/api/admin/resume/${active}`, { action });
      setHitlActive(false);
      setHitlData(null);
      setTimeout(() => { loadSessions(); api.get(`/api/admin/sessions/${active}/crm`).then(r => setCrm(r.data)).catch(() => {}); }, 1500);
    } catch (err: unknown) {
      setLogs(prev => [...prev, { type: "error", message: String(err), timestamp: new Date() }]);
    } finally {
      setResumeLoading(false);
    }
  };

  const activeSessions = sessions.filter(s => s.has_activity);
  const inactiveSessions = sessions.filter(s => !s.has_activity);

  return (
    <div className="flex flex-col h-screen bg-[#09090b] text-[13px]">
      {/* Top bar */}
      <div className="flex items-center justify-between px-5 py-2.5 border-b border-zinc-800/60 bg-[#09090b] flex-shrink-0">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-indigo-600 flex items-center justify-center text-white font-bold text-xs">W</div>
            <span className="font-semibold text-zinc-200">Workpodd</span>
            <span className="text-zinc-600">/</span>
            <span className="text-zinc-400">Admin</span>
          </div>
          <div className="flex items-center gap-1.5 px-2.5 py-1 bg-zinc-800/60 border border-zinc-700/60 rounded-lg">
            <div className="w-1.5 h-1.5 rounded-full bg-green-400 animate-pulse" />
            <span className="text-xs text-zinc-400">Live</span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <a
            href="/login"
            target="_blank"
            className="flex items-center gap-1.5 text-xs text-zinc-500 hover:text-zinc-300 px-3 py-1.5 rounded-lg hover:bg-zinc-800/60 border border-transparent hover:border-zinc-700/60 transition-all"
          >
            <ExternalLink size={12} />
            Open customer chat
          </a>
          <button onClick={loadSessions} className="p-1.5 text-zinc-600 hover:text-zinc-400 rounded-lg hover:bg-zinc-800/60 transition-all">
            <RefreshCw size={13} />
          </button>
          <button
            onClick={() => { sessionStorage.removeItem("admin_authed"); router.push("/admin-login"); }}
            className="flex items-center gap-1.5 text-xs text-zinc-600 hover:text-zinc-400 px-2.5 py-1.5 rounded-lg hover:bg-zinc-800/60 transition-all"
          >
            <LogOut size={12} />
            Logout
          </button>
        </div>
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* Session sidebar */}
        <div className="w-[220px] flex-shrink-0 border-r border-zinc-800/60 flex flex-col">
          <div className="px-3 pt-4 pb-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-500 uppercase tracking-wider mb-1">
              <Users size={11} />
              Sessions
            </div>
          </div>
          <div className="flex-1 overflow-y-auto px-2 pb-2">
            {activeSessions.length > 0 && (
              <>
                <p className="text-[10px] text-zinc-600 uppercase tracking-wider px-2 py-1.5">Active</p>
                {activeSessions.map(s => (
                  <SessionRow key={s.customer_id} s={s} active={active} onClick={() => selectThread(s.customer_id)} />
                ))}
              </>
            )}
            {inactiveSessions.length > 0 && (
              <>
                <p className="text-[10px] text-zinc-600 uppercase tracking-wider px-2 py-1.5 mt-2">All profiles</p>
                {inactiveSessions.map(s => (
                  <SessionRow key={s.customer_id} s={s} active={active} onClick={() => selectThread(s.customer_id)} />
                ))}
              </>
            )}
          </div>
        </div>

        {/* CRM panel */}
        <div className="w-[280px] flex-shrink-0 border-r border-zinc-800/60 overflow-y-auto">
          {crm ? (
            <div className="p-4 space-y-4">
              {/* Customer card */}
              <div>
                <p className="text-[10px] text-zinc-600 uppercase tracking-wider mb-2">Customer</p>
                <div className="elevated rounded-xl p-3 space-y-2.5">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-full bg-zinc-700 flex items-center justify-center text-sm font-semibold text-zinc-200">
                      {crm.customer.name[0]}
                    </div>
                    <div>
                      <p className="text-zinc-100 font-medium text-sm">{crm.customer.name}</p>
                      <p className="text-zinc-500 text-xs">{crm.customer.email}</p>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1 border-t border-zinc-700/50">
                    <Stat label="Customer ID" value={crm.customer.customer_id} mono />
                    <Stat
                      label="YTD Refunds"
                      value={`${crm.customer.ytd_refund_count} / 3`}
                      alert={crm.customer.ytd_refund_count > 3}
                    />
                    <Stat label="Flagged" value={crm.customer.is_flagged ? "Yes" : "No"} alert={crm.customer.is_flagged} />
                  </div>
                </div>
              </div>

              {/* Orders */}
              <div>
                <p className="text-[10px] text-zinc-600 uppercase tracking-wider mb-2">Orders</p>
                <div className="space-y-2">
                  {crm.orders.map(o => (
                    <div key={o.order_id} className="elevated rounded-xl p-3">
                      <div className="flex items-start justify-between mb-2">
                        <p className="text-zinc-200 text-xs font-medium leading-tight flex-1 mr-2">{o.product_name}</p>
                        <StatusPill status={o.status} />
                      </div>
                      <div className="space-y-1 text-[11px]">
                        <Row label={o.order_id} value={`₹${o.amount.toLocaleString("en-IN")}`} mono />
                        <Row label={`${daysAgo(o.purchase_date)}d ago`} value={o.condition_reported} />
                        <Row label={o.category} value={o.is_final_sale ? "FINAL SALE ⚠" : ""} alert={!!o.is_final_sale} />
                      </div>
                    </div>
                  ))}
                  {crm.orders.length === 0 && <p className="text-zinc-600 text-xs px-1">No orders</p>}
                </div>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-center h-full">
              <p className="text-zinc-600 text-xs">Select a session →</p>
            </div>
          )}
        </div>

        {/* Right: HITL + Terminal */}
        <div className="flex-1 flex flex-col overflow-hidden min-w-0">
          {/* HITL Banner */}
          <AnimatePresence>
            {hitlActive && hitlData && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="flex-shrink-0 overflow-hidden border-b border-amber-500/20 bg-amber-950/10"
              >
                <div className="p-4">
                  <div className="flex items-start gap-3 mb-3">
                    <div className="w-7 h-7 rounded-lg bg-amber-500/15 border border-amber-500/25 flex items-center justify-center flex-shrink-0">
                      <AlertTriangle size={13} className="text-amber-400" />
                    </div>
                    <div>
                      <p className="text-amber-200 font-semibold text-sm">Human review required</p>
                      <p className="text-amber-600 text-xs mt-0.5">
                        Order {hitlData.orderId} · Amount exceeds ₹50,000 threshold · All other rules passed
                      </p>
                    </div>
                  </div>

                  {hitlData.rec && (
                    <div className="ml-10 mb-3 bg-zinc-900/60 border border-zinc-700/50 rounded-xl p-3">
                      <p className="text-[10px] text-zinc-500 uppercase tracking-wider mb-1.5">AI Recommendation</p>
                      <p className="text-zinc-300 text-xs leading-relaxed whitespace-pre-wrap">{hitlData.rec}</p>
                    </div>
                  )}

                  <div className="ml-10 flex gap-2">
                    <button
                      onClick={() => resume("approve")}
                      disabled={resumeLoading}
                      className="flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-xl text-xs font-medium transition-colors"
                    >
                      <Check size={13} />
                      Approve & process
                    </button>
                    <button
                      onClick={() => resume("deny")}
                      disabled={resumeLoading}
                      className="flex items-center gap-1.5 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 hover:border-red-500/50 disabled:opacity-50 text-zinc-300 hover:text-red-300 rounded-xl text-xs font-medium transition-all"
                    >
                      <X size={13} />
                      Deny & notify customer
                    </button>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Terminal */}
          <div className="flex-1 flex flex-col overflow-hidden bg-[#0a0a0a]">
            <div className="flex items-center gap-3 px-4 py-2 border-b border-zinc-800/60 bg-[#111113] flex-shrink-0">
              <div className="flex gap-1.5">
                <div className="w-3 h-3 rounded-full bg-zinc-700" />
                <div className="w-3 h-3 rounded-full bg-zinc-700" />
                <div className="w-3 h-3 rounded-full bg-zinc-700" />
              </div>
              <div className="flex items-center gap-2 flex-1">
                <Terminal size={12} className="text-zinc-500" />
                <span className="text-zinc-500 text-xs mono">
                  reasoning-terminal
                  {active ? ` — ${active}` : ""}
                </span>
              </div>
              {logs.length > 0 && (
                <button onClick={() => setLogs([])} className="text-[10px] text-zinc-600 hover:text-zinc-400 transition-colors">
                  clear
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-4 mono text-[11.5px] leading-relaxed">
              {!active && (
                <p className="text-zinc-700">Select a session from the sidebar to see live reasoning logs.</p>
              )}
              {active && logs.length === 0 && (
                <p className="text-zinc-700">Waiting for activity on session {active}…</p>
              )}
              {logs.map((e, i) => (
                <div key={i} className={`${LOG_COLOR[e.type] || "text-zinc-500"} whitespace-pre-wrap break-all`}>
                  {renderLog(e)}
                </div>
              ))}
              <div ref={logsEndRef} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Sub-components ──────────────────────────────────────────────────────────────

function SessionRow({ s, active, onClick }: { s: Session; active: string | null; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={`w-full text-left rounded-xl px-3 py-2.5 mb-0.5 transition-all ${
        active === s.customer_id
          ? "bg-zinc-800 border border-zinc-700/60"
          : "hover:bg-zinc-800/40 border border-transparent"
      }`}
    >
      <div className="flex items-center gap-2">
        <div className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
          s.is_paused ? "bg-amber-400" : s.has_activity ? "bg-green-400" : "bg-zinc-600"
        }`} />
        <span className="text-zinc-200 text-xs font-medium truncate">{s.name}</span>
      </div>
      <div className="pl-3.5 mt-0.5 text-[10px] text-zinc-600">
        {s.is_paused ? (
          <span className="text-amber-500">⏸ Paused — HITL</span>
        ) : s.has_activity ? (
          <span>{s.turn_count} turn{s.turn_count !== 1 ? "s" : ""}</span>
        ) : (
          <span>no activity</span>
        )}
      </div>
    </button>
  );
}

function Stat({ label, value, mono, alert }: { label: string; value: string; mono?: boolean; alert?: boolean }) {
  return (
    <div>
      <p className="text-[10px] text-zinc-600 mb-0.5">{label}</p>
      <p className={`text-xs font-medium ${mono ? "mono" : ""} ${alert ? "text-red-400" : "text-zinc-300"}`}>
        {value}
      </p>
    </div>
  );
}

function Row({ label, value, mono, alert }: { label: string; value: string; mono?: boolean; alert?: boolean }) {
  return (
    <div className="flex justify-between items-center">
      <span className={`text-zinc-500 ${mono ? "mono" : ""}`}>{label}</span>
      <span className={`font-medium ${mono ? "mono" : ""} ${alert ? "text-amber-400" : "text-zinc-400"}`}>{value}</span>
    </div>
  );
}

function StatusPill({ status }: { status: string }) {
  if (status === "delivered") return <span className="badge-green">{status}</span>;
  if (status === "refunded")  return <span className="badge-blue">{status}</span>;
  return <span className="badge-red">{status}</span>;
}
