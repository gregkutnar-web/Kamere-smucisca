import { cameraById, resortById } from "./catalog";

const KEY = "smucisca:favorites";

export function readFavorites(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && Boolean(cameraById[item] || resortById[item]));
  } catch {
    return [];
  }
}

export function writeFavorites(ids: string[]): void {
  window.localStorage.setItem(KEY, JSON.stringify(ids));
}
