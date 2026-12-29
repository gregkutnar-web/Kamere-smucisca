import type { MouseEvent } from "react";
import type { Theme } from "@/lib/theme";

/**
 * Stikalo za svetli/temni način v obliki drsnika (kot v navdihu):
 * svetlo = gumb s soncem na levi, temno = gumb z luno na desni.
 * Sonce (krog + 8 žarkov) se ob preklopu v temno zavrti v smeri urinega kazalca
 * in se z masko spremeni v polmesec; luna se nazaj zavrti v nasprotni smeri.
 */
export function ThemeToggle({ theme, onToggle }: { theme: Theme; onToggle: (event: MouseEvent<HTMLButtonElement>) => void }) {
  return (
    <button
      type="button"
      className="theme-toggle"
      data-theme-state={theme}
      role="switch"
      aria-checked={theme === "dark"}
      onClick={onToggle}
      aria-label={theme === "light" ? "Vklopi temni način" : "Vklopi svetli način"}
    >
      <span className="theme-knob" aria-hidden="true">
        <svg className="theme-icon" width="20" height="20" viewBox="0 0 24 24" fill="none">
          <g className="theme-icon-rotor">
            <defs>
              <mask id="theme-moon-mask" maskUnits="userSpaceOnUse" x="-6" y="-6" width="36" height="36">
                <rect x="-6" y="-6" width="36" height="36" fill="#fff" />
                <circle className="theme-icon-cut" cx="12" cy="12" r="6.2" fill="#000" />
              </mask>
            </defs>
            <circle className="theme-icon-core" cx="12" cy="12" r="6.2" fill="currentColor" mask="url(#theme-moon-mask)" />
            <g className="theme-icon-rays" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="M12 1.6v2.2" />
              <path d="M12 20.2v2.2" />
              <path d="M1.6 12h2.2" />
              <path d="M20.2 12h2.2" />
              <path d="M4.65 4.65l1.55 1.55" />
              <path d="M17.8 17.8l1.55 1.55" />
              <path d="M19.35 4.65L17.8 6.2" />
              <path d="M6.2 17.8l-1.55 1.55" />
            </g>
          </g>
        </svg>
      </span>
    </button>
  );
}

type ViewTransitionLike = { ready: Promise<void>; finished: Promise<void> };
type DocWithVT = Document & { startViewTransition?: (cb: () => void) => ViewTransitionLike };

/**
 * Izračuna središče gumba PO premiku na drugo stran drsnika.
 */
export function nextKnobCenter(button: HTMLElement, next: Theme): { x: number; y: number } {
  const knob = button.querySelector<HTMLElement>(".theme-knob");
  const track = button.getBoundingClientRect();
  if (!knob) return { x: track.left + track.width / 2, y: track.top + track.height / 2 };
  const k = knob.getBoundingClientRect();
  const style = window.getComputedStyle(button);
  const padL = parseFloat(style.paddingLeft) || 0;
  const padR = parseFloat(style.paddingRight) || 0;
  const borderL = parseFloat(style.borderLeftWidth) || 0;
  const borderR = parseFloat(style.borderRightWidth) || 0;
  const x = next === "dark" ? track.right - borderR - padR - k.width / 2 : track.left + borderL + padL + k.width / 2;
  return { x, y: k.top + k.height / 2 };
}

export function supportsThemeReveal(): boolean {
  const doc = document as DocWithVT;
  return typeof doc.startViewTransition === "function" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}


type PopoverEl = HTMLElement & { showPopover?: () => void; hidePopover?: () => void };

/**
 * Med prehodom je stran "posnetek", zato se ikona na stikalu ne bi mogla preoblikovati.
 * Čez stikalo zato za čas prehoda položimo njegovo živo kopijo, na kateri se gumb
 * premakne in se sonce/luna preoblikujeta z običajnimi CSS prehodi.
 */
function mountLiveOverlay(button: HTMLElement): (() => void) | null {
  if (typeof (button as PopoverEl).showPopover !== "function") return null;
  const rect = button.getBoundingClientRect();
  const clone = button.cloneNode(true) as PopoverEl;
  clone.removeAttribute("id");
  clone.setAttribute("popover", "manual");
  clone.setAttribute("aria-hidden", "true");
  clone.setAttribute("tabindex", "-1");
  clone.classList.add("theme-toggle-overlay");
  clone.querySelectorAll("[id]").forEach((el) => {
    const old = el.getAttribute("id")!;
    const next = old + "-overlay";
    el.setAttribute("id", next);
    clone.querySelectorAll("[mask]").forEach((m) => {
      if (m.getAttribute("mask") === "url(#" + old + ")") m.setAttribute("mask", "url(#" + next + ")");
    });
  });
  const cs = window.getComputedStyle(button);
  clone.style.position = "fixed";
  clone.style.margin = "0";
  clone.style.inset = "auto";
  clone.style.left = rect.left + "px";
  clone.style.top = rect.top + "px";
  clone.style.width = rect.width + "px";
  clone.style.height = rect.height + "px";
  clone.style.background = cs.backgroundColor;
  clone.style.pointerEvents = "none";
  document.body.appendChild(clone);
  try {
    clone.showPopover!();
  } catch {
    clone.remove();
    return null;
  }
  button.classList.add("theme-toggle-source");
  return () => {
    try {
      clone.hidePopover?.();
    } catch {}
    clone.remove();
    button.classList.remove("theme-toggle-source");
  };
}

let running: ViewTransitionLike | null = null;

/**
 * Krožni razkritje novega načina iz središča gumba na njegovem NOVEM položaju.
 * Uporabi View Transitions; update() mora sinhrono (flushSync) spremeniti temo.
 */
export function revealTheme(origin: { x: number; y: number }, next: "light" | "dark", update: () => void): void {
  const doc = document as DocWithVT;
  if (!supportsThemeReveal() || !doc.startViewTransition) {
    update();
    return;
  }
  if (running) {
    // Prejšnji prehod še teče: samo preklopi brez animacije.
    update();
    return;
  }
  const root = document.documentElement;
  const button = document.querySelector<HTMLElement>(".theme-toggle:not(.theme-toggle-overlay)");
  const removeOverlay = button ? mountLiveOverlay(button) : null;
  root.classList.add("theme-revealing", next === "dark" ? "theme-to-dark" : "theme-to-light");
  const vt = doc.startViewTransition.call(doc, update);
  running = vt;
  const { x, y } = origin;
  const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
  vt.ready
    .then(() => {
      root.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${Math.ceil(radius) + 2}px at ${x}px ${y}px)`] },
        { duration: 500, easing: "cubic-bezier(0.22, 1, 0.36, 1)", pseudoElement: "::view-transition-new(root)" },
      );
    })
    .catch(() => undefined);
  vt.finished
    .catch(() => undefined)
    .finally(() => {
      root.classList.remove("theme-revealing", "theme-to-dark", "theme-to-light");
      removeOverlay?.();
      if (running === vt) running = null;
    });
}
