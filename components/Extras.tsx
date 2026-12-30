import { createContext, useContext, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { REGION_FILTERS, resortById, resorts } from "@/lib/catalog";
import { resortUrl } from "@/lib/resorts";
import { normalizeSearch } from "@/lib/format";
import { ProfileBanner, useProfile } from "./Profile";
import { IconArrowRight, IconClose, IconSnowflake, IconSocial, IconSun } from "./icons";

function Svg({ children, size = 20, fill = "none" }: { children: ReactNode; size?: number; fill?: string }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill={fill} stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
}
export const IconBell = ({ filled, size }: { filled?: boolean; size?: number }) => (
  <Svg size={size}><path fill={filled ? "currentColor" : "none"} d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15L6 16.5Z" /><path d="M10 20.5a2.2 2.2 0 0 0 4 0" /></Svg>
);
export const IconNews = ({ size }: { size?: number }) => (
  <Svg size={size}><rect x="4" y="4.5" width="16" height="15" rx="2.5" /><path d="M8 9h8M8 12.5h8M8 16h5" /></Svg>
);
const IconMail = () => <Svg size={18}><rect x="3.5" y="5.5" width="17" height="13" rx="2.5" /><path d="m4.5 7.5 7.5 5.5 7.5-5.5" /></Svg>;
const IconSms = () => <Svg size={18}><path d="M5.5 5h13A2 2 0 0 1 20.5 7v8a2 2 0 0 1-2 2H11l-4.5 3.5V17h-1a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z" /><path d="M8.5 11h.01M12 11h.01M15.5 11h.01" strokeWidth="2.4" /></Svg>;
const IconCheck = ({ size = 16 }: { size?: number }) => <Svg size={size}><path d="m5 12.5 4.5 4.5L19 7.5" strokeWidth="2.4" /></Svg>;
const IconClock = () => <Svg size={16}><circle cx="12" cy="12" r="8" /><path d="M12 7.5V12l3 2" /></Svg>;
const IconLift = () => <Svg size={18}><path d="M3 6.5 21 3M12 4.8V9" /><rect x="6" y="9" width="12" height="11" rx="2.5" /><path d="M6 14.5h12M12 9v5.5" /></Svg>;
const IconPlus = () => <Svg size={18}><path d="M12 5v14M5 12h14" /></Svg>;

/* ---------- Obvestila ---------- */
export type Alert = { resortId: string; snow: boolean; cm: number; powder?: boolean; powderCm?: number; powderMore?: string[]; sun: boolean; ops: boolean; useEmail: boolean; email: string; useSms: boolean; phone: string; paused?: boolean; daily?: boolean; dailyTime?: string; dailyResorts?: string[] };

/** Ključ samostojnega jutranjega obvestila (nastavljeno iz razdelka Moja obvestila). */
export const DAILY_ID = "jutranje";
const REGION_GROUPS: { id: string; label: string }[] = REGION_FILTERS;

function dailyResortsOf(a: Alert): string[] {
  if (!a.daily) return [];
  const list = (a.dailyResorts ?? []).filter((id) => resortById[id]);
  if (list.length) return list;
  return resortById[a.resortId] ? [a.resortId] : [];
}

function resortNames(ids: string[]) {
  return ids.map((id) => resortById[id]?.name).filter(Boolean).join(", ");
}

export const DAILY_TIMES = ["06:00", "06:30", "07:00", "07:30", "08:00", "08:30", "09:00"];
const showTime = (t?: string) => (t || "07:00").replace(/^0/, "").replace(":", ".");

function conditions(a: Alert) {
  const out: { icon: ReactNode; label: string }[] = [];
  if (a.snow) out.push({ icon: <IconSnowflake />, label: "Nov sneg " + a.cm + "+ cm" });
  if (a.powder) out.push({ icon: <IconSnowflake />, label: "Powder alert " + (a.powderCm ?? 20) + "+ cm · ob 6.30" });
  if (a.sun) out.push({ icon: <IconSun />, label: "Sonce ob 6.00" });
  if (a.ops) out.push({ icon: <IconLift />, label: "Sprememba obratovanja" });
  if (a.daily) {
    const ids = dailyResortsOf(a);
    out.push({ icon: <IconClock />, label: "Vsak dan zjutraj ob " + showTime(a.dailyTime) + (ids.length ? " · " + resortNames(ids) : "") });
  }
  return out;
}

const BACKUP_KEY = "smucisca:obvestila";

function readBackup(): Alert[] {
  try {
    const raw = localStorage.getItem(BACKUP_KEY);
    const list = raw ? (JSON.parse(raw) as Alert[]) : [];
    return Array.isArray(list) ? list.filter((a) => a && (resortById[a.resortId] || a.resortId === DAILY_ID)) : [];
  } catch {
    return [];
  }
}

function dropBackup() {
  try {
    localStorage.removeItem(BACKUP_KEY);
  } catch {
    // Shramba v brskalniku ni na voljo.
  }
}

type AlertsReply = { alerts: Alert[]; scope: string };

async function api(method: string, path: string, body?: unknown, scope?: string): Promise<AlertsReply> {
  const headers: Record<string, string> = {};
  if (body) headers["Content-Type"] = "application/json";
  if (scope) headers["X-Alerts-Scope"] = scope;
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await response.json().catch(() => ({}))) as { alerts?: Alert[]; scope?: string; error?: string };
  if (!response.ok) throw Object.assign(new Error(data.error || "Shranjevanje ni uspelo."), { status: response.status });
  return { alerts: data.alerts ?? [], scope: data.scope ?? "device" };
}

/** Enkratna selitev stare varnostne kopije iz brskalnika v trajno shrambo na strežniku. */
async function migrateBackup(reply: AlertsReply): Promise<AlertsReply> {
  if (reply.scope !== "device") return reply;
  const backup = readBackup();
  let current = reply;
  if (current.alerts.length === 0) {
    for (const item of backup) {
      try {
        current = await api("POST", "/api/alerts", item, "device");
      } catch (e) {
        // Neveljaven zapis preskočimo; ob drugi napaki kopijo obdržimo za naslednjič.
        if ((e as { status?: number }).status !== 400) return current;
      }
    }
  }
  dropBackup();
  return current;
}

let loading: Promise<AlertsReply> | null = null;
function loadAlerts(): Promise<AlertsReply> {
  loading ??= api("GET", "/api/alerts").then(migrateBackup).finally(() => { loading = null; });
  return loading;
}

