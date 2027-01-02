import { useEffect, useRef, useState } from "react";

export type LocationSource = "geo" | "place" | "approx";
export type SavedPlace = { name: string; lat: number; lng: number; detail?: string; source?: LocationSource; estimated?: boolean };
type ErrorKind = "denied" | "unavailable" | "timeout" | "unsupported";
type Permission = "granted" | "denied" | "prompt" | "unknown";
export type Device = "android" | "ios" | "desktop";

const PREFS_KEY = "smucisca:top10";
const CHOICE_KEY = "smucisca:lokacija-izbira";
let approxPromise: Promise<SavedPlace | null> | null = null;

export function rememberLocationChoice(choice: LocationSource | "none"): void {
  try { localStorage.setItem(CHOICE_KEY, choice); } catch { /* shramba ni na voljo */ }
}

export function readLocationChoice(): string | null {
  try { return localStorage.getItem(CHOICE_KEY); } catch { return null; }
}

export function loadApproximate(): Promise<SavedPlace | null> {
  if (!approxPromise) {
    approxPromise = fetch("/api/location", { credentials: "same-origin" })
      .then(async (r) => {
        if (!r.ok) return null;
        const d = (await r.json()) as { place?: { name: string; lat: number; lng: number }; estimated?: boolean };
        const p = d.place;
        if (!p || typeof p.name !== "string" || !Number.isFinite(p.lat) || !Number.isFinite(p.lng)) return null;
        return { name: p.name, lat: p.lat, lng: p.lng, source: "approx" as const, estimated: d.estimated !== false };
      })
      .catch(() => null)
      .then((p) => { if (!p) approxPromise = null; return p; });
  }
  return approxPromise;
}

function storedPrefs(): { place?: SavedPlace | null; radius?: number | null } | null {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? JSON.parse(raw) as { place?: SavedPlace | null; radius?: number | null } : null;
  } catch { return null; }
}

/** Ob prvem obisku predizbere približen kraj, ne da bi vprašal za dovoljenje. */
export function useApproximateDefault(apply: (place: SavedPlace) => void): void {
  const ref = useRef(apply);
  ref.current = apply;
  useEffect(() => {
    let cancelled = false;
    const eligible = () => {
      const p = storedPrefs();
      return !p?.place && readLocationChoice() !== "none";
    };
    if (!eligible()) return;
    void loadApproximate().then((place) => {
      if (cancelled || !place || !eligible()) return;
      ref.current(place);
      if (!readLocationChoice()) rememberLocationChoice("approx");
    });
    return () => { cancelled = true; };
  }, []);
}

export function detectDevice(): Device {
  if (typeof navigator === "undefined") return "desktop";
  const ua = navigator.userAgent || "";
  if (/android/i.test(ua)) return "android";
  if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
  return "desktop";
}

export function useGeolocation(onFound: (coords: { lat: number; lng: number }) => void) {
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState<ErrorKind | null>(null);
  const [permission, setPermission] = useState<Permission>("unknown");
  const found = useRef(onFound);
  found.current = onFound;
  const alive = useRef(true);
  const busy = useRef(false);
  const permissionRef = useRef<Permission>("unknown");

  useEffect(() => {
    alive.current = true;
    let status: PermissionStatus | null = null;
    const update = () => {
      if (!status || !alive.current) return;
      const state = status.state as Permission;
      const previous = permissionRef.current;
      permissionRef.current = state;
      setPermission(state);
      // Uporabnik je dovoljenje medtem spremenil v nastavitvah brskalnika.
      if (previous === "denied" && state !== "denied") setError((e) => (e === "denied" ? null : e));
    };
    try {
      if (navigator.permissions?.query) {
        navigator.permissions.query({ name: "geolocation" as PermissionName }).then((s) => {
          if (!alive.current) return;
          status = s;
          update();
          if (s.addEventListener) s.addEventListener("change", update);
          else s.onchange = update;
        }).catch(() => undefined);
      }
    } catch { /* Permissions API ni podprt */ }
    return () => {
      alive.current = false;
      if (status) {
        if (status.removeEventListener) status.removeEventListener("change", update);
        else status.onchange = null;
      }
    };
  }, []);

  /** Pokliči neposredno v obdelavi klika, brez predhodnega await. */
  function locate() {
    if (busy.current) return;
    if (!navigator.geolocation || window.isSecureContext === false) {
      setError("unsupported");
      return;
    }
    busy.current = true;
    setLocating(true);
    setError(null);
    const done = () => { busy.current = false; if (alive.current) setLocating(false); };

    const attempt = (retry: boolean) => {
      try {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            done();
            if (!alive.current) return;
            setPermission("granted");
            permissionRef.current = "granted";
            rememberLocationChoice("geo");
            found.current({ lat: pos.coords.latitude, lng: pos.coords.longitude });
          },
          (err) => {
            if (!alive.current) { busy.current = false; return; }
            if (err.code === 1) {
              done();
              // Permissions API lahko po zavrnitvi še ni posodobljen.
              setError("denied");
              return;
            }
            if (!retry) { attempt(true); return; }
            done();
            setError(err.code === 3 ? "timeout" : "unavailable");
          },
          retry
            ? { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
            : { enableHighAccuracy: false, timeout: 8000, maximumAge: 10 * 60_000 },
        );
      } catch {
        done();
        if (alive.current) setError("unavailable");
      }
    };
    attempt(false);
  }

  const shown: ErrorKind | null = error ?? (!locating && permission === "denied" ? "denied" : null);
  return { locate, locating, error: shown, permission, clear: () => setError(null) };
}

export type GeolocationState = ReturnType<typeof useGeolocation>;
