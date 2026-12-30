export function refreshedLabel(iso: string | null, now = Date.now()): string {
  if (!iso) return "Osveženo pred kratkim";
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "Osveženo pred kratkim";
  const minutes = Math.max(0, Math.round((now - then) / 60000));
  if (minutes < 1) return "Osveženo pravkar";
  if (minutes < 90) return `Osveženo pred ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `Osveženo pred ${hours} h` : `Osveženo pred ${Math.round(hours / 24)} dnevi`;
}

/** Slovenska oblika samostalnika ob številu (1, 2, 3–4, 5+). */
export function plural(count: number, one: string, two: string, few: string, many: string): string {
  const n = count % 100;
  return n === 1 ? one : n === 2 ? two : n === 3 || n === 4 ? few : many;
}

export function cameraCountLabel(count: number): string {
  return `${count} ${plural(count, "kamera", "kameri", "kamere", "kamer")}`;
}

export function normalizeSearch(value: string): string {
  return value
    .toLocaleLowerCase("sl")
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
}
