"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { cameraById } from "@/lib/catalog";
import { cropFor, cropStyle } from "@/lib/crop";

type Props = {
  cameraId: string;
  alt: string;
  refreshToken: number;
  className?: string;
  onStatus?: (ok: boolean) => void;
};

/** Široka panorama: slika zapolni višino okvirja in počasi drsi čez izbrani del. */
function panStyle(pan: [number, number], aspect: number): CSSProperties {
  const width = `max(100cqw, calc(100cqh * ${aspect.toFixed(4)}))`;
  const at = (f: number) => `clamp(calc(100cqw - ${width}), calc(0px - ${width} * ${f.toFixed(4)}), 0px)`;
  const span = (pan[1] - pan[0]) * aspect;
  return {
    "--pan-w": width,
    "--pan-from": at(pan[0]),
    "--pan-to": `clamp(calc(100cqw - ${width}), calc(100cqw - ${width} * ${pan[1].toFixed(4)}), 0px)`,
    "--pan-time": `${Math.round(Math.min(60, Math.max(18, span * 9)))}s`,
  } as CSSProperties;
}

export function LiveImage({ cameraId, alt, refreshToken, className, onStatus }: Props) {
  const [visibleSrc, setVisibleSrc] = useState<string | null>(null);
  const [pendingSrc, setPendingSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [size, setSize] = useState<[number, number]>([0, 0]);
  const anchor = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  const [inView, setInView] = useState(true);
  const camera = cameraById[cameraId];

  // Sliko naložimo šele, ko se kartica približa zaslonu; gibanje panorame teče samo na zaslonu.
  useEffect(() => {
    const node = anchor.current?.parentElement;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const loader = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setNear(true);
        loader.disconnect();
      }
    }, { rootMargin: "500px 0px" });
    loader.observe(node);
    const watcher = new IntersectionObserver((entries) => setInView(entries[entries.length - 1]!.isIntersecting));
    watcher.observe(node);
    return () => {
      loader.disconnect();
      watcher.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!near) return;
    let cancelled = false;
    const controller = new AbortController();

    async function load() {
      setFailed(false);
      if (camera?.imageUrl) {
        setPendingSrc(`/api/camera/${cameraId}?t=${refreshToken}`);
        return;
      }
      try {
        let probe = await fetch(`/api/camera/${cameraId}?probe=1&t=${refreshToken}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (probe.status === 429) {
          await new Promise((resolve) => setTimeout(resolve, 700));
          probe = await fetch(`/api/camera/${cameraId}?probe=1&t=${refreshToken}`, {
            cache: "no-store",
            signal: controller.signal,
          });
        }
        const data = (await probe.json()) as { available?: boolean };
        if (cancelled) return;
        if (!probe.ok || !data.available) {
          setPendingSrc(null);
          if (!visibleSrc) setFailed(true);
          onStatus?.(false);
          return;
        }
        setPendingSrc(`/api/camera/${cameraId}?t=${refreshToken}`);
      } catch (error) {
        if (cancelled || (error instanceof DOMException && error.name === "AbortError")) return;
        setPendingSrc(null);
        if (!visibleSrc) setFailed(true);
        onStatus?.(false);
      }
    }

    load();
    return () => {
      cancelled = true;
      controller.abort();
    };
    // visibleSrc is intentionally omitted so a refresh keeps the previous frame on screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraId, refreshToken, near]);

  if (failed && !visibleSrc) {
    return (
      <div className="unavailable">
        <strong>Slika ni na voljo</strong>
        <span>Kamera trenutno ne pošilja slike.</span>
      </div>
    );
  }

  const crop = cropStyle(cropFor(cameraId, size[0], size[1]));
  const pan = camera?.pan && size[1] ? panStyle(camera.pan, size[0] / size[1]) : undefined;

  return (
    <>
      <span ref={anchor} hidden />
      {!loadedOnce && !failed ? <div className="skeleton" aria-hidden="true" /> : null}
      {visibleSrc ? (
        <img
          className={`${className ?? ""} ready${pan ? " panning" + (inView ? "" : " paused") : crop ? " cropped" : ""}`}
          style={pan ?? crop}
          src={visibleSrc}
          alt={alt}
          decoding="async"
        />
      ) : null}
      {pendingSrc ? (
        <img
          src={pendingSrc}
          alt=""
          hidden
          onLoad={(event) => {
            setSize([event.currentTarget.naturalWidth, event.currentTarget.naturalHeight]);
            setVisibleSrc(pendingSrc);
            setPendingSrc(null);
            setLoadedOnce(true);
            setFailed(false);
            onStatus?.(true);
          }}
          onError={() => {
            setPendingSrc(null);
            if (!visibleSrc) setFailed(true);
            onStatus?.(false);
          }}
        />
      ) : null}
    </>
  );
}
