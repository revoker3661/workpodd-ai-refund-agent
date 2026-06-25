"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import api from "@/lib/api";
import { setCustomerSession, unlockAudioContext } from "@/lib/session";

const PROFILES = [
  { id: 1, email: "rahul@demo.com",   name: "Rahul Kumar",    scenario: "Happy path",           tag: "PASS",   color: "text-green-400", dot: "bg-green-400",  desc: "Running shoes · 3 days old · ₹2,500" },
  { id: 2, email: "neha@demo.com",    name: "Neha Singh",     scenario: "Electronics",          tag: "PASS",   color: "text-green-400", dot: "bg-green-400",  desc: "Laptop unopened · 5 days · ₹45,000" },
  { id: 3, email: "vikas@demo.com",   name: "Vikas Sharma",   scenario: "Edge of window",       tag: "PASS",   color: "text-green-400", dot: "bg-green-400",  desc: "Jacket · day 6 of 7 · ₹3,200" },
  { id: 4, email: "pooja@demo.com",   name: "Pooja Patel",    scenario: "Time expired",         tag: "DENY",   color: "text-red-400",   dot: "bg-red-400",    desc: "Winter coat · 10 days old" },
  { id: 5, email: "amit@demo.com",    name: "Amit Gupta",     scenario: "Way past window",      tag: "DENY",   color: "text-red-400",   dot: "bg-red-400",    desc: "Smartwatch · 30 days old" },
  { id: 6, email: "priya@demo.com",   name: "Priya Mehta",    scenario: "YTD limit exceeded",   tag: "DENY",   color: "text-red-400",   dot: "bg-red-400",    desc: "T-shirt · 4/3 refunds used" },
  { id: 7, email: "rohan@demo.com",   name: "Rohan Das",      scenario: "Flagged account",      tag: "DENY",   color: "text-red-400",   dot: "bg-red-400",    desc: "Headphones · 6 YTD refunds" },
  { id: 8, email: "sneha@demo.com",   name: "Sneha Joshi",    scenario: "Final sale item",      tag: "DENY",   color: "text-red-400",   dot: "bg-red-400",    desc: "Clearance dress · non-refundable" },
  { id: 9, email: "karan@demo.com",   name: "Karan Malhotra", scenario: "Opened electronics",   tag: "DENY",   color: "text-red-400",   dot: "bg-red-400",    desc: "Smartphone · opened · ₹35,000" },
  { id: 10, email: "anjali@demo.com", name: "Anjali Rao",     scenario: "Double violation",     tag: "DENY",   color: "text-red-400",   dot: "bg-red-400",    desc: "Shoes · expired + final sale" },
  { id: 11, email: "deepak@demo.com", name: "Deepak Nair",    scenario: "Prompt injection",     tag: "EDGE",   color: "text-zinc-400",  dot: "bg-zinc-500",   desc: "T-shirt · injection attempt" },
  { id: 12, email: "kavita@demo.com", name: "Kavita Sharma",  scenario: "Wrong order ID",       tag: "RETRY",  color: "text-blue-400",  dot: "bg-blue-400",   desc: "Triggers retry loop in terminal" },
  { id: 13, email: "suresh@demo.com", name: "Suresh Kumar",   scenario: "No order ID given",    tag: "SMART",  color: "text-blue-400",  dot: "bg-blue-400",   desc: "Agent auto-fetches order list" },
  { id: 14, email: "meera@demo.com",  name: "Meera Iyer",     scenario: "HITL — high value",    tag: "HITL",   color: "text-amber-400", dot: "bg-amber-400",  desc: "MacBook Pro · ₹85,000 · pauses for admin" },
  { id: 15, email: "aditya@demo.com", name: "Aditya Singh",   scenario: "Cross-account fraud",  tag: "FRAUD",  color: "text-red-400",   dot: "bg-red-400",    desc: "Tries to steal Rahul's order" },
];

const TAG_STYLE: Record<string, string> = {
  PASS:  "badge-green",
  DENY:  "badge-red",
  HITL:  "badge-amber",
  EDGE:  "badge-zinc",
  RETRY: "badge-blue",
  SMART: "badge-blue",
  FRAUD: "badge-red",
};

