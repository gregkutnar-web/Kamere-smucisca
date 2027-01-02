/** Sneg na progah, kot ga sporočajo smučišča. Skupni tipi in besedila za strežnik in stran. */

export type PisteSnow = {
  resortId: string;
  baseCm: number | null;
  topCm: number | null;
  slopesOpenKm: number | null;
  slopesTotalKm: number | null;
  slopesOpenPct: number | null;
  liftsOpen: number | null;
  liftsTotal: number | null;
  updated: string | null;
  source: string;
  sourceUrl: string;
  fresh: boolean;
};

export function hasPisteDepth(r: PisteSnow | null | undefined): boolean {
  return Boolean(r && r.fresh && (r.baseCm !== null || r.topCm !== null));
}

/** "30–35 cm" (vznožje–vrh), "35 cm" ali "ni podatka". */
export function pisteDepthText(r: PisteSnow | null | undefined): string {
  if (!hasPisteDepth(r) || !r) return "ni podatka";
  const a = r.baseCm;
  const b = r.topCm;
  if (a !== null && b !== null && a !== b) return Math.min(a, b) + "–" + Math.max(a, b) + " cm";
  return (a ?? b) + " cm";
}

export function pisteDateText(updated: string | null | undefined): string {
  if (!updated) return "";
  const [, m, d] = updated.split("-");
  return Number(d) + ". " + Number(m) + ".";
}

function km(v: number): string {
  return (Math.round(v * 10) / 10).toString().replace(".", ",");
}

/** "15/20 km odprto" ali "". */
function recent(updated: string | null): boolean {
  if (!updated) return false;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Ljubljana", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const age = Math.round((Date.parse(today + "T00:00:00Z") - Date.parse(updated + "T00:00:00Z")) / 86_400_000);
  return age >= -1 && age <= 4;
}

export function pisteSlopesText(r: PisteSnow | null | undefined): string {
  if (!r || r.slopesOpenKm === null || r.slopesTotalKm === null || !recent(r.updated)) return "";
  return km(r.slopesOpenKm) + "/" + km(r.slopesTotalKm) + " km odprto";
}

/** "vir: Skiresort.com · posodobljeno 1. 1." */
export function pisteSourceText(r: PisteSnow | null | undefined): string {
  if (!hasPisteDepth(r) || !r) return "";
  const date = pisteDateText(r.updated);
  return "vir: " + r.source + (date ? " · posodobljeno " + date : "");
}
