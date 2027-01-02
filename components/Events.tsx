import { track } from "@/lib/track";
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { resortById, resorts } from "@/lib/catalog";
import { normalizeSearch } from "@/lib/format";
import { LocationInfo, locateHint } from "./LocationInfo";
import { rememberLocationChoice, useApproximateDefault, useGeolocation } from "@/lib/location";

export type EventType = "tekma" | "nocna" | "zabava" | "druzinski" | "drugo";
export type SkiEvent = {
  id: string;
  title: string;
  resortId: string;
  start: string;
  end: string;
  time?: string;
  type: EventType;
  description: string;
  url: string;
  image?: string;
  source: string;
  recurrence?: string;
};
type Payload = { updatedAt: string; today: string; events: SkiEvent[]; sources: { id: string; name: string; ok: boolean }[] };

export const TYPE_LABELS: Record<EventType, string> = {
  tekma: "Tekme",
  nocna: "Nočna smuka",
  zabava: "Koncerti in zabava",
  druzinski: "Družinski",
  drugo: "Drugo",
};
const TYPE_ONE: Record<EventType, string> = {
  tekma: "Tekma",
  nocna: "Nočna smuka",
  zabava: "Koncert / zabava",
  druzinski: "Družinski",
  drugo: "Drugo",
};
const TYPE_ORDER: EventType[] = ["tekma", "nocna", "zabava", "druzinski", "drugo"];

const COUNTRIES: { id: "SI" | "AT" | "IT-noDO" | "DO"; label: string }[] = [
  { id: "SI", label: "Slovenija" },
  { id: "AT", label: "Avstrija" },
  { id: "IT-noDO", label: "Italija" },
  { id: "DO", label: "Dolomiti" },
];

function countryOf(resortId: string): string {
  const r = resortById[resortId];
  if (!r) return "";
  if (r.region === "dolomiti") return "DO";
  return r.country ?? "SI";
}
function flag(resortId: string) {
  const c = resortById[resortId]?.country ?? "SI";
  return c === "AT" ? "🇦🇹" : c === "IT" ? "🇮🇹" : "🇸🇮";
}

/* ── skupni podatki (en prenos za stran Dogodki in strani smučišč) ── */
let cached: Promise<Payload> | null = null;
export function loadEvents(): Promise<Payload> {
  if (!cached) {
    cached = fetch("/api/dogodki", { cache: "no-store" }).then(async (r) => {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return (await r.json()) as Payload;
    }).catch((e) => { cached = null; throw e; });
  }
  return cached;
}

/* ── datumi ── */
const DAY_NAMES = ["nedelja", "ponedeljek", "torek", "sreda", "četrtek", "petek", "sobota"];
const MONTHS_GEN = ["januarja", "februarja", "marca", "aprila", "maja", "junija", "julija", "avgusta", "septembra", "oktobra", "novembra", "decembra"];
const MONTHS_SHORT = ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "avg", "sep", "okt", "nov", "dec"];

function addDays(date: string, n: number): string {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function weekday(date: string): number {
  return new Date(date + "T12:00:00Z").getUTCDay();
}
function dayNum(date: string) { return Number(date.slice(8, 10)); }
function monthIdx(date: string) { return Number(date.slice(5, 7)) - 1; }

function dayLabel(date: string, today: string): string {
  if (date === today) return "Danes";
  if (date === addDays(today, 1)) return "Jutri";
  return DAY_NAMES[weekday(date)].charAt(0).toUpperCase() + DAY_NAMES[weekday(date)].slice(1) + ", " + dayNum(date) + ". " + MONTHS_GEN[monthIdx(date)];
}

export function dateRangeLabel(e: SkiEvent): string {
  if (e.start === e.end) return dayNum(e.start) + ". " + MONTHS_GEN[monthIdx(e.start)] + (e.time ? " ob " + e.time.replace(":", ".") : "");
  const sameMonth = e.start.slice(0, 7) === e.end.slice(0, 7);
  return (sameMonth ? dayNum(e.start) + "." : dayNum(e.start) + ". " + MONTHS_GEN[monthIdx(e.start)]) + " – " + dayNum(e.end) + ". " + MONTHS_GEN[monthIdx(e.end)];
}

type Group = "danes" | "vikend" | "teden" | "kasneje";
const GROUP_LABELS: Record<Group, string> = { danes: "Danes", vikend: "Ta vikend", teden: "Ta teden", kasneje: "Kasneje" };

function groupOf(e: SkiEvent, today: string): Group {
  if (e.start <= today) return "danes";
  const wd = weekday(today);
  // Konec tedna: nedelja tekočega tedna; med vikendom je vikend kar danes/jutri.
  const sunday = addDays(today, wd === 0 ? 0 : 7 - wd);
  const saturday = addDays(sunday, -1);
  if (e.start <= sunday && e.end >= saturday && wd !== 0) return "vikend";
  if (e.start <= sunday) return "teden";
  return "kasneje";
}

/* ── lokacija in radij (skupna nastavitev s Top 10) ── */
type Place = { name: string; lat: number; lng: number; detail?: string; source?: "geo" | "place" | "approx"; estimated?: boolean };
type Prefs = { place: Place | null; radius: number | null };
const PREFS_KEY = "smucisca:top10";
const RADII: (number | null)[] = [50, 100, 150, 200, 300, 500, null];
const TOWNS: Place[] = [
  ["Ljubljana", 46.0569, 14.5058], ["Maribor", 46.5547, 15.6459], ["Celje", 46.2311, 15.2683], ["Kranj", 46.2389, 14.3556],
  ["Koper", 45.5481, 13.7302], ["Novo mesto", 45.8011, 15.1710], ["Nova Gorica", 45.956, 13.6484], ["Murska Sobota", 46.6625, 16.1664],
  ["Jesenice", 46.4306, 14.0669], ["Bled", 46.3683, 14.1146], ["Celovec", 46.6247, 14.3053], ["Beljak", 46.6111, 13.8558],
  ["Gradec", 47.0707, 15.4395], ["Salzburg", 47.8095, 13.055], ["Trst", 45.6495, 13.7768], ["Videm", 46.0711, 13.2346], ["Zagreb", 45.815, 15.9819],
].map(([name, lat, lng]) => ({ name: name as string, lat: lat as number, lng: lng as number }));

function readPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Prefs;
      const radius = p.radius === null || RADII.includes(p.radius) ? p.radius : 150;
      const place = p.place && typeof p.place.lat === "number" && typeof p.place.lng === "number" && typeof p.place.name === "string" ? p.place : null;
      return { place, radius };
    }
  } catch { /* ni shrambe */ }
  return { place: null, radius: 150 };
}
function writePrefs(p: Prefs) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* ni shrambe */ }
}
function haversineKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad;
  const dLng = (bLng - aLng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}
