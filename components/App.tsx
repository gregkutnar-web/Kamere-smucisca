"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { cameras, FILTER_GROUPS, resortById, resorts } from "@/lib/catalog";
import { readFavorites, writeFavorites } from "@/lib/favorites";
import { normalizeSearch, refreshedLabel } from "@/lib/format";
import { parseResortSlug, resortUrl } from "@/lib/resorts";
import { readTheme, writeTheme, type Theme } from "@/lib/theme";
import { isLiveVideo, type Camera, type CameraStatus, type FilterId } from "@/lib/types";
import { CameraCard } from "./CameraCard";
import { HeaderBanner } from "./HeaderBanner";
import { IconCamera, IconHeart, IconMap, IconMoon, IconMountain, IconRefresh, IconSearch, IconSun } from "./icons";
import { MapView } from "./MapView";
import { PhotoHeader } from "./PhotoHeader";
import { ResortPage } from "./ResortPage";
import { Viewer } from "./Viewer";
import { AlertsProvider, IconBell, IconNews, MyAlerts, NewsPage } from "./Extras";

type TabId = "kamere" | "zemljevid" | "priljubljene" | "novice" | "obvestila";

const TABS: { id: TabId; label: string }[] = [
  { id: "kamere", label: "Kamere" },
  { id: "zemljevid", label: "Zemljevid" },
  { id: "novice", label: "Novice" },
  { id: "priljubljene", label: "Priljubljene" },
  { id: "obvestila", label: "Obvestila" },
];

function tabFromSearch(): TabId {
  if (typeof window === "undefined") return "kamere";
  const value = new URLSearchParams(window.location.search).get("tab");
  return value === "zemljevid" || value === "priljubljene" || value === "novice" || value === "obvestila" ? value : "kamere";
}

