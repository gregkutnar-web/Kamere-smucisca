"use client";

import { useEffect, useState } from "react";

type Row = { name: string; count: number };
type StatsData = {
  days: number;
  today: { visits: number; visitors: number };
  week: { visits: number; visitors: number };
  month: { visits: number; visitors: number };
  chart: { day: string; visits: number; visitors: number }[];
  tabs: Row[];
  resorts: Row[];
  cameras: Row[];
  searches: Row[];
  closedSearches: Row[];
  devices: Row[];
  browsers: Row[];
  referrers: Row[];
  countries: Row[];
  profiles: {
    total: number;
    newInPeriod: number;
    newPerDay: { day: string; count: number }[];
    newPerWeek: { from: string; to: string; count: number }[];
    logins: { t: string; dev: string; br: string }[];
    loginsInPeriod: number;
    registrationsInPeriod: number;
  };
  alerts: { counts: Record<string, number>; resorts: Row[] };
  emails: { sent: Row[]; failed: Row[]; total: number };
  events: { top: Row[]; ics: number; shares: number };
};

function dayLabel(day: string): string {
  const [, m, d] = day.split("-");
  return Number(d) + ". " + Number(m) + ".";
}

function timeLabel(iso: string): string {
  return new Intl.DateTimeFormat("sl-SI", { timeZone: "Europe/Ljubljana", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

function List({ title, rows, empty = "Ni podatkov." }: { title: string; rows: Row[]; empty?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <section className="st-card">
      <h2>{title}</h2>
      {rows.length === 0 ? <p className="st-empty">{empty}</p> : (
        <ol className="st-list">
          {rows.map((r) => (
            <li key={r.name}>
              <span className="st-list-name">{r.name}</span>
              <span className="st-list-bar" aria-hidden="true"><span style={{ width: (r.count / max) * 100 + "%" }} /></span>
              <strong>{r.count}</strong>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function Chart({ data }: { data: StatsData["chart"] }) {
  const max = Math.max(1, ...data.map((d) => d.visits));
  const step = Math.max(1, Math.ceil(data.length / 8));
  return (
    <section className="st-card">
      <h2>Obiski po dnevih</h2>
      <div className="st-chart" role="img" aria-label="Obiski in edinstveni obiskovalci po dnevih">
        {data.map((d, i) => (
          <div className="st-chart-col" key={d.day} title={dayLabel(d.day) + " " + d.visits + " obiskov, " + d.visitors + " obiskovalcev"}>
            <div className="st-chart-bars">
              <span className="st-bar visits" style={{ height: (d.visits / max) * 100 + "%" }} />
              <span className="st-bar visitors" style={{ height: (d.visitors / max) * 100 + "%" }} />
            </div>
            <small>{i % step === 0 || i === data.length - 1 ? dayLabel(d.day) : ""}</small>
          </div>
        ))}
      </div>
      <p className="st-legend"><span className="visits" /> obiski <span className="visitors" /> edinstveni obiskovalci</p>
    </section>
  );
}

export function StatsPage() {
  const [days, setDays] = useState<7 | 30 | 90>(7);
  const [data, setData] = useState<StatsData | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "denied" | "error">("loading");

  useEffect(() => {
    document.title = "Statistika · Smučišča";
  }, []);

  useEffect(() => {
    let cancelled = false;
    setState("loading");
    fetch("/api/stats?days=" + days, { cache: "no-store" })
      .then(async (r) => {
        if (r.status === 403 || r.status === 401) { if (!cancelled) setState("denied"); return null; }
        if (!r.ok) throw new Error("stats");
        return (await r.json()) as StatsData;
      })
      .then((d) => { if (!cancelled && d) { setData(d); setState("ok"); } })
      .catch(() => { if (!cancelled) setState("error"); });
    return () => { cancelled = true; };
  }, [days]);

  return (
    <main className="st-page">
      <header className="st-head">
        <a className="st-back" href="/">← Smučišča</a>
        <h1>Statistika</h1>
        <p>Obiski, profili, obvestila in dogodki na skikamera.si.</p>
      </header>

      {state === "denied" ? (
        <section className="st-card"><h2>Ni dostopa</h2><p>Statistika je na voljo samo skrbniku. Prijavite se v skrbniški profil.</p></section>
      ) : null}
      {state === "error" ? <section className="st-card"><p>Statistike trenutno ni mogoče naložiti.</p></section> : null}

      {data && state !== "denied" ? (
        <>
          <div className="st-period" role="radiogroup" aria-label="Obdobje">
            {([7, 30, 90] as const).map((d) => (
              <button key={d} type="button" role="radio" aria-checked={days === d} className={days === d ? "on" : ""} onClick={() => setDays(d)}>{d} dni</button>
            ))}
          </div>

          <section className="st-kpis" aria-label="Obiski">
            {([["Danes", data.today], ["7 dni", data.week], ["30 dni", data.month]] as const).map(([label, v]) => (
              <div className="st-kpi" key={label}>
                <span className="st-kpi-label">{label}</span>
                <strong>{v.visits}</strong>
                <small>obiskov</small>
                <span className="st-kpi-uniq">{v.visitors} obiskovalcev</span>
              </div>
            ))}
          </section>

          <Chart data={data.chart} />

          <div className="st-grid">
            <List title="Najbolj gledana smučišča" rows={data.resorts} />
            <List title="Najbolj gledane kamere" rows={data.cameras} />
            <List title="Najbolj uporabljeni zavihki" rows={data.tabs} />
            <List title="Iskanja" rows={data.searches} />
            <List title="Iskanja zaprtih smučišč" rows={data.closedSearches} />
            <List title="Naprave" rows={data.devices} />
            <List title="Brskalniki" rows={data.browsers} />
            <List title="Od kod so prišli" rows={data.referrers} />
            {data.countries.length ? <List title="Države" rows={data.countries} /> : null}
          </div>

          <section className="st-card">
            <h2>Profili</h2>
            <div className="st-mini">
              <div><strong>{data.profiles.total}</strong><small>vseh profilov</small></div>
              <div><strong>{data.profiles.newInPeriod}</strong><small>novih v {data.days} dneh</small></div>
              <div><strong>{data.profiles.loginsInPeriod}</strong><small>prijav v {data.days} dneh</small></div>
            </div>
            <h3>Novi profili po dnevih</h3>
            <ul className="st-days">
              {data.profiles.newPerDay.map((d) => <li key={d.day}><span>{dayLabel(d.day)}</span><strong>{d.count}</strong></li>)}
            </ul>
            <h3>Novi profili po tednih</h3>
            <ul className="st-days">
              {data.profiles.newPerWeek.map((w) => <li key={w.to}><span>{dayLabel(w.from)} – {dayLabel(w.to)}</span><strong>{w.count}</strong></li>)}
            </ul>
            <h3>Zadnje prijave</h3>
            {data.profiles.logins.length === 0 ? <p className="st-empty">Ni zabeleženih prijav.</p> : (
              <ul className="st-logins">
                {data.profiles.logins.map((l, i) => <li key={i}><span>{timeLabel(l.t)}</span><span>{l.dev} · {l.br}</span></li>)}
              </ul>
            )}
          </section>

          <section className="st-card">
            <h2>Naročnine na obvestila</h2>
            <div className="st-mini">
              <div><strong>{data.alerts.counts.jutranje ?? 0}</strong><small>Vsak dan zjutraj</small></div>
              <div><strong>{data.alerts.counts["nov-sneg"] ?? 0}</strong><small>Nov sneg</small></div>
              <div><strong>{data.alerts.counts.sonce ?? 0}</strong><small>Sonce</small></div>
              <div><strong>{data.alerts.counts.powder ?? 0}</strong><small>Powder alert</small></div>
            </div>
          </section>
          <List title="Najpogosteje izbrana smučišča za obvestila" rows={data.alerts.resorts} />

          <section className="st-card">
            <h2>Poslana e-pošta v {data.days} dneh</h2>
            <p className="st-big">{data.emails.total}</p>
            {data.emails.sent.length === 0 ? <p className="st-empty">Ni zabeleženih poslanih sporočil.</p> : (
              <ul className="st-plain">{data.emails.sent.map((r) => <li key={r.name}><span>{r.name}</span><strong>{r.count}</strong></li>)}</ul>
            )}
            {data.emails.failed.length ? (
              <>
                <h3>Neuspešna pošiljanja</h3>
                <ul className="st-plain">{data.emails.failed.map((r) => <li key={r.name}><span>{r.name}</span><strong>{r.count}</strong></li>)}</ul>
              </>
            ) : null}
          </section>

          <section className="st-card">
            <h2>Dogodki</h2>
            <div className="st-mini">
              <div><strong>{data.events.ics}</strong><small>prenosov v koledar (.ics)</small></div>
              <div><strong>{data.events.shares}</strong><small>deljenj</small></div>
            </div>
          </section>
          <List title="Najbolj odprti dogodki" rows={data.events.top} />

          <p className="st-note">Statistika je lastna in ne uporablja piškotkov. Obiskovalce štejemo z dnevno zgoščeno oznako, zato se isti obiskovalec v več dneh šteje vsak dan posebej. Obiski skrbnika in robotov niso šteti.</p>
        </>
      ) : null}
    </main>
  );
}
