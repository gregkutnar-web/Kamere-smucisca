"use client";

import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { camerasForResort, liveCameraCount, resortById, resorts } from "@/lib/catalog";
import { cameraCountLabel } from "@/lib/format";
import { resortUrl } from "@/lib/resorts";
import { isLiveVideo, type Camera, type Resort } from "@/lib/types";
import { IconArrowRight } from "./icons";

type Props = {
  initialResortId?: string | null;
  onOpenCamera: (camera: Camera) => void;
  onOpenResort?: (slug: string) => void;
};

const DETENTS = {
  peek: 0.22,
  half: 0.48,
  full: 0.86,
};

export function MapView({ initialResortId, onOpenCamera, onOpenResort }: Props) {
  const mapNode = useRef<HTMLDivElement>(null);
  const mapRef = useRef<import("leaflet").Map | null>(null);
  const [selected, setSelected] = useState<Resort | null>(() => {
    if (initialResortId && resortById[initialResortId]) return resortById[initialResortId];
    return resorts[0] ?? null;
  });
  const [detent, setDetent] = useState<keyof typeof DETENTS>("half");
  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const [desktop, setDesktop] = useState(false);
  const dragStart = useRef<{ y: number; height: number } | null>(null);
  const sheetRef = useRef<HTMLDivElement>(null);

  const selectedCameras = useMemo(() => (selected ? camerasForResort(selected.id) : []), [selected]);

  useEffect(() => {
    if (initialResortId && resortById[initialResortId]) {
      setSelected(resortById[initialResortId]);
    }
  }, [initialResortId]);

  useEffect(() => {
    let cancelled = false;
    async function setup() {
      const L = await import("leaflet");
      if (cancelled || !mapNode.current || mapRef.current) return;

      const map = L.map(mapNode.current, {
        zoomControl: false,
        attributionControl: true,
      }).setView([46.15, 14.82], 8);

      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
        maxZoom: 18,
      }).addTo(map);

      L.control.zoom({ position: "topleft" }).addTo(map);

      for (const resort of resorts) {
        const count = liveCameraCount(resort.id) || camerasForResort(resort.id).length;
        const icon = L.divIcon({
          className: "",
          html: `<div class="pin">${count}</div>`,
          iconSize: [34, 34],
          iconAnchor: [17, 17],
        });
        const marker = L.marker([resort.lat, resort.lng], { icon, title: resort.name }).addTo(map);
        marker.on("click", () => {
          setSelected(resort);
          setDetent("half");
          map.panTo([resort.lat, resort.lng], { animate: true });
        });
      }

      const initial = initialResortId ? resortById[initialResortId] : null;
      if (initial) {
        map.setView([initial.lat, initial.lng], 11);
      } else {
        const bounds = L.latLngBounds(resorts.map((resort) => [resort.lat, resort.lng] as [number, number]));
        map.fitBounds(bounds, { paddingTopLeft: [28, 28], paddingBottomRight: [28, 180] });
      }

      mapRef.current = map;
      setTimeout(() => map.invalidateSize(), 80);
    }

    setup();
    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, [initialResortId]);

  useEffect(() => {
    if (!selected || !mapRef.current) return;
    mapRef.current.panTo([selected.lat, selected.lng], { animate: true });
  }, [selected]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 860px)");
    const sync = () => setDesktop(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  function sheetHeightPx() {
    const parent = sheetRef.current?.parentElement?.clientHeight ?? 480;
    if (dragHeight != null) return dragHeight;
    return Math.round(parent * DETENTS[detent]);
  }

  function onHandleDown(event: PointerEvent) {
    const parent = sheetRef.current?.parentElement?.clientHeight ?? 480;
    dragStart.current = { y: event.clientY, height: Math.round(parent * DETENTS[detent]) };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  function onHandleMove(event: PointerEvent) {
    if (!dragStart.current) return;
    const parent = sheetRef.current?.parentElement?.clientHeight ?? 480;
    const next = dragStart.current.height + (dragStart.current.y - event.clientY);
    const min = parent * 0.16;
    const max = parent * 0.92;
    const rubber = next < min ? min - (min - next) * 0.35 : next > max ? max + (next - max) * 0.35 : next;
    setDragHeight(rubber);
  }

  function onHandleUp() {
    if (!dragStart.current) return;
    const parent = sheetRef.current?.parentElement?.clientHeight ?? 480;
    const height = dragHeight ?? dragStart.current.height;
    dragStart.current = null;
    setDragHeight(null);
    const ratio = height / parent;
    const entries = Object.entries(DETENTS) as [keyof typeof DETENTS, number][];
    const nearest = entries.reduce((best, current) => (Math.abs(current[1] - ratio) < Math.abs(best[1] - ratio) ? current : best));
    setDetent(nearest[0]);
  }

  return (
    <div className="map-wrap">
      <div ref={mapNode} className="map-canvas" />
      <div
        ref={sheetRef}
        className="sheet"
        style={
          desktop
            ? undefined
            : { height: sheetHeightPx(), transition: dragHeight == null ? "height 280ms cubic-bezier(0.2, 0.9, 0.2, 1)" : "none" }
        }
      >
        <div className="sheet-handle-zone" onPointerDown={onHandleDown} onPointerMove={onHandleMove} onPointerUp={onHandleUp} onPointerCancel={onHandleUp}>
          <div className="sheet-handle" />
          {selected ? (
            <>
              <h2 className="card-title">{selected.name}</h2>
              <p className="card-view">
                {selected.altitude} · {selected.regionLabel} · {cameraCountLabel(selectedCameras.length)}
              </p>
            </>
          ) : (
            <h2 className="card-title">Smučišča</h2>
          )}
        </div>
        <div className="sheet-body">
          {selected && onOpenResort ? (
            <a
              href={resortUrl(selected.id)}
              className="sheet-resort-link"
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                onOpenResort(selected.id);
              }}
            >
              <span>Stran smučišča {selected.name} · vreme in ponudba</span>
              <IconArrowRight />
            </a>
          ) : null}
          {selectedCameras.map((camera) => (
            <button key={camera.id} className="resort-row" onClick={() => (camera.kind === "external" && camera.externalUrl ? window.open(camera.externalUrl, "_blank", "noopener,noreferrer") : onOpenCamera(camera))}>
              <span>
                <strong>{camera.view}</strong>
                <span className="card-view" style={{ display: "block" }}>
                  {camera.source}
                </span>
              </span>
              <span className="badge">{isLiveVideo(camera) ? "V živo" : camera.kind === "external" ? "Odpri ↗" : camera.kind === "panorama" ? "Panorama" : "Slika"}</span>
            </button>
          ))}
          {selected?.partnerPending ? (
            <p className="partner-note">Vgradnja prenosa v živo čaka na odobritev partnerja.</p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
