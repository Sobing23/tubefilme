// FSK-Lücken aus Wikidata füllen (seit 06.12.2026).
//
//   node scripts/fetch-fsk-wikidata.js            (schreibt data/filme.json)
//   node scripts/fetch-fsk-wikidata.js --trocken  (nur zählen)
//
// TMDB führt die deutsche Freigabe bei rund der Hälfte der Filme nicht
// (fetch-fsk.js speichert dann "fsk: null"). Wikidata kennt die FSK für
// rund 19.000 Filme (Feld P1981), zugeordnet über die TMDB-Nummer (P4947).
// Messlauf vom 06.12.2026: füllt 497 Lücken; bei 1.415 Filmen mit
// vorhandener FSK stimmen 86 % überein, Abweichungen fast immer eine Stufe.
//
// Regeln:
//   - Gefüllt werden NUR Lücken (fsk leer). Eine vorhandene FSK von TMDB
//     wird nie überschrieben.
//   - Gefüllte Filme bekommen die Marke fskQuelle: "wikidata".
//   - Hat Wikidata mehrere Freigaben (Schnittfassungen), zählt die höchste.
//   - Eine einzige Abfrage je Lauf. Ist Wikidata nicht erreichbar, endet das
//     Skript ohne Änderung und OHNE Fehler -- der Scan läuft weiter.
//   - Läuft nach fetch-fsk.js (erst dann steht fest, wo TMDB nichts hat).

import fs from "fs";

const FILME_PATH = "data/filme.json";
const TROCKEN = process.argv.includes("--trocken");
// Zum Testen ohne Netz: Datei mit der CSV-Antwort (Kopfzeile "tmdb,l")
const CSV_DATEI = process.env.WIKIDATA_CSV;

const leer = (m) => String(m.fsk ?? "").replace(/\D/g, "") === "";

// CSV "tmdb,Bezeichnung" -> Map tmdbId -> "0|6|12|16|18" (höchste Freigabe)
export function fskAusCsv(csv) {
  const jeFilm = new Map();
  for (const z of csv.trim().split("\n").slice(1)) {
    const i = z.indexOf(",");
    if (i < 0) continue;
    const tmdb = z.slice(0, i).trim();
    const label = z.slice(i + 1).trim().replace(/^"|"$/g, "");
    const zahl = (label.match(/\b(0|6|12|16|18)\b/) || [])[1];
    if (!/^\d+$/.test(tmdb) || !zahl) continue;
    jeFilm.set(tmdb, Math.max(jeFilm.get(tmdb) ?? -1, Number(zahl)));
  }
  return new Map([...jeFilm].map(([t, n]) => [t, String(n)]));
}

async function ladeCsv() {
  if (CSV_DATEI) return fs.readFileSync(CSV_DATEI, "utf-8");
  const q = `SELECT ?tmdb ?l WHERE { ?f wdt:P4947 ?tmdb; wdt:P1981 ?fsk. ?fsk rdfs:label ?l. FILTER(LANG(?l)="de") }`;
  const res = await fetch(`https://query.wikidata.org/sparql?query=${encodeURIComponent(q)}`, {
    headers: { Accept: "text/csv", "User-Agent": "tubefilme-fsk/1.0 (https://www.tubefilme.de)" },
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function main() {
  const filme = JSON.parse(fs.readFileSync(FILME_PATH, "utf-8"));
  const luecken = filme.filter((m) => m.tmdbId && leer(m));
  console.log(`${filme.length} Filme, ${luecken.length} mit TMDB-Nummer ohne FSK.`);
  if (luecken.length === 0) return;

  let quelle;
  try {
    quelle = fskAusCsv(await ladeCsv());
  } catch (err) {
    console.log(`Wikidata nicht erreichbar (${err.message}) -- nichts geändert.`);
    return;
  }
  // Schutz gegen eine abgeschnittene oder leere Antwort
  if (quelle.size < 5000) {
    console.log(`Wikidata lieferte nur ${quelle.size} Filme (erwartet rund 19.000) -- nichts geändert.`);
    return;
  }

  const verteilung = {};
  let neu = 0;
  for (const m of luecken) {
    const fsk = quelle.get(String(m.tmdbId));
    if (!fsk) continue;
    m.fsk = fsk;
    m.fskQuelle = "wikidata";
    verteilung[fsk] = (verteilung[fsk] || 0) + 1;
    neu++;
  }
  const gesamt = filme.filter((m) => m.fskQuelle === "wikidata").length;
  console.log(`FSK aus Wikidata: ${neu} neu gefüllt ${JSON.stringify(verteilung)}, ${gesamt} insgesamt aus Wikidata, ${luecken.length - neu} Lücken bleiben.`);
  if (neu > 0 && !TROCKEN) fs.writeFileSync(FILME_PATH, JSON.stringify(filme, null, 2), "utf-8");
}

main();
