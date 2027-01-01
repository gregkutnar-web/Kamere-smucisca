"use client";

import { useEffect, useState, type MouseEvent } from "react";
import { HEADER_BANNER, SHOW_AD_BANNER, type HeaderBannerConfig } from "@/lib/banner";
import { IconClose } from "./icons";

type Props = {
  config?: HeaderBannerConfig;
};

export function HeaderBanner({ config = HEADER_BANNER }: Props) {
  const [dismissed, setDismissed] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);

  useEffect(() => {
    if (!infoOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setInfoOpen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [infoOpen]);

  if (!SHOW_AD_BANNER || !config.enabled || dismissed) return null;

  const isModalTrigger = config.href === "#oglas";
  const isExternal = /^https?:\/\//i.test(config.href);

  function handleActionClick(event: MouseEvent<HTMLAnchorElement>) {
    if (isModalTrigger) {
      event.preventDefault();
      setInfoOpen(true);
    }
  }

  return (
    <>
      <aside className="ad-banner-wrap" aria-label="Oglasna pasica">
        {config.mode === "image" && (config.desktopImageUrl || config.mobileImageUrl) ? (
          <div className="ad-banner ad-banner-image">
            <a
              className="ad-image-link"
              href={config.href}
              target={isExternal ? "_blank" : undefined}
              rel={isExternal ? "noopener noreferrer sponsored" : undefined}
              onClick={handleActionClick}
            >
              <picture>
                {config.mobileImageUrl ? (
                  <source media="(max-width: 719px)" srcSet={config.mobileImageUrl} />
                ) : null}
                <img
                  src={config.desktopImageUrl || config.mobileImageUrl}
                  alt={config.alt || config.headline}
                  className="ad-image-media"
                />
              </picture>
              <span className="ad-badge ad-badge-overlay">{config.badge}</span>
            </a>
            <button
              type="button"
              className="ad-dismiss ad-dismiss-overlay"
              onClick={() => setDismissed(true)}
              aria-label="Skrij oglasno pasico"
            >
              <IconClose />
            </button>
          </div>
        ) : (
          <div className="ad-banner ad-banner-rich">
            <svg className="ad-ridge" viewBox="0 0 420 120" fill="none" aria-hidden="true" preserveAspectRatio="none">
              <path
                d="M0 120L88 54L148 86L238 22L312 72L364 42L420 84V120H0Z"
                fill="currentColor"
              />
            </svg>
            <div className="ad-content">
              <div className="ad-head-row">
                <span className="ad-badge">{config.badge}</span>
                <p className="ad-headline">{config.headline}</p>
              </div>
              <p className="ad-subcopy">{config.subcopy}</p>
            </div>
            <div className="ad-actions">
              <a
                className="ad-cta"
                href={config.href}
                target={isExternal ? "_blank" : undefined}
                rel={isExternal ? "noopener noreferrer sponsored" : undefined}
                onClick={handleActionClick}
              >
                {config.ctaLabel}
              </a>
              <button
                type="button"
                className="ad-dismiss"
                onClick={() => setDismissed(true)}
                aria-label="Skrij oglasno pasico"
              >
                <IconClose />
              </button>
            </div>
          </div>
        )}
      </aside>

      {infoOpen ? (
        <div
          className="ad-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ad-modal-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) setInfoOpen(false);
          }}
        >
          <div className="ad-modal">
            <div className="ad-modal-top">
              <div>
                <span className="ad-badge">{config.badge}</span>
                <h2 id="ad-modal-title" className="ad-modal-title">
                  Oglaševanje na vrhu strani
                </h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setInfoOpen(false)}
                aria-label="Zapri okno"
              >
                <IconClose />
              </button>
            </div>

            <p className="ad-modal-lead">
              Pasica stoji nad vstopno stranjo in vsemi kamerami v živo — idealno mesto za smučišča, smučarsko opremo, šole smučanja ali gorske nastanitve.
            </p>

            <div className="ad-specs-grid">
              <div className="ad-spec-card">
                <span className="ad-spec-label">Namizje</span>
                <strong>{config.specs.desktopSize}</strong>
              </div>
              <div className="ad-spec-card">
                <span className="ad-spec-label">Telefon</span>
                <strong>{config.specs.mobileSize}</strong>
              </div>
              <div className="ad-spec-card">
                <span className="ad-spec-label">Formati</span>
                <strong>{config.specs.formats}</strong>
              </div>
              <div className="ad-spec-card">
                <span className="ad-spec-label">Položaj</span>
                <strong>{config.specs.placement}</strong>
              </div>
            </div>

            <p className="ad-modal-note">{config.specs.contactNote}</p>

            <div className="ad-modal-footer">
              <button type="button" className="primary-btn" onClick={() => setInfoOpen(false)}>
                Razumem
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