const radiusLabel = (r: number | null) => (r === null ? "brez omejitve" : r + " km");

const IconPin = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" /><circle cx="12" cy="10" r="2.4" /></svg>
);
const IconLocate = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2" /><circle cx="12" cy="12" r="7.5" /><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22" /></svg>
);
const IconExternal = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 4h6v6" /><path d="M20 4 10 14" /><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" /></svg>
);

function TypeIcon({ type }: { type: EventType }) {
  const common = { width: 22, height: 22, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  if (type === "tekma") return <svg {...common}><path d="M7 4h10v5a5 5 0 0 1-10 0V4Z" /><path d="M7 6H4.5a2.5 2.5 0 0 0 2.5 4M17 6h2.5a2.5 2.5 0 0 1-2.5 4" /><path d="M12 14v3M8.5 20h7M10 17h4v3h-4z" /></svg>;
  if (type === "nocna") return <svg {...common}><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" /><path d="M17 3v3M15.5 4.5h3" /></svg>;
  if (type === "zabava") return <svg {...common}><path d="M9 18V6l10-2v12" /><circle cx="6.5" cy="18" r="2.5" /><circle cx="16.5" cy="16" r="2.5" /></svg>;
  if (type === "druzinski") return <svg {...common}><circle cx="9" cy="8" r="3" /><circle cx="17" cy="10" r="2.2" /><path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5" /><path d="M15 14.5c2.3 0 4.2 1.4 4.7 4" /></svg>;
  return <svg {...common}><rect x="3.5" y="5" width="17" height="15" rx="3" /><path d="M3.5 10h17M8 3v4M16 3v4" /></svg>;
}

function PlaceSheet({ prefs, onChange, onClose }: { prefs: Prefs; onChange: (p: Prefs) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [remote, setRemote] = useState<Place[]>([]);
  const titleId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const latest = useRef({ prefs, onChange, onClose });
  latest.current = { prefs, onChange, onClose };
  const geo = useGeolocation((c) => {
    const l = latest.current;
    l.onChange({ ...l.prefs, place: { name: "Moja lokacija", lat: c.lat, lng: c.lng, source: "geo" } });
    rememberLocationChoice("geo");
    l.onClose();
  });
  const { locate, locating } = geo;

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", k); document.body.style.overflow = prev; };
  }, [onClose]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setRemote([]); return; }
    let cancelled = false;
    const t = window.setTimeout(() => {
      fetch("/api/places?q=" + encodeURIComponent(q), { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : { places: [] }))
        .then((d: { places?: Place[] }) => { if (!cancelled) setRemote(d.places ?? []); })
        .catch(() => { if (!cancelled) setRemote([]); });
    }, 300);
    return () => { cancelled = true; window.clearTimeout(t); };
  }, [query]);

  const list = useMemo(() => {
    const n = normalizeSearch(query.trim());
    const local = n ? TOWNS.filter((t) => normalizeSearch(t.name).includes(n)) : TOWNS;
    const names = new Set(local.map((t) => normalizeSearch(t.name)));
    return [...local, ...remote.filter((r) => !names.has(normalizeSearch(r.name)))].slice(0, 20);
  }, [query, remote]);

  const idx = Math.max(0, RADII.indexOf(prefs.radius));
  return createPortal(
    <div className="dg-sheet-layer" onClick={onClose}>
      <div className="dg-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(e) => e.stopPropagation()}>
        <div className="dg-sheet-grip" aria-hidden="true" />
        <div className="dg-sheet-head">
          <h2 id={titleId}>Dogodki v bližini</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Zapri">✕</button>
        </div>
        <button className="dg-locate" onClick={locate} disabled={locating} title={locateHint(geo)}><IconLocate />{locating ? "Iščem lokacijo …" : "Uporabi mojo lokacijo"}</button>
        <LocationInfo geo={geo} place={prefs.place}
          onUseApprox={(p) => { rememberLocationChoice("approx"); onChange({ ...prefs, place: { name: p.name, lat: p.lat, lng: p.lng, source: "approx", estimated: p.estimated } }); }}
          onChangePlace={() => { searchRef.current?.scrollIntoView({ block: "center", behavior: "smooth" }); searchRef.current?.focus({ preventScroll: true }); }} />
        <label className="dg-search">
          <input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Vpišite kraj, npr. Ljubljana" aria-label="Iskanje kraja" />
        </label>
        <ul className="dg-places">
          {(!query.trim() && prefs.place?.source === "approx" && !list.some((p) => p.name === prefs.place!.name) ? [prefs.place, ...list] : list).map((p) => (
            <li key={p.name + p.lat}>
              <button className={prefs.place && prefs.place.name === p.name ? "on" : ""} onClick={() => { rememberLocationChoice("place"); geo.clear(); onChange({ ...prefs, place: { ...p, source: "place", estimated: undefined } }); }}>
                <IconPin /><span>{p.name}</span>{p.detail ? <small>{p.detail}</small> : null}
              </button>
            </li>
          ))}
        </ul>
        <div className="dg-radius">
          <div className="dg-radius-head"><span>Oddaljenost od izbrane točke</span><strong>{radiusLabel(prefs.radius)}</strong></div>
          <input type="range" min={0} max={RADII.length - 1} step={1} value={idx} aria-label="Radij oddaljenosti" aria-valuetext={radiusLabel(prefs.radius)}
            style={{ ["--p" as string]: (idx / (RADII.length - 1)) * 100 + "%" }}
            onChange={(e) => onChange({ ...prefs, radius: RADII[Number(e.target.value)] ?? null })} />
          <div className="dg-radius-steps">
            {RADII.map((r) => <button key={String(r)} type="button" className={prefs.radius === r ? "on" : ""} aria-pressed={prefs.radius === r} onClick={() => onChange({ ...prefs, radius: r })}>{r === null ? "∞" : r}</button>)}
          </div>
        </div>
        <div className="dg-sheet-foot">
          {prefs.place ? <button className="dg-clear" onClick={() => { rememberLocationChoice("none"); onChange({ place: null, radius: prefs.radius }); onClose(); }}>Počisti lokacijo</button> : null}
          <button className="dg-done" onClick={onClose}>Končano</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* ── filtri, shranjeni v brskalniku ── */
const FILTERS_KEY = "smucisca:dogodki:filtri";
type Filters = { types: EventType[]; country: string | null; resort: string | null; near: boolean };
const EMPTY_FILTERS: Filters = { types: [], country: null, resort: null, near: false };

function readFilters(): Filters {
  try {
    const raw = localStorage.getItem(FILTERS_KEY);
    if (!raw) return EMPTY_FILTERS;
    const f = JSON.parse(raw) as Partial<Filters>;
    return {
      types: Array.isArray(f.types) ? f.types.filter((t) => TYPE_ORDER.includes(t)) : [],
      country: typeof f.country === "string" && COUNTRIES.some((c) => c.id === f.country) ? f.country : null,
      resort: typeof f.resort === "string" && resortById[f.resort] ? f.resort : null,
      near: f.near === true,
    };
  } catch {
    return EMPTY_FILTERS;
  }
}
function saveFilters(f: Filters) {
  try { localStorage.setItem(FILTERS_KEY, JSON.stringify(f)); } catch { /* ni shrambe */ }
}

function eventCount(n: number): string {
  const m = n % 100;
  return n + (m === 1 ? " dogodek" : m === 2 ? " dogodka" : m === 3 || m === 4 ? " dogodki" : " dogodkov");
}

/* ── berljivi podatki ── */
const LOCATIVE: Record<string, string> = {
  "paralelni veleslalom": "paralelnem veleslalomu",
  "paralelni slalom": "paralelnem slalomu",
  superveleslalom: "superveleslalomu",
  veleslalom: "veleslalomu",
  slalom: "slalomu",
  smuk: "smuku",
  kombinacija: "kombinaciji",
  "big air": "big airu",
  slopestyle: "slopestyleu",
  halfpipe: "halfpipeu",
};

function eventTitle(e: SkiEvent): string {
  if (e.source !== "FIS") return e.title;
  const [main, ...rest] = e.title.split(" – ");
  const i = main.indexOf(" v ");
  let fixed = main;
  if (i >= 0) {
    fixed = main.slice(0, i + 3) + main.slice(i + 3).split(/(, | in )/).map((p) => LOCATIVE[p] ?? p).join("");
  }
  return [fixed, ...rest].join(" – ");
}

const FIS_SPORTS: Record<string, string> = {
  AL: "alpsko smučanje", JP: "smučarski skoki", SB: "deskanje na snegu",
  FS: "freestyle smučanje", CC: "smučarski tek", NK: "nordijska kombinacija",
};
const FIS_DISCS: Record<string, string> = {
  DH: "smuk", SG: "superveleslalom", GS: "veleslalom", SL: "slalom", AC: "kombinacija",
  PGS: "paralelni veleslalom", PSL: "paralelni slalom", PRT: "ekipna tekma", BA: "big air",
  SS: "slopestyle", HP: "halfpipe", SX: "smučarski kros", SBX: "deskarski kros",
  IND: "posamična tekma", MO: "grbine", DM: "paralelne grbine", AE: "akrobatski skoki",
};

function eventDescription(e: SkiEvent): string {
  if (e.source !== "FIS" || !e.description.startsWith("Uradni koledar FIS:")) return e.description;
  const parts = e.description.slice("Uradni koledar FIS:".length).trim().split(" · ");
  const place = parts[0] || resortById[e.resortId]?.name || "";
  const sector = e.id.split("-")[1] ?? "";
  const discs = new Set<string>();
  for (const p of parts.slice(1)) {
    for (const token of p.split(/\s+/)) {
      const code = token.replace(/^\d+x/, "");
      if (FIS_DISCS[code] && (/^\d+x/.test(token))) discs.add(FIS_DISCS[code]);
    }
  }
  const sport = FIS_SPORTS[sector];
  const text = [sport, discs.size ? [...discs].join(", ") : ""].filter(Boolean).join(" · ");
  const s = "Kraj: " + place + (text ? " · " + text : "");
  return s;
}

function fullDate(date: string): string {
  return DAY_NAMES[weekday(date)].charAt(0).toUpperCase() + DAY_NAMES[weekday(date)].slice(1) + ", " + dayNum(date) + ". " + MONTHS_GEN[monthIdx(date)] + " " + date.slice(0, 4);
}
function timeLabel(t: string) { return t.replace(":", "."); }
function daysBetween(a: string, b: string) {
  return Math.round((new Date(b + "T12:00:00Z").getTime() - new Date(a + "T12:00:00Z").getTime()) / 86400000);
}
function cardTime(e: SkiEvent, today: string): string {
  const items: string[] = [];
  if (e.start <= today && e.end > today) items.push("poteka do " + dayNum(e.end) + ". " + MONTHS_GEN[monthIdx(e.end)]);
  else if (e.start !== e.end) items.push("do " + dayNum(e.end) + ". " + MONTHS_GEN[monthIdx(e.end)]);
  if (e.time) items.push(timeLabel(e.time));
  if (e.recurrence) items.push(e.recurrence);
  return items.join(" · ");
}

/* ── koledar in deljenje ── */
function icsEscape(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}
function foldIcs(line: string): string {
  const enc = new TextEncoder();
  let out = "";
  let cur = "";
  let size = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (size + n > 74) { out += cur + "\r\n "; cur = ""; size = 1; }
    cur += ch;
    size += n;
  }
  return out + cur;
}
function eventLink(e: SkiEvent): string {
  return window.location.origin + "/?tab=dogodki&dogodek=" + encodeURIComponent(e.id);
}
function ljubljanaUtc(date: string, time: string): string {
  const guess = new Date(date + "T" + time + ":00Z");
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Ljubljana", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(guess);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  const shown = new Date(get("year") + "-" + get("month") + "-" + get("day") + "T" + get("hour") + ":" + get("minute") + ":00Z");
  return new Date(guess.getTime() - (shown.getTime() - guess.getTime())).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function downloadCalendar(e: SkiEvent) {
  const compact = (d: string) => d.replace(/-/g, "");
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const resort = resortById[e.resortId];
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//skikamera.si//Dogodki//SL", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    "UID:" + e.id.replace(/[^a-zA-Z0-9_.-]/g, "-") + "@skikamera.si",
    "DTSTAMP:" + stamp,
  ];
  if (e.time) {
    // Lokalni čas v srednjeevropskem času; trajanje ni navedeno v viru.
    lines.push("DTSTART:" + ljubljanaUtc(e.start, e.time));
  } else {
    lines.push("DTSTART;VALUE=DATE:" + compact(e.start));
    lines.push("DTEND;VALUE=DATE:" + compact(addDays(e.end, 1)));
  }
  if (e.time && e.end !== e.start) {
    // Večdnevni dogodek z uro zapišemo kot celodnevnega, da zajame vse dni.
    lines.pop();
    lines.push("DTSTART;VALUE=DATE:" + compact(e.start));
    lines.push("DTEND;VALUE=DATE:" + compact(addDays(e.end, 1)));
  }
  lines.push(
    "SUMMARY:" + icsEscape(eventTitle(e)),
    "DESCRIPTION:" + icsEscape([eventDescription(e), e.time ? "Začetek ob " + timeLabel(e.time) : "", e.url].filter(Boolean).join("\n")),
    "LOCATION:" + icsEscape(resort?.name ?? e.resortId),
    "URL:" + e.url,
    "END:VEVENT", "END:VCALENDAR",
  );
  const blob = new Blob([lines.map(foldIcs).join("\r\n") + "\r\n"], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "dogodek-" + e.resortId + "-" + e.start + ".ics";
  track("event_ics", { id: e.id, label: eventTitle(e) });
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ── spodnje okno / pojavno okno ── */
export function Sheet({ onClose, title, children, footer, popoverAt, branded, className }: {
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  popoverAt?: DOMRect | null;
  branded?: boolean;
  className?: string;
}) {
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [desktop, setDesktop] = useState(() => window.matchMedia("(min-width: 860px)").matches);
  const [drag, setDrag] = useState(0);
  const startY = useRef<number | null>(null);
  const [anchor, setAnchor] = useState(popoverAt ?? null);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 860px)");
    const change = () => setDesktop(mq.matches);
    mq.addEventListener("change", change);
    return () => mq.removeEventListener("change", change);
  }, []);
  useEffect(() => setAnchor(popoverAt ?? null), [popoverAt]);
  const hasFooter = Boolean(footer);
  const [viewport, setViewport] = useState<{ top: number; height: number } | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!hasFooter || !vv || desktop) { setViewport(null); return; }
    const update = () => {
      // iOS prekriva del strani s tipkovnico, ne da bi vedno zmanjšal celotno okno.
      if (vv.scale <= 1.05 && window.innerHeight - vv.height > 100) {
        setViewport({ top: vv.offsetTop, height: vv.height });
      } else {
        setViewport(null);
      }
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      setViewport(null);
    };
  }, [hasFooter, desktop]);

  useEffect(() => {
    if (!viewport) return;
    const active = document.activeElement as HTMLElement | null;
    const content = ref.current?.querySelector<HTMLElement>(".dg-sheet-content");
    if (!active || !content || !content.contains(active)) return;
    const a = active.getBoundingClientRect();
    const c = content.getBoundingClientRect();
    if (a.bottom > c.bottom - 8) content.scrollTop += a.bottom - c.bottom + 8;
    else if (a.top < c.top + 8) content.scrollTop -= c.top - a.top + 8;
  }, [viewport]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    ref.current?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); closeRef.current(); return; }
      if (e.key !== "Tab" || !ref.current) return;
      const nodes = [...ref.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')]
        .filter((n) => n.getClientRects().length > 0);
      if (!nodes.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      document.body.style.overflow = prevOverflow;
      if (previous && document.contains(previous)) previous.focus({ preventScroll: true });
    };
  }, []);

  const isPopover = desktop && popoverAt !== undefined && popoverAt !== null;
  const style: CSSProperties = {};
  if (isPopover && anchor) {
    const top = Math.max(12, Math.min(anchor.bottom + 8, window.innerHeight - 240));
    style.top = top;
    style.right = Math.max(12, window.innerWidth - anchor.right);
    if (className?.includes("hf-sheet")) {
      const desired = Math.min(720, window.innerHeight - 28);
      style.top = Math.max(12, Math.min(anchor.bottom + 8, window.innerHeight - desired - 16));
    }
    style.maxHeight = Math.max(220, window.innerHeight - Number(style.top) - 16);
  }
  if (drag > 0) style.transform = "translateY(" + drag + "px)";

  return createPortal(
    <div className={"dg-sheet-layer" + (isPopover ? " dg-popover-layer" : "") + (viewport ? " dg-keyboard-open" : "")}
      style={viewport ? { top: viewport.top, bottom: "auto", height: viewport.height } : undefined} onClick={(ev) => { if (ev.target === ev.currentTarget) onClose(); }}>
      <div ref={ref} tabIndex={-1} className={"dg-sheet" + (hasFooter ? " dg-sheet-pinned" : "") + (isPopover ? " dg-popover" : "") + (className ? " " + className : "")} style={style}
        role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="dg-sheet-top"
          onTouchStart={(ev) => { if (!desktop) startY.current = ev.touches[0].clientY; }}
          onTouchMove={(ev) => { if (startY.current !== null) setDrag(Math.max(0, ev.touches[0].clientY - startY.current)); }}
          onTouchEnd={() => { if (drag > 90) onClose(); startY.current = null; setDrag(0); }}>
          <div className="dg-sheet-grip" aria-hidden="true" />
          <div className="dg-sheet-head">
            <h2 id={titleId} className={branded ? "dg-detail-title" : ""}>{title}</h2>
            <button type="button" className="dg-close" onClick={onClose} aria-label="Zapri">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
            </button>
          </div>
        </div>
        <div className="dg-sheet-content">{children}</div>
        {footer ? <div className="dg-sheet-footer">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

function DateBadge({ e, today }: { e: SkiEvent; today: string }) {
  const d = e.start > today ? e.start : today;
  return (
    <div className={"dg-date dg-type-" + e.type} aria-hidden="true">
      <span className="dg-date-mon">{MONTHS_SHORT[monthIdx(d)]}</span>
      <strong>{dayNum(d)}</strong>
      <span className="dg-date-day">{DAY_NAMES[weekday(d)].slice(0, 3)}</span>
    </div>
  );
}

export function EventCard({ e, today, onOpen, onOpenResort, distance }: {
  e: SkiEvent;
  today: string;
  onOpen?: (e: SkiEvent) => void;
  onOpenResort?: (id: string) => void;
  distance?: number | null;
}) {
  const resort = resortById[e.resortId];
  const time = cardTime(e, today);
  const desc = eventDescription(e);
  const content = (
    <>
      <DateBadge e={e} today={today} />
      <span className="dg-body">
        <span className="dg-card-top">
          <span className={"dg-tag dg-type-" + e.type}><TypeIcon type={e.type} />{TYPE_ONE[e.type]}</span>
          {time ? <span className="dg-time">{time}</span> : null}
        </span>
        <span className="dg-title">{eventTitle(e)}</span>
        <span className="dg-meta">
          <span aria-hidden="true">{flag(e.resortId)}</span>
          <span className="dg-resort">{resort?.name ?? e.resortId}</span>
          {distance !== null && distance !== undefined ? <span className="dg-distance">{Math.round(distance)} km</span> : null}
        </span>
        {desc ? <span className="dg-desc">{desc}</span> : null}
      </span>
      <svg className="dg-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
    </>
  );
  return (
    <article className="dg-card">
      <button type="button" className="dg-card-button" aria-haspopup="dialog"
        aria-label={eventTitle(e) + ", " + (resort?.name ?? e.resortId) + ", " + dateRangeLabel(e)}
        onClick={() => (onOpen ? onOpen(e) : onOpenResort?.(e.resortId))}>
        {content}
      </button>
    </article>
  );
}

function EventDetail({ e, onClose, onOpenResort, distance, onResortPage }: {
  e: SkiEvent; onClose: () => void; onOpenResort: (id: string) => void; distance?: number | null; onResortPage?: boolean;
}) {
  const [message, setMessage] = useState("");
  const resort = resortById[e.resortId];
  const desc = eventDescription(e);

  async function share() {
    track("event_share", { id: e.id, label: eventTitle(e) });
    const url = eventLink(e);
    try {
      if (navigator.share) {
        await navigator.share({ title: eventTitle(e), text: eventTitle(e) + " · " + (resort?.name ?? "") + " · " + dateRangeLabel(e), url });
        return;
      }
      await navigator.clipboard.writeText(url);
      setMessage("Povezava je kopirana.");
    } catch (err) {
      if ((err as Error)?.name === "AbortError") return;
      try {
        await navigator.clipboard.writeText(url);
        setMessage("Povezava je kopirana.");
      } catch {
        setMessage("Povezavo lahko kopirate: " + url);
      }
    }
  }

  const duration = daysBetween(e.start, e.end) + 1;
  return (
    <Sheet onClose={onClose} title={eventTitle(e)} branded>
      <div className="dg-tags">
        <span className={"dg-tag dg-type-" + e.type}><TypeIcon type={e.type} />{TYPE_ONE[e.type]}</span>
        {e.recurrence ? <span className="dg-tag dg-tag-soft">{e.recurrence}</span> : null}
      </div>
      {e.image ? <img className="dg-detail-image" src={e.image} alt="" loading="lazy" onError={(ev) => { ev.currentTarget.style.display = "none"; }} /> : null}
      <dl className="dg-facts">
        <div>
          <dt>Datum</dt>
          <dd>
            {fullDate(e.start)}
            {e.end !== e.start ? <><br /><span className="dg-fact-sub">do {dayNum(e.end)}. {MONTHS_GEN[monthIdx(e.end)]} {e.end.slice(0, 4)} · {duration} dni</span></> : null}
          </dd>
        </div>
        <div>
          <dt>Ura</dt>
          <dd>{e.time ? "Začetek ob " + timeLabel(e.time) : "Točna ura je objavljena na uradni strani."}</dd>
        </div>
        <div>
          <dt>Smučišče</dt>
          <dd>
            {onResortPage ? (
              <span><span aria-hidden="true">{flag(e.resortId)}</span> {resort?.name ?? e.resortId}</span>
            ) : (
              <a className="dg-resort-link" href={"/smucisce/" + e.resortId} onClick={(ev) => {
                if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0) return;
                ev.preventDefault();
                onClose();
                onOpenResort(e.resortId);
              }}>
                <span><span aria-hidden="true">{flag(e.resortId)}</span> {resort?.name ?? e.resortId}</span>
                <span className="dg-resort-link-sub">{distance !== null && distance !== undefined ? Math.round(distance) + " km" : ""} <span aria-hidden="true">›</span></span>
              </a>
            )}
          </dd>
        </div>
      </dl>
      {desc ? <p className="dg-detail-desc">{desc}{e.source === "FIS" ? <>. Podrobnosti in morebitne spremembe so v uradnem koledarju Mednarodne smučarske zveze (FIS).</> : null}</p> : null}
      <a className="dg-done dg-official" href={e.url} target="_blank" rel="noopener noreferrer">Odpri uradno stran <IconExternal /></a>
      <div className="dg-detail-actions">
        <button type="button" className="dg-secondary" onClick={() => downloadCalendar(e)}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="3" /><path d="M3.5 10h17M8 3v4M16 3v4M12 13v5M9.5 15.5h5" /></svg>
          Dodaj v koledar
        </button>
        <button type="button" className="dg-secondary" onClick={() => void share()}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 15V3M8 7l4-4 4 4" /><path d="M6 11H5v10h14V11h-1" /></svg>
          Deli
        </button>
      </div>
      {message ? <p className="dg-note dg-share-message" role="status">{message}</p> : null}
      <p className="dg-note dg-detail-source">Vir: {e.source}. Pred obiskom preverite morebitne spremembe na uradni strani.</p>
    </Sheet>
  );
}

export function EventsPage({ onOpenResort }: { onOpenResort: (id: string) => void }) {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [filters, setFilters] = useState<Filters>(() => readFilters());
  const [prefs, setPrefs] = useState<Prefs>(() => readPrefs());
  useApproximateDefault((p) => {
    const next: Prefs = { ...readPrefs(), place: { name: p.name, lat: p.lat, lng: p.lng, source: "approx", estimated: p.estimated } };
    setPrefs(next);
    writePrefs(next);
  });
  const [sheet, setSheet] = useState<"filters" | "place" | null>(null);
  const [selected, setSelected] = useState<SkiEvent | null>(null);
  useEffect(() => {
    if (selected) track("event_open", { id: selected.id, label: selected.title });
  }, [selected]);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  const { types, country, resort, near } = filters;

  useEffect(() => {
    let cancelled = false;
    setError(false);
    loadEvents().then((d) => {
      if (cancelled) return;
      setData(d);
      const wanted = new URLSearchParams(window.location.search).get("dogodek");
      if (wanted) {
        const found = d.events.find((e) => e.id === wanted);
        if (found) setSelected(found);
        const u = new URL(window.location.href);
        u.searchParams.delete("dogodek");
        window.history.replaceState(window.history.state, "", u.pathname + u.search + u.hash);
      }
    }).catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [attempt]);

  useEffect(() => { saveFilters(filters); }, [filters]);

  useEffect(() => {
    if (sheet !== "filters") return;
    const update = () => { if (filterButton.current) setAnchor(filterButton.current.getBoundingClientRect()); };
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [sheet]);

  const change = (p: Partial<Filters>) => setFilters((f) => ({ ...f, ...p }));
  const clearAll = () => setFilters(EMPTY_FILTERS);

  function updatePrefs(p: Prefs) {
    setPrefs(p);
    writePrefs(p);
    change({ near: Boolean(p.place) });
  }

  const today = data?.today ?? new Date().toISOString().slice(0, 10);

  const withDistance = useMemo(() => {
    if (!data) return [];
    return data.events.map((e) => {
      const r = resortById[e.resortId];
      const distance = prefs.place && r ? haversineKm(prefs.place.lat, prefs.place.lng, r.lat, r.lng) : null;
      return { e, distance };
    });
  }, [data, prefs.place]);

  const filtered = useMemo(() => {
    return withDistance.filter(({ e, distance }) => {
      if (types.length && !types.includes(e.type)) return false;
      if (country && countryOf(e.resortId) !== country) return false;
      if (resort && e.resortId !== resort) return false;
      if (near && prefs.place && prefs.radius !== null && distance !== null && distance > prefs.radius) return false;
      return true;
    });
  }, [withDistance, types, country, resort, near, prefs]);

  const resortOptions = useMemo(() => {
    const ids = new Set((data?.events ?? []).map((e) => e.resortId));
    if (resort) ids.add(resort);
    return resorts.filter((r) => ids.has(r.id) && (!country || countryOf(r.id) === country)).sort((a, b) => a.name.localeCompare(b.name, "sl"));
  }, [data, country, resort]);

  const groups = useMemo(() => {
    // Kronološko: med tednom so najprej delavniki, nato konec tedna.
    const order: Group[] = ["danes", "teden", "vikend", "kasneje"];
    return order.map((g) => ({
      key: g,
      label: GROUP_LABELS[g],
      items: filtered.filter(({ e }) => groupOf(e, today) === g),
    })).filter((g) => g.items.length > 0);
  }, [filtered, today]);

  const secondaryCount = (country ? 1 : 0) + (resort ? 1 : 0) + (near && prefs.place ? 1 : 0);
  const activeCount = secondaryCount + types.length;

  function toggleType(t: EventType) {
    setFilters((f) => ({ ...f, types: f.types.includes(t) ? f.types.filter((x) => x !== t) : [...f.types, t] }));
  }

  const summary = [
    country ? COUNTRIES.find((c) => c.id === country)?.label : "",
    resort ? resortById[resort]?.name : "",
    near && prefs.place ? (prefs.place.source === "approx" ? "Približno: " : "") + prefs.place.name + (prefs.radius !== null ? " · " + prefs.radius + " km" : "") : "",
  ].filter(Boolean).join(" · ");

  const detailsDistance = selected && prefs.place && resortById[selected.resortId]
    ? haversineKm(prefs.place.lat, prefs.place.lng, resortById[selected.resortId].lat, resortById[selected.resortId].lng)
    : null;

  return (
    <div className="dg">
      <div className="dg-filters">
        <div className="dg-chips" role="group" aria-label="Vrsta dogodka">
          <button type="button" className={"dg-chip" + (types.length === 0 ? " active" : "")} aria-pressed={types.length === 0} onClick={() => change({ types: [] })}><span>Vse</span></button>
          {TYPE_ORDER.map((t) => (
            <button key={t} type="button" className={"dg-chip" + (types.includes(t) ? " active" : "")} aria-pressed={types.includes(t)} onClick={() => toggleType(t)}><span>{TYPE_LABELS[t]}</span></button>
          ))}
        </div>
        <button ref={filterButton} type="button" className={"dg-filter-button" + (secondaryCount ? " on" : "")}
          aria-haspopup="dialog" aria-expanded={sheet === "filters"}
          aria-label={secondaryCount ? "Filtri, aktivni: " + secondaryCount : "Filtri po državi, smučišču in oddaljenosti"}
          onClick={() => {
            if (filterButton.current) setAnchor(filterButton.current.getBoundingClientRect());
            setSheet("filters");
          }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></svg>
          <span>Filtri</span>
          {secondaryCount ? <span className="dg-filter-count">{secondaryCount}</span> : null}
        </button>
      </div>

      <div className="dg-summary">
        <span>{data ? eventCount(filtered.length) + " · osveženo " + new Date(data.updatedAt).toLocaleString("sl-SI", { timeZone: "Europe/Ljubljana", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" }) : error ? "" : "Nalagam dogodke …"}</span>
        {activeCount ? <button type="button" className="dg-summary-clear" onClick={clearAll}>Počisti filtre</button> : null}
      </div>
      {summary ? (
        <button type="button" className="dg-active-summary" onClick={() => {
          if (filterButton.current) setAnchor(filterButton.current.getBoundingClientRect());
          setSheet("filters");
        }}><IconPin /><span>{summary}</span></button>
      ) : null}

      {error ? <div className="empty dg-empty"><h2>Dogodkov trenutno ni mogoče naložiti</h2><p>Preverite povezavo in poskusite znova.</p><button type="button" className="dg-done" onClick={() => setAttempt((a) => a + 1)}>Poskusi znova</button></div> : null}
      {!data && !error ? <div className="dg-list" aria-hidden="true">{[0, 1, 2, 3].map((i) => <div key={i} className="dg-skeleton" />)}</div> : null}
      {data && filtered.length === 0 ? (
        <div className="empty dg-empty">
          <TypeIcon type="drugo" />
          <h2>{activeCount ? "Ni dogodkov za izbrane filtre" : "Trenutno ni prihajajočih dogodkov"}</h2>
          <p>{activeCount ? "Izberite drugo vrsto dogodka, drugo smučišče ali večjo oddaljenost." : "Seznam se samodejno osveži večkrat na dan."}</p>
          {activeCount ? <button type="button" className="dg-done" onClick={clearAll}>Počisti filtre</button> : null}
        </div>
      ) : null}

      {groups.length ? (
        <div className="dg-groups">
          {groups.map((g) => (
            <section key={g.key} className="dg-group" aria-label={g.label}>
              <div className="dg-group-head">
                <h2 className="dg-group-title">{g.label}</h2>
                <span className="dg-group-count">{g.items.length}</span>
                <span className="dg-group-rule" aria-hidden="true" />
              </div>
              <div className="dg-list">
                {g.items.map(({ e, distance }) => <EventCard key={e.id} e={e} today={today} onOpen={setSelected} distance={distance} />)}
              </div>
            </section>
          ))}
        </div>
      ) : null}

      <p className="dg-note dg-sources">Viri: koledar FIS, uradne strani smučišč in turističnih organizacij. Ure in izvedbo preverite na uradni strani dogodka.</p>

      {sheet === "filters" ? (
        <Sheet onClose={() => setSheet(null)} title="Filtri" popoverAt={anchor ?? filterButton.current?.getBoundingClientRect() ?? null}
          footer={<>
            <button type="button" className="dg-clear" onClick={clearAll} disabled={!activeCount}>Počisti filtre</button>
            <button type="button" className="dg-done" onClick={() => setSheet(null)}>Prikaži {data ? eventCount(filtered.length) : "dogodke"}</button>
          </>}>
          <fieldset className="dg-fieldset">
            <legend>Država</legend>
            <div className="dg-country-options">
              <button type="button" className={"dg-option" + (!country ? " on" : "")} aria-pressed={!country} onClick={() => change({ country: null })}>Vse države</button>
              {COUNTRIES.map((c) => (
                <button key={c.id} type="button" className={"dg-option" + (country === c.id ? " on" : "")} aria-pressed={country === c.id}
                  onClick={() => change({ country: c.id, resort: resort && countryOf(resort) !== c.id ? null : resort })}>{c.label}</button>
              ))}
            </div>
          </fieldset>
          <label className="dg-select">
            <span>Smučišče</span>
            <select value={resort ?? ""} onChange={(e) => change({ resort: e.target.value || null })}>
              <option value="">Vsa smučišča</option>
              {resortOptions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>
          <fieldset className="dg-fieldset">
            <legend>V bližini</legend>
            <div className="dg-near-toggle">
              <div>
                <strong>{prefs.place ? (prefs.place.source === "approx" ? "Približno: " + prefs.place.name : prefs.place.name) : "Ni izbrane lokacije"}</strong>
                <p className="dg-note">{prefs.place ? "Lokacija je skupna z lestvico Top 10." : "Izberite kraj ali uporabite svojo lokacijo."}</p>
              </div>
              <button type="button" role="switch" aria-checked={near && Boolean(prefs.place)} aria-label="Prikaži samo dogodke v bližini"
                className={"dg-switch" + (near && prefs.place ? " on" : "")}
                onClick={() => { if (!prefs.place) { setSheet("place"); return; } change({ near: !near }); }}>
                <span />
              </button>
            </div>
            <button type="button" className="dg-near" onClick={() => setSheet("place")}>
              <IconPin /><span>{prefs.place ? (prefs.place.source === "approx" ? "Približno: " + prefs.place.name + " · spremeni" : "Spremeni lokacijo in oddaljenost") : "Izberi lokacijo"}</span>
              {prefs.place ? <strong className="dg-near-radius">{radiusLabel(prefs.radius)}</strong> : null}
            </button>
            {prefs.place ? (
              <div className="dg-radius-steps" role="group" aria-label="Oddaljenost">
                {RADII.map((r) => (
                  <button key={String(r)} type="button" className={prefs.radius === r ? "on" : ""} aria-pressed={prefs.radius === r}
                    aria-label={radiusLabel(r)} onClick={() => updatePrefs({ ...prefs, radius: r })}>{r === null ? "∞" : r}</button>
                ))}
              </div>
            ) : null}
          </fieldset>
        </Sheet>
      ) : null}

      {sheet === "place" ? <PlaceSheet prefs={prefs} onChange={updatePrefs} onClose={() => setSheet("filters")} /> : null}
      {selected ? <EventDetail e={selected} onClose={() => setSelected(null)} onOpenResort={onOpenResort} distance={detailsDistance} /> : null}
    </div>
  );
}

/** Prihajajoči dogodki na strani smučišča. */
export function ResortEvents({ resortId, onShowAll }: { resortId: string; onShowAll: () => void }) {
  const [data, setData] = useState<Payload | null>(null);
  const [selected, setSelected] = useState<SkiEvent | null>(null);
  const [prefs] = useState<Prefs>(() => readPrefs());
  useEffect(() => {
    let cancelled = false;
    loadEvents().then((d) => { if (!cancelled) setData(d); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  if (!data) return null;
  const today = data.today;
  const mine = data.events.filter((e) => e.resortId === resortId);
  const seen = new Set<string>();
  const list = mine.filter((e) => {
    const key = e.recurrence ? e.title : e.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 3);
  if (list.length === 0) return null;
  const resort = resortById[resortId];
  const name = resort?.name ?? "";
  const distance = prefs.place && resort ? haversineKm(prefs.place.lat, prefs.place.lng, resort.lat, resort.lng) : null;
  return (
    <section className="resort-section dg-resort-section" aria-label={"Prihajajoči dogodki na smučišču " + name}>
      <div className="section-head dg-resort-head">
        <div>
          <h2 className="section-title">Prihajajoči dogodki</h2>
        </div>
        <button type="button" className="dg-all" onClick={() => {
          saveFilters({ ...EMPTY_FILTERS, resort: resortId });
          onShowAll();
        }}>Vsi dogodki ›</button>
      </div>
      <div className="dg-list">
        {list.map((e) => <EventCard key={e.id} e={e} today={today} onOpen={setSelected} distance={distance} />)}
      </div>
      {selected ? <EventDetail e={selected} onClose={() => setSelected(null)} onOpenResort={() => undefined} distance={distance} onResortPage /> : null}
    </section>
  );
}
