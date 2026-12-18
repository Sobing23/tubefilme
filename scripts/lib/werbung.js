// Werbeplatz (seit 17.12.2026). Gemeinsam genutzt von scripts/fetch-werbung.js
// (lädt und verkleinert die Bilder) und scripts/build-site.js (baut den Platz
// in die Seiten).
//
// Warum kein Ad-Tag von NordVPN (JavaScript oder iFrame): Die Ad-Gruppen im
// Partnerkonto waren am 17.12.2026 leer oder enthielten nur inaktive Motive,
// und ein fremdes Skript bzw. iFrame von go.nordvpn.com hätte beim Seitenaufruf
// Daten an NordVPN geschickt (Einwilligung/Cookie-Banner nötig) und PageSpeed
// gekostet. Stattdessen: Banner als eigene Datei unter /werbung/, Link über
// den Tracking-Link. Beim Seitenaufruf geht nichts an NordVPN, erst beim Klick.
//
// Je Kampagne bis zu drei Motive: "handy" (unter 760 px, beliebiges
// Format, z. B. 1200x628 oder 300x250), "desktop" (760 bis 1199 px, z. B.
// 728x90) und "breit" (ab 1200 px, z. B. 1500x300; fehlt es, gilt "desktop"). Die Maße stehen nach dem Laden in werbung/banner.json.

import fs from "fs";

export const WERBUNG_DIR = "werbung";
export const MANIFEST = `${WERBUNG_DIR}/banner.json`;
export const PLAETZE = {
  handy: { maxBreite: 720 }, // doppelt so breit wie am Handy angezeigt (scharf)
  desktop: { maxBreite: 1456 },
  breit: { maxBreite: 2000 }, // ab 1200 px, angezeigt höchstens 1000 px breit
};

export function ladeWerbung() {
  try {
    return JSON.parse(fs.readFileSync("config/werbung.json", "utf-8"));
  } catch {
    return { aktiv: false, kampagnen: [] };
  }
}

export function ladeManifest() {
  try {
    return JSON.parse(fs.readFileSync(MANIFEST, "utf-8"));
  } catch {
    return {};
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

export const sichereId = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, "");
