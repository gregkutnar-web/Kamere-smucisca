import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { IconClose } from "./icons";

function Svg({ children, size = 20 }: { children: ReactNode; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
}
const IconUser = ({ size }: { size?: number }) => <Svg size={size}><circle cx="12" cy="8.5" r="3.75" /><path d="M4.75 19.5c.9-3.4 3.8-5.25 7.25-5.25s6.35 1.85 7.25 5.25" /></Svg>;
const IconMail = () => <Svg size={18}><rect x="3.5" y="5.5" width="17" height="13" rx="2.5" /><path d="m4.5 7.5 7.5 5.5 7.5-5.5" /></Svg>;
const IconLock = () => <Svg size={18}><rect x="5" y="10.5" width="14" height="9.5" rx="2.5" /><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" /></Svg>;
const IconEye = ({ off }: { off?: boolean }) => <Svg size={19}><path d="M2.75 12S6 5.75 12 5.75 21.25 12 21.25 12 18 18.25 12 18.25 2.75 12 2.75 12Z" /><circle cx="12" cy="12" r="2.75" />{off ? <path d="m4.5 4.5 15 15" /> : null}</Svg>;
const IconBell = () => <Svg size={19}><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15L6 16.5Z" /><path d="M10 20.5a2.2 2.2 0 0 0 4 0" /></Svg>;
const IconKey = () => <Svg size={19}><circle cx="8" cy="15" r="4" /><path d="m11 12 8.5-8.5M16 7l2.5 2.5" /></Svg>;
const IconOut = () => <Svg size={19}><path d="M10 4.5H7A2.5 2.5 0 0 0 4.5 7v10A2.5 2.5 0 0 0 7 19.5h3M15 8l4 4-4 4M19 12H9.5" /></Svg>;
const IconTrash = () => <Svg size={19}><path d="M4.5 7h15M9.5 7V5h5v2M6.5 7l.8 11.2A2 2 0 0 0 9.3 20h5.4a2 2 0 0 0 2-1.8L17.5 7M10 11v5M14 11v5" /></Svg>;
const IconInfo = () => <Svg size={16}><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8h.01" /></Svg>;
const IconCheck = ({ size = 16 }: { size?: number }) => <Svg size={size}><path d="m5 12.5 4.5 4.5L19 7.5" strokeWidth="2.4" /></Svg>;

export type AccountUser = { id: string; email: string; createdAt: string };
type AccountState = { user: AccountUser | null; deviceAlerts: number; admin?: boolean; moved?: number; skipped?: number };
type AuthTab = "login" | "register";
type Dialog = { kind: "auth"; tab: AuthTab } | { kind: "password" } | { kind: "delete" };

class ApiError extends Error {
  field?: string;
  constructor(message: string, field?: string) {
    super(message);
    this.field = field;
  }
}

async function call(path: string, body?: unknown): Promise<AccountState> {
  let response: Response;
  try {
    response = await fetch("/api/account" + path, {
      method: body === undefined ? "GET" : "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("Povezava s strežnikom ni uspela. Preverite internetno povezavo.");
  }
  const data = (await response.json().catch(() => ({}))) as Partial<AccountState> & { error?: string; field?: string };
  if (!response.ok) throw new ApiError(data.error || "Prišlo je do napake. Poskusite znova.", data.field);
  return { ...data, user: data.user ?? null, deviceAlerts: data.deviceAlerts ?? 0 };
}

function alertsWord(n: number) {
  const m = n % 100;
  return n + " " + (m === 1 ? "obvestilo" : m === 2 ? "obvestili" : m === 3 || m === 4 ? "obvestila" : "obvestil");
}

function movedText(s: AccountState) {
  let t = s.moved ? " V profil preneseno: " + alertsWord(s.moved) + "." : "";
  if (s.skipped) t += " Za smučišča, ki so že bila v profilu, smo obdržali nastavitve iz profila.";
  return t;
}

const initial = (email: string) => (email.match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase();

type Ctx = {
  user: AccountUser | null;
  ready: boolean;
  /** Poveča se ob vsaki spremembi prijave ali prenosu obvestil. */
  version: number;
  deviceAlerts: number;
  admin: boolean;
  openAuth: (tab?: AuthTab) => void;
  openDialog: (d: Dialog) => void;
  logout: () => Promise<void>;
  moveAlerts: () => Promise<void>;
  refresh: () => Promise<void>;
  goAlerts: () => void;
};
const ProfileCtx = createContext<Ctx>(null as unknown as Ctx);
export const useProfile = () => useContext(ProfileCtx);

export function ProfileProvider({ children, goAlerts }: { children: ReactNode; goAlerts: () => void }) {
  const [st, setSt] = useState<AccountState>({ user: null, deviceAlerts: 0 });
  const [ready, setReady] = useState(false);
  const [version, setVersion] = useState(0);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [toast, setToast] = useState<{ text: string; n: number } | null>(null);
  const userId = useRef<string | null>(null);
  const epoch = useRef(0);

  const say = useCallback((text: string) => setToast({ text, n: Date.now() }), []);
  const apply = useCallback((s: AccountState, bump = false) => {
    const id = s.user?.id ?? null;
    if (bump || id !== userId.current) setVersion((v) => v + 1);
    userId.current = id;
    setSt({ user: s.user, deviceAlerts: s.deviceAlerts, admin: s.admin });
  }, []);
  const commit = (s: AccountState, bump = false) => {
    epoch.current += 1;
    apply(s, bump);
  };
  const refresh = useCallback(async () => {
    const mine = epoch.current;
    try {
      const s = await call("");
      if (mine === epoch.current) apply(s);
    } catch {
      // Ob napaki ostane zadnje znano stanje.
    } finally {
      setReady(true);
    }
  }, [apply]);

  useEffect(() => {
    void refresh();
    const onVisible = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refresh]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  const openAuth = (tab: AuthTab = "login") => {
    void refresh();
    setDialog({ kind: "auth", tab });
  };
  const close = useCallback(() => setDialog(null), []);
  const logout = async () => {
    try {
      commit(await call("/logout", {}));
      say("Odjavljeni ste.");
    } catch (e) {
      say((e as Error).message);
    }
  };
  const moveAlerts = async () => {
    try {
      const s = await call("/move-alerts", {});
      commit(s, true);
      say(movedText(s).trim() || "Ni obvestil za prenos.");
    } catch (e) {
      say((e as Error).message);
    }
  };

  return (
    <ProfileCtx.Provider value={{ user: st.user, ready, version, deviceAlerts: st.deviceAlerts, admin: Boolean(st.admin), openAuth, openDialog: setDialog, logout, moveAlerts, refresh, goAlerts }}>
      {children}
      {dialog?.kind === "auth" ? (
        <AuthDialog start={dialog.tab} deviceAlerts={st.deviceAlerts} onClose={close}
          onDone={(s, tab) => { commit(s, true); close(); say((tab === "register" ? "Profil je ustvarjen." : "Prijavljeni ste.") + movedText(s)); }} />
      ) : null}
      {dialog?.kind === "password" && st.user ? (
        <PasswordDialog email={st.user.email} onClose={close} onDone={(s) => { commit(s); close(); say("Geslo je spremenjeno. Na drugih napravah ste odjavljeni."); }} />
      ) : null}
      {dialog?.kind === "delete" && st.user ? (
        <DeleteDialog email={st.user.email} onClose={close} onDone={(s) => { commit(s, true); close(); say("Profil in njegova obvestila so izbrisani."); }} />
      ) : null}
      {createPortal(<div className="pf-toast-wrap" role="status" aria-live="polite">{toast ? <div key={toast.n} className="pf-toast"><span className="pf-toast-icon"><IconCheck size={14} /></span>{toast.text}</div> : null}</div>, document.body)}
    </ProfileCtx.Provider>
  );
}

/* ---------- Gumb in meni ---------- */
export function ProfileButton() {
  const { user, openAuth, openDialog, logout, goAlerts, admin } = useProfile();
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const menuId = useId();

  const place = () => {
    const r = btn.current!.getBoundingClientRect();
    return { top: Math.max(8, r.bottom + 10), right: Math.max(12, window.innerWidth - r.right) };
  };
  const closeMenu = (focus = true) => {
    setPos(null);
    if (focus) btn.current?.focus();
  };
  const open = pos !== null && user !== null;

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true });
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !btn.current?.contains(t)) setPos(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setPos(null); btn.current?.focus(); }
    };
    const hide = () => setPos(null);
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    window.addEventListener("resize", hide);
    window.addEventListener("scroll", hide, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key);
      window.removeEventListener("resize", hide);
      window.removeEventListener("scroll", hide);
    };
  }, [open]);

  const onMenuKey = (e: ReactKeyboardEvent) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => { e.preventDefault(); items[(n + items.length) % items.length]?.focus(); };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(items.length - 1);
    else if (e.key === "Tab") closeMenu();
  };
  const item = (id: string, icon: ReactNode, label: string, fn: () => void, danger = false) => (
    <button type="button" role="menuitem" data-profile-item={id} className={"pf-item" + (danger ? " danger" : "")} onClick={() => { closeMenu(); fn(); }}>
      {icon}<span>{label}</span>
    </button>
  );

  if (!user) {
    return (
      <button ref={btn} type="button" className="icon-btn pf-btn" data-profile="guest" aria-label="Prijava v profil" aria-haspopup="dialog" onClick={() => openAuth("login")}>
        <IconUser /><span className="pf-btn-label">Prijava</span>
      </button>
    );
  }
  return (
    <>
      <button ref={btn} type="button" className="icon-btn pf-btn pf-avatar" data-profile="user" aria-label={"Moj profil: " + user.email} title={user.email}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={() => (open ? closeMenu() : setPos(place()))}>
        <span aria-hidden="true">{initial(user.email)}</span>
      </button>
      {open
        ? createPortal(
            <div ref={menu} id={menuId} className="pf-menu" style={{ top: pos!.top, right: pos!.right }} role="menu" aria-label="Moj profil" onKeyDown={onMenuKey}>
              <div className="pf-menu-head" role="presentation">
                <span className="pf-chip-avatar" aria-hidden="true">{initial(user.email)}</span>
                <span className="pf-menu-who"><small>Prijavljeni kot</small><strong>{user.email}</strong></span>
              </div>
              <div className="pf-sep" role="separator" />
              {item("alerts", <IconBell />, "Moja obvestila", goAlerts)}
              {admin ? <a className="pf-item" role="menuitem" href="/statistika" style={{ textDecoration: "none" }}>Statistika</a> : null}
              {item("password", <IconKey />, "Spremeni geslo", () => openDialog({ kind: "password" }))}
              {item("logout", <IconOut />, "Odjava", () => void logout())}
              <div className="pf-sep" role="separator" />
              {item("delete", <IconTrash />, "Izbriši profil", () => openDialog({ kind: "delete" }), true)}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

/* ---------- Okno ---------- */
function Modal({ title, badge, lead, onClose, children }: { title: string; badge: string; lead?: ReactNode; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Na zaslonih na dotik tipkovnice ne odpremo takoj.
    const touch = window.matchMedia("(pointer: coarse)").matches;
    const first = touch ? box.current : box.current?.querySelector<HTMLElement>("input:not([type=hidden]):not(.pf-hidden)");
    first?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = prev;
      if (before && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, []);
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === "Escape") { e.stopPropagation(); onClose(); return; }
    if (e.key !== "Tab" || !box.current) return;
    const els = [...box.current.querySelectorAll<HTMLElement>("button:not(:disabled), input:not([tabindex='-1']), a[href]")].filter((el) => el.tabIndex >= 0);
    const first = els[0], last = els[els.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && (document.activeElement === first || document.activeElement === box.current)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  return createPortal(
    <div className="ad-modal-backdrop al-backdrop pf-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} className="ad-modal pf-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onKeyDown={onKey}>
        <span className="al-grabber" aria-hidden="true" />
        <div className="ad-modal-top">
          <div>
            <span className="ad-badge">{badge}</span>
            <h2 id={titleId} className="ad-modal-title">{title}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Zapri okno"><IconClose /></button>
        </div>
        {lead ? <p className="ad-modal-lead pf-lead">{lead}</p> : null}
        {children}
      </div>
    </div>,
    document.body,
  );
}

type FieldProps = {
  name: string; label: string; value: string; onChange: (v: string) => void; autoComplete: string;
  type?: "email" | "password"; error?: string; hint?: string; placeholder?: string;
};
function Field({ name, label, value, onChange, autoComplete, type = "password", error, hint, placeholder }: FieldProps) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const pw = type === "password";
  const desc = error || hint ? id + "-d" : undefined;
  return (
    <div className={"pf-field" + (error ? " invalid" : "")}>
      <label htmlFor={id}>{label}</label>
      <div className="al-field pf-input">
        {pw ? <IconLock /> : <IconMail />}
        <input id={id} name={name} type={pw ? (shown ? "text" : "password") : "email"} value={value} onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete} placeholder={placeholder} required maxLength={200} aria-invalid={error ? true : undefined} aria-describedby={desc}
          autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode={pw ? undefined : "email"} />
        {pw ? (
          <button type="button" className="pf-eye" aria-label={(shown ? "Skrij geslo: " : "Pokaži geslo: ") + label} aria-pressed={shown} aria-controls={id} onClick={() => setShown((s) => !s)}>
            <IconEye off={shown} />
          </button>
        ) : null}
      </div>
      {error ? <p id={desc} className="pf-field-error" role="alert">{error}</p> : hint ? <p id={desc} className="pf-hint">{hint}</p> : null}
    </div>
  );
}

function useForm() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ message: string; field?: string } | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const fail = (message: string, field?: string) => {
    setErr({ message, field });
    if (field) form.current?.querySelector<HTMLInputElement>('input[name="' + field + '"]')?.focus();
  };
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      fail((e as Error).message, e instanceof ApiError ? e.field : undefined);
      setBusy(false);
    }
  };
  const of = (f: string) => (err?.field === f ? err.message : undefined);
  const clear = (f: string) => { if (err && (!err.field || err.field === f)) setErr(null); };
  const general = err && !err.field ? <p className="pf-error" role="alert">{err.message}</p> : null;
  return { busy, form, fail, run, of, clear, general, reset: () => setErr(null) };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/;