type Ctx = {
  alerts: Alert[];
  loaded: boolean;
  save: (a: Alert) => Promise<void>;
  remove: (resortId: string) => Promise<void>;
  setPaused: (resortId: string, paused: boolean) => Promise<void>;
  open: (id: string) => void;
  go: (tab: "obvestila" | "novice") => void;
};
const AlertsCtx = createContext<Ctx>(null as unknown as Ctx);
export const useAlerts = () => useContext(AlertsCtx);

export function AlertsProvider({ children, go }: { children: ReactNode; go: Ctx["go"] }) {
  const { ready, version, refresh } = useProfile();
  const [alerts, setAlertsState] = useState<Alert[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const scope = useRef<string>("device");

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    if (version > 0) {
      setAlertsState([]);
      setLoaded(false);
      setEditing(null);
    }
    (async () => {
      try {
        if (version > 0 && loading) await loading.catch(() => undefined);
        const reply = await loadAlerts();
        if (cancelled) return;
        scope.current = reply.scope;
        setAlertsState(reply.alerts);
      } catch {
        if (!cancelled) setAlertsState([]);
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, version]);

  const change = async (method: string, path: string, body?: unknown) => {
    const sent = scope.current;
    try {
      const reply = await api(method, path, body, sent);
      if (reply.scope === scope.current) setAlertsState(reply.alerts);
    } catch (e) {
      if ((e as { status?: number }).status === 409) void refresh();
      throw e;
    }
  };
  const save = (a: Alert) => change("POST", "/api/alerts", a);
  const remove = (resortId: string) => change("DELETE", "/api/alerts/" + encodeURIComponent(resortId));
  const setPaused = (resortId: string, paused: boolean) => change("PATCH", "/api/alerts/" + encodeURIComponent(resortId), { paused });

  return (
    <AlertsCtx.Provider value={{ alerts, loaded, save, remove, setPaused, open: setEditing, go }}>
      {children}
      {editing ? <AlertSheet key={editing} initialId={editing} onClose={() => setEditing(null)} /> : null}
    </AlertsCtx.Provider>
  );
}

export function CardBell({ resortId }: { resortId: string }) {
  const { alerts, open } = useAlerts();
  const on = alerts.some((a) => a.resortId === resortId || dailyResortsOf(a).includes(resortId));
  return (
    <button className={"heart" + (on ? " on" : "")} aria-pressed={on} data-bell={resortId}
      aria-label={(on ? "Uredi obvestila za " : "Vklopi obvestila za ") + resortById[resortId]?.name} onClick={() => open(resortId)}>
      <IconBell filled={on} />
    </button>
  );
}

export function ResortBell({ resortId }: { resortId: string }) {
  const { alerts, open } = useAlerts();
  const on = alerts.some((a) => a.resortId === resortId || dailyResortsOf(a).includes(resortId));
  return (
    <button type="button" className="primary-btn resort-action-btn" data-bell={resortId} onClick={() => open(resortId)}>
      <IconBell filled={on} size={18} /><span>{on ? "Obvestila vklopljena" : "Obvestila"}</span>
    </button>
  );
}

function blank(id: string, email = ""): Alert {
  return { resortId: id, snow: true, cm: 10, powder: false, powderCm: 20, sun: false, ops: false, useEmail: true, email, useSms: false, phone: "", daily: false, dailyTime: "07:00" };
}

type PreviewData = { subject: string; html: string; sms: string };

function DigestPreview({ resortIds, onClose }: { resortIds: string[]; onClose: () => void }) {
  const [data, setData] = useState<PreviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"email" | "sms">("email");
  const key = resortIds.join(",");
  const name = resortNames(resortIds);
  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);
    fetch("/api/alerts/preview?resorts=" + encodeURIComponent(key), { credentials: "same-origin", cache: "no-store" })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || "Predogleda ni bilo mogoče naložiti.");
        if (!cancelled) setData(d as PreviewData);
      })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : "Predogleda ni bilo mogoče naložiti."); });
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", k, true);
    return () => { cancelled = true; window.removeEventListener("keydown", k, true); };
  }, [key, onClose]);
  return (
    <div className="ad-modal-backdrop al-backdrop al-preview-backdrop" role="dialog" aria-modal="true" aria-label={"Predogled jutranjega obvestila za " + name} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ad-modal al-sheet al-preview">
        <div className="ad-modal-top">
          <div>
            <span className="ad-badge">Predogled</span>
            <h2 className="ad-modal-title">Jutranje obvestilo · {name}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Zapri predogled"><IconClose /></button>
        </div>
        <p className="ad-modal-lead al-lead">Tako bo videti jutranje sporočilo z današnjimi razmerami.{resortIds.length > 1 ? " Za vsako izbrano smučišče je svoj razdelek." : ""}</p>
        <div className="al-seg al-preview-tabs" role="tablist" aria-label="Vrsta sporočila">
          <button role="tab" aria-selected={tab === "email"} className={tab === "email" ? "on" : ""} onClick={() => setTab("email")}>E-pošta</button>
          <button role="tab" aria-selected={tab === "sms"} className={tab === "sms" ? "on" : ""} onClick={() => setTab("sms")}>SMS</button>
        </div>
        {error ? <p className="al-error" role="alert">{error}</p> : null}
        {!data && !error ? <p className="ad-modal-note">Pripravljam predogled …</p> : null}
        {data && tab === "email" ? (
          <div className="al-preview-mail">
            <p className="al-preview-subject"><span>Zadeva:</span> {data.subject}</p>
            <iframe title={"Predogled e-pošte za " + name} srcDoc={data.html} sandbox="allow-popups allow-popups-to-escape-sandbox" />
          </div>
        ) : null}
        {data && tab === "sms" ? (
          <div className="al-bubble al-preview-sms"><span className="al-bubble-time">Zjutraj</span><p style={{ whiteSpace: "pre-line" }}>{data.sms}</p><small>Odjava: odgovorite STOP</small></div>
        ) : null}
        <SendingNote compact />
      </div>
    </div>
  );
}

const IconSearch = () => <Svg size={17}><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" /></Svg>;
const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
function selectedCountLabel(n: number) {
  if (n === 0) return "Ni izbranih smučišč";
  if (n === 1) return "1 izbrano";
  if (n === 2) return "2 izbrani";
  if (n === 3 || n === 4) return n + " izbrana";
  return n + " izbranih";
}

