import { cameraById, resortById } from "./catalog";

export const FAVORITES_KEY = "smucisca:favorites";
const SYNC_KEY = "smucisca:favorites-sync";
export type FavoriteChange = { resort: string; on: boolean };
export type FavoriteSync = { owner: string | null; active: boolean; guest: string[]; pending: FavoriteChange[] };

export function favoriteResortId(id: string): string | null {
  if (cameraById[id]) return cameraById[id].resortId;
  if (resortById[id]) return id;
  return null;
}

export function normalizeFavorites(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const out: string[] = [];
  for (const id of ids) {
    if (typeof id !== "string") continue;
    const resort = favoriteResortId(id);
    if (resort && !out.includes(resort)) out.push(resort);
  }
  return out;
}

export function readFavorites(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(FAVORITES_KEY);
    return raw ? normalizeFavorites(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

export function writeFavorites(ids: string[]): void {
  try { window.localStorage.setItem(FAVORITES_KEY, JSON.stringify(ids)); } catch { /* shramba ni na voljo */ }
}

export function readFavoriteSync(): FavoriteSync {
  try {
    const raw = JSON.parse(localStorage.getItem(SYNC_KEY) || "null") as Partial<FavoriteSync> | null;
    if (raw && typeof raw === "object") {
      return {
        owner: typeof raw.owner === "string" ? raw.owner : null, active: raw.active === true,
        guest: normalizeFavorites(raw.guest),
        pending: Array.isArray(raw.pending) ? raw.pending.filter((c) => c && typeof c.resort === "string" && typeof c.on === "boolean") : [],
      };
    }
  } catch { /* shramba ni na voljo */ }
  // Pred uvedbo usklajevanja so bile priljubljene shranjene samo v brskalniku.
  return { owner: null, active: false, guest: readFavorites(), pending: [] };
}

export function writeFavoriteSync(sync: FavoriteSync): void {
  try { localStorage.setItem(SYNC_KEY, JSON.stringify(sync)); } catch { /* shramba ni na voljo */ }
}

export function applyFavoriteChanges(ids: string[], changes: FavoriteChange[]): string[] {
  let out = [...ids];
  for (const c of changes) {
    out = out.filter((id) => id !== c.resort);
    if (c.on) out.unshift(c.resort);
  }
  return out;
}
