// Banner der Werbe-Kampagnen aus Google Drive laden (seit 17.12.2026).
//
//   node scripts/fetch-werbung.js
//
// Lädt für ALLE Kampagnen in config/werbung.json fehlende Motive -- so liegt
// das Motiv einer kommenden Kampagne schon bereit, wenn ihr Zeitraum beginnt.
// Jedes Motiv wird geprüft (wirklich ein Bild? Drive liefert bei Fehlern eine
// HTML-Seite mit Status 200), auf höchstens die doppelte Anzeigebreite
// verkleinert und als WebP gespeichert: werbung/<drive-nummer>.webp. Maße und
// Dateiname stehen in werbung/banner.json, das build-site.js liest.
//
// sharp (Bildumwandlung) wird nur installiert, wenn wirklich etwas zu laden
// ist -- normale Scans kostet das nichts. Fehler ändern nichts; der Scan
// läuft weiter.

import fs from "fs";
import { execSync } from "child_process";
import { ladeWerbung, ladeManifest, sichereId, PLAETZE, WERBUNG_DIR, MANIFEST } from "./lib/werbung.js";

// Breite und Höhe aus JPEG (SOF-Marker) oder PNG lesen
export function bildGroesse(buf) {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { typ: "png", b: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return null;
    const m = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { typ: "jpg", h: buf.readUInt16BE(i + 5), b: buf.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return null;
}

async function sharpLaden() {
  try {
    return (await import("sharp")).default;
  } catch {
    console.log("Werbung: installiere sharp für die Bildumwandlung ...");
    execSync("npm install --no-save --no-package-lock --no-audit --no-fund sharp@0.33.5", { stdio: "ignore" });
    return (await import("sharp")).default;
  }
}

async function main() {
  const cfg = ladeWerbung();
  if (!cfg.aktiv) {
    console.log("Werbung: aus.");
    return;
  }
  const manifest = ladeManifest();
  const offen = [];
  for (const k of cfg.kampagnen || []) {
    for (const platz of Object.keys(PLAETZE)) {
      const id = k.banner?.[platz];
      if (id && !manifest[sichereId(id)]) offen.push({ k, platz, id: sichereId(id) });
    }
  }
  if (offen.length === 0) {
    console.log("Werbung: alle Motive vorhanden.");
    return;
  }
  let sharp;
  try {
    sharp = await sharpLaden();
  } catch (e) {
    console.log(`Werbung: sharp nicht verfügbar (${e.message}) -- nichts geändert.`);
    return;
  }
  fs.mkdirSync(WERBUNG_DIR, { recursive: true });
  let neu = 0;
  for (const { k, platz, id } of offen) {
    try {
      const res = await fetch(`https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download`, {
        signal: AbortSignal.timeout(60000),
      });
      const buf = Buffer.from(await res.arrayBuffer());
      const g = bildGroesse(buf);
      if (!res.ok || !g) throw new Error(`kein Bild (HTTP ${res.status}, ${buf.length} Bytes)`);
      if (g.b < 200 || g.h < 40 || g.b > 4000 || g.h > 4000) throw new Error(`ungewöhnliche Größe ${g.b}x${g.h}`);
      const breite = Math.min(g.b, PLAETZE[platz].maxBreite);
      const out = await sharp(buf).resize({ width: breite }).webp({ quality: 82 }).toBuffer({ resolveWithObject: true });
      const datei = `${WERBUNG_DIR}/${id}.webp`;
      fs.writeFileSync(datei, out.data);
      manifest[id] = { datei, b: out.info.width, h: out.info.height, original: `${g.b}x${g.h}`, kampagne: k.name };
      neu++;
      console.log(`Werbung: ${k.name} (${platz}) ${g.b}x${g.h} ${g.typ} -> ${datei} ${out.info.width}x${out.info.height}, ${Math.round(out.data.length / 1024)} KB`);
    } catch (e) {
      console.log(`Werbung: ${k.name} (${platz}) nicht geladen (${e.message}) -- Seiten bleiben wie sie sind.`);
    }
  }
  if (neu) fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n", "utf-8");
}

main();
