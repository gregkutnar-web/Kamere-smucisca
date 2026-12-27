# Smučišča

Spletna aplikacija s kamerami slovenskih smučišč. Prikazuje javne slike ARSO in Vogel ter uradne prenose Kranjske Gore.

## Zagon

```bash
npm install
npm run dev
```

Razvojni strežnik teče na `http://127.0.0.1:3000`.

## Produkcija

```bash
npm install
npm run build
npm start
```

`npm run build` zgradi vmesnik v `dist/` in strežnik v `dist-server/`. `npm start` posluša na `0.0.0.0` in na vratih iz `PORT` (privzeto `3000`).

- `/` — aplikacija
- `/health` in `/api/health` — preverjanje delovanja
- `/api/cameras` — stanje kamer
- `/api/camera/:id` — posredovana slika kamere

## Railway

Namestitev uporabi Nixpacks. Ukaza sta `npm run build` in `npm start`. Preverjanje zdravja je na `/health`.

Javne slike ARSO so prosto dostopne. Ob vsaki kameri je naveden vir.
