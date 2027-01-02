"use client";

import { flushSync } from "react-dom";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { cameras, FILTER_GROUPS, REGION_FILTERS, resortById, resorts, resortSearchText } from "@/lib/catalog";
import { readFavorites, writeFavorites } from "@/lib/favorites";
import { findClosedResorts } from "@/lib/closed-resorts";
import { ClosedResorts } from "./ClosedResorts";
import { normalizeSearch, plural, refreshedLabel } from "@/lib/format";
import { parseResortSlug, resortUrl } from "@/lib/resorts";
import { readTheme, writeTheme, type Theme } from "@/lib/theme";
import { isLiveVideo, type Camera, type CameraStatus, type FilterId } from "@/lib/types";
import { CameraCard } from "./CameraCard";
import { HeaderBanner } from "./HeaderBanner";
import { IconCamera, IconHeart, IconMap, IconMountain, IconRefresh, IconSearch } from "./icons";
import { MapView } from "./MapView";
import { ThemeToggle, nextKnobCenter, revealTheme } from "./ThemeToggle";
import { PhotoHeader } from "./PhotoHeader";
import { ResortPage } from "./ResortPage";
import { Viewer } from "./Viewer";
import { StatsPage } from "./Stats";
import { track } from "@/lib/track";
import { ProfileButton, ProfileProvider } from "./Profile";
import { AlertsProvider, IconBell, IconNews, MyAlerts, NewsPage } from "./Extras";
import { IconTrophyNav, Top10Page, Top10Promo } from "./Top10";
import { EventsPage } from "./Events";

type TabId = "kamere" | "top10" | "zemljevid" | "priljubljene" | "novice" | "obvestila";

const TABS: { id: TabId; label: string }[] = [
  { id: "kamere", label: "Kamere" },
  { id: "top10", label: "Top 10" },
  { id: "zemljevid", label: "Zemljevid" },
  { id: "novice", label: "Novice" },
  { id: "priljubljene", label: "Priljubljene" },
  { id: "obvestila", label: "Obvestila" },
];

function tabFromSearch(): TabId {
  if (typeof window === "undefined") return "kamere";
  const value = new URLSearchParams(window.location.search).get("tab");
  if (value === "dogodki") return "novice";
  return value === "top10" || value === "zemljevid" || value === "priljubljene" || value === "novice" || value === "obvestila" ? value : "kamere";
}