function ResortPicker({ value, onChange, powder = false }: { value: string[]; onChange: (ids: string[]) => void; powder?: boolean }) {
  const pickerId = useId().replace(/:/g, "");
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [mobile, setMobile] = useState(false);
  const [pos, setPos] = useState<{ left: number; width: number; top?: number; bottom?: number; maxHeight: number } | null>(null);
  const fieldRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listId = powder ? "al-powder-list-" + pickerId : "al-resorts-list";
  const uid = powder ? "alpowder-" + pickerId : "alr";

  const needle = normalizeSearch(query.trim());
  const groups = REGION_GROUPS.map((g) => ({ ...g, list: resorts.filter((r) => r.region === g.id && (!needle || normalizeSearch(r.name + " " + (r.keywords ?? "") + " " + g.label).includes(needle))) })).filter((g) => g.list.length);
  const flat = groups.flatMap((g) => g.list);

  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...resorts.filter((r) => value.includes(r.id) || r.id === id).map((r) => r.id)]);

  const close = (focusField = true) => {
    if (!open) return;
    setClosing(true);
    window.setTimeout(() => { setOpen(false); setClosing(false); setQuery(""); }, reduced() ? 0 : 180);
    if (focusField) fieldRef.current?.focus();
  };
  const openIt = () => { if (open) return; setOpen(true); setActive(0); };

  // Mobilni pogled: spodnji list namesto pojavnega okna.
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 719px)");
    const upd = () => setMobile(mq.matches);
    upd();
    mq.addEventListener("change", upd);
    return () => mq.removeEventListener("change", upd);
  }, []);

  // Položaj pojavnega okna glede na polje (fixed, zato ga modal ne odreže).
  useEffect(() => {
    if (!open || mobile) return;
    const place = () => {
      const el = fieldRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const below = window.innerHeight - r.bottom - 12;
      const above = r.top - 12;
      const width = Math.max(r.width, Math.min(340, window.innerWidth - 24));
      const left = Math.min(Math.max(12, r.left), window.innerWidth - width - 12);
      const sideRoom = window.innerWidth - r.right - 18;
      if (below < 300 && sideRoom >= 300) {
        // Pod poljem je premalo prostora: odpremo ob strani, da polje z oznakami ostane vidno.
        const w = Math.min(360, sideRoom);
        const maxHeight = Math.min(400, window.innerHeight - 24);
        const top = Math.min(Math.max(12, r.bottom - maxHeight), window.innerHeight - maxHeight - 12);
        setPos({ left: r.right + 8, width: w, top: Math.max(12, top), maxHeight });
      } else if (below >= 300 || below >= above) setPos({ left, width, top: r.bottom + 6, maxHeight: Math.max(200, Math.min(380, below)) });
      else setPos({ left, width, bottom: window.innerHeight - r.top + 6, maxHeight: Math.max(200, Math.min(380, above)) });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [open, mobile]);

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => searchRef.current?.focus({ preventScroll: true }), 30);
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (popRef.current?.contains(target) || fieldRef.current?.contains(target)) return;
      close(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => { window.clearTimeout(t); document.removeEventListener("pointerdown", onDown, true); };
  }, [open]);

  useEffect(() => {
    if (active >= flat.length) setActive(Math.max(0, flat.length - 1));
  }, [flat.length, active]);

  useEffect(() => {
    if (!open) return;
    const el = popRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    el?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === "Escape") {
      if (open) { e.preventDefault(); e.stopPropagation(); close(); }
      return;
    }
    if (!open) {
      if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") { e.preventDefault(); openIt(); }
      return;
    }
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(flat.length - 1, i + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (e.key === "Home" && e.target !== searchRef.current) { e.preventDefault(); setActive(0); }
    else if (e.key === "End" && e.target !== searchRef.current) { e.preventDefault(); setActive(flat.length - 1); }
    else if (e.key === "Enter" || (e.key === " " && e.target !== searchRef.current)) {
      e.preventDefault();
      const r = flat[active];
      if (r) toggle(r.id);
    } else if (e.key === "Tab") {
      close(false);
    }
  };

  const selected = resorts.filter((r) => value.includes(r.id));
  const shown = selected.length > 3 ? selected.slice(0, 2) : selected;
  const more = selected.length - shown.length;
  const countLabel = selectedCountLabel(value.length);

  const panel = open ? createPortal(
    <div className={"al-dd-layer" + (mobile ? " mobile" : "") + (closing ? " closing" : "")}>
      {mobile ? <div className="al-dd-scrim" onClick={() => close()} aria-hidden="true" /> : null}
      <div
        ref={popRef}
        className={"al-dd-pop" + (mobile ? " sheet" : "")}
        style={!mobile && pos ? { left: pos.left, width: pos.width, top: pos.top, bottom: pos.bottom, maxHeight: pos.maxHeight } : undefined}
        role={mobile ? "dialog" : undefined}
        aria-modal={mobile ? true : undefined}
        aria-label="Izbor smučišč"
        onKeyDown={onKey}
      >
        {mobile ? <span className="al-dd-grab" aria-hidden="true" /> : null}
        <div className="al-dd-head">
          <label className="al-dd-search">
            <IconSearch />
            <input
              ref={searchRef}
              type="text"
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={flat[active] ? uid + "-" + flat[active].id : undefined}
              placeholder="Išči smučišče"
              aria-label="Išči smučišče"
              value={query}
              onChange={(e) => { setQuery(e.target.value); setActive(0); }}
            />
            {query ? <button type="button" className="al-dd-clear" aria-label="Počisti iskanje" onClick={() => { setQuery(""); searchRef.current?.focus(); }}><IconClose /></button> : null}
          </label>
          {mobile ? <button type="button" className="al-dd-done" onClick={() => close()}>Končano</button> : null}
        </div>
        <div className="al-dd-list" id={listId} role="listbox" aria-multiselectable="true" aria-label="Smučišča">
          {groups.length === 0 ? <p className="al-dd-empty">Ni zadetkov za »{query}«.</p> : null}
          {groups.map((g) => {
            const all = resorts.filter((r) => r.region === g.id);
            const allOn = all.every((r) => value.includes(r.id));
            return (
              <div key={g.id} role="group" aria-label={g.label} className="al-dd-group">
                <div className="al-dd-region">
                  <span>{g.label}</span>
                  <button type="button" tabIndex={-1} className="al-dd-all" onClick={() => {
                    const ids = new Set(value);
                    if (allOn) all.forEach((r) => ids.delete(r.id)); else all.forEach((r) => ids.add(r.id));
                    onChange(resorts.filter((r) => ids.has(r.id)).map((r) => r.id));
                  }}>{allOn ? "Počisti" : "Izberi vse"}</button>
                </div>
                {g.list.map((r) => {
                  const on = value.includes(r.id);
                  const idx = flat.indexOf(r);
                  return (
                    <div
                      key={r.id}
                      id={uid + "-" + r.id}
                      role="option"
                      aria-selected={on}
                      data-resort-option={r.id}
                      data-active={idx === active ? "true" : undefined}
                      className={"al-dd-opt" + (on ? " on" : "") + (idx === active ? " active" : "")}
                      onPointerMove={() => { if (idx !== active) setActive(idx); }}
                      onClick={() => toggle(r.id)}
                    >
                      <span className="al-dd-box">{on ? <IconCheck size={13} /> : null}</span>
                      <span className="al-dd-name">{r.name}</span>
                      <span className="al-dd-sub">{r.regionLabel !== g.label ? r.regionLabel : ""}</span>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        <div className="al-dd-foot">
          <span aria-live="polite">{countLabel}</span>
          {value.length ? <button type="button" className="al-dd-all" onClick={() => onChange([])}>Počisti izbor</button> : null}
        </div>
      </div>
    </div>,
    document.body,
  ) : null;

  return (
    <div className="al-resorts">
      <p className="al-resorts-label" id={powder ? "al-powder-label-" + pickerId : "al-resorts-label"}>{powder ? "Smučišča za Powder alert" : "Smučišča v jutranjem obvestilu"}</p>
      <div
        ref={fieldRef}
        className={"al-dd-field" + (open ? " open" : "")}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-labelledby={powder ? "al-powder-label-" + pickerId : "al-resorts-label"}
        tabIndex={0}
        data-resort-dropdown
        onClick={() => (open ? close() : openIt())}
        onKeyDown={(e) => { if (e.target === fieldRef.current) onKey(e); }}
      >
        <div className="al-dd-tags">
          {selected.length === 0 ? <span className="al-dd-placeholder">Izberi smučišča</span> : null}
          {shown.map((r) => (
            <span key={r.id} className="al-dd-tag">
              {r.name}
              <button type="button" className="al-dd-x" aria-label={"Odstrani " + r.name} onClick={(e) => { e.stopPropagation(); onChange(value.filter((x) => x !== r.id)); }} onKeyDown={(e) => e.stopPropagation()}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
              </button>
            </span>
          ))}
          {more > 0 ? <span className="al-dd-tag more">+{more}</span> : null}
        </div>
        <span className={"al-dd-chev" + (open ? " up" : "")} aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg></span>
      </div>
      {value.length === 0 ? <p className="al-error" role="alert">Izberite vsaj eno smučišče.</p> : null}
      {panel}
    </div>
  );
}

function AlertSheet({ initialId, onClose }: { initialId: string; onClose: () => void }) {
  const { alerts, save, remove, go } = useAlerts();
  const { user, openAuth } = useProfile();
  const accountEmail = user?.email ?? "";
  const picking = initialId === "novo";
  const morning = initialId === DAILY_ID;
  const startId = picking ? (resorts.find((r) => !alerts.some((a) => a.resortId === r.id))?.id ?? "krvavec") : initialId;
  // Samostojno jutranje obvestilo: urejamo obstoječe, sicer ustvarimo novo pod ključem »jutranje«.
  const existingDaily = morning ? (alerts.find((a) => a.resortId === DAILY_ID) ?? alerts.find((a) => a.daily)) : undefined;
  const existing = morning ? existingDaily : alerts.find((a) => a.resortId === startId);
  const initial: Alert = existing
    ? { ...existing, email: existing.email || accountEmail, dailyResorts: existing.daily ? dailyResortsOf(existing) : existing.dailyResorts }
    : morning
      ? { ...blank(DAILY_ID, accountEmail), snow: false, daily: true, dailyResorts: [] }
      : { ...blank(startId, accountEmail), dailyResorts: [startId] };
  const [a, setA] = useState<Alert>(initial);
  const [powderMore, setPowderMore] = useState<string[]>([]);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (p: Partial<Alert>) => setA((c) => ({ ...c, ...p }));
  const standalone = a.resortId === DAILY_ID;
  const morePowder = [...new Set(powderMore)].filter((id) => id !== a.resortId && Boolean(resortById[id]));
  const powderIds = [a.resortId, ...morePowder];
  const name = standalone ? "Jutranje obvestilo" : resortById[a.resortId].name;
  const chosen = a.dailyResorts ?? [];
  const [preview, setPreview] = useState(false);
  const valid = conditions(a).length > 0 && (!a.daily || chosen.length > 0) && (a.useEmail || a.useSms) && (!a.useEmail || a.email.includes("@")) && (!a.useSms || a.phone.replace(/\D/g, "").length >= 8);

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", k); document.body.style.overflow = ""; };
  }, [onClose]);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await save({ ...a, powderMore: !standalone && a.powder ? morePowder : [] });
      setDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Shranjevanje ni uspelo.");
    } finally {
      setBusy(false);
    }
  }

  async function unsubscribe() {
    setBusy(true);
    setError(null);
    try {
      await remove(a.resortId);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Odjava ni uspela.");
      setBusy(false);
    }
  }

  const cond = (key: "snow" | "powder" | "sun" | "ops", icon: ReactNode, title: string, desc: string, extra?: ReactNode) => (
    <div className={"al-opt" + (a[key] ? " on" : "")}>
      <button type="button" role="checkbox" aria-checked={!!a[key]} className="al-opt-main" data-opt={key} onClick={() => set({ [key]: !a[key] })}>
        <span className="partner-icon">{icon}</span>
        <span className="al-opt-text"><strong>{title}</strong><span>{desc}</span></span>
        <span className="al-check">{a[key] ? <IconCheck /> : null}</span>
      </button>
      {a[key] ? extra : null}
    </div>
  );

  const chan = (key: "useEmail" | "useSms", icon: ReactNode, label: string) => (
    <button type="button" role="checkbox" aria-checked={a[key]} data-opt={key} className={"al-chan" + (a[key] ? " on" : "")} onClick={() => set({ [key]: !a[key] })}>
      {icon}<span>{label}</span><span className="al-check sm">{a[key] ? <IconCheck size={12} /> : null}</span>
    </button>
  );

  return (
    <div className="ad-modal-backdrop al-backdrop" role="dialog" aria-modal="true" aria-label={"Obvestila za " + name} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className={"ad-modal al-sheet" + (done ? " al-done-sheet" : "")}>
        <span className="al-grabber" aria-hidden="true" />
        {done ? (
          <div className="al-done">
            <button type="button" className="icon-btn al-done-x" onClick={onClose} aria-label="Zapri okno"><IconClose /></button>
            <span className="al-done-icon"><IconCheck size={34} /></span>
            <h2 className="ad-modal-title">Obvestila so vklopljena</h2>
            <p className="ad-modal-lead">{a.daily ? "Vsak dan ob " + showTime(a.dailyTime) + " boste prejeli jutranje obvestilo z razmerami, sliko in povezavo na kamere za: " + resortNames(chosen) + "." + (standalone || !(a.snow || a.powder || a.sun || a.ops) ? "" : " Obvestilo ob pogojih velja za smučišče " + name + ".") : (a.powder ? "Powder alert za " + resortNames(powderIds) + " preverimo vsako jutro ob 6.30, samo kadar so razmere dobre za smuko po pršiču." + (a.snow || a.sun || a.ops ? " Druge pogoje za " + name + " preverimo ob 6.00." : "") : "Za smučišče " + name + " boste obvestilo prejeli zjutraj ob 6.00, samo kadar bo izpolnjen kateri od pogojev.")}</p>
            <SendingNote />
            <div className="al-summary">
              <div><span className="ad-spec-label">Kdaj</span><strong>{conditions(a).map((c) => c.label).join(" · ")}</strong></div>
              {a.useEmail ? <div><span className="ad-spec-label">E-pošta</span><strong>{a.email}</strong></div> : null}
              {a.useSms ? <div><span className="ad-spec-label">SMS</span><strong>+386 {a.phone.replace(/^0/, "")}</strong></div> : null}
            </div>
            {!user ? <p className="pf-inline">Shranjeno samo za to napravo. <button type="button" className="al-link" onClick={() => { onClose(); openAuth("register"); }}>Shrani v profil</button></p> : null}
            <div className="al-done-actions">
              <button className="primary-btn" onClick={() => { onClose(); go("obvestila"); }}>Moja obvestila</button>
              <button className="hero-secondary-btn" onClick={onClose}>Zapri</button>
            </div>
          </div>
        ) : (
          <>
            <div className="ad-modal-top">
              <div>
                <span className="ad-badge">{standalone ? (existing ? "Urejanje" : "Vsak dan zjutraj") : existing ? "Urejanje obvestil" : "Novo obvestilo"}</span>
                <h2 className="ad-modal-title">{standalone ? "Jutranje obvestilo" : "Obvestila · " + name}</h2>
              </div>
              <button type="button" className="icon-btn" onClick={onClose} aria-label="Zapri okno"><IconClose /></button>
            </div>
            <p className="ad-modal-lead al-lead">Razmere preverimo vsako jutro ob 6.00, Powder alert pa ob 6.30, in vam pišemo le, ko se splača na smuči.</p>
            {picking && !standalone ? (
              <label className="al-field al-pick"><select value={a.resortId} onChange={(e) => set({ resortId: e.target.value })} aria-label="Smučišče">
                {resorts.filter((r) => !alerts.some((x) => x.resortId === r.id)).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select></label>
            ) : null}
            <div className="al-cols">
              <div>
                <h3 className="al-h">Kdaj naj vas obvestimo?</h3>
                <div className="al-opts">
                  {standalone ? null : cond("snow", <IconSnowflake />, "Nov sneg", "Koliko snega je zapadlo v zadnjih 24 urah",
                    <div className="al-seg" role="radiogroup" aria-label="Najmanj novega snega">
                      {[5, 10, 20, 30].map((cm) => <button key={cm} role="radio" aria-checked={a.cm === cm} className={a.cm === cm ? "on" : ""} onClick={() => set({ cm })}>{cm}+ cm</button>)}
                    </div>)}
                  {standalone ? null : cond("powder", <IconSnowflake />, "Powder alert", "Svež pršič, mraz, šibak veter · 6.30",
                    <>
                      <div className="al-seg" role="radiogroup" aria-label="Najmanj novega snega za Powder alert">
                        {[10, 20, 30].map((cm) => <button key={cm} type="button" role="radio" aria-checked={(a.powderCm ?? 20) === cm} className={(a.powderCm ?? 20) === cm ? "on" : ""} onClick={() => set({ powderCm: cm })}>{cm}+ cm</button>)}
                      </div>
                      <p className="al-opt-note">Obvestilo pošljemo, če je v zadnjih 24 urah zapadlo vsaj toliko snega, je temperatura −2 °C ali nižja in so jutranji sunki vetra pod 40 km/h. Če so ob 6.30 izpolnjeni pogoji tudi za Nov sneg, pošljemo samo Powder alert.</p>
                      <ResortPicker powder value={powderIds} onChange={(ids) => setPowderMore(ids.filter((id) => id !== a.resortId))} />
                      <p className="al-opt-note">Smučišče {name} je vedno vključeno v to obvestilo.{morePowder.length ? " Za vsako dodatno smučišče shranimo ločeno obvestilo; njegova druga vklopljena obvestila ostanejo." : " Dodate lahko še druga smučišča."}</p>
                    </>)}
                  {standalone ? null : cond("sun", <IconSun />, "Sonce ob 6.00", "Ko je za dopoldne napovedano jasno nebo")}
                  {standalone ? null : cond("ops", <IconLift />, "Odprtje prog", "Odprtje ali zaprtje prog in spremembe obratovanja",
                    <p className="al-opt-note">Za ta pogoj še nimamo vira podatkov, zato ga za zdaj samo shranimo.</p>)}
                  <div className={"al-opt" + (a.daily ? " on" : "")}>
                    <button type="button" role="checkbox" aria-checked={!!a.daily} aria-disabled={standalone} className="al-opt-main" data-opt="daily" onClick={() => standalone ? undefined : set({ daily: !a.daily, dailyTime: a.dailyTime || "07:00", dailyResorts: chosen.length ? chosen : resortById[a.resortId] ? [a.resortId] : [] })}>
                      <span className="partner-icon"><IconClock /></span>
                      <span className="al-opt-text"><strong>Vsak dan zjutraj</strong><span>Razmere, slika s kamere in povezava na video v živo</span></span>
                      <span className="al-check">{a.daily ? <IconCheck /> : null}</span>
                    </button>
                    {a.daily ? (
                      <div className="al-daily-extra">
                        <div className="al-seg al-times" role="radiogroup" aria-label="Ura jutranjega obvestila">
                          {DAILY_TIMES.map((t) => <button key={t} type="button" role="radio" aria-checked={(a.dailyTime || "07:00") === t} className={(a.dailyTime || "07:00") === t ? "on" : ""} onClick={() => set({ dailyTime: t })}>{showTime(t)}</button>)}
                        </div>
                        <ResortPicker value={chosen} onChange={(ids) => set({ dailyResorts: ids })} />
                        <button type="button" className="hero-secondary-btn al-preview-btn" disabled={chosen.length === 0} onClick={() => setPreview(true)}>Predogled sporočila</button>
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
              <div>
                <h3 className="al-h">Kam pošljemo?</h3>
                <div className="al-chans">{chan("useEmail", <IconMail />, "E-pošta")}{chan("useSms", <IconSms />, "SMS")}</div>
                {a.useEmail ? (
                  <label className="al-field"><IconMail /><input type="email" name="email" placeholder="ime@primer.si" aria-label="E-poštni naslov" value={a.email} onChange={(e) => set({ email: e.target.value })} /></label>
                ) : null}
                {a.useSms ? (
                  <label className="al-field"><span className="al-prefix">+386</span><input type="tel" name="phone" placeholder="40 123 456" aria-label="Telefonska številka" value={a.phone} onChange={(e) => set({ phone: e.target.value })} /></label>
                ) : null}
                <p className="ad-modal-note">Največ eno obvestilo na dan. Odjavite se lahko kadar koli.</p>
                <SendingNote compact />
                {error ? <p className="al-error" role="alert">{error}</p> : null}
                <div className="al-foot">
                  {existing ? <button className="al-link danger" disabled={busy} onClick={unsubscribe}>Odjavi</button> : null}
                  <button className="primary-btn al-save" disabled={!valid || busy} onClick={submit}><IconBell size={18} />{existing ? "Shrani spremembe" : "Vklopi obvestila"}</button>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
      {preview ? <DigestPreview resortIds={chosen} onClose={() => setPreview(false)} /> : null}
    </div>
  );
}

function SendingNote({ compact }: { compact?: boolean }) {
  return (
    <p className={"al-note" + (compact ? " compact" : "")} role="note">
      <IconClock />
      <span>
        <strong>Obvestila so shranjena.</strong> Obvestila po e-pošti pošiljamo ob izbranem času. SMS pride kasneje.
      </span>
    </p>
  );
}

export function MyAlerts({ onOpenResort }: { onOpenResort: (id: string) => void }) {
  const { version } = useProfile();
  return <MyAlertsInner key={version} onOpenResort={onOpenResort} />;
}

function MyAlertsInner({ onOpenResort }: { onOpenResort: (id: string) => void }) {
  const { alerts, loaded, save, remove, setPaused, open } = useAlerts();
  const [confirm, setConfirm] = useState<string | null>(null);
  const [removed, setRemoved] = useState<Alert | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const active = alerts.filter((a) => !a.paused).length;
  const run = async (fn: () => Promise<void>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sprememba ni uspela.");
    }
  };
  return (
    <div className="al-page">
      <ProfileBanner />
      <SendingNote />
      {error ? <p className="al-error" role="alert">{error}</p> : null}
      <div className="al-toolbar">
        <span className="resort-pill"><IconClock />Preverjanje vsak dan ob 6.00 · Powder alert ob 6.30</span>
        <div className="al-toolbar-btns">
          <button className="hero-secondary-btn al-morning" onClick={() => open(DAILY_ID)}><IconClock />Jutranje obvestilo</button>
          <button className="primary-btn al-add" onClick={() => open("novo")}><IconPlus />Novo obvestilo</button>
        </div>
      </div>
      {removed ? (
        <div className="al-toast" role="status"><span>Odjavljeni ste od obvestil za {removed.resortId === DAILY_ID ? "jutranje obvestilo" : resortById[removed.resortId].name}.</span>
          <button className="al-link" onClick={() => run(async () => { await save(removed); setRemoved(null); })}>Razveljavi</button></div>
      ) : null}
      {!loaded ? (
        <div className="empty"><p>Nalagam obvestila …</p></div>
      ) : alerts.length === 0 ? (
        <div className="empty"><h2>Ni vklopljenih obvestil</h2><p>Tapnite zvonček ob kameri, dodajte novo obvestilo ali nastavite <button type="button" className="al-link" onClick={() => open(DAILY_ID)}>jutranje obvestilo</button>.</p></div>
      ) : (
        <div className="al-layout">
          <div className="al-list">
            <div className="meta-row"><span>Vklopljena: {active} od {alerts.length}</span></div>
            {alerts.map((a) => {
              const r = resortById[a.resortId];
              const isDailyOnly = a.resortId === DAILY_ID;
              const title = isDailyOnly ? "Jutranje obvestilo" : r.name;
              const ids = dailyResortsOf(a);
              return (
                <article key={a.resortId} className={"al-card" + (a.paused ? " paused" : "")}>
                  <div className="al-card-top">
                    <span className="weather-glyph"><IconBell filled={!a.paused} size={24} /></span>
                    <div className="al-card-name">
                      <h2 className="card-title">{isDailyOnly ? title : <a href={resortUrl(r.id)} onClick={(e) => { e.preventDefault(); onOpenResort(r.id); }}>{r.name}</a>}</h2>
                      <p>{a.paused ? "Začasno ustavljeno" : "Vklopljeno"}{isDailyOnly ? (ids.length ? " · " + resortNames(ids) : "") : " · " + r.regionLabel}</p>
                    </div>
                    <button role="switch" aria-checked={!a.paused} aria-label={"Obvestila za " + title} className={"al-switch" + (a.paused ? "" : " on")}
                      onClick={() => run(() => setPaused(a.resortId, !a.paused))}><span /></button>
                  </div>
                  <div className="al-card-body">
                    <div className="resort-pills al-tags">{conditions(a).map((c) => <span key={c.label} className="resort-pill accent">{c.icon}{c.label}</span>)}</div>
                    <div className="al-to">
                      {a.useEmail ? <span><IconMail />{a.email}</span> : null}
                      {a.useSms ? <span><IconSms />+386 {a.phone.replace(/^0/, "")}</span> : null}
                    </div>
                  </div>
                  <div className="al-card-foot">
                    {confirm === a.resortId ? (
                      <><span>Res odjavim {title}?</span>
                        <button className="al-link" onClick={() => setConfirm(null)}>Prekliči</button>
                        <button className="al-link danger" onClick={() => run(async () => { await remove(a.resortId); setRemoved(a); setConfirm(null); })}>Da, odjavi</button></>
                    ) : (
                      <><button className="hero-secondary-btn" onClick={() => open(a.resortId)}>Uredi</button>
                        {a.daily ? <button className="hero-secondary-btn" onClick={() => setPreviewId(a.resortId)}>Predogled</button> : null}
                        <button className="al-link danger" onClick={() => setConfirm(a.resortId)}>Odjavi</button></>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
          <aside className="weather-card al-sample">
            <p className="section-kicker">Primer sporočila</p>
            <h2 className="section-title">Tako bo videti obvestilo</h2>
            <div className="al-bubble"><span className="al-bubble-time">Danes, 6.00</span>
              <p>❄ Rogla: čez noč je zapadlo 14 cm novega snega, dopoldne sončno, −5 °C. <u>Ogled kamer v živo</u></p>
              <small>Odjava: odgovorite STOP</small></div>
            <p className="ad-modal-note">Po e-pošti prejmete še svežo sliko s kamere in povezavo do smučišča.</p>
          </aside>
        </div>
      )}
      {previewId ? <DigestPreview resortIds={dailyResortsOf(alerts.find((x) => x.resortId === previewId) ?? ({ resortId: previewId, daily: true } as Alert))} onClose={() => setPreviewId(null)} /> : null}
    </div>
  );
}

/* ---------- Novice ---------- */
type Feed = { fb?: string; page?: string; embed?: boolean; ig?: string; picks?: string[]; note?: string };
export const FEEDS: Record<string, Feed> = {
  krvavec: { fb: "Krvavec", page: "Krvavec", embed: true, ig: "rtckrvavec", picks: ["p/DhF8AMlI-Yx"] },
  vogel: { fb: "VogelSkiCenter", page: "Vogel Ski Center", ig: "vogelskicenter" },
  kanin: { fb: "KaninSellaNeveaskiresort", page: "Kanin - Sella Nevea ski resort", embed: true },
  rogla: { fb: "UniturRogla", page: "Rogla", embed: true },
  "trije-kralji": { fb: "299304864208", page: "RTC Jakec Trije kralji", embed: true },
  "kranjska-gora": { fb: "KranjskaGora", page: "Kranjska Gora", embed: true, ig: "skikranjskagora", picks: ["reel/Dgm7qTxu8tm"] },
  planica: { fb: "NordijskiCenterPlanica", page: "Nordijski center Planica", embed: true, ig: "planica_nordic_center", picks: ["reel/DhSixzWIGey"] },
  zelenica: { fb: "100057641492020", page: "GUC Zelenica" },
  "soriska-planina": { fb: "soriskaplanina", page: "Soriška planina AlpVenture", embed: true, ig: "soriskaplanina" },
  "mariborsko-pohorje": { fb: "visitpohorje", page: "Visit Pohorje", ig: "visitpohorje" },
  kope: { fb: "KOPE.si", page: "KOPE", ig: "kope_mountain_resort", picks: ["p/DhcYMyAMc2x"] },
  golte: { fb: "golteslovenia", page: "Golte", embed: true, ig: "golteslovenia" },
  cerkno: { fb: "SCCerkno", page: "Terme in smučišče Hotel Cerkno", embed: true, ig: "terme_in_smucisce_hotel_cerkno" },
  "stari-vrh": { fb: "StariVrh", page: "STC Stari vrh", embed: true },
  "velika-planina": { ig: "velika_planina" },
  "nassfeld": { fb: "nassfeld", page: "Nassfeld", embed: true, ig: "nassfeld" },
  "gerlitzen": { fb: "gerlitzen", page: "Gerlitzen Alpe", embed: true, ig: "gerlitzenalpe" },
  "bad-kleinkirchheim": { fb: "BadKleinkirchheimerBergbahnen", page: "Bad Kleinkirchheimer Bergbahnen", embed: true, ig: "badkleinkirchheimerbergbahnen" },
  "moelltaler-gletscher": { fb: "molltalergletscher", page: "Mölltaler Gletscher", embed: true, ig: "molltalergletscher" },
  "kreischberg": { fb: "kreischberg", page: "Kreischberg", embed: true, ig: "kreischberg" },
  "obertauern": { fb: "obertauern", page: "Obertauern", ig: "obertauern_com" },
  "tarvisio": { fb: "Tarvisiano", page: "Il Tarvisiano - Gemonese" },
  "sella-nevea": { fb: "KaninSellaNeveaskiresort", page: "Kanin - Sella Nevea ski resort", embed: true },
  "zoncolan": { fb: "RavasclettoZoncolanSoleNeve", page: "Ravascletto-Zoncolan Sole&Neve", embed: true },
  "cortina": { fb: "cortinadampezzo.it", page: "Cortina d'Ampezzo", embed: true, ig: "cortinadampezzo.it" },
  "val-gardena": { fb: "dolomitesvalgardena", page: "Dolomites Val Gardena", ig: "dolomitesvalgardena" },
  "alta-badia": { fb: "altabadia.org", page: "Alta Badia", embed: true, ig: "alta_badia_official" },
  "kronplatz": { fb: "kronplatz", page: "Kronplatz", embed: true, ig: "kronplatz" },
  "arabba": { fb: "arabbadolomites", page: "Arabba Fodom Dolomites", ig: "arabba_dolomites" },
  "val-di-fassa": { fb: "ValdiFassa", page: "Val di Fassa", embed: true, ig: "visitvaldifassa" },
  "madonna-di-campiglio": { fb: "campigliodolomiti", page: "Campiglio Dolomiti", embed: true, ig: "campigliodolomiti" },
  "piancavallo": { fb: "piancavallofvg", page: "Piancavallo FVG" },
};
const TOP = ["krvavec", "kranjska-gora", "planica", "rogla", "golte", "cerkno"];
const fbUrl = (f: Feed) => "https://www.facebook.com/" + f.fb;

function useWidth(max: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const m = () => setW(Math.min(max, Math.floor(el.clientWidth)));
    m(); const ro = new ResizeObserver(m); ro.observe(el); return () => ro.disconnect();
  }, [max]);
  return { ref, w };
}

function FbPlugin({ feed, height, compact }: { feed: Feed; height: number; compact?: boolean }) {
  const { ref, w } = useWidth(500);
  const src = "https://www.facebook.com/plugins/page.php?href=" + encodeURIComponent(fbUrl(feed)) + "&tabs=timeline&width=" + w + "&height=" + height + "&small_header=true&adapt_container_width=true&hide_cover=" + (compact ? "true" : "false") + "&show_facepile=false&locale=sl_SI";
  return (
    <div className="nw-frame-wrap" ref={ref} style={{ minHeight: height }}>
      {w ? <iframe className="nw-frame" title={"Facebook: " + feed.page} src={src} width={w} height={height} scrolling="no" allow="encrypted-media" /> : null}
    </div>
  );
}

function IgEmbed({ pick }: { pick: string }) {
  const { ref, w } = useWidth(360);
  const h = Math.round(w * 1.25) + 212;
  return (
    <div className="nw-frame-wrap nw-ig" ref={ref}>
      {w ? <iframe className="nw-frame" title="Izbrana objava z Instagrama" src={"https://www.instagram.com/" + pick + "/embed/"} width={w} height={h} scrolling="no" /> : null}
    </div>
  );
}

export function ResortNews({ resortId }: { resortId: string }) {
  const { go, open } = useAlerts();
  const f = FEEDS[resortId] ?? {};
  const name = resortById[resortId].name;
  return (
    <section className="resort-section" id="novice" aria-label={"Novice smučišča " + name}>
      <div className="section-head nw-head">
        <div>
          <p className="section-kicker">Novice</p>
          <h2 className="section-title">Kaj je novega · {name}</h2>
          <p className="section-subtitle">{f.embed ? "Sveže objave smučišča o razmerah, progah in dogodkih." : "Objave s te lokacije."}</p>
        </div>
        <button className="al-link" onClick={() => go("novice")}>Vse novice <IconArrowRight /></button>
      </div>
      {f.embed ? (
        <div className={"nw-resort" + (f.picks?.length ? " with-ig" : "")}>
          <div className="card nw-card">
            <FbPlugin feed={f} height={f.picks?.length ? 700 : 560} />
            <a className="card-resort-link" href={fbUrl(f)} target="_blank" rel="noopener noreferrer"><span>Vir: Facebook · {f.page}</span><span>↗</span></a>
          </div>
          <div className="nw-side">
            {f.picks?.length ? (
              <div className="card nw-card">
                <div className="nw-card-head"><div><h3 className="card-title">Izbrano z Instagrama</h3><p className="card-view">Ročno izbrana objava</p></div></div>
                <IgEmbed pick={f.picks[0]} />
              </div>
            ) : null}
            {f.picks?.length ? null : <div className="weather-card nw-promo">
              <span className="partner-icon"><IconBell /></span>
              <div><h3 className="card-title">Ne želite preverjati vsak dan?</h3>
                <p className="section-subtitle">Ob novem snegu ali sončnem jutru vam pišemo ob 6.00.</p></div>
              <button className="hero-secondary-btn" onClick={() => open(resortId)}>Nastavi obvestila</button>
            </div>}
          </div>
        </div>
      ) : (
        <div className="nw-resort">
          {f.picks?.length ? <div className="card nw-card"><div className="nw-card-head"><div><h3 className="card-title">Izbrano z Instagrama</h3><p className="card-view">Ročno izbrana objava</p></div></div><IgEmbed pick={f.picks[0]} /></div> : null}
          <div className="weather-card nw-promo">
            <span className="partner-icon"><IconSocial /></span>
            <div><h3 className="card-title">{f.fb || f.ig ? "Objav tu ne moremo prikazati" : "Tu še ni novic"}</h3>
              <p className="section-subtitle">{f.fb || f.ig ? "Najnovejše objave najdete neposredno na profilu smučišča." : "Za to lokacijo nismo našli uradne strani z objavami."}</p></div>
            <div className="resort-actions nw-left">
              {f.fb ? <a className="hero-secondary-btn resort-action-btn" href={fbUrl(f)} target="_blank" rel="noopener noreferrer">Facebook ↗</a> : null}
              {f.ig ? <a className="hero-secondary-btn resort-action-btn" href={"https://www.instagram.com/" + f.ig + "/"} target="_blank" rel="noopener noreferrer">Instagram ↗</a> : null}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

export function NewsPage({ onOpenResort }: { onOpenResort: (id: string) => void }) {
  const [sel, setSel] = useState("top");
  const all = Object.keys(FEEDS).filter((k) => FEEDS[k].embed);
  const chips = ["top", "ig", ...TOP, ...all.filter((k) => !TOP.includes(k))];
  const list = sel === "top" ? TOP : sel === "ig" ? [] : [sel];
  const picks = [["planica", "reel/DhSixzWIGey"], ["kranjska-gora", "reel/Dgm7qTxu8tm"], ["kope", "p/DhcYMyAMc2x"]];
  const head = (id: string, sub: string) => (
    <div className="nw-card-head">
      <div><h2 className="card-title">{resortById[id].name}</h2><p className="card-view">{sub}</p></div>
      <button className="icon-btn" aria-label={"Odpri " + resortById[id].name} onClick={() => onOpenResort(id)}><IconArrowRight /></button>
    </div>
  );
  return (
    <div>
      <div className="filters nw-chips" role="tablist">
        {chips.map((c) => <button key={c} role="tab" aria-selected={sel === c} className={"pill" + (sel === c ? " active" : "")} onClick={() => setSel(c)}>{c === "top" ? "Najbolj dejavna" : c === "ig" ? "Izbrano z Instagrama" : resortById[c].name}</button>)}
      </div>
      {list.length ? (
        <div className={"nw-grid" + (list.length === 1 ? " single" : "")}>
          {list.map((id) => <article key={id} className="card nw-card">{head(id, "Facebook · " + FEEDS[id].page)}<FbPlugin feed={FEEDS[id]} height={list.length === 1 ? 760 : 600} compact={list.length > 1} /></article>)}
        </div>
      ) : null}
      {sel === "top" || sel === "ig" ? (
        <section className="nw-ig-sec">
          <div className="section-head"><div><p className="section-kicker">Instagram</p><h2 className="section-title">Izbrani posnetki in objave</h2></div></div>
          <div className="nw-grid">{picks.map(([id, p]) => <article key={p} className="card nw-card">{head(id, p.startsWith("reel") ? "Video" : "Objava")}<IgEmbed pick={p} /></article>)}</div>
        </section>
      ) : null}
    </div>
  );
}
