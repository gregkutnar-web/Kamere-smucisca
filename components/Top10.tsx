import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { resortById } from "@/lib/catalog";
import { TopFavoriteButton } from "./FavoriteButton";
import { resortUrl, weatherCodeSymbol } from "@/lib/resorts";
import { normalizeSearch } from "@/lib/format";
import { IconCloud, IconClose, IconSnowflake, IconSun, IconWind } from "./icons";
import { LocationInfo, locateHint } from "./LocationInfo";
import { rememberLocationChoice, useApproximateDefault, useGeolocation } from "@/lib/location";
import { pisteDepthText, pisteSlopesText, pisteSourceText, type PisteSnow } from "@/lib/piste-snow";

type DayData = {
  date: string;
  score: number;
  snowDepthCm: number | null;
  newSnowCm: number | null;
  temperature: number | null;
  windGustKmh: number | null;
  windKmh: number | null;
  weatherCode: number | null;
  weather: string | null;
  sunShare: number | null;
};
type ResortData = { id: string; elevation: number | null; thumb: { cameraId: string; url: string } | null; days: (DayData | null)[]; piste?: PisteSnow | null };
type Payload = { updatedAt: string; dates: string[]; resorts: ResortData[] };
type Place = { name: string; lat: number; lng: number; detail?: string; source: "geo" | "place" | "approx"; estimated?: boolean };
type Prefs = { place: Place | null; radius: number | null };

const PREFS_KEY = "smucisca:top10";
const RADII: (number | null)[] = [50, 100, 150, 200, 300, 500, null];
const DAY_LABELS = ["Danes", "Jutri", "Pojutrišnjem"];

const TOWNS: Place[] = [
  ["Ljubljana", 46.0569, 14.5058], ["Maribor", 46.5547, 15.6459], ["Celje", 46.2311, 15.2683], ["Kranj", 46.2389, 14.3556],
  ["Koper", 45.5481, 13.7302], ["Velenje", 46.3592, 15.1103], ["Novo mesto", 45.8011, 15.1710], ["Ptuj", 46.4200, 15.8700],
  ["Nova Gorica", 45.9560, 13.6484], ["Murska Sobota", 46.6625, 16.1664], ["Jesenice", 46.4306, 14.0669], ["Domžale", 46.1378, 14.5937],
  ["Škofja Loka", 46.1655, 14.3064], ["Postojna", 45.7749, 14.2136], ["Slovenj Gradec", 46.5103, 15.0806], ["Trbovlje", 46.1550, 15.0533],
  ["Kamnik", 46.2257, 14.6120], ["Kočevje", 45.6430, 14.8633], ["Krško", 45.9590, 15.4917], ["Izola", 45.5369, 13.6619],
  ["Bled", 46.3683, 14.1146], ["Tolmin", 46.1830, 13.7332], ["Celovec", 46.6247, 14.3053], ["Beljak", 46.6111, 13.8558],
  ["Gradec", 47.0707, 15.4395], ["Salzburg", 47.8095, 13.0550], ["Trst", 45.6495, 13.7768], ["Videm", 46.0711, 13.2346],
  ["Zagreb", 45.8150, 15.9819],
].map(([name, lat, lng]) => ({ name: name as string, lat: lat as number, lng: lng as number, source: "place" as const }));

function readPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Prefs;
      const radius = p.radius === null || RADII.includes(p.radius) ? p.radius : 150;
      const place = p.place && typeof p.place.lat === "number" && typeof p.place.lng === "number" && typeof p.place.name === "string" ? p.place : null;
      return { place, radius };
    }
  } catch {
    // Shramba ni na voljo.
  }
  return { place: null, radius: 150 };
}

function writePrefs(p: Prefs) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* ni shrambe */ }
}

