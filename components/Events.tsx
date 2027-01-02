import { useEffect, useId, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { resortById, resorts } from "@/lib/catalog";
import { normalizeSearch } from "@/lib/format";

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
type Place = { name: string; lat: number; lng: number; detail?: string };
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
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const titleId = useId();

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

  function locate() {
    if (!navigator.geolocation) { setGeoError("Ta brskalnik ne podpira lokacije. Izberite kraj s seznama."); return; }
    setLocating(true);
    setGeoError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => { setLocating(false); onChange({ ...prefs, place: { name: "Moja lokacija", lat: pos.coords.latitude, lng: pos.coords.longitude } }); onClose(); },
      () => { setLocating(false); setGeoError("Lokacije ni bilo mogoče pridobiti. Izberite kraj s seznama."); },
      { timeout: 10000 },
    );
  }

  const idx = Math.max(0, RADII.indexOf(prefs.radius));
  return createPortal(
    <div className="dg-sheet-layer" onClick={onClose}>
      <div className="dg-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(e) => e.stopPropagation()}>
        <div className="dg-sheet-grip" aria-hidden="true" />
        <div className="dg-sheet-head">
          <h2 id={titleId}>Dogodki v bližini</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Zapri">✕</button>
        </div>
        <button className="dg-locate" onClick={locate} disabled={locating}><IconLocate />{locating ? "Iščem lokacijo …" : "Uporabi mojo lokacijo"}</button>
        {geoError ? <p className="dg-note">{geoError}</p> : null}
        <label className="dg-search">
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Vpišite kraj, npr. Ljubljana" aria-label="Iskanje kraja" />
        </label>
        <ul className="dg-places">
          {list.map((p) => (
            <li key={p.name + p.lat}>
              <button className={prefs.place && prefs.place.name === p.name ? "on" : ""} onClick={() => { onChange({ ...prefs, place: p }); }}>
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
          {prefs.place ? <button className="dg-clear" onClick={() => { onChange({ place: null, radius: prefs.radius }); onClose(); }}>Počisti lokacijo</button> : null}
          <button className="dg-done" onClick={onClose}>Končano</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function DateBadge({ e, today }: { e: SkiEvent; today: string }) {
  const d = e.start > today ? e.start : today;
  const multi = e.start !== e.end;
  return (
    <div className={"dg-date dg-type-" + e.type} aria-hidden="true">
      <span className="dg-date-mon">{MONTHS_SHORT[monthIdx(d)]}</span>
      <strong>{dayNum(d)}</strong>
      <span className="dg-date-day">{multi ? "do " + dayNum(e.end) + "." : DAY_NAMES[weekday(d)].slice(0, 3)}</span>
    </div>
  );
}

export function EventCard({ e, today, onOpenResort, distance }: { e: SkiEvent; today: string; onOpenResort: (id: string) => void; distance?: number | null }) {
  const resort = resortById[e.resortId];
  return (
    <article className="dg-card">
      <DateBadge e={e} today={today} />
      <div className="dg-body">
        <div className="dg-tags">
          <span className={"dg-tag dg-type-" + e.type}><TypeIcon type={e.type} />{TYPE_ONE[e.type]}</span>
          {e.recurrence ? <span className="dg-tag dg-tag-soft">{e.recurrence}</span> : null}
          {e.start <= today && e.end > today ? <span className="dg-tag dg-tag-soft">poteka do {dayNum(e.end)}. {MONTHS_GEN[monthIdx(e.end)]}</span> : null}
        </div>
        <h3 className="dg-title">{e.title}</h3>
        <p className="dg-meta">
          <button className="dg-resort" onClick={() => onOpenResort(e.resortId)}><span aria-hidden="true">{flag(e.resortId)}</span> {resort?.name ?? e.resortId}</button>
          <span>· {dateRangeLabel(e)}</span>
          {distance !== null && distance !== undefined ? <span className="dg-distance">· {Math.round(distance)} km</span> : null}
        </p>
        {e.description ? <p className="dg-desc">{e.description}</p> : null}
        <a className="dg-link" href={e.url} target="_blank" rel="noopener noreferrer">Uradna stran <IconExternal /><span className="dg-source"> · vir: {e.source}</span></a>
      </div>
    </article>
  );
}

export function EventsPage({ onOpenResort }: { onOpenResort: (id: string) => void }) {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState(false);
  const [types, setTypes] = useState<EventType[]>([]);
  const [country, setCountry] = useState<string | null>(null);
  const [resort, setResort] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<Prefs>(() => readPrefs());
  const [sheet, setSheet] = useState(false);
  const [near, setNear] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadEvents().then((d) => { if (!cancelled) setData(d); }).catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, []);

  function updatePrefs(p: Prefs) {
    setPrefs(p);
    writePrefs(p);
    setNear(Boolean(p.place));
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
    return resorts.filter((r) => ids.has(r.id) && (!country || countryOf(r.id) === country)).sort((a, b) => a.name.localeCompare(b.name, "sl"));
  }, [data, country]);

  const groups = useMemo(() => {
    const out: { key: string; label: string; sub?: string; items: { e: SkiEvent; distance: number | null }[] }[] = [];
    const order: Group[] = ["danes", "vikend", "teden", "kasneje"];
    for (const g of order) {
      const items = filtered.filter(({ e }) => groupOf(e, today) === g);
      if (!items.length) continue;
      if (g === "kasneje") {
        // Kasneje razdelimo po dnevih začetka, da je seznam pregleden.
        const byDay = new Map<string, typeof items>();
        for (const it of items) {
          const arr = byDay.get(it.e.start) ?? [];
          arr.push(it);
          byDay.set(it.e.start, arr);
        }
        let first = true;
        for (const [day, arr] of [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
          out.push({ key: "kasneje-" + day, label: dayLabel(day, today), sub: first ? "Kasneje" : undefined, items: arr });
          first = false;
        }
      } else {
        out.push({ key: g, label: GROUP_LABELS[g], items });
      }
    }
    return out;
  }, [filtered, today]);

  const count30 = useMemo(() => {
    const limit = addDays(today, 30);
    return filtered.filter(({ e }) => e.start <= limit).length;
  }, [filtered, today]);

  function toggleType(t: EventType) {
    setTypes((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]));
  }

  return (
    <div className="dg">
      <div className="dg-filters">
        <div className="dg-chips" role="group" aria-label="Vrsta dogodka">
          <button className={"pill" + (types.length === 0 ? " active" : "")} aria-pressed={types.length === 0} onClick={() => setTypes([])}>Vse vrste</button>
          {TYPE_ORDER.map((t) => (
            <button key={t} className={"pill" + (types.includes(t) ? " active" : "")} aria-pressed={types.includes(t)} onClick={() => toggleType(t)}>{TYPE_LABELS[t]}</button>
          ))}
        </div>
        <div className="dg-chips" role="group" aria-label="Država">
          <button className={"pill" + (!country ? " active" : "")} aria-pressed={!country} onClick={() => { setCountry(null); setResort(null); }}>Vse države</button>
          {COUNTRIES.map((c) => (
            <button key={c.id} className={"pill" + (country === c.id ? " active" : "")} aria-pressed={country === c.id} onClick={() => { setCountry(c.id); setResort(null); }}>{c.label}</button>
          ))}
        </div>
        <div className="dg-row">
          <label className="dg-select">
            <span>Smučišče</span>
            <select value={resort ?? ""} onChange={(e) => setResort(e.target.value || null)}>
              <option value="">Vsa smučišča</option>
              {resortOptions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>
          <button className={"dg-near" + (near && prefs.place ? " on" : "")} aria-pressed={near && Boolean(prefs.place)}
            onClick={() => { if (!prefs.place) { setSheet(true); return; } setNear((v) => !v); }}>
            <IconPin />
            <span>{prefs.place ? "V bližini · " + prefs.place.name + (prefs.radius !== null ? " · " + prefs.radius + " km" : "") : "V bližini"}</span>
          </button>
          {prefs.place ? <button className="dg-near-edit" onClick={() => setSheet(true)}>Spremeni</button> : null}
        </div>
      </div>

      <div className="dg-meta">
        <span>{data ? filtered.length + (filtered.length === 1 ? " dogodek" : filtered.length === 2 ? " dogodka" : filtered.length < 5 ? " dogodki" : " dogodkov") + " · " + count30 + " v naslednjih 30 dneh" : error ? "" : "Nalagam dogodke …"}</span>
        {data ? <span>Osveženo {new Date(data.updatedAt).toLocaleString("sl-SI", { timeZone: "Europe/Ljubljana", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" })}</span> : null}
      </div>

      {error ? <div className="empty"><h2>Dogodkov trenutno ni mogoče naložiti</h2><p>Poskusite znova čez nekaj minut.</p></div> : null}
      {data && filtered.length === 0 ? <div className="empty"><h2>Ni dogodkov za izbrane filtre</h2><p>Poskusite drugo vrsto, državo ali večji radij.</p></div> : null}

      {groups.map((g) => (
        <section key={g.key} className="dg-group" aria-label={g.label}>
          <div className="dg-group-head">
            {g.sub ? <p className="section-kicker">{g.sub}</p> : null}
            <h2 className="dg-group-title">{g.label}</h2>
          </div>
          <div className="dg-list">
            {g.items.map(({ e, distance }) => <EventCard key={e.id} e={e} today={today} onOpenResort={onOpenResort} distance={near ? distance : null} />)}
          </div>
        </section>
      ))}

      <p className="dg-note dg-sources">Viri: koledar FIS, uradne strani smučišč in turističnih organizacij. Ure in izvedbo preverite na uradni strani dogodka.</p>

      {sheet ? <PlaceSheet prefs={prefs} onChange={updatePrefs} onClose={() => setSheet(false)} /> : null}
    </div>
  );
}

/** Prihajajoči dogodki na strani smučišča. */
export function ResortEvents({ resortId, onShowAll }: { resortId: string; onShowAll: () => void }) {
  const [data, setData] = useState<Payload | null>(null);
  useEffect(() => {
    let cancelled = false;
    loadEvents().then((d) => { if (!cancelled) setData(d); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  if (!data) return null;
  const today = data.today;
  const mine = data.events.filter((e) => e.resortId === resortId);
  // Ponavljajoče se dogodke (npr. nočna smuka vsak dan) pokažemo samo enkrat.
  const seen = new Set<string>();
  const list = mine.filter((e) => {
    const key = e.recurrence ? e.title : e.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 4);
  if (list.length === 0) return null;
  const name = resortById[resortId]?.name ?? "";
  return (
    <section className="resort-section dg-resort-section" aria-label={"Prihajajoči dogodki na smučišču " + name}>
      <div className="section-head">
        <div>
          <p className="section-kicker">Dogodki</p>
          <h2 className="section-title">Prihajajoči dogodki · {name}</h2>
        </div>
        <button className="dg-all" onClick={onShowAll}>Vsi dogodki ›</button>
      </div>
      <div className="dg-list">
        {list.map((e) => <EventCard key={e.id} e={e} today={today} onOpenResort={() => undefined} />)}
      </div>
    </section>
  );
}
