"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { cameras, FILTERS, resortById, resorts } from "@/lib/catalog";
import { cameraCountLabel, normalizeSearch } from "@/lib/format";
import { resortUrl } from "@/lib/resorts";
import type { FilterId } from "@/lib/types";
import { IconArrowRight, IconClose, IconSearch } from "./icons";

type Slide = {
  webp: string;
  jpg: string;
  alt: string;
  position: string;
  mobilePosition: string;
};

const SLIDES: Slide[] = [
  {
    webp: "/images/hero-1.webp",
    jpg: "/images/hero-1.jpg",
    alt: "Zasneženi alpski vrhovi in smučarske sledi pod jasnim modrim nebom",
    position: "center 58%",
    mobilePosition: "62% 55%",
  },
  {
    webp: "/images/hero-2.webp",
    jpg: "/images/hero-2.jpg",
    alt: "Sveže urejena smučarska proga pod temno modrim nebom s soncem",
    position: "center 52%",
    mobilePosition: "55% 50%",
  },
  {
    webp: "/images/hero-3.webp",
    jpg: "/images/hero-3.jpg",
    alt: "Sedežnica na Voglu ob sončnem zahodu s pogledom na Triglav in Julijske Alpe",
    position: "center 58%",
    mobilePosition: "50% 56%",
  },
];

const INTERVAL_MS = 6500;

const POPULAR_RESORT_IDS = ["krvavec", "vogel", "rogla", "kranjska-gora", "kanin", "soriska-planina"] as const;

type Props = {
  query: string;
  onQueryChange: (value: string) => void;
  onSubmitSearch: () => void;
  onOpenResort: (slug: string) => void;
  filter: FilterId;
  onFilterChange: (filter: FilterId) => void;
  actions: ReactNode;
};

