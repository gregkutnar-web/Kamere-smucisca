export type Theme = "light" | "dark";

const KEY = "smucisca:theme";

export function readTheme(): Theme {
  if (typeof window === "undefined") return "light";
  const stored = window.localStorage.getItem(KEY);
  return stored === "dark" ? "dark" : "light";
}

export function writeTheme(theme: Theme): void {
  window.localStorage.setItem(KEY, theme);
}
