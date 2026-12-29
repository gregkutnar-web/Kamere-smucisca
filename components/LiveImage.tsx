"use client";

import { useEffect, useState } from "react";
import { cropFor, cropStyle } from "@/lib/crop";

type Props = {
  cameraId: string;
  alt: string;
  refreshToken: number;
  className?: string;
  onStatus?: (ok: boolean) => void;
};

export function LiveImage({ cameraId, alt, refreshToken, className, onStatus }: Props) {
  const [visibleSrc, setVisibleSrc] = useState<string | null>(null);
  const [pendingSrc, setPendingSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [size, setSize] = useState<[number, number]>([0, 0]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    async function load() {
      setFailed(false);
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
  }, [cameraId, refreshToken]);

  if (failed && !visibleSrc) {
    return (
      <div className="unavailable">
        <strong>Slika ni na voljo</strong>
        <span>Kamera trenutno ne pošilja slike.</span>
      </div>
    );
  }

  const crop = cropStyle(cropFor(cameraId, size[0], size[1]));

  return (
    <>
      {!loadedOnce && !failed ? <div className="skeleton" aria-hidden="true" /> : null}
      {visibleSrc ? (
        <img
          className={`${className ?? ""} ready${crop ? " cropped" : ""}`}
          style={crop}
          src={visibleSrc}
          alt={alt}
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
