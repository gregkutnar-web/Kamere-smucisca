"use client";

import { useEffect, useMemo, useState, type MouseEvent } from "react";
import { camerasForResort, resorts } from "@/lib/catalog";
import { cameraCountLabel } from "@/lib/format";
import {
  getResortProfile,
  resortUrl,
  weatherCodeLabel,
  weatherCodeSymbol,
  type PartnerCategory,
  type PartnerSlot,
  type ResortWeather,
} from "@/lib/resorts";
import type { Theme } from "@/lib/theme";
import type { Camera, CameraStatus } from "@/lib/types";
import { CameraCard } from "./CameraCard";
import { HeaderBanner } from "./HeaderBanner";
import {
  IconArrowLeft,
  IconArrowRight,
  IconBed,
  IconClose,
  IconCloud,
  IconCompass,
  IconCup,
  IconMap,
  IconMoon,
  IconMountain,
  IconRefresh,
  IconSchool,
  IconSki,
  IconSnowflake,
  IconSocial,
  IconSun,
  IconWind,
} from "./icons";

type Props = {
  slug: string;
  statuses: Record<string, CameraStatus>;
  favorites: string[];
  refreshToken: number;
  now: number;
  theme: Theme;
  onBack: () => void;
  onOpenResort: (slug: string) => void;
  onOpenCamera: (camera: Camera) => void;
  onToggleFavorite: (id: string) => void;
  onOpenMap: (resortId: string) => void;
  onRefresh: () => void;
  onToggleTheme: (event: MouseEvent<HTMLButtonElement>) => void;
};

type InquiryModalContext = {
  badge: string;
  title: string;
  lead: string;
  placement: string;
  slotKey: string;
};

function CategoryIcon({ category }: { category: PartnerCategory }) {
  if (category === "skischool") return <IconSchool />;
  if (category === "rental") return <IconSki />;
  if (category === "accommodation") return <IconBed />;
  return <IconCup />;
}

function WeatherGlyph({ code }: { code: number }) {
  const symbol = weatherCodeSymbol(code);
  if (symbol === "sun") return <IconSun />;
  if (symbol === "snow") return <IconSnowflake />;
  return <IconCloud />;
}