/** Zračna razdalja med dvema točkama v kilometrih. */
export function haversineKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad;
  const dLng = (bLng - aLng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

const dec = (n: number, digits = 0) => n.toFixed(digits).replace(".", ",").replace("-", "−");
const radiusLabel = (r: number | null) => (r === null ? "Brez omejitve" : r + " km");

function flag(country?: string) {
  return country === "AT" ? "🇦🇹" : country === "IT" ? "🇮🇹" : "🇸🇮";
}
function countryName(country?: string) {
  return country === "AT" ? "Avstrija" : country === "IT" ? "Italija" : "Slovenija";
}

function WeatherIcon({ code }: { code: number | null }) {
  const s = code === null ? "cloud" : weatherCodeSymbol(code);
  if (s === "sun") return <IconSun />;
  if (s === "snow") return <IconSnowflake />;
  return <IconCloud />;
}

const IconPin = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" /><circle cx="12" cy="10" r="2.4" /></svg>
);
const IconLocate = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2" /><circle cx="12" cy="12" r="7.5" /><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22" /></svg>
);
const IconTrophy = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 4h10v5a5 5 0 0 1-10 0V4Z" /><path d="M7 6H4.5a2.5 2.5 0 0 0 2.5 4M17 6h2.5a2.5 2.5 0 0 1-2.5 4" /><path d="M12 14v3M8.5 20h7M10 17h4v3h-4z" /></svg>
);
const IconSearchSmall = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" /></svg>
);

function scoreTone(score: number) {
  return score >= 70 ? "great" : score >= 50 ? "good" : score >= 30 ? "fair" : "poor";
}
function scoreWord(score: number) {
  return score >= 70 ? "odlično" : score >= 50 ? "dobro" : score >= 30 ? "povprečno" : "slabše";
}

function Thumb({ thumb, name }: { thumb: ResortData["thumb"]; name: string }) {
  const [failed, setFailed] = useState(false);
  if (!thumb || failed) return <div className="t10-thumb t10-thumb-empty" aria-hidden="true"><IconSnowflake /></div>;
  return <img className="t10-thumb" src={thumb.url} alt={"Kamera: " + name} loading="lazy" decoding="async" onError={() => setFailed(true)} />;
}

function PlaceSheet({ prefs, onChange, onClose }: { prefs: Prefs; onChange: (p: Prefs) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [remote, setRemote] = useState<Place[]>([]);
  const [searching, setSearching] = useState(false);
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
    if (q.length < 2) { setRemote([]); setSearching(false); return; }
    let cancelled = false;
    setSearching(true);
    const t = window.setTimeout(() => {
      fetch("/api/places?q=" + encodeURIComponent(q), { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : { places: [] }))
        .then((d: { places?: { name: string; lat: number; lng: number; detail?: string }[] }) => {
          if (!cancelled) setRemote((d.places ?? []).map((p) => ({ ...p, source: "place" as const })));
        })
        .catch(() => { if (!cancelled) setRemote([]); })
        .finally(() => { if (!cancelled) setSearching(false); });
    }, 300);
    return () => { cancelled = true; window.clearTimeout(t); };
  }, [query]);

  const local = useMemo(() => {
    const n = normalizeSearch(query.trim());
    return n ? TOWNS.filter((t) => normalizeSearch(t.name).includes(n)) : TOWNS;
  }, [query]);
  const extra = remote.filter((r) => !local.some((l) => normalizeSearch(l.name) === normalizeSearch(r.name)));
  const results = [...local, ...extra];

  const idx = Math.max(0, RADII.indexOf(prefs.radius));

  return createPortal(
    <div className="t10-sheet-layer" role="presentation" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="t10-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <span className="al-dd-grab" aria-hidden="true" />
        <div className="t10-sheet-top">
          <h2 id={titleId}>Lokacija in oddaljenost</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Zapri"><IconClose /></button>
        </div>

        <button type="button" className="t10-locate" onClick={locate} disabled={locating}>
          <span className="t10-locate-icon"><IconLocate /></span>
          <span><strong>{locating ? "Določam lokacijo …" : "Uporabi mojo lokacijo"}</strong><small>{locateHint(geo)}</small></span>
        </button>
        <LocationInfo geo={geo} place={prefs.place}
          onUseApprox={(p) => { rememberLocationChoice("approx"); onChange({ ...prefs, place: { name: p.name, lat: p.lat, lng: p.lng, source: "approx", estimated: p.estimated } }); }}
          onChangePlace={() => { searchRef.current?.scrollIntoView({ block: "center", behavior: "smooth" }); searchRef.current?.focus({ preventScroll: true }); }} />

        <label className="t10-search">
          <IconSearchSmall />
          <input ref={searchRef} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Poišči kraj, npr. Kranj" aria-label="Poišči kraj" autoComplete="off" />
        </label>
        <div className="t10-places" role="listbox" aria-label="Kraji">
          {results.map((p) => {
            const on = Boolean(prefs.place && prefs.place.source !== "geo" && prefs.place.name === p.name);
            return (
              <button key={p.name + p.lat} type="button" role="option" aria-selected={on} className={"t10-place" + (on ? " on" : "")} onClick={() => { rememberLocationChoice("place"); geo.clear(); onChange({ ...prefs, place: { ...p, source: "place" } }); }}>
                <IconPin /><span className="t10-place-name">{p.name}</span>{p.detail ? <span className="t10-place-detail">{p.detail}</span> : null}
                {on ? <span className="t10-place-check" aria-hidden="true">✓</span> : null}
              </button>
            );
          })}
          {results.length === 0 ? <p className="al-dd-empty">{searching ? "Iščem …" : "Kraja nismo našli."}</p> : null}
        </div>

        <div className="t10-radius">
          <div className="t10-radius-head"><span>Oddaljenost od izbrane točke</span><strong>{radiusLabel(prefs.radius)}</strong></div>
          <input
            type="range" min={0} max={RADII.length - 1} step={1} value={idx}
            aria-label="Radij oddaljenosti" aria-valuetext={radiusLabel(prefs.radius)}
            style={{ ["--p" as string]: (idx / (RADII.length - 1)) * 100 + "%" }}
            onChange={(e) => onChange({ ...prefs, radius: RADII[Number(e.target.value)] ?? null })}
          />
          <div className="t10-radius-steps">
            {RADII.map((r) => (
              <button key={String(r)} type="button" className={prefs.radius === r ? "on" : ""} aria-pressed={prefs.radius === r} onClick={() => onChange({ ...prefs, radius: r })}>{r === null ? "∞" : r}</button>
            ))}
          </div>
          <p className="t10-note">Razdalja je zračna razdalja (v ravni črti), ne dolžina poti.</p>
        </div>
        {prefs.place ? <button type="button" className="loc-link" onClick={() => { rememberLocationChoice("none"); onChange({ ...prefs, place: null }); onClose(); }}>Počisti lokacijo in prikaži vsa smučišča</button> : null}
        <button type="button" className="primary-btn t10-done" onClick={onClose}>Prikaži Top 10</button>
      </div>
    </div>,
    document.body,
  );
}

