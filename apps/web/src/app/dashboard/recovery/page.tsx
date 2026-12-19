"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";

type Purchase = {
  id: string; state: string; failureCode: string | null;
  resultDigest: string | null; createdAt: string;
};

export default function RecoveryPage() {
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [message, setMessage] = useState("Loading recovery purchases…");
  const [loading, setLoading] = useState(false);

  async function refresh() {
    setLoading(true);
    try {
      const data = await apiFetch<{ purchases: Purchase[] }>("/recovery", { cache: "no-store" });
      setPurchases(data.purchases);
      setMessage(data.purchases.length ? "" : "No recovery purchases yet.");
    } catch (error) {
      setPurchases([]);
      setMessage(error instanceof Error ? error.message : "Could not load recovery purchases.");
    } finally { setLoading(false); }
  }

  useEffect(() => { void refresh(); }, []);

  return (
    <main className="mx-auto max-w-5xl rounded-[1.5rem] border border-white/10 bg-[#0e0e10] p-6 md:p-10">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-[family-name:var(--font-space-grotesk)] text-3xl font-semibold text-white">Payment recovery</h1>
          <p className="mt-2 text-sm text-white/55">Track recoverable x402 purchases across your AI sessions.</p>
        </div>
        <button onClick={() => void refresh()} disabled={loading}
          className="rounded-lg border border-white/15 px-4 py-2 text-sm text-white disabled:opacity-50">Refresh</button>
      </div>
      {message && <p role="status" className="mt-8 rounded-xl border border-white/10 p-5 text-sm text-white/60">{message}</p>}
      <ul className="mt-6 divide-y divide-white/10">
        {purchases.map(p => (
          <li key={p.id} className="flex flex-wrap justify-between gap-3 py-4">
            <div className="min-w-0">
              <p className="break-all font-mono text-sm text-white/85">{p.id}</p>
              <p className="mt-1 text-xs text-white/45">{new Date(p.createdAt).toLocaleString()}</p>
              {p.failureCode && <p className="mt-1 text-xs text-amber-300">{p.failureCode.replaceAll("_", " ")}</p>}
              {p.resultDigest && <p className="mt-1 break-all font-mono text-xs text-white/40">Result digest {p.resultDigest}</p>}
            </div>
            <span className={`self-start rounded-full border px-3 py-1 text-xs ${p.state === "COMPLETE" ? "border-emerald-400/25 text-emerald-300" : "border-amber-400/25 text-amber-300"}`}>{p.state.replaceAll("_", " ")}</span>
          </li>
        ))}
      </ul>
      <p className="mt-6 text-xs text-white/45">Use the originating AI session to reconcile a purchase. Reconciliation never sends another payment.</p>
    </main>
  );
}
