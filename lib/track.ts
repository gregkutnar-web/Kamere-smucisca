/** Pošlje dogodek lastni statistiki. Brez piškotkov za statistiko; napake tiho prezremo. */
export type TrackType = "page" | "tab" | "resort" | "camera" | "search" | "event_open" | "event_ics" | "event_share" | "favorite";

export function track(type: TrackType, data: { id?: string; label?: string; q?: string; closed?: boolean; ref?: string } = {}): void {
  if (typeof window === "undefined") return;
  if (window.location.pathname.startsWith("/statistika")) return;
  try {
    const body = JSON.stringify({ type, ...data });
    if (navigator.sendBeacon) {
      const blob = new Blob([body], { type: "application/json" });
      if (navigator.sendBeacon("/api/stats/event", blob)) return;
    }
    void fetch("/api/stats/event", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true, credentials: "same-origin" }).catch(() => undefined);
  } catch {
    // statistika ne sme motiti strani
  }
}