function formatDayLabel(isoDate: string, index: number): { day: string; date: string } {
  if (index === 0) return { day: "Danes", date: formatShortDate(isoDate) };
  if (index === 1) return { day: "Jutri", date: formatShortDate(isoDate) };
  const parsed = new Date(`${isoDate}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return { day: isoDate, date: "" };
  const weekday = new Intl.DateTimeFormat("sl-SI", { weekday: "short" }).format(parsed);
  const label = weekday.charAt(0).toUpperCase() + weekday.slice(1).replace(/\.$/, "");
  return { day: label, date: formatShortDate(isoDate) };
}

function formatShortDate(isoDate: string): string {
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  return `${Number(parts[2])}. ${Number(parts[1])}.`;
}

function formatSnow(cm: number): string {
  if (cm < 0.1) return "0 cm";
  if (cm < 10) return `${cm.toFixed(1).replace(".", ",")} cm`;
  return `${Math.round(cm)} cm`;
}

export function ResortPage({
  slug,
  statuses,
  favorites,
  refreshToken,
  now,
  theme,
  onBack,
  onOpenResort,
  onOpenCamera,
  onToggleFavorite,
  onOpenMap,
  onRefresh,
  onToggleTheme,
}: Props) {
  const profile = useMemo(() => getResortProfile(slug), [slug]);
  const [weather, setWeather] = useState<ResortWeather | null>(null);
  const [weatherLoading, setWeatherLoading] = useState(true);
  const [weatherError, setWeatherError] = useState(false);
  const [inquiry, setInquiry] = useState<InquiryModalContext | null>(null);

  useEffect(() => {
    if (!inquiry) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setInquiry(null);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inquiry]);

  useEffect(() => {
    if (!profile) {
      setWeather(null);
      setWeatherLoading(false);
      return;
    }
    let cancelled = false;
    setWeatherLoading(true);
    setWeatherError(false);

    fetch(`/api/weather/${profile.slug}`)
      .then(async (response) => {
        if (!response.ok) throw new Error("Weather unavailable");
        return (await response.json()) as ResortWeather;
      })
      .then((data) => {
        if (cancelled) return;
        setWeather(data);
        setWeatherLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setWeatherError(true);
        setWeatherLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [profile, refreshToken]);

  if (!profile) {
    return (
      <div className="resort-page">
        <div className="resort-topbar">
          <a
            href="/"
            className="resort-back-btn"
            onClick={(event) => {
              event.preventDefault();
              onBack();
            }}
          >
            <IconArrowLeft />
            <span>Vsa smučišča</span>
          </a>
        </div>
        <div className="empty">
          <h2>Smučišče ni najdeno</h2>
          <p>Te strani smučišča ni v katalogu. Izberite eno izmed slovenskih smučišč na vstopni strani.</p>
          <div style={{ marginTop: "1rem", display: "flex", justifyContent: "center" }}>
            <button type="button" className="primary-btn" onClick={onBack}>
              Nazaj na vsa smučišča
            </button>
          </div>
        </div>
      </div>
    );
  }

  const { resort, banner, partners, social } = profile;
  const resortCameras = camerasForResort(resort.id);
  const liveCount = resortCameras.filter((camera) => {
    if (camera.kind === "external") return false;
    const st = statuses[camera.id];
    return st ? st.available : true;
  }).length;

  const googleMapsUrl = `https://www.google.com/maps/search/?api=1&query=${resort.lat},${resort.lng}`;
  const otherResorts = resorts.filter((item) => item.id !== resort.id);

  function openPartnerModal(slot: PartnerSlot) {
    setInquiry({
      badge: slot.badge,
      title: `${slot.title} · ${resort.name}`,
      lead: `Partnerska kartica na podstrani /smucisce/${resort.id} doseže smučarje prav v trenutku, ko preverjajo kamere v živo in vremensko napoved za ${resort.name}.`,
      placement: `Lokalna ponudba · ${slot.categoryLabel} (${resort.name})`,
      slotKey: `RESORT_OVERRIDES["${resort.id}"].partners.${slot.category}`,
    });
  }

  function openSocialModal() {
    setInquiry({
      badge: "Uradni partner",
      title: `Meta feed · ${resort.name}`,
      lead: `Uradni upravljavec smučišča ${resort.name} lahko poveže Instagram in Facebook profil, da se sveže objave o progah, dogodkih in razmerah prikazujejo neposredno na tej podstrani.`,
      placement: `Sekcija družbenih omrežij na /smucisce/${resort.id}`,
      slotKey: `RESORT_OVERRIDES["${resort.id}"].social`,
    });
  }

  return (
    <div className="resort-page">
      <HeaderBanner key={resort.id} config={banner} />

      <header className="resort-topbar">
        <a
          href="/"
          className="resort-back-btn"
          onClick={(event) => {
            event.preventDefault();
            onBack();
          }}
        >
          <IconArrowLeft />
          <span>Vsa smučišča</span>
        </a>
        <div className="topbar-actions">
          <button className="icon-btn" onClick={onRefresh} aria-label="Osveži kamere in vreme">
            <IconRefresh />
          </button>
          <button
            className="theme-toggle"
            onClick={onToggleTheme}
            aria-label={theme === "light" ? "Vklopi temni način" : "Vklopi svetli način"}
          >
            {theme === "light" ? <IconMoon /> : <IconSun />}
          </button>
        </div>
      </header>

      <section className="resort-hero" aria-label={`Pregled smučišča ${resort.name}`}>
        <div className="resort-hero-top">
          <div className="resort-pills">
            <span className="resort-pill accent">
              <IconMountain />
              <span>{resort.regionLabel}</span>
            </span>
            <span className="resort-pill">{resort.altitude}</span>
            <span className="resort-pill live">
              <span className="hero-live-dot" aria-hidden="true" />
              <span>{liveCount > 0 ? `${liveCount} v živo` : cameraCountLabel(resortCameras.length)}</span>
            </span>
          </div>
          <h1 className="resort-title">{resort.name}</h1>
          <p className="resort-lead">
            Kamere v živo, trenutne vremenske razmere, 4-dnevna napoved sneženja in lokalna ponudba na smučišču {resort.name}.
          </p>
        </div>

        <div className="resort-actions">
          <a
            className="primary-btn resort-action-btn"
            href={googleMapsUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            <IconCompass />
            <span>Navigacija</span>
          </a>
          <button
            type="button"
            className="hero-secondary-btn resort-action-btn"
            onClick={() => onOpenMap(resort.id)}
          >
            <IconMap />
            <span>Zemljevid</span>
          </button>
          {resort.livePage ? (
            <a
              className="hero-secondary-btn resort-action-btn"
              href={resort.livePage}
              target="_blank"
              rel="noopener noreferrer"
            >
              <span>Uradna stran ↗</span>
            </a>
          ) : null}
        </div>
      </section>

      <section className="weather-card" aria-label={`Vreme in napoved sneženja za ${resort.name}`}>
        <div className="weather-header">
          <div>
            <p className="section-kicker">Vreme v živo</p>
            <h2 className="section-title">Vremenska napoved za {resort.name}</h2>
          </div>
          <span className="weather-source-pill">
            {weather?.elevation ? `Open-Meteo · ${weather.elevation} m` : "Open-Meteo"}
          </span>
        </div>

        {weatherLoading ? (
          <div className="weather-skeleton" aria-busy="true">
            <div className="weather-skel-bar wide" />
            <div className="weather-skel-grid">
              <div className="weather-skel-card" />
              <div className="weather-skel-card" />
              <div className="weather-skel-card" />
              <div className="weather-skel-card" />
            </div>
          </div>
        ) : weatherError || !weather ? (
          <p className="weather-fallback">
            Vremenska napoved trenutno ni dosegljiva. Kamere spodaj še vedno delujejo normalno.
          </p>
        ) : (
          <>
            <div className="weather-current">
              <div className="weather-now-main">
                <span className="weather-glyph" aria-hidden="true">
                  <WeatherGlyph code={weather.current.weatherCode} />
                </span>
                <div>
                  <div className="weather-temp-row">
                    <strong className="weather-temp">{Math.round(weather.current.temperature)} °C</strong>
                    <span className="weather-condition">{weatherCodeLabel(weather.current.weatherCode)}</span>
                  </div>
                  <p className="weather-feels">
                    Občutek {Math.round(weather.current.apparentTemperature)} °C · koordinate {resort.lat.toFixed(2)}° N, {resort.lng.toFixed(2)}° E
                  </p>
                </div>
              </div>

              <div className="weather-metrics">
                <div className="weather-metric">
                  <span className="weather-metric-label">
                    <IconWind />
                    <span>Veter</span>
                  </span>
                  <strong>{Math.round(weather.current.windSpeed)} km/h</strong>
                </div>
                <div className="weather-metric">
                  <span className="weather-metric-label">
                    <IconSnowflake />
                    <span>Sneženje</span>
                  </span>
                  <strong>
                    {weather.current.snowfall > 0
                      ? `${weather.current.snowfall.toFixed(1).replace(".", ",")} cm/h`
                      : "Brez padavin"}
                  </strong>
                </div>
              </div>
            </div>

            <div className="weather-days" role="list" aria-label="4-dnevna napoved">
              {weather.daily.map((day, index) => {
                const { day: dayName, date } = formatDayLabel(day.date, index);
                const hasSnow = day.snowfallSum >= 0.1;
                return (
                  <div key={day.date} className="weather-day" role="listitem">
                    <div className="weather-day-top">
                      <strong>{dayName}</strong>
                      <span>{date}</span>
                    </div>
                    <div className="weather-day-cond">
                      <WeatherGlyph code={day.weatherCode} />
                      <span>{weatherCodeLabel(day.weatherCode)}</span>
                    </div>
                    <div className="weather-day-bottom">
                      <span className="weather-day-temps">
                        <strong>{Math.round(day.tempMax)}°</strong>
                        <span>/ {Math.round(day.tempMin)}°</span>
                      </span>
                      <span className={`weather-snow-pill ${hasSnow ? "active" : ""}`}>
                        <IconSnowflake />
                        <span>{formatSnow(day.snowfallSum)}</span>
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      <section className="resort-section" aria-label={`Kamere na smučišču ${resort.name}`}>
        <div className="section-head">
          <div>
            <p className="section-kicker">Slike v živo</p>
            <h2 className="section-title">Kamere na smučišču {resort.name}</h2>
          </div>
          <span className="section-meta">{cameraCountLabel(resortCameras.length)}</span>
        </div>

        <div className="grid">
          {resortCameras.map((camera) => (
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
                onOpenCamera(camera);
              }}
              onToggleFavorite={() => onToggleFavorite(camera.id)}
            />
          ))}
        </div>
      </section>

      <section className="resort-section" aria-label="Lokalna ponudba na smučišču">
        <div className="section-head">
          <div>
            <p className="section-kicker">Lokalni partnerji</p>
            <h2 className="section-title">Lokalna ponudba na smučišču</h2>
            <p className="section-subtitle">
              Ciljana oglasna mesta za smučarske šole, izposojo opreme, nastanitve in koče na smučišču {resort.name}.
            </p>
          </div>
        </div>

        <div className="partner-grid">
          {partners.map((slot) => (
            <article key={slot.id} className="partner-card">
              <div className="partner-card-top">
                <span className="partner-icon" aria-hidden="true">
                  <CategoryIcon category={slot.category} />
                </span>
                <span className={`partner-badge ${slot.isExample ? "example" : "live"}`}>
                  {slot.badge}
                </span>
              </div>

              <div className="partner-card-body">
                <h3 className="partner-title">{slot.partnerName || slot.title}</h3>
                <p className="partner-desc">{slot.description}</p>
              </div>

              <div className="partner-card-foot">
                {slot.href && !slot.isExample ? (
                  <a
                    className="partner-cta"
                    href={slot.href}
                    target="_blank"
                    rel="noopener noreferrer sponsored"
                  >
                    <span>{slot.ctaLabel}</span>
                    <IconArrowRight />
                  </a>
                ) : (
                  <button
                    type="button"
                    className="partner-cta"
                    onClick={() => openPartnerModal(slot)}
                  >
                    <span>{slot.ctaLabel}</span>
                    <IconArrowRight />
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="social-card" aria-label="Družbena omrežja smučišča">
        <div className="social-card-main">
          <span className="social-icon" aria-hidden="true">
            <IconSocial />
          </span>
          <div>
            <div className="social-head-row">
              <span className="partner-badge example">Meta · Partnerski prikaz</span>
              <h2 className="social-title">Instagram &amp; Facebook · {resort.name}</h2>
            </div>
            <p className="social-note">{social.note}</p>
          </div>
        </div>

        <div className="social-actions">
          {social.connected && social.instagramUrl ? (
            <a
              className="primary-btn"
              href={social.instagramUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              Odpri Instagram ↗
            </a>
          ) : (
            <button type="button" className="hero-secondary-btn" onClick={openSocialModal}>
              Poveži uradni profil
            </button>
          )}
        </div>
      </section>

      <section className="resort-directory-section" aria-label="Druga slovenska smučišča">
        <p className="section-kicker">Razišči naprej</p>
        <div className="resort-directory-strip">
          {otherResorts.map((item) => (
            <a
              key={item.id}
              href={resortUrl(item.id)}
              className="resort-dir-pill"
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                onOpenResort(item.id);
              }}
            >
              <span>{item.name}</span>
              <span className="resort-dir-region">{item.regionLabel}</span>
            </a>
          ))}
        </div>
      </section>

      {inquiry ? (
        <div
          className="ad-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="partner-modal-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) setInquiry(null);
          }}
        >
          <div className="ad-modal">
            <div className="ad-modal-top">
              <div>
                <span className="ad-badge">{inquiry.badge}</span>
                <h2 id="partner-modal-title" className="ad-modal-title">
                  {inquiry.title}
                </h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setInquiry(null)}
                aria-label="Zapri okno"
              >
                <IconClose />
              </button>
            </div>

            <p className="ad-modal-lead">{inquiry.lead}</p>

            <div className="ad-specs-grid">
              <div className="ad-spec-card">
                <span className="ad-spec-label">Položaj</span>
                <strong>{inquiry.placement}</strong>
              </div>
              <div className="ad-spec-card">
                <span className="ad-spec-label">Stran</span>
                <strong>/smucisce/{resort.id}</strong>
              </div>
              <div className="ad-spec-card">
                <span className="ad-spec-label">Vključeno</span>
                <strong>Kartica, kratek opis in gumb z neposredno povezavo</strong>
              </div>
              <div className="ad-spec-card">
                <span className="ad-spec-label">Nastavitev</span>
                <strong>{inquiry.slotKey}</strong>
              </div>
            </div>

            <p className="ad-modal-note">
              Partnerja ali povezavo do rezervacije lahko dodate v nekaj sekundah v datoteki lib/resorts.ts.
            </p>

            <div className="ad-modal-footer">
              <button type="button" className="primary-btn" onClick={() => setInquiry(null)}>
                Razumem
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
