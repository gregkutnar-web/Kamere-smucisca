export function refreshedLabel(iso: string | null, now = Date.now()): string {
  if (!iso) return "Osveženo pred kratkim";
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "Osveženo pred kratkim";
  const minutes = Math.max(0, Math.round((now - then) / 60000));
  if (minutes < 1) return "Osveženo pravkar";
  return `Osveženo pred ${minutes} min`;
}

export function cameraCountLabel(count: number): string {
  if (count === 1) return "1 kamera";
  if (count === 2) return "2 kameri";
  if (count === 3 || count === 4) return `${count} kamere`;
  return `${count} kamer`;
}

export function normalizeSearch(value: string): string {
  return value
    .toLocaleLowerCase("sl")
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
}
