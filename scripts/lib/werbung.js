// Werbeplatz (seit 17.12.2026). Gemeinsam genutzt von scripts/fetch-werbung.js
// (lädt die Bilder) und scripts/build-site.js (baut den Platz in die Seiten).
//
// Warum kein Ad-Tag von NordVPN (JavaScript oder iFrame): Die Ad-Gruppen im
// Partnerkonto waren am 17.12.2026 leer oder enthielten nur inaktive Motive,
// und ein fremdes Skript bzw. iFrame von go.nordvpn.com hätte beim Seitenaufruf
// Daten an NordVPN geschickt (Einwilligung/Cookie-Banner nötig) und PageSpeed
// gekostet. Stattdessen: Banner als eigene Datei unter /werbung/, Link über
// den Tracking-Link. Beim Seitenaufruf geht nichts an NordVPN, erst beim Klick.

import fs from "fs";

export const WERBUNG_DIR = "werbung";
export const FORMATE = ["300x250", "728x90"];

export function ladeWerbung() {
  try {
    return JSON.parse(fs.readFileSync("config/werbung.json", "utf-8"));
  } catch {
    return { aktiv: false, kampagnen: [] };
  }
}

// Gültige Kampagne für ein Datum (JJJJ-MM-TT): die erste mit passendem
// Zeitraum, sonst die erste ohne Zeitraum
export function aktuelleKampagne(cfg, heute = new Date().toISOString().slice(0, 10)) {
  if (!cfg.aktiv) return null;
  const k = cfg.kampagnen || [];
  const mitZeit = k.find((x) => (x.von || x.bis) && (!x.von || x.von <= heute) && (!x.bis || heute <= x.bis));
  return mitZeit || k.find((x) => !x.von && !x.bis) || null;
}

export const bannerDatei = (driveId) => `${WERBUNG_DIR}/${driveId.replace(/[^A-Za-z0-9_-]/g, "")}.jpg`;