export function App() {
  const statsRoute = typeof window !== "undefined" && /^\/statistika\/?$/.test(window.location.pathname);
  const [activeResortSlug, setActiveResortSlug] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return parseResortSlug(window.location.pathname);
  });
  const [tab, setTab] = useState<TabId>(tabFromSearch);
  const [newsView, setNewsView] = useState<"novice" | "dogodki">(() =>
    typeof window !== "undefined" && new URLSearchParams(window.location.search).get("tab") === "dogodki" ? "dogodki" : "novice",
  );
  const [mapFocusResortId, setMapFocusResortId] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterId>("all");
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [theme, setTheme] = useState<Theme>(() => readTheme());
  const [refreshToken, setRefreshToken] = useState(() => Date.now());
  const [statuses, setStatuses] = useState<Record<string, CameraStatus>>({});
  const [now, setNow] = useState(() => Date.now());
  const [openCamera, setOpenCamera] = useState<Camera | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const gridAnchorRef = useRef<HTMLDivElement | null>(null);
  const filterRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [indicator, setIndicator] = useState({ x: 0, y: 4, w: 0, h: 44, row: "kind" });
  const [resortPick, setResortPick] = useState<string | null>(null);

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
    if (statsRoute) return;
    track("page", { ref: document.referrer || undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const firstView = useRef(true);
  useEffect(() => {
    if (statsRoute) return;
    if (activeResortSlug) {
      track("resort", { id: activeResortSlug });
      return;
    }
    const id = tab === "novice" && newsView === "dogodki" ? "dogodki" : tab;
    track("tab", { id });
    firstView.current = false;
  }, [activeResortSlug, tab, newsView, statsRoute]);

  useEffect(() => {
    if (statsRoute || !openCamera) return;
    track("camera", { id: openCamera.id });
  }, [openCamera, statsRoute]);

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
    const row = node.closest<HTMLElement>(".filters");
    const measure = () => setIndicator({ x: node.offsetLeft, y: node.offsetTop, w: node.offsetWidth, h: node.offsetHeight, row: row?.dataset.row ?? "kind" });
    measure();
    if (row && row.scrollWidth > row.clientWidth) {
      row.scrollTo({ left: Math.max(0, node.offsetLeft - (row.clientWidth - node.offsetWidth) / 2), behavior: "smooth" });
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [filter, tab, activeResortSlug]);

  useEffect(() => setResortPick(null), [filter]);

  const regionResorts = useMemo(
    () => (REGION_FILTERS.some((item) => item.id === filter) ? resorts.filter((resort) => resort.region === filter) : []),
    [filter],
  );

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

  const closedMatches = useMemo(() => findClosedResorts(query), [query]);

  useEffect(() => {
    if (statsRoute) return;
    const q = query.trim();
    if (q.length < 2) return;
    const timer = window.setTimeout(() => {
      track("search", { q, closed: closedMatches.length > 0 });
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [query, closedMatches, statsRoute]);

  const visibleCameras = useMemo(() => {
    const needle = normalizeSearch(query.trim());
    return cameras.filter((camera) => {
      const resort = resortById[camera.resortId];
      if (!resort) return false;
      if (tab === "priljubljene" && !favorites.includes(camera.id)) return false;
      if (tab !== "priljubljene") {
        if (filter === "video" && !isLiveVideo(camera)) return false;
        if (filter === "photo" && camera.kind !== "jpeg") return false;
        if (filter === "panorama" && camera.kind !== "panorama") return false;
        if (filter !== "all" && filter !== "video" && filter !== "photo" && filter !== "panorama" && resort.region !== filter) return false;
        if (resortPick && resort.region === filter && resort.id !== resortPick) return false;
      }
      if (!needle) return true;
      const haystack = normalizeSearch(`${camera.title} ${camera.view} ${resortSearchText(resort)} ${camera.source}`);
      return haystack.includes(needle);
    });
  }, [favorites, filter, query, tab, resortPick]);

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
    const next: Theme = theme === "light" ? "dark" : "light";
    const origin = nextKnobCenter(event.currentTarget, next);
    const apply = () => {
      document.documentElement.dataset.theme = next;
      writeTheme(next);
      flushSync(() => setTheme(next));
    };
    revealTheme(origin, next, apply);
  }

  const showPhotoHeader = !activeResortSlug && tab === "kamere";

  const videoCount = useMemo(() => cameras.filter((camera) => isLiveVideo(camera)).length, []);
  const panoCount = useMemo(() => cameras.filter((camera) => camera.kind === "panorama" && statuses[camera.id]?.available !== false).length, [statuses]);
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

  const title = tab === "top10" ? "Top 10 smučišč" : tab === "novice" ? (newsView === "dogodki" ? "Dogodki" : "Novice") : tab === "obvestila" ? "Moja obvestila" : tab === "zemljevid" ? "Zemljevid" : tab === "priljubljene" ? "Priljubljene" : "Smučišča";
  const subtitle = tab === "top10" ? "Najboljše snežne razmere in napoved za danes, jutri in pojutrišnjem." : tab === "novice" ? (newsView === "dogodki" ? "Tekme, nočna smuka, koncerti in zabava na smučiščih v Sloveniji, Avstriji in Italiji." : "Sveže objave smučišč, ki najpogosteje poročajo s prog.") : tab === "obvestila" ? "Jutranja sporočila o razmerah na izbranih smučiščih." :
    tab === "zemljevid"
      ? "Smučišča v Sloveniji, Avstriji in Italiji, s številom kamer."
      : tab === "priljubljene"
        ? "Kamere, ki jih želite imeti pri roki."
        : "Žive slike smučišč, hitro in pregledno.";

  if (statsRoute) {
    return (
      <div className="app-shell">
        <StatsPage />
      </div>
    );
  }

  return (
    <ProfileProvider goAlerts={() => navigateHome("obvestila")}>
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
              <ThemeToggle theme={theme} onToggle={toggleTheme} />
              <ProfileButton />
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
            {item.id === "top10" ? <IconTrophyNav /> : item.id === "novice" ? <IconNews /> : item.id === "obvestila" ? <IconBell filled={!activeResortSlug && tab === "obvestila"} /> : item.id === "kamere" ? <IconCamera /> : item.id === "zemljevid" ? <IconMap /> : <IconHeart filled={!activeResortSlug && tab === "priljubljene"} />}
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
            onOpenEvents={() => { setNewsView("dogodki"); navigateHome("novice"); }}
            onRefresh={refreshAll}
            onToggleTheme={toggleTheme}
          />
        ) : (
          <>
            <HeaderBanner />

            {showPhotoHeader ? <Top10Promo onOpen={() => navigateHome("top10")} /> : null}

            {showPhotoHeader ? (
              <section className="live-stats-strip" aria-label="Trenutno stanje kamer">
                <span className="live-stat">
                  <span className="live-stat-dot" aria-hidden="true" />
                  <strong>{videoCount}</strong>&nbsp;video v živo
                </span>
                <span className="live-stat-sep" aria-hidden="true" />
                <span className="live-stat">
                  <strong>{panoCount}</strong>&nbsp;{plural(panoCount, "panorama", "panorami", "panorame", "panoram")}
                </span>
                <span className="live-stat-sep" aria-hidden="true" />
                <span className="live-stat">
                  <strong>{photoCount}</strong>&nbsp;{plural(photoCount, "slika", "sliki", "slike", "slik")} v živo
                </span>
                <span className="live-stat-sep" aria-hidden="true" />
                <span className="live-stat">
                  <IconMountain />
                  <strong>{resorts.length}</strong>&nbsp;{plural(resorts.length, "smučišče", "smučišči", "smučišča", "smučišč")}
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
                  <p className="brand-kicker">Slovenija · Avstrija · Italija</p>
                  <h1 className="display">{title}</h1>
                  <p className="subtitle">{subtitle}</p>
                </div>
                <div className="topbar-actions">
                  <button className="icon-btn" onClick={refreshAll} aria-label="Osveži kamere">
                    <IconRefresh />
                  </button>
                  <ThemeToggle theme={theme} onToggle={toggleTheme} />
                  <ProfileButton />
                </div>
              </header>
            )}

            {tab !== "zemljevid" && tab !== "novice" && tab !== "obvestila" && tab !== "top10" ? (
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
                  <div className="filter-rows" role="tablist" aria-label="Filtri smučišč">
                    {(["kind", "region"] as const).map((row) => (
                      <div key={row} className={`filters filter-row filter-row-${row}`} data-row={row}>
                        {indicator.row === row ? <span className="pill-indicator" style={{ width: indicator.w, height: indicator.h, transform: `translate(${indicator.x}px, ${indicator.y}px)` }} /> : null}
                        {FILTER_GROUPS.filter((group) => (group.id === "kind") === (row === "kind")).map((group, groupIndex) => (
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
                    ))}
                    {regionResorts.length > 1 ? (
                      <div className="resort-chips" role="group" aria-label="Smučišča v regiji">
                        <button className={`resort-chip${resortPick ? "" : " active"}`} aria-pressed={!resortPick} onClick={() => setResortPick(null)}>Vsa</button>
                        {regionResorts.map((resort) => (
                          <button key={resort.id} className={`resort-chip${resortPick === resort.id ? " active" : ""}`} aria-pressed={resortPick === resort.id} onClick={() => setResortPick(resort.id)}>{resort.name}</button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            {(tab === "kamere" || tab === "priljubljene") ? <ClosedResorts items={closedMatches} inline /> : null}

            {tab === "top10" ? <Top10Page onOpenResort={navigateToResort} /> : tab === "novice" ? (
              <>
                <div className="dg-seg" role="tablist" aria-label="Novice ali dogodki">
                  <button role="tab" aria-selected={newsView === "novice"} className={newsView === "novice" ? "on" : ""} onClick={() => { setNewsView("novice"); const u = new URL(window.location.href); u.searchParams.set("tab", "novice"); window.history.replaceState(window.history.state, "", u.pathname + u.search + u.hash); }}>Novice</button>
                  <button role="tab" aria-selected={newsView === "dogodki"} className={newsView === "dogodki" ? "on" : ""} onClick={() => { setNewsView("dogodki"); const u = new URL(window.location.href); u.searchParams.set("tab", "dogodki"); window.history.replaceState(window.history.state, "", u.pathname + u.search + u.hash); }}>Dogodki</button>
                </div>
                {newsView === "dogodki" ? <EventsPage onOpenResort={navigateToResort} /> : <NewsPage onOpenResort={navigateToResort} />}
              </>
            ) : tab === "obvestila" ? <MyAlerts onOpenResort={navigateToResort} /> : tab === "zemljevid" ? (
              <MapView
                initialResortId={mapFocusResortId}
                onOpenCamera={setOpenCamera}
                onOpenResort={navigateToResort}
              />
            ) : visibleCameras.length === 0 ? (
              closedMatches.length > 0 ? null : <div className="empty">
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
                  <span>{visibleCameras.length} {plural(visibleCameras.length, "prikazana kamera", "prikazani kameri", "prikazane kamere", "prikazanih kamer")}</span>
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
          Javne slike ARSO so prosto dostopne. Vremenski podatki: Open-Meteo. Prenosi v živo in panorame: YouTube, WhatsUpCams, PanoCloud, feratel, Panomax in drugi ponudniki. Vir je naveden ob vsaki kameri.
        </p>
      </div>

      <nav className="tabbar" aria-label="Glavni meni">
        {TABS.map((item) => (
          <button
            key={item.id}
            className={`tab ${!activeResortSlug && tab === item.id ? "active" : ""}`}
            onClick={() => navigateHome(item.id)}
          >
            {item.id === "top10" ? <IconTrophyNav /> : item.id === "novice" ? <IconNews /> : item.id === "obvestila" ? <IconBell filled={!activeResortSlug && tab === "obvestila"} /> : item.id === "kamere" ? <IconCamera /> : item.id === "zemljevid" ? <IconMap /> : <IconHeart filled={!activeResortSlug && tab === "priljubljene"} />}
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

    </div>
    </AlertsProvider>
    </ProfileProvider>
  );
}