function checkNew(pw: string, confirm: string): [string, string] | null {
  if ([...pw].length < 8) return ["Geslo mora imeti vsaj 8 znakov.", "password"];
  if (!pw.trim()) return ["Geslo ne sme biti sestavljeno samo iz presledkov.", "password"];
  if (pw !== confirm) return ["Gesli se ne ujemata.", "confirm"];
  return null;
}

function ForgotPassword({ initialEmail, onBack }: { initialEmail: string; onBack: () => void }) {
  const [email, setEmail] = useState(initialEmail);
  const [done, setDone] = useState("");
  const f = useForm();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const mail = email.trim();
    if (!mail) return f.fail("Vpišite e-poštni naslov.", "email");
    if (!EMAIL_RE.test(mail)) return f.fail("Vpišite veljaven e-poštni naslov, na primer ime@primer.si.", "email");
    void f.run(async () => {
      const response = await fetch("/api/account/forgot", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: mail }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!response.ok) throw new ApiError(data.error || "Zahteve ni bilo mogoče poslati. Poskusite znova.");
      setDone(data.message || "Če profil s tem e-poštnim naslovom obstaja, smo poslali povezavo za ponastavitev gesla. Preverite tudi mapo z neželeno pošto.");
    });
  };
  if (done) {
    return (
      <div className="pf-form">
        <p className="pf-note" role="status"><IconInfo /><span>{done}</span></p>
        <button type="button" className="primary-btn pf-submit" onClick={onBack}>Nazaj na prijavo</button>
      </div>
    );
  }
  return (
    <form ref={f.form} className="pf-form" noValidate onSubmit={submit}>
      <p className="pf-note"><IconInfo /><span>Vpišite e-pošto profila. Če profil obstaja, pošljemo povezavo za novo geslo. Povezava velja 1 uro.</span></p>
      <Field type="email" name="email" label="E-pošta" autoComplete="username" placeholder="ime@primer.si" value={email} error={f.of("email")} onChange={(v) => { setEmail(v); f.clear("email"); }} />
      {f.general}
      <button type="submit" className="primary-btn pf-submit" disabled={f.busy}>{f.busy ? "Trenutek …" : "Pošlji povezavo"}</button>
      <button type="button" className="pf-link" onClick={onBack}>Nazaj na prijavo</button>
    </form>
  );
}

