import { useCallback, useEffect, useId, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { useProfile } from "./Profile";
import { applyFavoriteChanges, FAVORITES_KEY, normalizeFavorites, readFavorites, readFavoriteSync, writeFavorites, writeFavoriteSync } from "@/lib/favorites";

const SNOOZE_KEY = "smucisca:favorites-profile-snooze";
const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

function snoozed() {
  try {
    const until = Number(localStorage.getItem(SNOOZE_KEY) || 0);
    return until > Date.now();
  } catch { return false; }
}
function snooze() {
  try { localStorage.setItem(SNOOZE_KEY, String(Date.now() + SNOOZE_MS)); } catch { /* shramba ni na voljo */ }
}

export const FAVORITE_EVENT = "smucisca:favorite-change";

export function FavoriteBridge({ update }: { update: Dispatch<SetStateAction<string[]>> }) {
  const { user, ready, openAuth } = useProfile();
  const userId = user?.id ?? null;
  const userRef = useRef<string | null>(userId);
  userRef.current = userId;
  const [toast, setToast] = useState("");
  const [prompt, setPrompt] = useState(false);
  const toastTimer = useRef<number | null>(null);
  const syncRef = useRef<(force?: boolean) => void>(() => {});
  const memorySnooze = useRef(false);
  const promptRef = useRef(false);
  promptRef.current = prompt;

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    let running = false;
    let again = false;

    const meta = readFavoriteSync();
    if (!userId) {
      if (meta.active) writeFavoriteSync({ ...meta, active: false });
    }

    async function sync() {
      if (cancelled) return;
      if (!userId) return;
      if (running) { again = true; return; }
      running = true;
      try {
        do {
          again = false;
          const current = readFavoriteSync();
          const sameOwner = current.owner === userId;
          const merge = current.guest;
          const changes = sameOwner ? current.pending : [];
          try {
            const response = await fetch("/api/account/favorites", {
              method: "POST",
              credentials: "same-origin",
              cache: "no-store",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ userId, merge, changes }),
            });
            if (!response.ok) throw new Error("sync");
            const data = await response.json() as { favorites?: unknown };
            if (cancelled || userRef.current !== userId) return;
            const latest = readFavoriteSync();
            const remaining = sameOwner ? latest.pending.slice(changes.length) : latest.active && latest.owner === userId ? latest.pending : [];
            // Med zahtevo dodane gostujoče izbire niso pričakovane, ker je uporabnik prijavljen.
            const remainingGuest = latest.guest.filter((id) => !merge.includes(id));
            const server = normalizeFavorites(data.favorites);
            const next = applyFavoriteChanges(
              [...remainingGuest, ...server.filter((id) => !remainingGuest.includes(id))],
              remaining,
            );
            writeFavoriteSync({ owner: userId, active: true, guest: remainingGuest, pending: remaining });
            writeFavorites(next);
            update(next);
            if (remaining.length || remainingGuest.length) again = true;
          } catch {
            if (!cancelled) {
              const latest = readFavoriteSync();
              if (latest.owner !== userId) {
                // Nova prijava: lokalne gostujoče izbire ostanejo za naslednji poskus.
                writeFavoriteSync({ ...latest });
              } else {
                writeFavoriteSync({ ...latest, active: true });
              }
            }
            break;
          }
        } while (again && !cancelled);
      } finally {
        running = false;
      }
    }

    syncRef.current = () => { void sync(); };
    void sync();
    const visible = () => { if (document.visibilityState === "visible") void sync(); };
    const online = () => { void sync(); };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", online);
    const storage = (event: StorageEvent) => {
      if (event.key === FAVORITES_KEY || event.key === null) update(readFavorites());
    };
    window.addEventListener("storage", storage);
    return () => {
      cancelled = true;
      syncRef.current = () => {};
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("online", online);
      window.removeEventListener("storage", storage);
    };
  }, [ready, userId, update]);

  useEffect(() => {
    if (userId) setPrompt(false);
  }, [userId]);

  useEffect(() => {
    const changed = (event: Event) => {
      const added = Boolean((event as CustomEvent<{ added: boolean }>).detail?.added);
      syncRef.current();
      const invite = added && ready && !userRef.current && !snoozed() && !memorySnooze.current;
      if (invite || promptRef.current) {
        setToast("");
        setPrompt(true);
        return;
      }
      setToast(added ? "Dodano med priljubljene" : "Odstranjeno");
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
      toastTimer.current = window.setTimeout(() => setToast(""), 2000);
    };
    window.addEventListener(FAVORITE_EVENT, changed);
    return () => {
      window.removeEventListener(FAVORITE_EVENT, changed);
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    };
  }, [ready]);

  const dismiss = useCallback(() => {
    snooze();
    memorySnooze.current = true;
    setPrompt(false);
  }, []);
  const register = useCallback(() => {
    snooze();
    memorySnooze.current = true;
    setPrompt(false);
    openAuth("register");
  }, [openAuth]);

  if (typeof document === "undefined") return null;
  return createPortal(<>
    <div className="favorite-toast-region" role="status" aria-live="polite">
      {toast ? <span className="favorite-toast">{toast}</span> : null}
    </div>
    {prompt && !userId ? <FavoritePrompt onDismiss={dismiss} onRegister={register} /> : null}
  </>, document.body);
}

