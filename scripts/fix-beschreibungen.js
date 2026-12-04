// Ersetzt unbrauchbare Filmbeschreibungen durch den Inhaltstext aus der
// YouTube-Beschreibung (seit 04.12.2026). Läuft im Scan nach fix-titles.js.
//
//   node scripts/fix-beschreibungen.js            -> ändert data/filme.json
//   node scripts/fix-beschreibungen.js --trocken  -> zählt nur, ändert nichts
//   node scripts/fix-beschreibungen.js --beispiele 25 -> zeigt Vorher/Nachher
//
// Unbrauchbar ist eine Beschreibung, wenn sie
//   - leer ist,
//   - kürzer als 80 Zeichen ist,
//   - Werbemüll ist (Kanalspruch, Link, Abo-Aufruf; siehe istMuell), oder
//   - bei mindestens 3 Filmen desselben Kanals mit verschiedenen Titeln
//     wortgleich steht (Kanalbaustein).
// Eine brauchbare Beschreibung -- vor allem jede deutsche TMDB-Beschreibung
// -- wird nie angefasst.
//
// Ersatz: Inhaltstext aus der YouTube-Beschreibung (lib/beschreibung.js).
// Gibt es keinen, wird Werbemüll und ein Kanalbaustein geleert (leer schadet
// weniger als derselbe Spruch auf 80 Filmseiten); kurze, sachliche Texte
// ("Western mit John Wayne.") bleiben dann stehen.
//
// Ersetzte Texte tragen overviewQuelle: "youtube". Liefert ein späterer
// TMDB-Abgleich eine deutsche Beschreibung, ersetzt diese sie ganz normal.

import fs from "fs/promises";
import { inhaltAusBeschreibung, kanalZeilenZaehlen, istMuell } from "./lib/beschreibung.js";

const FILME = "data/filme.json";
const KANDIDATEN = "data/candidates.json";

const args = process.argv.slice(2);
const TROCKEN = args.includes("--trocken") || args.includes("--beispiele");
const BEISPIELE = args.includes("--beispiele") ? parseInt(args[args.indexOf("--beispiele") + 1], 10) || 25 : 0;

const ws = (s) => (s || "").replace(/\s+/g, " ").trim();

async function main() {
  const filme = JSON.parse(await fs.readFile(FILME, "utf-8"));
  const kandidaten = JSON.parse(await fs.readFile(KANDIDATEN, "utf-8"));
  const videoById = new Map(kandidaten.map((v) => [v.videoId, v]));
  const kanalZeilen = kanalZeilenZaehlen(kandidaten);

  // Kanalbausteine unter den vorhandenen Beschreibungen: gleicher Text bei
  // mindestens 3 Filmen eines Kanals mit verschiedenen Titeln
  const titelJeText = new Map();
  for (const m of filme) {
    const t = ws(m.overview);
    if (!t) continue;
    const k = `${m.channelName}|${t}`;
    if (!titelJeText.has(k)) titelJeText.set(k, new Set());
    // Mehrteiler ("Teil 1", "E02") teilen sich zu Recht eine Beschreibung --
    // sie zählen als ein Titel
    titelJeText.get(k).add(
      (m.title || "")
        .toLowerCase()
        .replace(/\b(teil|part|folge|episode|e|ep)\s*\d+\b/g, "")
        .replace(/[^a-zäöüß]+/g, " ")
        .trim()
    );
  }
  const istBaustein = (m) => (titelJeText.get(`${m.channelName}|${ws(m.overview)}`) || new Set()).size >= 3;

  const z = { ersetzt: 0, geleert: 0, ohneErsatz: 0, unbrauchbar: 0, unveraendert: 0 };
  const beispiele = [];
  for (const m of filme) {
    const alt = ws(m.overview);
    const muell = !!alt && (istMuell(alt) || istBaustein(m));
    // Schon aus YouTube übernommene Texte werden jedes Mal neu geschnitten --
    // so wirken Verbesserungen an lib/beschreibung.js auch auf sie.
    const ausYoutube = m.overviewQuelle === "youtube";
    const unbrauchbar = !alt || alt.length < 80 || muell || ausYoutube;
    if (!unbrauchbar) continue;

    const video = videoById.get(m.videoId);
    const neu = video ? inhaltAusBeschreibung(video, m.title, kanalZeilen) : "";
    if (ausYoutube && neu === alt) {
      z.unveraendert++; // schon sauber übernommen
      continue;
    }
    z.unbrauchbar++;
    if (neu && neu !== alt) {
      z.ersetzt++;
      beispiele.push({ m, alt, neu });
      if (!TROCKEN) {
        m.overview = neu;
        m.overviewQuelle = "youtube";
      }
    } else if (!neu && muell) {
      z.geleert++;
      beispiele.push({ m, alt, neu: "" });
      if (!TROCKEN) {
        m.overview = "";
        delete m.overviewQuelle;
      }
    } else {
      z.ohneErsatz++;
    }
  }

  console.log(
    `Beschreibungen: ${z.unbrauchbar} unbrauchbar -> ${z.ersetzt} ersetzt, ${z.geleert} Werbemüll geleert, ${z.ohneErsatz} ohne Ersatz (bleiben); ${z.unveraendert} schon aus YouTube übernommen, unverändert.`
  );

  if (BEISPIELE) {
    // gleichmäßig über die Liste verteilt, damit alle Kanäle vorkommen
    const schritt = Math.max(1, Math.floor(beispiele.length / BEISPIELE));
    for (const { m, alt, neu } of beispiele.filter((_, i) => i % schritt === 0).slice(0, BEISPIELE)) {
      console.log(`\n## ${m.title} (${m.channelName}${m.tmdbId ? ", TMDB" : ""})`);
      console.log(`   VORHER: ${alt ? alt.slice(0, 160) : "(leer)"}`);
      console.log(`   NACHHER: ${neu || "(leer)"}`);
    }
  }

  if (!TROCKEN && (z.ersetzt || z.geleert)) {
    await fs.writeFile(FILME, JSON.stringify(filme, null, 2), "utf-8");
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