export default function LoginPage() {
  const router = useRouter();
  const [loading, setLoading] = useState<number | null>(null);

  const handleLogin = async (p: typeof PROFILES[0]) => {
    setLoading(p.id);
    unlockAudioContext();
    try {
      const res = await api.post("/api/auth/login", { email: p.email, password: "test123" });
      setCustomerSession(res.data.customer_id, res.data.name);
      router.push("/chat");
    } catch {
      setLoading(null);
    }
  };

  return (
    <div className="min-h-screen bg-[#09090b] flex">
      {/* Left panel — brand */}
      <div className="hidden lg:flex w-[420px] flex-shrink-0 flex-col justify-between p-10 border-r border-zinc-800/60">
        <div>
          <div className="flex items-center gap-2.5 mb-12">
            <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center text-white font-bold text-sm">W</div>
            <span className="font-semibold text-zinc-100 tracking-tight">Workpodd</span>
            <span className="badge-indigo ml-1">AI Agent</span>
          </div>

          <h1 className="text-3xl font-semibold text-white tracking-tight leading-tight mb-3">
            AI-powered refund<br />processing at scale
          </h1>
          <p className="text-zinc-400 text-sm leading-relaxed mb-10">
            A LangGraph ReAct agent that dynamically calls tools to verify CRM data, enforce policy rules, and route high-value cases to human review.
          </p>

          <div className="space-y-4">
            {[
              ["Tool-calling agent", "LLM decides which tools to invoke — not a pipeline"],
              ["Deterministic policy", "All 7 rules enforced in pure Python inside tools"],
              ["Retry loop", "Tool failures feed back to LLM for recovery"],
              ["Human-in-the-loop", "Orders >₹50,000 pause for admin approval with AI rec"],
              ["Voice", "Groq Whisper STT + ElevenLabs TTS"],
            ].map(([title, desc]) => (
              <div key={title} className="flex items-start gap-3">
                <div className="w-1.5 h-1.5 rounded-full bg-indigo-500 mt-2 flex-shrink-0" />
                <div>
                  <p className="text-zinc-200 text-sm font-medium">{title}</p>
                  <p className="text-zinc-500 text-xs mt-0.5">{desc}</p>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="text-xs text-zinc-600">
          Admin dashboard →{" "}
          <a href="/admin-login" className="text-zinc-400 hover:text-zinc-300 transition-colors underline underline-offset-2">
            /admin-login
          </a>
          <span className="mx-2">·</span>
          Password: <code className="text-zinc-400">workpodd2026</code>
        </div>
      </div>

      {/* Right panel — profile selector */}
      <div className="flex-1 flex flex-col">
        <div className="flex items-center justify-between px-8 py-5 border-b border-zinc-800/60">
          <div className="lg:hidden flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-indigo-600 flex items-center justify-center text-white font-bold text-xs">W</div>
            <span className="font-semibold text-zinc-100">Workpodd</span>
          </div>
          <p className="text-zinc-400 text-sm">
            Select a test profile to begin
            <span className="text-zinc-600 ml-2">— all passwords: <code className="text-zinc-400">test123</code></span>
          </p>
          <a href="/admin-login" className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors">
            Admin →
          </a>
        </div>

        <div className="flex-1 overflow-y-auto p-8">
          <div className="max-w-3xl mx-auto">
            <div className="surface rounded-xl overflow-hidden">
              <div className="grid grid-cols-[1fr_auto_1fr_auto] gap-0 px-4 py-2.5 border-b border-zinc-800 text-xs text-zinc-500 font-medium uppercase tracking-wider">
                <span>Customer</span>
                <span className="px-8">Result</span>
                <span>Scenario</span>
                <span />
              </div>

              {PROFILES.map((p, i) => (
                <motion.div
                  key={p.id}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ delay: i * 0.025 }}
                  className="grid grid-cols-[1fr_auto_1fr_auto] gap-0 items-center px-4 py-3 border-b border-zinc-800/60 last:border-0 hover:bg-zinc-800/30 transition-colors group"
                >
                  <div className="flex items-center gap-2.5">
                    <div className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${p.dot}`} />
                    <div>
                      <p className="text-zinc-200 text-sm font-medium">{p.name}</p>
                      <p className="text-zinc-500 text-xs">{p.email}</p>
                    </div>
                  </div>

                  <div className="px-8">
                    <span className={TAG_STYLE[p.tag]}>{p.tag}</span>
                  </div>

                  <div>
                    <p className="text-zinc-300 text-sm">{p.scenario}</p>
                    <p className="text-zinc-500 text-xs mt-0.5">{p.desc}</p>
                  </div>

                  <button
                    onClick={() => handleLogin(p)}
                    disabled={loading !== null}
                    className="ml-4 flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:text-white bg-zinc-800/60 hover:bg-zinc-700/60 border border-zinc-700/60 hover:border-zinc-600 rounded-lg transition-all disabled:opacity-40 whitespace-nowrap"
                  >
                    {loading === p.id ? (
                      <span className="w-3 h-3 border border-zinc-400 border-t-transparent rounded-full animate-spin" />
                    ) : null}
                    Login
                  </button>
                </motion.div>
              ))}
            </div>

            <p className="text-center text-zinc-600 text-xs mt-6">
              15 edge-case profiles · 7-day return policy · LangGraph ReAct agent · Groq llama-3.3-70b-versatile
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
