// Banner der aktuellen Kampagne aus Google Drive laden (seit 17.12.2026).
//
//   node scripts/fetch-werbung.js
//
// Lädt nur fehlende Dateien nach werbung/<drive-nummer>.jpg. Prüft, dass die
// Antwort wirklich ein Bild in der erwarteten Größe ist (Drive liefert bei
// Fehlern eine HTML-Seite mit Status 200). Schlägt etwas fehl, bleibt alles
// wie es ist und der Scan läuft weiter -- build-site.js zeigt einen Banner
// nur, wenn die Datei da ist.

import fs from "fs";
import { ladeWerbung, aktuelleKampagne, bannerDatei, FORMATE, WERBUNG_DIR } from "./lib/werbung.js";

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

async function main() {
  const cfg = ladeWerbung();
  const k = aktuelleKampagne(cfg);
  if (!k) {
    console.log("Werbung: keine aktive Kampagne.");
    return;
  }
  fs.mkdirSync(WERBUNG_DIR, { recursive: true });
  for (const format of FORMATE) {
    const id = k.banner?.[format];
    if (!id) continue;
    const ziel = bannerDatei(id);
    if (fs.existsSync(ziel)) continue;
    const [b, h] = format.split("x").map(Number);
    try {
      const res = await fetch(`https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download`, {
        signal: AbortSignal.timeout(30000),
      });
      const buf = Buffer.from(await res.arrayBuffer());
      const g = bildGroesse(buf);
      if (!res.ok || !g) throw new Error(`kein Bild (HTTP ${res.status}, ${buf.length} Bytes)`);
      if (g.typ !== "jpg") throw new Error(`erwartet JPEG, erhalten ${g.typ}`);
      if (g.b !== b || g.h !== h) throw new Error(`Größe ${g.b}x${g.h} statt ${format}`);
      if (buf.length > 300000) throw new Error(`zu groß (${buf.length} Bytes)`);
      fs.writeFileSync(ziel, buf);
      console.log(`Werbung: ${k.name} ${format} geladen (${Math.round(buf.length / 1024)} KB) -> ${ziel}`);
    } catch (e) {
      console.log(`Werbung: ${k.name} ${format} nicht geladen (${e.message}) -- Seiten bleiben wie sie sind.`);
    }
  }
}

main();