export function Top10Page({ onOpenResort, favorites, onToggleFavorite }: { onOpenResort: (id: string) => void; favorites: string[]; onToggleFavorite: (id: string) => void }) {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [day, setDay] = useState(0);
  const [prefs, setPrefsState] = useState<Prefs>(readPrefs);
  const [sheet, setSheet] = useState(false);
  const [how, setHow] = useState(false);
  const dayRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const setPrefs = (p: Prefs) => { setPrefsState(p); writePrefs(p); };
  useApproximateDefault((p) => {
    const current = readPrefs();
    const next: Prefs = { ...current, place: { name: p.name, lat: p.lat, lng: p.lng, source: "approx", estimated: p.estimated } };
    setPrefsState(next);
    writePrefs(next);
  });

  useEffect(() => {
    let cancelled = false;
    fetch("/api/top10", { cache: "no-store" })
      .then(async (r) => { if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Napaka"); return r.json() as Promise<Payload>; })
      .then((d) => { if (!cancelled) setData(d); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : "Napaka"); });
    return () => { cancelled = true; };
  }, []);

  const ranked = useMemo(() => {
    if (!data) return [];
    const rows = data.resorts.flatMap((r) => {
      const resort = resortById[r.id];
      const d = r.days[day];
      if (!resort || !d || resort.rankable === false) return [];
      const distance = prefs.place ? haversineKm(prefs.place.lat, prefs.place.lng, resort.lat, resort.lng) : null;
      if (prefs.place && prefs.radius !== null && distance !== null && distance > prefs.radius) return [];
      return [{ r, resort, d, distance }];
    });
    // Smučišča z dnevnimi sunki nad 70 km/h gredo na konec, ker se žičnice verjetno ustavijo.
    const stormy = (x: { d: DayData }) => Number((x.d.windGustKmh ?? 0) > 70);
    rows.sort((a, b) => stormy(a) - stormy(b) || b.d.score - a.d.score || (a.distance ?? 0) - (b.distance ?? 0) || a.resort.name.localeCompare(b.resort.name, "sl"));
    return rows;
  }, [data, day, prefs]);

  const top = ranked.slice(0, 10);
  const placeName = prefs.place ? prefs.place.name : null;
  const updated = data ? new Intl.DateTimeFormat("sl-SI", { timeZone: "Europe/Ljubljana", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(data.updatedAt)) : null;

  return (
    <div className="t10">
      <section className="t10-controls" aria-label="Nastavitve lestvice">
        <button type="button" className="t10-where" onClick={() => setSheet(true)} aria-haspopup="dialog">
          <span className="t10-where-icon">{prefs.place?.source === "geo" ? <IconLocate /> : <IconPin />}</span>
          <span className="t10-where-text">
            <small>Od kod in kako daleč{prefs.place?.source === "approx" ? " · " + radiusLabel(prefs.radius) : ""}</small>
            <strong>{placeName ? (prefs.place?.source === "approx" ? "Približno: " + placeName + " · spremeni" : placeName + " · " + radiusLabel(prefs.radius)) : "Vsa smučišča · izberi lokacijo"}</strong>
          </span>
          {prefs.place?.source === "approx" ? null : <span className="t10-where-edit">Spremeni</span>}
        </button>
        <div className="t10-days" role="tablist" aria-label="Dan">
          {DAY_LABELS.map((label, i) => (
            <button key={label} ref={(el) => { dayRefs.current[i] = el; }} type="button" role="tab" aria-selected={day === i} className={"t10-day" + (day === i ? " on" : "")}
              onClick={() => setDay(i)}
              onKeyDown={(e) => { if (e.key === "ArrowRight" || e.key === "ArrowLeft") { const n = (day + (e.key === "ArrowRight" ? 1 : 2)) % 3; setDay(n); dayRefs.current[n]?.focus(); } }}>
              <span>{label}</span>
              {data?.dates[i] ? <small>{data.dates[i]!.slice(8, 10) + ". " + Number(data.dates[i]!.slice(5, 7)) + "."}</small> : null}
            </button>
          ))}
        </div>
      </section>

      <div className="t10-meta">
        <span>{data ? (ranked.length === 0 ? "Ni smučišč v izbranem radiju" : ranked.length + (ranked.length === 1 ? " smučišče" : ranked.length === 2 ? " smučišči" : ranked.length < 5 ? " smučišča" : " smučišč") + (prefs.place && prefs.radius !== null ? " v radiju" : "") + " · prikazanih " + top.length) : "Nalagam …"}</span>
        {updated ? <span>Posodobljeno ob {updated}</span> : null}
      </div>

      {error ? <div className="empty"><h2>Lestvice trenutno ni mogoče naložiti</h2><p>{error}</p></div> : null}
      {!data && !error ? <div className="t10-list" aria-hidden="true">{[0, 1, 2, 3].map((i) => <div key={i} className="t10-card t10-skeleton" />)}</div> : null}

      {data && ranked.length === 0 ? (
        <div className="empty"><h2>V tem radiju ni smučišč</h2><p>Povečajte oddaljenost ali izberite drug kraj.</p><button type="button" className="primary-btn" onClick={() => setSheet(true)}>Spremeni radij</button></div>
      ) : null}

      <ol className="t10-list">
        {top.map(({ r, resort, d, distance }, i) => (
          <li key={resort.id} className="t10-favorite-row">
            <a className={"t10-card" + (i < 3 ? " t10-podium t10-p" + (i + 1) : "")} href={resortUrl(resort.id)} onClick={(e) => { e.preventDefault(); onOpenResort(resort.id); }} aria-label={i + 1 + ". " + resort.name + ", ocena " + d.score + " od 100"}>
              <span className="t10-rank">{i + 1}</span>
              <Thumb thumb={r.thumb} name={resort.name} />
              <span className="t10-body">
                <span className="t10-name">{resort.name}</span>
                <span className="t10-sub"><span aria-label={countryName(resort.country)}>{flag(resort.country)}</span> {resort.regionLabel}{distance !== null ? <>{" "}<span className="t10-distance">{Math.round(distance)} km</span></> : null}</span>
                <span className="t10-stats">
                  <span title="Sneg na progah"><IconSnowflake />{pisteDepthText(r.piste)}</span>
                  {pisteSlopesText(r.piste) ? <span title="Odprte proge">{pisteSlopesText(r.piste)}</span> : null}
                  <span title="Nov sneg" className={d.newSnowCm ? "fresh" : ""}>+{d.newSnowCm === null ? "–" : dec(d.newSnowCm) + " cm"}</span>
                  <span title="Temperatura">{d.temperature === null ? "–" : dec(d.temperature) + " °C"}</span>
                  <span title="Sunki vetra čez dan"><IconWind />{d.windGustKmh === null ? "–" : d.windGustKmh + " km/h"}</span>
                  <span title={d.weather ?? "Vreme"}><WeatherIcon code={d.weatherCode} /></span>
                </span>
                {pisteSourceText(r.piste) ? <span className="t10-piste-source">{pisteSourceText(r.piste)}</span> : null}
              </span>
              <span className={"t10-score " + scoreTone(d.score)}>
                <strong>{d.score}</strong>
                <small>{scoreWord(d.score)}</small>
                <span className="t10-bar" aria-hidden="true"><span style={{ width: d.score + "%" }} /></span>
              </span>
            </a>
            <TopFavoriteButton favorite={favorites.includes(resort.id)} name={resort.name} onToggle={() => onToggleFavorite(resort.id)} />
          </li>
        ))}
      </ol>

      {data ? (
        <section className="t10-how">
          <button type="button" className="t10-how-toggle" aria-expanded={how} onClick={() => setHow((v) => !v)}>
            <span>Kako računamo</span><span className={"al-dd-chev" + (how ? " up" : "")} aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg></span>
          </button>
          {how ? (
            <div className="t10-how-body">
              <p>Vsako smučišče dobi za izbrani dan oceno od 0 do 100 glede na sneg na progah, ki ga sporočajo smučišča, in vremenski model Open-Meteo na nadmorski višini smučišča:</p>
              <ul>
                <li><strong>Sneg na progah</strong> – do 30 točk (60 cm ali več = vse točke). Upoštevamo višino snega, ki jo sporoči smučišče (naravni in umetni sneg, povprečje vznožja in vrha). Če smučišče nima svežega poročila (starejšega od 4 dni ne upoštevamo), dobi nevtralnih 15 točk.</li>
                <li><strong>Odprte proge</strong> – dodatek do 5 točk glede na delež odprtih prog, če ga smučišče sporoča.</li>
                <li><strong>Nov sneg</strong> – do 25 točk (20 cm ali več = vse točke). Danes štejemo zadnjih 24 ur, za jutri in pojutrišnjem napoved sneženja čez noč.</li>
                <li><strong>Sonce</strong> – do 15 točk glede na delež sončnih ur v dnevu.</li>
                <li><strong>Temperatura</strong> – do 15 točk; najbolje med −12 in −2 °C, ko je sneg suh.</li>
                <li><strong>Veter</strong> – upoštevamo najmočnejše sunke čez dan (8.00–17.00). Do 30 km/h ne odštejemo nič, do 50 km/h največ 10 točk. Nad 50 km/h odštejemo od 25 do 45 točk. Nad 70 km/h se žičnice verjetno ustavijo: odštejemo 60 točk, ocena je največ 15 in smučišče gre za vsa druga.</li>
                <li><strong>Padavine čez dan</strong> – dež odšteje do 10 točk, sneženje čez dan do 4 točke zaradi slabše vidljivosti.</li>
              </ul>
              <p>Na lestvici so samo delujoča smučišča z žičnicami. Vremenske postaje, planinske koče in Nordijski center Planica niso uvrščeni, njihove kamere pa so še vedno na strani.</p>
              <p>Razdalja je zračna razdalja od izbrane točke. Sneg na progah povzemamo po poročilih smučišč (Skiresort.com, za slovenska smučišča tudi Snežni telefon). Obratovanja žičnic ne upoštevamo, zato pred odhodom preverite kamere in spletno stran smučišča.</p>
            </div>
          ) : null}
        </section>
      ) : null}

      {sheet ? <PlaceSheet prefs={prefs} onChange={setPrefs} onClose={() => setSheet(false)} /> : null}
    </div>
  );
}

export function Top10Promo({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" className="t10-promo" onClick={onOpen}>
      <span className="t10-promo-icon"><IconTrophy /></span>
      <span className="t10-promo-text"><strong>Top 10 smučišč</strong><small>Kje so danes, jutri in pojutrišnjem najboljše snežne razmere v vaši bližini</small></span>
      <span className="t10-promo-arrow" aria-hidden="true">›</span>
    </button>
  );
}

export const IconTrophyNav = IconTrophy;