function AuthDialog({ start, deviceAlerts, onClose, onDone }: { start: AuthTab; deviceAlerts: number; onClose: () => void; onDone: (s: AccountState, tab: AuthTab) => void }) {
  const [tab, setTab] = useState<AuthTab>(start);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [move, setMove] = useState(true);
  const [forgot, setForgot] = useState(false);
  const f = useForm();
  const id = useId();
  const reg = tab === "register";

  const pick = (t: AuthTab, focus = false) => {
    if (t === tab) return;
    setTab(t); setPassword(""); setConfirm(""); f.reset();
    if (focus) document.getElementById(id + t)?.focus();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const mail = email.trim();
    if (!mail) return f.fail("Vpišite e-poštni naslov.", "email");
    if (!EMAIL_RE.test(mail)) return f.fail("Vpišite veljaven e-poštni naslov, na primer ime@primer.si.", "email");
    if (reg) {
      const bad = checkNew(password, confirm);
      if (bad) return f.fail(...bad);
    } else if (!password) return f.fail("Vpišite geslo.", "password");
    void f.run(async () => {
      const s = await call("/" + tab, { email: mail, password, ...(reg ? { confirm } : {}), moveAlerts: deviceAlerts > 0 && move });
      onDone(s, tab);
    });
  };
  const tabBtn = (t: AuthTab, label: string) => (
    <button type="button" role="tab" id={id + t} data-auth-tab={t} aria-selected={tab === t} aria-controls={id + "panel"} tabIndex={tab === t ? 0 : -1}
      className={tab === t ? "on" : ""} onClick={() => pick(t)}>{label}</button>
  );

  return (
    <Modal badge="Moj profil" title={reg ? "Ustvarite profil" : "Dobrodošli nazaj"} lead="S profilom so vaša obvestila shranjena in na voljo na telefonu in računalniku." onClose={onClose}>
      <div className="al-seg pf-tabs" role="tablist" aria-label="Prijava ali registracija"
        onKeyDown={(e) => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); pick(reg ? "login" : "register", true); } }}>
        {tabBtn("login", "Prijava")}{tabBtn("register", "Registracija")}
      </div>
      {forgot ? <ForgotPassword initialEmail={email} onBack={() => setForgot(false)} /> : <>
      <div id={id + "panel"} role="tabpanel" aria-labelledby={id + tab}>
        <form key={tab} ref={f.form} className="pf-form" noValidate onSubmit={submit}>
          <Field type="email" name="email" label="E-pošta" autoComplete="username" placeholder="ime@primer.si" value={email} error={f.of("email")} onChange={(v) => { setEmail(v); f.clear("email"); }} />
          <Field name="password" label="Geslo" autoComplete={reg ? "new-password" : "current-password"} hint={reg ? "Vsaj 8 znakov." : undefined} value={password} error={f.of("password")} onChange={(v) => { setPassword(v); f.clear("password"); }} />
          {reg ? <Field name="confirm" label="Ponovi geslo" autoComplete="new-password" value={confirm} error={f.of("confirm")} onChange={(v) => { setConfirm(v); f.clear("confirm"); }} /> : null}
          {deviceAlerts > 0 ? (
            <label className={"pf-move" + (move ? " on" : "")}>
              <input type="checkbox" name="move" checked={move} onChange={(e) => setMove(e.target.checked)} />
              <span className="al-check sm" aria-hidden="true">{move ? <IconCheck size={12} /> : null}</span>
              <span><strong>Prenesi obvestila s te naprave v profil</strong><small>Na tej napravi: {alertsWord(deviceAlerts)}</small></span>
            </label>
          ) : null}
          {f.general}
          <button type="submit" className="primary-btn pf-submit" disabled={f.busy}>{f.busy ? "Trenutek …" : reg ? "Ustvari profil" : "Prijava"}</button>
        </form>
        {reg ? (
          <p className="pf-note" role="note"><IconInfo /><span>Geslo si dobro zapomnite.</span></p>
        ) : (
          <p className="pf-note"><button type="button" className="pf-link" onClick={() => setForgot(true)}>Pozabljeno geslo?</button></p>
        )}
      </div>
      </>}
    </Modal>
  );
}

