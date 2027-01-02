import { useId, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { resortById, resortSearchText } from "@/lib/catalog";
import type { Resort } from "@/lib/types";
import { findClosedResorts } from "@/lib/closed-resorts";
import { ClosedResorts } from "./ClosedResorts";
import { normalizeSearch, plural } from "@/lib/format";
import {
  EMPTY_HOME_FILTERS, HOME_COUNTRIES, HOME_KINDS, homeRegions, homeResorts,
  selectCountry, selectRegion, type HomeFilters,
} from "@/lib/home-filters";
import { Sheet } from "./Events";
import { IconSearch } from "./icons";

type Props = {
  filters: HomeFilters;
  onChange: Dispatch<SetStateAction<HomeFilters>>;
  query: string;
  resortCount: number;
  cameraCount: number;
  layout: HomeLayout;
  onLayoutChange: (layout: HomeLayout) => void;
};

export type HomeLayout = "list" | "grid";
export const HOME_LAYOUT_KEY = "smucisca:kamere:prikaz";
export function readHomeLayout(): HomeLayout {
  try { return window.localStorage.getItem(HOME_LAYOUT_KEY) === "grid" ? "grid" : "list"; }
  catch { return "list"; }
}

function resortsLabel(n: number) {
  return n + " " + plural(n, "smučišče", "smučišči", "smučišča", "smučišč");
}

export function HomeFilterBar({ filters, onChange, query, resortCount, cameraCount, layout, onLayoutChange }: Props) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [pickerReset, setPickerReset] = useState(0);
  const regions = homeRegions(filters.country);
  const options = homeResorts(filters);

  const chips: { key: string; label: string; remove: () => void }[] = [];
  if (filters.country) chips.push({ key: "country", label: HOME_COUNTRIES.find((c) => c.id === filters.country)!.label,
    remove: () => onChange((f) => ({ ...f, country: null, region: null, resorts: [] })) });
  if (filters.region) chips.push({ key: "region", label: regions.find((r) => r.id === filters.region)?.label ?? filters.region,
    remove: () => onChange((f) => ({ ...f, region: null })) });
  for (const id of filters.resorts) {
    if (resortById[id]) chips.push({ key: "resort:" + id, label: resortById[id].name,
      remove: () => onChange((f) => ({ ...f, resorts: f.resorts.filter((item) => item !== id) })) });
  }
  if (filters.kind !== "all") chips.push({ key: "kind", label: HOME_KINDS.find((k) => k.id === filters.kind)!.label,
    remove: () => onChange((f) => ({ ...f, kind: "all" })) });
  const count = (filters.country ? 1 : 0) + (filters.region ? 1 : 0) + (filters.resorts.length ? 1 : 0) + (filters.kind !== "all" ? 1 : 0);

  return (
    <div className="hf">
      <div className="hf-row">
        <div className="hf-quick" role="group" aria-label="Hitra izbira države">
          {HOME_COUNTRIES.map((c) => (
            <button key={c.id} type="button" className={"dg-option" + (filters.country === c.id ? " on" : "")}
              aria-pressed={filters.country === c.id}
              onClick={() => onChange((f) => selectCountry(f, f.country === c.id ? null : c.id))}>{c.label}</button>
          ))}
        </div>
        <div className="hf-layout" role="group" aria-label="Prikaz kamer">
          <button type="button" className={layout === "list" ? "on" : ""} aria-pressed={layout === "list"} aria-label="Seznam" title="Seznam" onClick={() => onLayoutChange("list")}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="6" rx="1.5"/><rect x="4" y="14" width="16" height="6" rx="1.5"/></svg>
          </button>
          <button type="button" className={layout === "grid" ? "on" : ""} aria-pressed={layout === "grid"} aria-label="Mreža, 2 v vrsto" title="Mreža, 2 v vrsto" onClick={() => onLayoutChange("grid")}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="4" width="6.5" height="6.5" rx="1.3"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.3"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.3"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.3"/></svg>
          </button>
        </div>
        <button ref={button} type="button" className={"dg-filter-button hf-button" + (count ? " on" : "")}
          aria-haspopup="dialog" aria-expanded={open}
          aria-label={count ? "Filtri, aktivni: " + count : "Filtri po državi, regiji, smučišču in vrsti kamere"}
          onClick={() => {
            if (button.current) setAnchor(button.current.getBoundingClientRect());
            setOpen(true);
          }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></svg>
          <span className="hf-button-label">Filtri</span>
          {count ? <span className="dg-filter-count">{count}</span> : null}
        </button>
      </div>

      {count ? (
        <div className="hf-active" role="group" aria-label="Aktivni filtri">
          {chips.map((chip) => (
            <button key={chip.key} type="button" className="hf-active-chip" aria-label={"Odstrani filter: " + chip.label}
              onClick={() => {
                if (chips.length === 1) button.current?.focus({ preventScroll: true });
                chip.remove();
              }}>
              <span>{chip.label}</span>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
            </button>
          ))}
        </div>
      ) : null}

      {open ? (
        <Sheet onClose={() => setOpen(false)} title="Filtri" popoverAt={anchor ?? button.current?.getBoundingClientRect() ?? null}
          className="hf-sheet"
          footer={<>
            <button type="button" className="dg-clear" onClick={() => { onChange({ ...EMPTY_HOME_FILTERS, resorts: [] }); setPickerReset((n) => n + 1); }} disabled={!count}>Počisti</button>
            <button type="button" className="dg-done" onClick={() => setOpen(false)}>Prikaži {resortsLabel(resortCount)}</button>
          </>}>
          <fieldset className="dg-fieldset">
            <legend>Država</legend>
            <div className="dg-country-options hf-countries">
              <button type="button" className={"dg-option" + (!filters.country ? " on" : "")} aria-pressed={!filters.country}
                onClick={() => onChange((f) => selectCountry(f, null))}>Vse države</button>
              {HOME_COUNTRIES.map((c) => (
                <button key={c.id} type="button" className={"dg-option" + (filters.country === c.id ? " on" : "")}
                  aria-pressed={filters.country === c.id} onClick={() => onChange((f) => selectCountry(f, c.id))}>{c.label}</button>
              ))}
            </div>
          </fieldset>

          {filters.country ? (
            <fieldset className="dg-fieldset">
              <legend>Regija</legend>
              <div className="dg-country-options">
                <button type="button" className={"dg-option" + (!filters.region ? " on" : "")} aria-pressed={!filters.region}
                  onClick={() => onChange((f) => selectRegion(f, null))}>Vse regije</button>
                {regions.map((r) => (
                  <button key={r.id} type="button" className={"dg-option" + (filters.region === r.id ? " on" : "")}
                    aria-pressed={filters.region === r.id} onClick={() => onChange((f) => selectRegion(f, r.id))}>{r.label}</button>
                ))}
              </div>
            </fieldset>
          ) : null}

          <ResortPicker key={pickerReset} filters={filters} onChange={onChange} options={options} />

          <fieldset className="dg-fieldset">
            <legend>Vrsta kamere</legend>
            <div className="dg-country-options hf-countries">
              {HOME_KINDS.map((k) => (
                <button key={k.id} type="button" className={"dg-option" + (filters.kind === k.id ? " on" : "")}
                  aria-pressed={filters.kind === k.id} onClick={() => onChange((f) => ({ ...f, kind: k.id }))}>{k.label}</button>
              ))}
            </div>
          </fieldset>

          <p className="hf-count" role="status" aria-live="polite">
            {resortsLabel(resortCount)} · {cameraCount} {plural(cameraCount, "kamera", "kameri", "kamere", "kamer")}
            {query.trim() ? " za iskanje »" + query.trim() + "«" : ""}
          </p>
        </Sheet>
      ) : null}
    </div>
  );
}

function CloseIcon() {
  return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>;
}

function ResortPicker({ filters, onChange, options }: {
  filters: HomeFilters;
  onChange: Dispatch<SetStateAction<HomeFilters>>;
  options: Resort[];
}) {
  const [text, setText] = useState("");
  const inputId = useId();
  const titleId = useId();
  const terms = normalizeSearch(text.trim()).split(/\s+/).filter(Boolean);
  const matching = options.filter((r) => {
    const haystack = normalizeSearch(resortSearchText(r) + " " + r.id.replace(/-/g, " "));
    return terms.every((term) => haystack.includes(term));
  });
  const closed = findClosedResorts(text);

  return (
    <div className="hf-picker" role="group" aria-labelledby={titleId}>
      <div className="hf-picker-head">
        <span id={titleId}>Smučišča</span>
        <button type="button" className="hf-picker-clear" aria-label="Počisti izbrana smučišča"
          disabled={!filters.resorts.length && !text}
          onClick={() => { onChange((f) => ({ ...f, resorts: [] })); setText(""); }}>Počisti</button>
      </div>
      {filters.resorts.length ? (
        <div className="hf-picker-selected" role="group" aria-label="Izbrana smučišča">
          {filters.resorts.map((id) => (
            <button key={id} type="button" className="hf-active-chip" aria-label={"Odstrani smučišče: " + resortById[id].name}
              onClick={() => onChange((f) => ({ ...f, resorts: f.resorts.filter((item) => item !== id) }))}>
              <span>{resortById[id].name}</span><CloseIcon />
            </button>
          ))}
        </div>
      ) : null}
      <label className="hf-search" htmlFor={inputId}>
        <IconSearch />
        <input id={inputId} type="search" value={text} onChange={(e) => setText(e.target.value)}
          placeholder="Vpiši ime smučišča" aria-label="Iskanje smučišč v filtrih"
          autoComplete="off" enterKeyHint="done"
          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
      </label>
      <ClosedResorts items={closed} />
      <div className="hf-picker-list">
        {matching.map((r) => {
          const checked = filters.resorts.includes(r.id);
          return (
            <label key={r.id} className={"hf-picker-item" + (checked ? " on" : "")}>
              <input type="checkbox" checked={checked} onChange={() => onChange((f) => ({
                ...f,
                resorts: f.resorts.includes(r.id) ? f.resorts.filter((id) => id !== r.id) : [...f.resorts, r.id],
              }))} />
              <span>{r.name}</span>
              <small>{r.regionLabel}</small>
            </label>
          );
        })}
        {!matching.length ? <p className="hf-picker-empty">Ni smučišč s tem imenom.</p> : null}
      </div>
    </div>
  );
}