export function PhotoHeader({ query, onQueryChange, onSubmitSearch, onOpenResort, filter, onFilterChange, actions }: Props) {
  const [active, setActive] = useState(0);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const [paused, setPaused] = useState(false);
  const [cycle, setCycle] = useState(0);
  const [narrow, setNarrow] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 520px)");
    const update = () => setNarrow(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (paused) return;
    const id = window.setInterval(() => {
      if (document.hidden) return;
      setActive((value) => (value + 1) % SLIDES.length);
    }, INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [paused, cycle]);

  useEffect(() => {
    function onPointerDown(event: PointerEvent) {
      if (!wrapRef.current) return;
      if (!wrapRef.current.contains(event.target as Node)) {
        setFocused(false);
        setHighlight(-1);
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, []);

  const needle = normalizeSearch(query.trim());

  const results = useMemo(() => {
    if (!needle) return [];
    return resorts
      .map((resort) => {
        const resortHit = normalizeSearch(resort.name + " " + resort.regionLabel + " " + resort.id.replace(/-/g, " ")).includes(needle);
        const resortCameras = cameras.filter((camera) => camera.resortId === resort.id);
        const cameraHits = resortCameras.filter((camera) =>
          normalizeSearch(camera.title + " " + camera.view + " " + camera.source).includes(needle),
        );
        const count = resortHit ? resortCameras.length : cameraHits.length;
        return { resort, count, hit: resortHit || cameraHits.length > 0 };
      })
      .filter((item) => item.hit)
      .slice(0, 6);
  }, [needle]);

  const matchingFilters = useMemo(() => {
    if (!needle) return [];
    return FILTERS.filter((item) => item.id !== "all" && normalizeSearch(item.label).includes(needle));
  }, [needle]);

  const matchingCameras = useMemo(() => {
    if (!needle) return 0;
    return cameras.filter((camera) => {
      const resort = resortById[camera.resortId];
      if (!resort) return false;
      return normalizeSearch(camera.title + " " + camera.view + " " + resort.name + " " + resort.regionLabel + " " + camera.source).includes(needle);
    }).length;
  }, [needle]);

  const popularResorts = useMemo(
    () => POPULAR_RESORT_IDS.map((id) => resortById[id]).filter((resort) => Boolean(resort)),
    [],
  );

  const showDropdown = focused && !dismissed;
  const showSuggestions = showDropdown && needle.length === 0;

  function choose(index: number) {
    setActive(index);
    setCycle((value) => value + 1);
  }

  function closeDropdown() {
    setDismissed(true);
    setHighlight(-1);
  }

  function applyFilter(next: FilterId) {
    onFilterChange(next);
    if (query) onQueryChange("");
    closeDropdown();
    inputRef.current?.blur();
    window.setTimeout(() => onSubmitSearch(), 40);
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (needle && highlight >= 0 && results[highlight]) {
      const slug = results[highlight].resort.id;
      setFocused(false);
      onOpenResort(slug);
      return;
    }
    closeDropdown();
    inputRef.current?.blur();
    onSubmitSearch();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      closeDropdown();
      inputRef.current?.blur();
      return;
    }
    if (!showDropdown || !needle || results.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlight((value) => (value + 1) % results.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlight((value) => (value <= 0 ? results.length - 1 : value - 1));
    }
  }

  function handleResortClick(event: MouseEvent<HTMLAnchorElement>, slug: string) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setFocused(false);
    setHighlight(-1);
    onOpenResort(slug);
  }

  return (
    <section
      className="photo-header"
      aria-label="Smučišča — uvod"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div className="photo-header-media" aria-hidden="true">
        {SLIDES.map((slide, index) => (
          <picture
            key={slide.webp}
            className={"photo-header-slide " + (index === active ? "active" : "")}
          >
            <source srcSet={slide.webp} type="image/webp" />
            <img
              src={slide.jpg}
              alt=""
              width={2000}
              height={1333}
              decoding={index === 0 ? "sync" : "async"}
              loading={index === 0 ? "eager" : "lazy"}
              fetchPriority={index === 0 ? "high" : "low"}
              style={{
                ["--pos" as string]: slide.position,
                ["--pos-mobile" as string]: slide.mobilePosition,
              }}
            />
          </picture>
        ))}
        <div className="photo-header-scrim" />
      </div>

      <div className="photo-header-inner">
        <div className="photo-header-bar">
          <div className="photo-header-brand">
            <span className="photo-header-brand-dot" aria-hidden="true">S</span>
            <span className="photo-header-brand-name">Kamere smučišč</span>
            <span className="photo-header-brand-region">Slovenija</span>
          </div>
          <div className="photo-header-actions">{actions}</div>
        </div>

        <div className="photo-header-content">
          <p className="photo-header-eyebrow">
            <span className="photo-header-live-dot" aria-hidden="true" />
            V živo · Slovenska smučišča
          </p>
          <h1 className="photo-header-title">Razmere na smučiščih v živo</h1>
          <p className="photo-header-subtitle">Poiščite smučišče in preverite trenutne slike s kamer.</p>

          <div className="photo-search-wrap" ref={wrapRef}>
            <form className={"photo-search " + (focused ? "focused" : "")} role="search" onSubmit={handleSubmit}>
              <span className="photo-search-icon" aria-hidden="true">
                <IconSearch />
              </span>
              <input
                ref={inputRef}
                type="search"
                value={query}
                onChange={(event) => {
                  onQueryChange(event.target.value);
                  setDismissed(false);
                  setHighlight(-1);
                }}
                onFocus={() => {
                  setFocused(true);
                  setDismissed(false);
                }}
                onClick={() => {
                  setFocused(true);
                  setDismissed(false);
                }}
                onKeyDown={handleKeyDown}
                placeholder={narrow ? "Išči smučišče ali kamero…" : "Išči smučišče ali kamero (Krvavec, Vogel, Rogla…)"}
                aria-label="Išči smučišče ali kamero"
                aria-autocomplete="list"
                aria-expanded={showDropdown}
                aria-controls="photo-search-results"
                autoComplete="off"
                enterKeyHint="search"
              />
              {query ? (
                <button
                  type="button"
                  className="photo-search-clear"
                  aria-label="Počisti iskanje"
                  onClick={() => {
                    onQueryChange("");
                    setHighlight(-1);
                    setDismissed(false);
                    inputRef.current?.focus();
                  }}
                >
                  <IconClose />
                </button>
              ) : null}
            </form>

            {showSuggestions ? (
              <div
                className="photo-search-dropdown photo-search-suggest"
                id="photo-search-results"
                aria-label="Hitri filtri in priljubljena smučišča"
                onMouseDown={(event) => {
                  // Keep focus in the input while tapping chips.
                  if ((event.target as HTMLElement).tagName !== "INPUT") event.preventDefault();
                }}
              >
                <p className="photo-search-group-label" id="photo-search-filters-label">Hitri filtri</p>
                <div className="photo-search-chips" role="group" aria-labelledby="photo-search-filters-label">
                  {FILTERS.map((item) => {
                    const isActive = filter === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={"photo-search-chip" + (isActive ? " active" : "")}
                        aria-pressed={isActive}
                        onClick={() => applyFilter(item.id)}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>

                {popularResorts.length > 0 ? (
                  <>
                    <p className="photo-search-group-label" id="photo-search-popular-label">Priljubljena smučišča</p>
                    <div className="photo-search-chips" role="group" aria-labelledby="photo-search-popular-label">
                      {popularResorts.map((resort) => (
                        <a
                          key={resort.id}
                          href={resortUrl(resort.id)}
                          className="photo-search-chip photo-search-chip-resort"
                          onClick={(event) => handleResortClick(event, resort.id)}
                        >
                          {resort.name}
                        </a>
                      ))}
                    </div>
                  </>
                ) : null}
              </div>
            ) : null}

            {showDropdown && needle ? (
              <div className="photo-search-dropdown" id="photo-search-results" role="listbox" aria-label="Zadetki iskanja">
                {matchingFilters.length > 0 ? (
                  <div className="photo-search-chips photo-search-chips-inline" role="group" aria-label="Ujemajoči se filtri">
                    {matchingFilters.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className={"photo-search-chip" + (filter === item.id ? " active" : "")}
                        aria-pressed={filter === item.id}
                        onClick={() => applyFilter(item.id)}
                      >
                        Filter: {item.label}
                      </button>
                    ))}
                  </div>
                ) : null}
                {results.length > 0 ? (
                  results.map((item, index) => (
                    <a
                      key={item.resort.id}
                      role="option"
                      aria-selected={index === highlight}
                      href={resortUrl(item.resort.id)}
                      className={"photo-search-result " + (index === highlight ? "highlight" : "")}
                      onMouseEnter={() => setHighlight(index)}
                      onClick={(event) => handleResortClick(event, item.resort.id)}
                    >
                      <span className="photo-search-result-main">
                        <strong>{item.resort.name}</strong>
                        <span>{item.resort.regionLabel} · {item.resort.altitude}</span>
                      </span>
                      <span className="photo-search-result-count">{cameraCountLabel(item.count)}</span>
                      <IconArrowRight />
                    </a>
                  ))
                ) : matchingFilters.length === 0 ? (
                  <p className="photo-search-empty">Ni smučišča s tem imenom.</p>
                ) : null}
                <button
                  type="button"
                  className="photo-search-all"
                  onClick={() => {
                    closeDropdown();
                    onSubmitSearch();
                  }}
                >
                  {matchingCameras > 0
                    ? "Prikaži " + cameraCountLabel(matchingCameras) + " v seznamu spodaj"
                    : "Prikaži seznam kamer spodaj"}
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      <div className={"photo-header-dots" + (showDropdown ? " hidden" : "")} role="tablist" aria-label="Izberi fotografijo v ozadju">
        {SLIDES.map((slide, index) => (
          <button
            key={slide.webp}
            type="button"
            role="tab"
            aria-selected={index === active}
            aria-label={"Fotografija " + (index + 1) + " od " + SLIDES.length}
            className={"photo-header-dot " + (index === active ? "active" : "")}
            onClick={() => choose(index)}
          >
            <span />
          </button>
        ))}
      </div>
    </section>
  );
}