const HiddenUser = ({ email }: { email: string }) => <input className="pf-hidden" type="email" name="username" autoComplete="username" value={email} readOnly tabIndex={-1} aria-hidden="true" />;

function PasswordDialog({ email, onClose, onDone }: { email: string; onClose: () => void; onDone: (s: AccountState) => void }) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const f = useForm();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!current) return f.fail("Vpišite trenutno geslo.", "current");
    const bad = checkNew(password, confirm);
    if (bad) return f.fail(...bad);
    if (current === password) return f.fail("Novo geslo mora biti drugačno od trenutnega.", "password");
    void f.run(async () => onDone(await call("/password", { current, password, confirm })));
  };
  return (
    <Modal badge="Moj profil" title="Spremeni geslo" lead="Po spremembi ostanete prijavljeni samo na tej napravi." onClose={onClose}>
      <form ref={f.form} className="pf-form" noValidate onSubmit={submit}>
        <HiddenUser email={email} />
        <Field name="current" label="Trenutno geslo" autoComplete="current-password" value={current} error={f.of("current")} onChange={(v) => { setCurrent(v); f.clear("current"); }} />
        <Field name="password" label="Novo geslo" autoComplete="new-password" hint="Vsaj 8 znakov." value={password} error={f.of("password")} onChange={(v) => { setPassword(v); f.clear("password"); }} />
        <Field name="confirm" label="Ponovi novo geslo" autoComplete="new-password" value={confirm} error={f.of("confirm")} onChange={(v) => { setConfirm(v); f.clear("confirm"); }} />
        {f.general}
        <button type="submit" className="primary-btn pf-submit" disabled={f.busy}>{f.busy ? "Trenutek …" : "Shrani novo geslo"}</button>
      </form>
    </Modal>
  );
}

