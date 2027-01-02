import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import { resortById } from "@/lib/catalog";
import { plural } from "@/lib/format";
import {
  EMPTY_HOME_FILTERS, HOME_COUNTRIES, HOME_KINDS, homeCountry, homeRegions, homeResorts,
  selectCountry, selectRegion, type HomeFilters,
} from "@/lib/home-filters";
import { Sheet } from "./Events";
import { IconSearch } from "./icons";

type Props = {
  filters: HomeFilters;
  onChange: Dispatch<SetStateAction<HomeFilters>>;
  query: string;
  onQueryChange: (query: string) => void;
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

export function HomeFilterBar({ filters, onChange, query, onQueryChange, resortCount, cameraCount, layout, onLayoutChange }: Props) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const regions = homeRegions(filters.country);
  const options = homeResorts(filters);

  function remove(key: keyof HomeFilters) {
    onChange((f) => {
      if (key === "country") return { ...f, country: null, region: null, resort: null };
      if (key === "kind") return { ...f, kind: "all" };
      return { ...f, [key]: null };
    });
  }

  const chips: { key: keyof HomeFilters; label: string }[] = [];
  if (filters.country) chips.push({ key: "country", label: HOME_COUNTRIES.find((c) => c.id === filters.country)!.label });
  if (filters.region) chips.push({ key: "region", label: regions.find((r) => r.id === filters.region)?.label ?? filters.region });
  if (filters.resort && resortById[filters.resort]) chips.push({ key: "resort", label: resortById[filters.resort].name });
  if (filters.kind !== "all") chips.push({ key: "kind", label: HOME_KINDS.find((k) => k.id === filters.kind)!.label });
  const count = chips.length;

  return (
    <div className="hf">
      <div className="hf-row">
        <div className="hf-search">
          <IconSearch />
          <input
            ref={search}
            type="search"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
            placeholder="Poišči smučišče"
            aria-label="Iskanje v seznamu kamer"
            enterKeyHint="search"
            autoComplete="off"
          />
          {query ? (
            <button type="button" className="hf-search-clear" aria-label="Počisti iskanje" onClick={() => { onQueryChange(""); search.current?.focus(); }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
            </button>
          ) : null}
        </div>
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
                if (count === 1) button.current?.focus({ preventScroll: true });
                remove(chip.key);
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
            <button type="button" className="dg-clear" onClick={() => onChange({ ...EMPTY_HOME_FILTERS })} disabled={!count}>Počisti</button>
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

          <label className="dg-select">
            <span>Smučišče</span>
            <select value={filters.resort ?? ""} onChange={(e) => {
              const value = e.target.value || null;
              onChange((f) => ({ ...f, resort: value }));
            }}>
              <option value="">Vsa smučišča</option>
              {HOME_COUNTRIES.map((c) => {
                const group = options.filter((r) => homeCountry(r) === c.id);
                if (!group.length) return null;
                const items = group.map((r) => <option key={r.id} value={r.id}>{r.name}</option>);
                return filters.country ? items : <optgroup key={c.id} label={c.label}>{items}</optgroup>;
              })}
            </select>
          </label>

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
