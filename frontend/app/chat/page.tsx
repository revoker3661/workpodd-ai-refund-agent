"use client";
import { useState, useEffect, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { Send, Mic, MicOff, ChevronRight, Package, Clock, RefreshCw } from "lucide-react";
import api from "@/lib/api";
import { getCustomerId, getCustomerName, clearCustomerSession } from "@/lib/session";

interface Message {
  id: string;
  role: "user" | "ai";
  text: string;
  timestamp: Date;
  isLoading?: boolean;
}

interface Order {
  order_id: string;
  product_name: string;
  category: string;
  purchase_date: string;
  amount: number;
  condition_reported: string;
  is_final_sale: number;
  status: string;
}

const statusBadge = (s: string) => {
  if (s === "delivered") return <span className="badge-green">{s}</span>;
  if (s === "refunded")  return <span className="badge-blue">{s}</span>;
  return <span className="badge-red">{s}</span>;
};

const daysAgo = (d: string) => Math.floor((Date.now() - new Date(d).getTime()) / 86400000);

export default function ChatPage() {
  const router = useRouter();
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [recording, setRecording] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [hitlPending, setHitlPending] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    const cid = getCustomerId();
    const name = getCustomerName();
    if (!cid) { router.replace("/login"); return; }
    setCustomerId(cid);
    setCustomerName(name);
    audioRef.current = new Audio();

    api.get(`/api/admin/sessions/${cid}/crm`).then(r => {
      setOrders(r.data.orders || []);
    }).catch((_err) => {});

    setMessages([{
      id: "welcome",
      role: "ai",
      text: `Hello ${name || "there"}. I can help you with refund and return requests. You can find your recent orders in the panel on the left — just let me know which item you'd like to return.`,
      timestamp: new Date(),
    }]);

    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [router]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const addMsg = (role: "user" | "ai", text: string, isLoading = false): string => {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2);
    setMessages(prev => [...prev, { id, role, text, timestamp: new Date(), isLoading }]);
    return id;
  };

  const updateMsg = (id: string, text: string) => {
    setMessages(prev => prev.map(m => m.id === id ? { ...m, text, isLoading: false } : m));
  };

  const stopHitlPolling = useCallback(() => {
    setHitlPending(false);
    if (pollRef.current !== null) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const startHitlPolling = useCallback((cid: string) => {
    if (pollRef.current !== null) return;
    setHitlPending(true);

    const check = async () => {
      try {
        const res = await api.get(`/api/chat/poll/${cid}`);
        const data = res.data as { status: string; text?: string };
        if (data.status === "resolved") {
          if (pollRef.current !== null) {
            clearInterval(pollRef.current);
            pollRef.current = null;
          }
          setHitlPending(false);
          const finalText = data.text || "Your request has been processed.";
          setMessages(prev => [...prev, {
            id: Date.now().toString(36) + "r",
            role: "ai",
            text: finalText,
            timestamp: new Date(),
          }]);
          api.get(`/api/admin/sessions/${cid}/crm`)
            .then(r => setOrders(r.data.orders || []))
            .catch((_e) => {});
        }
      } catch (_e) {
        // ignore transient network errors
      }
    };

    check();
    pollRef.current = setInterval(check, 2000);
  }, []);

  const sendText = useCallback(async (text: string) => {
    if (!text.trim() || !customerId || loading) return;
    setInput("");
    setLoading(true);

    // Cancel any active HITL poll when user sends a new message
    if (pollRef.current !== null) {
      clearInterval(pollRef.current);
      pollRef.current = null;
      setHitlPending(false);
    }

    addMsg("user", text);
    const lid = addMsg("ai", "", true);

    try {
      const res = await api.post("/api/chat", { message: text, customer_id: customerId });
      updateMsg(lid, res.data.text);

      // Refresh sidebar orders after potential refund
      api.get(`/api/admin/sessions/${customerId}/crm`)
        .then(r => setOrders(r.data.orders || []))
        .catch((_e) => {});

      // Check if HITL was triggered — poll for admin decision
      try {
        const pollRes = await api.get(`/api/chat/poll/${customerId}`);
        const pollData = pollRes.data as { status: string };
        if (pollData.status === "pending") {
          startHitlPolling(customerId);
        }
      } catch (_e) {
        // ignore poll check errors
      }
    } catch (_e) {
      updateMsg(lid, "Something went wrong. Please try again.");
    } finally {
      setLoading(false);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [customerId, loading, startHitlPolling]);

  const startRec = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      chunksRef.current = [];
      rec.ondataavailable = (e) => chunksRef.current.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        const blob = new Blob(chunksRef.current, { type: "audio/webm" });
        setLoading(true);
        const lid = addMsg("ai", "", true);
        try {
          const fd = new FormData();
          fd.append("audio", blob, "rec.webm");
          fd.append("customer_id", customerId!);
          const res = await api.post("/api/voice", fd);
          if (res.data.transcription) addMsg("user", res.data.transcription);
          updateMsg(lid, res.data.text);
          if (res.data.audio_base64 && audioRef.current) {
            audioRef.current.src = `data:audio/mp3;base64,${res.data.audio_base64}`;
            audioRef.current.play().catch((_e) => {});
          }
        } catch (_e) {
          updateMsg(lid, "Voice processing failed. Please type instead.");
        } finally {
          setLoading(false);
        }
      };
      recorderRef.current = rec;
      rec.start();
      setRecording(true);
    } catch (_e) {
      alert("Microphone access required for voice input.");
    }
  };

  const stopRec = () => {
    recorderRef.current?.stop();
    setRecording(false);
  };

  const handleSwitch = () => { clearCustomerSession(); router.push("/login"); };

  return (
    <div className="flex h-screen bg-[#09090b]">
      {/* Orders Sidebar */}
      <AnimatePresence>
        {sidebarOpen && (
          <motion.div
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: 280, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="flex-shrink-0 border-r border-zinc-800/60 overflow-hidden"
          >
            <div className="w-[280px] h-full flex flex-col">
              <div className="px-4 py-4 border-b border-zinc-800/60">
                <p className="text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-0.5">Your Orders</p>
                <p className="text-xs text-zinc-600">Select an order to start a refund</p>
              </div>
              <div className="flex-1 overflow-y-auto p-3 space-y-2">
                {orders.length === 0 && (
                  <p className="text-zinc-600 text-xs p-2">No orders found.</p>
                )}
                {orders.map(o => (
                  <button
                    key={o.order_id}
                    onClick={() => sendText(`I want to return my ${o.product_name}, order ${o.order_id}`)}
                    disabled={loading || o.status !== "delivered"}
                    className="w-full text-left elevated rounded-xl p-3 hover:bg-zinc-700/30 transition-all group disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <div className="flex items-start justify-between mb-2">
                      <div className="flex items-center gap-2">
                        <Package size={13} className="text-zinc-500 mt-0.5 flex-shrink-0" />
                        <span className="text-zinc-200 text-xs font-medium leading-tight">{o.product_name}</span>
                      </div>
                      {statusBadge(o.status)}
                    </div>
                    <div className="flex items-center justify-between text-xs text-zinc-500 pl-5">
                      <span className="mono">{o.order_id}</span>
                      <span className="flex items-center gap-1">
                        <Clock size={10} />
                        {daysAgo(o.purchase_date)}d ago
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-xs pl-5 mt-1">
                      <span className="text-zinc-400 font-medium">₹{o.amount.toLocaleString("en-IN")}</span>
                      {o.is_final_sale ? (
                        <span className="text-amber-500 text-[10px]">FINAL SALE</span>
                      ) : o.status === "delivered" ? (
                        <span className="text-indigo-400 text-[10px] opacity-0 group-hover:opacity-100 transition-opacity">
                          Click to refund →
                        </span>
                      ) : null}
                    </div>
                  </button>
                ))}
              </div>
              <div className="p-3 border-t border-zinc-800/60">
                <button
                  onClick={() => api.get(`/api/admin/sessions/${customerId}/crm`).then(r => setOrders(r.data.orders || [])).catch((_e) => {})}
                  className="w-full flex items-center justify-center gap-1.5 py-1.5 text-xs text-zinc-500 hover:text-zinc-300 transition-colors"
                >
                  <RefreshCw size={11} />
                  Refresh orders
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Chat */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-800/60 bg-[#09090b]/80 backdrop-blur-sm">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setSidebarOpen(v => !v)}
              className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-300 hover:bg-zinc-800/60 transition-all"
              title="Toggle orders panel"
            >
              <ChevronRight size={14} className={`transition-transform duration-200 ${sidebarOpen ? "rotate-180" : ""}`} />
            </button>
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-indigo-600 flex items-center justify-center text-white font-bold text-xs">W</div>
              <div>
                <p className="text-sm font-semibold text-zinc-100 leading-none">Workpodd Support</p>
                <div className="flex items-center gap-1.5 mt-0.5">
                  <div className="w-1.5 h-1.5 rounded-full bg-green-400" />
                  <span className="text-xs text-zinc-500">AI agent online</span>
                </div>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-3">
            {customerName && (
              <div className="flex items-center gap-2">
                <div className="w-6 h-6 rounded-full bg-zinc-700 flex items-center justify-center text-[10px] font-medium text-zinc-300">
                  {customerName[0]}
                </div>
                <span className="text-xs text-zinc-400 hidden sm:block">{customerName}</span>
              </div>
            )}
            <button
              onClick={handleSwitch}
              className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors px-2.5 py-1.5 rounded-lg hover:bg-zinc-800/60 border border-transparent hover:border-zinc-700/60"
            >
              Switch profile
            </button>
          </div>
        </div>

        {/* Messages */}
        <div className="flex-1 overflow-y-auto px-4 py-6">
          <div className="max-w-2xl mx-auto space-y-4">
            <AnimatePresence initial={false}>
              {messages.map(msg => (
                <motion.div
                  key={msg.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.15 }}
                  className={`flex gap-3 ${msg.role === "user" ? "flex-row-reverse" : ""}`}
                >
                  {msg.role === "ai" && (
                    <div className="w-7 h-7 rounded-lg bg-indigo-600 flex items-center justify-center text-white font-bold text-xs flex-shrink-0 mt-0.5">
                      W
                    </div>
                  )}
                  <div
                    className={`max-w-[76%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                      msg.role === "user"
                        ? "bg-indigo-600 text-white rounded-tr-sm"
                        : "bg-zinc-800/70 text-zinc-100 rounded-tl-sm border border-zinc-700/50"
                    }`}
                  >
                    {msg.isLoading ? (
                      <div className="flex gap-1 items-center h-4">
                        {[0, 1, 2].map(i => (
                          <motion.div
                            key={i}
                            animate={{ opacity: [0.3, 1, 0.3] }}
                            transition={{ repeat: Infinity, duration: 1.2, delay: i * 0.2 }}
                            className="w-1.5 h-1.5 rounded-full bg-zinc-400"
                          />
                        ))}
                      </div>
                    ) : (
                      <span style={{ whiteSpace: "pre-wrap" }}>{msg.text}</span>
                    )}
                  </div>
                </motion.div>
              ))}
            </AnimatePresence>

            {/* HITL: pulsing indicator while waiting for admin decision */}
            {hitlPending && (
              <motion.div
                key="hitl-pending"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="flex gap-3"
              >
                <div className="w-7 h-7 rounded-lg bg-indigo-600 flex items-center justify-center text-white font-bold text-xs flex-shrink-0 mt-0.5">
                  W
                </div>
                <div className="bg-zinc-800/70 text-zinc-400 rounded-2xl rounded-tl-sm border border-amber-500/30 px-4 py-2.5 text-sm flex items-center gap-2.5">
                  <motion.div
                    animate={{ opacity: [0.3, 1, 0.3] }}
                    transition={{ repeat: Infinity, duration: 1.4 }}
                    className="w-2 h-2 rounded-full bg-amber-400 flex-shrink-0"
                  />
                  <span>Waiting for admin decision…</span>
                </div>
              </motion.div>
            )}

            <div ref={messagesEndRef} />
          </div>
        </div>

        {/* Input */}
        <div className="px-4 py-4 border-t border-zinc-800/60 bg-[#09090b]/60">
          <div className="max-w-2xl mx-auto">
            <div className="flex items-center gap-2 bg-zinc-900 border border-zinc-700/60 rounded-2xl px-4 py-2 focus-within:border-zinc-600 transition-colors">
              <input
                ref={inputRef}
                value={input}
                onChange={e => setInput(e.target.value)}
                onKeyDown={e => e.key === "Enter" && !e.shiftKey && sendText(input)}
                placeholder="Describe your issue or select an order from the left…"
                disabled={loading || recording}
                className="flex-1 bg-transparent text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none disabled:opacity-50 min-w-0"
              />
              <div className="flex items-center gap-1 flex-shrink-0">
                <motion.button
                  onMouseDown={startRec}
                  onMouseUp={stopRec}
                  onTouchStart={startRec}
                  onTouchEnd={stopRec}
                  disabled={loading}
                  className={`p-2 rounded-xl transition-colors ${
                    recording ? "text-red-400 bg-red-500/10" : "text-zinc-500 hover:text-zinc-300 hover:bg-zinc-800"
                  } disabled:opacity-40`}
                  title="Hold to record"
                >
                  {recording ? (
                    <motion.div animate={{ scale: [1, 1.15, 1] }} transition={{ repeat: Infinity, duration: 0.7 }}>
                      <MicOff size={15} />
                    </motion.div>
                  ) : (
                    <Mic size={15} />
                  )}
                </motion.button>
                <button
                  onClick={() => sendText(input)}
                  disabled={!input.trim() || loading || recording}
                  className="p-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-30 disabled:cursor-not-allowed text-white transition-colors"
                >
                  <Send size={14} />
                </button>
              </div>
            </div>
            {recording && (
              <p className="text-center text-xs text-red-400 mt-2 animate-pulse">
                Recording — release to send
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
