"use client";

import { useEffect, useState } from "react";
import { pisteDepthText, pisteSlopesText, pisteSourceText, type PisteSnow } from "@/lib/piste-snow";

let cache: { at: number; reports: Record<string, PisteSnow> } | null = null;
let pending: Promise<Record<string, PisteSnow>> | null = null;

async function loadReports(): Promise<Record<string, PisteSnow>> {
  if (cache && Date.now() - cache.at < 10 * 60_000) return cache.reports;
  if (!pending) {
    pending = fetch("/api/piste-snow")
      .then(async (response) => {
        if (!response.ok) throw new Error("piste snow unavailable");
        return (await response.json()) as { reports: Record<string, PisteSnow> };
      })
      .then((data) => {
        cache = { at: Date.now(), reports: data.reports ?? {} };
        return cache.reports;
      })
      .finally(() => { pending = null; });
  }
  return pending;
}

export function usePisteSnow(resortId: string): { report: PisteSnow | null; loaded: boolean } {
  const [state, setState] = useState<{ report: PisteSnow | null; loaded: boolean }>({ report: null, loaded: false });
  useEffect(() => {
    let cancelled = false;
    setState({ report: null, loaded: false });
    loadReports()
      .then((reports) => { if (!cancelled) setState({ report: reports[resortId] ?? null, loaded: true }); })
      .catch(() => { if (!cancelled) setState({ report: null, loaded: true }); });
    return () => { cancelled = true; };
  }, [resortId]);
  return state;
}

/** Sneg na progah, kot ga sporoči smučišče. Brez svežega poročila: »ni podatka«. */
export function PisteSnowBlock({ resortId }: { resortId: string }) {
  const { report, loaded } = usePisteSnow(resortId);
  const depth = pisteDepthText(report);
  const slopes = pisteSlopesText(report);
  const source = pisteSourceText(report);
  return (
    <div className="piste-snow" aria-live="polite">
      <p className="piste-snow-main">
        <span className="piste-snow-label">Sneg na progah:</span>{" "}
        <strong>{loaded ? depth : "…"}</strong>
        {loaded && slopes ? <span className="piste-snow-slopes"> · {slopes}</span> : null}
      </p>
      {loaded && source ? <p className="piste-snow-source">{source}</p> : null}
    </div>
  );
}