export function App() {
  const [activeResortSlug, setActiveResortSlug] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return parseResortSlug(window.location.pathname);
  });
  const [tab, setTab] = useState<TabId>(tabFromSearch);
  const [mapFocusResortId, setMapFocusResortId] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterId>("all");
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [theme, setTheme] = useState<Theme>("light");
  const [refreshToken, setRefreshToken] = useState(() => Date.now());
  const [statuses, setStatuses] = useState<Record<string, CameraStatus>>({});
  const [now, setNow] = useState(() => Date.now());
  const [openCamera, setOpenCamera] = useState<Camera | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const gridAnchorRef = useRef<HTMLDivElement | null>(null);
  const [wave, setWave] = useState<{ x: number; y: number } | null>(null);
  const filterRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [indicator, setIndicator] = useState({ x: 0, w: 0 });

  useEffect(() => {
    const storedTheme = readTheme();
    setTheme(storedTheme);
    document.documentElement.dataset.theme = storedTheme;
    setFavorites(readFavorites());

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    function handlePopState() {
      setActiveResortSlug(parseResortSlug(window.location.pathname));
    }
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  useEffect(() => {
    if (activeResortSlug) {
      const resort = resortById[activeResortSlug];
      document.title = resort ? `${resort.name} — kamere v živo in vreme · Smučišča` : "Smučišče ni najdeno · Smučišča";
    } else {
      document.title = "Smučišča";
    }
  }, [activeResortSlug]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "#1C1C1E" : "#F4F2EF");
  }, [theme]);

  useEffect(() => {
    let cancelled = false;
    async function loadStatus() {
      try {
        const response = await fetch("/api/cameras", { cache: "no-store" });
        if (!response.ok) return;
        const data = (await response.json()) as { cameras: CameraStatus[] };
        if (cancelled) return;
        const next: Record<string, CameraStatus> = {};
        for (const item of data.cameras) next[item.id] = item;
        setStatuses(next);
        setNow(Date.now());
      } catch {
        // Cards still load images directly and show a local unavailable state.
      }
    }
    loadStatus();
    const refresh = window.setInterval(() => {
      setRefreshToken(Date.now());
      loadStatus();
    }, 5 * 60 * 1000);
    const clock = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(refresh);
      window.clearInterval(clock);
    };
  }, []);

  useEffect(() => {
    if (refreshToken === 0) return;
    let cancelled = false;
    fetch("/api/cameras", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { cameras: CameraStatus[] } | null) => {
        if (!data || cancelled) return;
        const next: Record<string, CameraStatus> = {};
        for (const item of data.cameras) next[item.id] = item;
        setStatuses(next);
        setNow(Date.now());
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [refreshToken]);

  useEffect(() => {
    if (activeResortSlug) return;
    const node = filterRefs.current[filter];
    if (!node) return;
    setIndicator({ x: node.offsetLeft, w: node.offsetWidth });
  }, [filter, tab, activeResortSlug]);

  const navigateToResort = useCallback((slug: string) => {
    const targetUrl = resortUrl(slug);
    if (window.location.pathname !== targetUrl) {
      window.history.pushState({ resort: slug }, "", targetUrl);
    }
    setActiveResortSlug(slug);
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  }, []);

  const navigateHome = useCallback((nextTab?: TabId, focusResortId?: string | null) => {
    if (window.location.pathname !== "/") {
      window.history.pushState({}, "", "/");
    }
    setActiveResortSlug(null);
    if (nextTab) setTab(nextTab);
    setMapFocusResortId(focusResortId ?? null);
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  }, []);

  const visibleCameras = useMemo(() => {
    const needle = normalizeSearch(query.trim());
    return cameras.filter((camera) => {
      const resort = resortById[camera.resortId];
      if (!resort) return false;
      if (tab === "priljubljene" && !favorites.includes(camera.id)) return false;
      if (tab !== "priljubljene") {
        if (filter === "video" && !isLiveVideo(camera)) return false;
        if (filter === "photo" && camera.kind !== "jpeg") return false;
        if (filter !== "all" && filter !== "video" && filter !== "photo" && resort.region !== filter) return false;
      }
      if (!needle) return true;
      const haystack = normalizeSearch(`${camera.title} ${camera.view} ${resort.name} ${resort.regionLabel} ${camera.source}`);
      return haystack.includes(needle);
    });
  }, [favorites, filter, query, tab]);

  function toggleFavorite(id: string) {
    setFavorites((current) => {
      const next = current.includes(id) ? current.filter((item) => item !== id) : [id, ...current];
      writeFavorites(next);
      return next;
    });
  }

  function refreshAll() {
    setRefreshToken(Date.now());
  }

  function toggleTheme(event: MouseEvent<HTMLButtonElement>) {
    const next = theme === "light" ? "dark" : "light";
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduced) {
      setWave({ x: event.clientX, y: event.clientY });
      window.setTimeout(() => {
        setTheme(next);
        writeTheme(next);
      }, 180);
      window.setTimeout(() => setWave(null), 520);
    } else {
      setTheme(next);
      writeTheme(next);
    }
  }

  const showPhotoHeader = !activeResortSlug && tab === "kamere";

  const videoCount = useMemo(() => cameras.filter((camera) => isLiveVideo(camera)).length, []);
  const photoCount = useMemo(() => {
    return cameras.filter((camera) => {
      if (camera.kind !== "jpeg") return false;
      const st = statuses[camera.id];
      return st ? st.available : true;
    }).length;
  }, [statuses]);

  const latestCapture = useMemo(() => {
    let latest: string | null = null;
    for (const st of Object.values(statuses)) {
      if (!st.capturedAt) continue;
      if (!latest || Date.parse(st.capturedAt) > Date.parse(latest)) latest = st.capturedAt;
    }
    return latest;
  }, [statuses]);

  function scrollToCameras() {
    const node = gridAnchorRef.current;
    if (!node) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    node.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  }

  const title = tab === "novice" ? "Novice" : tab === "obvestila" ? "Moja obvestila" : tab === "zemljevid" ? "Zemljevid" : tab === "priljubljene" ? "Priljubljene" : "Smučišča";
  const subtitle = tab === "novice" ? "Sveže objave smučišč, ki najpogosteje poročajo s prog." : tab === "obvestila" ? "Jutranja sporočila o razmerah na izbranih smučiščih." :
    tab === "zemljevid"
      ? "Smučišča po Sloveniji, s številom kamer."
      : tab === "priljubljene"
        ? "Kamere, ki jih želite imeti pri roki."
        : "Žive slike slovenskih smučišč, hitro in pregledno.";

  return (
    <AlertsProvider go={(t) => navigateHome(t)}>
    <div className={"app" + (showPhotoHeader ? " app-with-photo-header" : "")}>
      {showPhotoHeader ? (
        <PhotoHeader
          query={query}
          onQueryChange={setQuery}
          onSubmitSearch={scrollToCameras}
          onOpenResort={navigateToResort}
          filter={filter}
          onFilterChange={setFilter}
          actions={
            <>
              <button className="icon-btn" onClick={refreshAll} aria-label="Osveži kamere">
                <IconRefresh />
              </button>
              <button
                className="theme-toggle"
                onClick={toggleTheme}
                aria-label={theme === "light" ? "Vklopi temni način" : "Vklopi svetli način"}
              >
                {theme === "light" ? <IconMoon /> : <IconSun />}
              </button>
            </>
          }
        />
      ) : null}
      <aside className={`sidebar ${sidebarOpen ? "open" : ""}`}>
        <button className="side-brand" onClick={() => setSidebarOpen((value) => !value)} aria-label="Odpri meni">
          S
        </button>
        {TABS.map((item) => (
          <button
            key={item.id}
            className={`side-tab ${!activeResortSlug && tab === item.id ? "active" : ""}`}
            onClick={() => navigateHome(item.id)}
          >
            {item.id === "novice" ? <IconNews /> : item.id === "obvestila" ? <IconBell filled={!activeResortSlug && tab === "obvestila"} /> : item.id === "kamere" ? <IconCamera /> : item.id === "zemljevid" ? <IconMap /> : <IconHeart filled={!activeResortSlug && tab === "priljubljene"} />}
            <span className="side-label">{item.label}</span>
          </button>
        ))}
      </aside>

      <div className="shell">
        {activeResortSlug ? (
          <ResortPage
            slug={activeResortSlug}
            statuses={statuses}
            favorites={favorites}
            refreshToken={refreshToken}
            now={now}
            theme={theme}
            onBack={() => navigateHome("kamere")}
            onOpenResort={navigateToResort}
            onOpenCamera={setOpenCamera}
            onToggleFavorite={toggleFavorite}
            onOpenMap={(resortId) => navigateHome("zemljevid", resortId)}
            onRefresh={refreshAll}
            onToggleTheme={toggleTheme}
          />
        ) : (
          <>
            <HeaderBanner />

            {showPhotoHeader ? (
              <section className="live-stats-strip" aria-label="Trenutno stanje kamer">
                <span className="live-stat">
                  <span className="live-stat-dot" aria-hidden="true" />
                  <strong>{videoCount}</strong>&nbsp;video v živo
                </span>
                <span className="live-stat-sep" aria-hidden="true" />
                <span className="live-stat">
                  <strong>{photoCount}</strong>&nbsp;{photoCount === 1 ? "slika" : photoCount === 2 ? "sliki" : photoCount === 3 || photoCount === 4 ? "slike" : "slik"} v živo
                </span>
                <span className="live-stat-sep" aria-hidden="true" />
                <span className="live-stat">
                  <IconMountain />
                  <strong>{resorts.length}</strong>&nbsp;{resorts.length === 1 ? "smučišče" : resorts.length === 2 ? "smučišči" : resorts.length === 3 || resorts.length === 4 ? "smučišča" : "smučišč"}
                </span>
                <span className="live-stat-sep" aria-hidden="true" />
                <span className="live-stat live-stat-refresh">
                  <IconRefresh />
                  {refreshedLabel(latestCapture, now)}
                </span>
              </section>
            ) : showPhotoHeader ? null : (
              <header className="topbar">
                <div>
                  <p className="brand-kicker">Slovenija · kamere v živo</p>
                  <h1 className="display">{title}</h1>
                  <p className="subtitle">{subtitle}</p>
                </div>
                <div className="topbar-actions">
                  <button className="icon-btn" onClick={refreshAll} aria-label="Osveži kamere">
                    <IconRefresh />
                  </button>
                  <button
                    className="theme-toggle"
                    onClick={toggleTheme}
                    aria-label={theme === "light" ? "Vklopi temni način" : "Vklopi svetli način"}
                  >
                    {theme === "light" ? <IconMoon /> : <IconSun />}
                  </button>
                </div>
              </header>
            )}

            {tab !== "zemljevid" && tab !== "novice" && tab !== "obvestila" ? (
              <div className={"toolbar" + (showPhotoHeader ? " toolbar-filters-only" : "")} ref={gridAnchorRef}>
                {showPhotoHeader ? null : (
                <label className={`search ${searchOpen || query ? "expanded" : ""}`}>
                  <IconSearch />
                  <input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    onFocus={() => setSearchOpen(true)}
                    onBlur={() => setSearchOpen(false)}
                    placeholder="Poišči smučišče ali kamero"
                    aria-label="Iskanje"
                  />
                </label>
                )}
                {tab === "kamere" ? (
                  <div className="filters" role="tablist" aria-label="Filtri smučišč">
                    <span className="pill-indicator" style={{ width: indicator.w, transform: `translateX(${indicator.x}px)` }} />
                    {FILTER_GROUPS.map((group, groupIndex) => (
                      <Fragment key={group.id}>
                        {groupIndex > 0 ? <span className="filter-divider" aria-hidden="true" /> : null}
                        <div className="filter-group" role="group" aria-label={group.label}>
                          {group.filters.map((item) => (
                            <button
                              key={item.id}
                              ref={(node) => {
                                filterRefs.current[item.id] = node;
                              }}
                              className={`pill ${filter === item.id ? "active" : ""}`}
                              onClick={() => setFilter(item.id)}
                            >
                              {item.label}
                            </button>
                          ))}
                        </div>
                      </Fragment>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {tab === "novice" ? <NewsPage onOpenResort={navigateToResort} /> : tab === "obvestila" ? <MyAlerts onOpenResort={navigateToResort} /> : tab === "zemljevid" ? (
              <MapView
                initialResortId={mapFocusResortId}
                onOpenCamera={setOpenCamera}
                onOpenResort={navigateToResort}
              />
            ) : visibleCameras.length === 0 ? (
              <div className="empty">
                <h2>{tab === "priljubljene" ? "Ni priljubljenih kamer" : "Ni zadetkov"}</h2>
                <p>
                  {tab === "priljubljene"
                    ? "Tapnite srce ob kameri, na primer Krvavec, Vogel ali Zgornja Sorica."
                    : "Poskusite drugo iskanje ali filter."}
                </p>
              </div>
            ) : (
              <>
                <div className="meta-row">
                  <span>{visibleCameras.length} prikazanih kamer</span>
                  <span>Samodejna osvežitev na 5 min</span>
                </div>
                <div className="grid">
                  {visibleCameras.map((camera) => (
                    <CameraCard
                      key={camera.id}
                      camera={camera}
                      favorite={favorites.includes(camera.id)}
                      refreshToken={refreshToken}
                      status={statuses[camera.id]}
                      now={now}
                      onOpen={() => {
                        if (camera.kind === "external" && camera.externalUrl) {
                          window.open(camera.externalUrl, "_blank", "noopener,noreferrer");
                          return;
                        }
                        setOpenCamera(camera);
                      }}
                      onToggleFavorite={() => toggleFavorite(camera.id)}
                      onOpenResort={navigateToResort}
                    />
                  ))}
                </div>
              </>
            )}
          </>
        )}

        <p className="footer-note">
          Javne slike ARSO so prosto dostopne. Ob vsaki kameri je naveden vir. Vremenski podatki: Open-Meteo. Prenosi v živo: YouTube in WhatsUpCams, vir je naveden ob vsaki kameri.
        </p>
      </div>

      <nav className="tabbar" aria-label="Glavni meni">
        {TABS.map((item) => (
          <button
            key={item.id}
            className={`tab ${!activeResortSlug && tab === item.id ? "active" : ""}`}
            onClick={() => navigateHome(item.id)}
          >
            {item.id === "novice" ? <IconNews /> : item.id === "obvestila" ? <IconBell filled={!activeResortSlug && tab === "obvestila"} /> : item.id === "kamere" ? <IconCamera /> : item.id === "zemljevid" ? <IconMap /> : <IconHeart filled={!activeResortSlug && tab === "priljubljene"} />}
            {item.label}
          </button>
        ))}
      </nav>

      {openCamera ? (
        <Viewer
          camera={openCamera}
          favorite={favorites.includes(openCamera.id)}
          refreshToken={refreshToken}
          status={statuses[openCamera.id]}
          now={now}
          onClose={() => setOpenCamera(null)}
          onRefresh={refreshAll}
          onToggleFavorite={() => toggleFavorite(openCamera.id)}
        />
      ) : null}

      {wave ? (
        <div
          className="theme-wave"
          style={{
            ["--wave-x" as string]: `${wave.x}px`,
            ["--wave-y" as string]: `${wave.y}px`,
            background: theme === "light" ? "#1C1C1E" : "#F4F2EF",
            animation: "wave 520ms cubic-bezier(0.2, 0.8, 0.2, 1) forwards",
          }}
        />
      ) : null}

      <style>{`@keyframes wave { from { clip-path: circle(0 at var(--wave-x) var(--wave-y)); } to { clip-path: circle(150% at var(--wave-x) var(--wave-y)); } }`}</style>
    </div>
    </AlertsProvider>
  );
}
