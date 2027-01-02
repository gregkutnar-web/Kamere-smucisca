import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "leaflet/dist/leaflet.css";
import "../app/globals.css";
import "../app/extras.css";
import "../app/theme.css";
import "../app/profile.css";
import "../app/alps.css";
import "../app/top10.css";
import "../app/events.css";
import "../app/stats.css";
import "../app/location.css";
import "../app/home-filters.css";
import "../app/favorites.css";
import { App } from "../components/App";

const root = document.getElementById("root");
if (!root) throw new Error("Manjka korenski element.");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
