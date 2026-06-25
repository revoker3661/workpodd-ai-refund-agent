"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { ShieldCheck } from "lucide-react";
import api from "@/lib/api";

export default function AdminLoginPage() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      await api.post("/api/auth/admin", { password });
      sessionStorage.setItem("admin_authed", "true");
      router.push("/admin");
    } catch {
      setError("Invalid password.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#09090b] flex items-center justify-center p-6">
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-[380px]"
      >
        <div className="text-center mb-8">
          <div className="inline-flex w-12 h-12 rounded-2xl bg-zinc-800 border border-zinc-700 items-center justify-center mb-4">
            <ShieldCheck size={20} className="text-zinc-300" />
          </div>
          <h1 className="text-xl font-semibold text-zinc-100">Admin access</h1>
          <p className="text-zinc-500 text-sm mt-1">Workpodd observability dashboard</p>
        </div>

        <form onSubmit={handleLogin} className="surface rounded-2xl p-6 space-y-4">
          <div>
            <label className="block text-xs font-medium text-zinc-400 mb-1.5">Password</label>
            <input
              type="password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder="Enter admin password"
              autoFocus
              className="w-full bg-zinc-900 border border-zinc-700 rounded-xl px-3.5 py-2.5 text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-zinc-500 transition-colors"
            />
          </div>

          {error && <p className="text-red-400 text-xs">{error}</p>}

          <button
            type="submit"
            disabled={loading || !password}
            className="w-full bg-zinc-100 hover:bg-white disabled:opacity-40 text-zinc-900 font-medium py-2.5 rounded-xl transition-colors text-sm"
          >
            {loading ? "Verifying…" : "Enter dashboard"}
          </button>
        </form>

        <div className="mt-4 text-center space-y-2">
          <p className="text-zinc-600 text-xs">
            Hint: <code className="text-zinc-400">workpodd2026</code>
          </p>
          <a href="/login" className="block text-zinc-600 hover:text-zinc-400 text-xs transition-colors">
            ← Customer login
          </a>
        </div>

        <div className="mt-8 surface rounded-xl p-4">
          <p className="text-xs font-medium text-zinc-400 mb-2">Tip: Use both simultaneously</p>
          <p className="text-zinc-600 text-xs leading-relaxed">
            Open the{" "}
            <a href="/login" target="_blank" className="text-zinc-400 underline underline-offset-2">customer chat</a>
            {" "}in a separate tab (or incognito window). Login as a customer there, then watch this admin dashboard for live reasoning logs.
          </p>
        </div>
      </motion.div>
    </div>
  );
}
