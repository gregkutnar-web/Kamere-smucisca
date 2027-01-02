import { useEffect, useState } from "react";
import { detectDevice, loadApproximate, type GeolocationState, type Device, type SavedPlace } from "@/lib/location";

const HELP: Record<Device, string[]> = {
  android: [
    "V Chromu se dotaknite ikone levo ob spletnem naslovu.",
    "Odprite Dovoljenja ali Nastavitve spletnega mesta in izberite Lokacija.",
    "Izberite Dovoli. Preverite tudi, ali je lokacija vklopljena na telefonu (Nastavitve → Lokacija).",
    "Preverite še, da ima Chrome v nastavitvah telefona dovoljenje za uporabo lokacije.",
  ],
  ios: [
    "V aplikaciji Nastavitve odprite Zasebnost in varnost → Lokacijske storitve.",
    "Vklopite lokacijske storitve in pri Safariju (ali brskalniku, ki ga uporabljate) izberite Med uporabo.",
    "V Safariju se dotaknite menija aA ob naslovu, nato Nastavitve spletnega mesta.",
    "Pri možnosti Lokacija izberite Dovoli ali Vprašaj.",
  ],
  desktop: [
    "Kliknite ikono levo ob spletnem naslovu v brskalniku.",
    "Odprite nastavitve spletnega mesta in pri možnosti Lokacija izberite Dovoli.",
    "Preverite še, da so lokacijske storitve vklopljene v nastavitvah računalnika.",
  ],
};

const MESSAGES = {
  denied: { title: "Dostop do lokacije je izklopljen", text: "Lokacijo lahko omogočite v brskalniku. Do takrat lahko uporabljate približen kraj ali ga izberete sami." },
  unavailable: { title: "Lokacije trenutno ni mogoče določiti", text: "Preverite, ali je lokacija na napravi vklopljena, in poskusite znova." },
  timeout: { title: "Določanje lokacije traja predolgo", text: "Naprava lokacije ni sporočila pravočasno. Poskusite znova ali izberite kraj s seznama." },
  unsupported: { title: "Brskalnik ne ponuja lokacije", text: "Ta brskalnik ne omogoča določanja lokacije. Izberite kraj s seznama ali uporabite približen kraj." },
};

function InfoIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><path d="M12 8h.01" />
    </svg>
  );
}

export function LocationInfo({ geo, place, onUseApprox, onChangePlace }: {
  geo: GeolocationState;
  place: SavedPlace | null;
  onUseApprox: (p: SavedPlace) => void;
  onChangePlace: () => void;
}) {
  const [approx, setApprox] = useState<SavedPlace | null>(null);
  const device = detectDevice();

  useEffect(() => {
    let cancelled = false;
    void loadApproximate().then((p) => { if (!cancelled) setApprox(p); });
    return () => { cancelled = true; };
  }, []);

  const isApprox = place?.source === "approx";
  const shown = isApprox ? place : null;

  return (
    <>
      {geo.error ? (
        <div className="loc-info" role="status" aria-live="polite">
          <span className="loc-info-icon"><InfoIcon /></span>
          <div className="loc-info-body">
            <strong>{MESSAGES[geo.error].title}</strong>
            <p>{MESSAGES[geo.error].text}</p>
            {geo.error === "denied" || geo.error === "unavailable" ? (
              geo.error === "denied" ? (
                <ol>{HELP[device].map((s) => <li key={s}>{s}</li>)}</ol>
              ) : (
                <details>
                  <summary>Kako vklopim lokacijo</summary>
                  <ol>{HELP[device].map((s) => <li key={s}>{s}</li>)}</ol>
                </details>
              )
            ) : null}
            {geo.error !== "unsupported" ? (
              <button type="button" className="loc-action" onClick={geo.locate} disabled={geo.locating}>
                {geo.locating ? "Določam lokacijo …" : "Poskusi znova"}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {shown ? (
        <div className="loc-approx">
          <div>
            <p><strong>Približno: {shown.name}</strong>{" · "}<button type="button" className="loc-link" onClick={onChangePlace}>spremeni</button></p>
            <small>{shown.estimated === false ? "Predizbrani kraj, ker internetna povezava ne razkrije natančnejšega kraja." : "Najbližji kraj s seznama glede na vašo internetno povezavo."}</small>
          </div>
        </div>
      ) : !place && approx ? (
        <div className="loc-approx">
          <div>
            <p>Približno: <strong>{approx.name}</strong>{" · "}<button type="button" className="loc-link" onClick={onChangePlace}>spremeni</button></p>
            <button type="button" className="loc-link" onClick={() => onUseApprox(approx)}>Uporabi ta kraj</button>
          </div>
        </div>
      ) : null}
    </>
  );
}

export function locateHint(geo: GeolocationState): string {
  if (geo.permission === "granted") return "Dovoljenje je že omogočeno.";
  if (geo.permission === "denied") return "Lokacija je v brskalniku izklopljena. Spodaj je navodilo.";
  return "Brskalnik vas bo vprašal za dovoljenje.";
}