function FavoritePrompt({ onDismiss, onRegister }: { onDismiss: () => void; onRegister: () => void }) {
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    box.current?.focus({ preventScroll: true });
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        onDismiss();
      } else if (event.key === "Tab" && box.current) {
        const buttons = [...box.current.querySelectorAll<HTMLElement>("button:not([disabled])")];
        const first = buttons[0], last = buttons[buttons.length - 1];
        if (!first) return;
        if (event.shiftKey && (document.activeElement === first || document.activeElement === box.current)) {
          event.preventDefault(); last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === box.current)) {
          event.preventDefault(); first.focus();
        }
      }
    };
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      document.body.style.overflow = previous;
      if (before && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, [onDismiss]);

  const benefits = [
    { text: "Jutranji e-mail z razmerami na vaših smučiščih", path: <><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 7 8.5 6 8.5-6"/></> },
    { text: "Opozorila za nov sneg in pršič (Powder alert)", path: <path d="M12 2v20M3.3 7l17.4 10M3.3 17 20.7 7M9 4l3 3 3-3M9 20l3-3 3 3"/> },
    { text: "Obvestilo ob 6.00, ko je napovedano sonce", path: <><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5"/></> },
    { text: "Priljubljena smučišča shranjena na vseh vaših napravah", path: <><rect x="2" y="4" width="14" height="11" rx="2"/><path d="M6 19h6M9 15v4"/><rect x="17" y="8" width="5" height="12" rx="1"/></> },
  ];

  return (
    <div className="fav-prompt-layer" onClick={(e) => { if (e.target === e.currentTarget) onDismiss(); }}>
      <div ref={box} className="fav-prompt" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <div className="fav-prompt-heart" aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M12 20s-7-4.4-7-9.2C5 8 6.8 6.2 9.1 6.2c1.3 0 2.4.6 2.9 1.6.5-1 1.6-1.6 2.9-1.6 2.3 0 4.1 1.8 4.1 4.6C19 15.6 12 20 12 20Z"/></svg>
        </div>
        <h2 id={titleId}>Shrani priljubljene in prejemaj obvestila</h2>
        <p className="fav-prompt-lead">Smučišče je shranjeno v tem brskalniku. S profilom ga boste imeli vedno pri roki, obvestila pa lahko vklopite po želji.</p>
        <ul>
          {benefits.map((b) => (
            <li key={b.text}>
              <span className="fav-prompt-icon" aria-hidden="true"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{b.path}</svg></span>
              <span>{b.text}</span>
            </li>
          ))}
        </ul>
        <div className="fav-prompt-actions">
          <button type="button" className="fav-prompt-primary" onClick={onRegister}>Ustvari profil</button>
          <button type="button" className="fav-prompt-secondary" onClick={onDismiss}>Ne zdaj</button>
        </div>
      </div>
    </div>
  );
}