function DeleteDialog({ email, onClose, onDone }: { email: string; onClose: () => void; onDone: (s: AccountState) => void }) {
  const [password, setPassword] = useState("");
  const f = useForm();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!password) return f.fail("Za potrditev vpišite geslo.", "password");
    void f.run(async () => onDone(await call("/delete", { password })));
  };
  return (
    <Modal badge="Moj profil" title="Izbrišem profil?" onClose={onClose}
      lead={<>Profil <strong className="pf-break">{email}</strong> in vsa njegova obvestila bodo trajno izbrisani. Tega ni mogoče razveljaviti.</>}>
      <form ref={f.form} className="pf-form" noValidate onSubmit={submit}>
        <HiddenUser email={email} />
        <Field name="password" label="Za potrditev vpišite geslo" autoComplete="current-password" value={password} error={f.of("password")} onChange={(v) => { setPassword(v); f.clear("password"); }} />
        {f.general}
        <div className="pf-actions">
          <button type="button" className="hero-secondary-btn" onClick={onClose}>Prekliči</button>
          <button type="submit" className="primary-btn pf-submit pf-danger" disabled={f.busy}>{f.busy ? "Trenutek …" : "Trajno izbriši"}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------- Pasica v Mojih obvestilih ---------- */
export function ProfileBanner() {
  const { user, ready, deviceAlerts, openAuth, moveAlerts } = useProfile();
  const [busy, setBusy] = useState(false);
  if (!ready) return null;
  if (user) {
    return (
      <div className="pf-banner" data-profile-banner="user">
        <span className="pf-chip-avatar" aria-hidden="true">{initial(user.email)}</span>
        <div className="pf-banner-text"><strong>Shranjeno v profilu {user.email}</strong><span>Obvestila vidite na vseh napravah, kjer se prijavite.{deviceAlerts > 0 ? " Na tej napravi je še " + alertsWord(deviceAlerts) + " zunaj profila." : ""}</span></div>
        {deviceAlerts > 0 ? <button type="button" className="hero-secondary-btn" disabled={busy} onClick={async () => { setBusy(true); await moveAlerts(); setBusy(false); }}>Prenesi v profil</button> : null}
      </div>
    );
  }
  return (
    <div className="pf-banner" data-profile-banner="guest">
      <span className="pf-chip-avatar soft" aria-hidden="true"><IconUser /></span>
      <div className="pf-banner-text"><strong>Obvestila so shranjena samo za to napravo</strong><span>Ustvarite profil, da jih boste imeli tudi na drugih napravah.</span></div>
      <div className="pf-banner-btns">
        <button type="button" className="al-link" onClick={() => openAuth("login")}>Prijava</button>
        <button type="button" className="hero-secondary-btn" onClick={() => openAuth("register")}>Ustvari profil</button>
      </div>
    </div>
  );
}
