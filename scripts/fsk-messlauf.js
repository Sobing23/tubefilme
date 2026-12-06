// FSK-Messlauf (06.12.2026): Woher bekommen wir die fehlenden FSK-Freigaben?
//
//   node scripts/fsk-messlauf.js
//
// Bei rund der Hälfte der Filme fehlt die FSK (TMDB führt die deutsche
// Freigabe oft nicht). Dieser Lauf misst zwei mögliche Quellen und ändert
// NICHTS:
//   1. Wikidata: Feld "FSK-Altersfreigabe" (P1981), zugeordnet über die
//      TMDB-Nummer (P4947) -- eine einzige SPARQL-Abfrage.
//   2. YouTube: contentDetails.contentRating (fskRating, ytRating) der Videos
//      -- 1 Einheit je 50 Videos.
// Je Quelle: Wie viele Lücken würde sie füllen, und wie oft stimmt sie mit
// der vorhandenen FSK überein (Maß für die Verlässlichkeit)?

import fs from "fs";

const KEY = process.env.YOUTUBE_API_KEY;
const filme = JSON.parse(fs.readFileSync("data/filme.json", "utf-8")).filter((m) => m.verfuegbar !== false);
const fskVon = (m) => {
  const z = String(m.fsk ?? "").replace(/\D/g, "");
  return z === "" ? null : z;
};
const ohne = filme.filter((m) => fskVon(m) === null);
const mit = filme.filter((m) => fskVon(m) !== null);
console.log(`Filme: ${filme.length}, mit FSK ${mit.length}, ohne ${ohne.length} (davon mit TMDB ${ohne.filter((m) => m.tmdbId).length})`);

function bericht(name, quelle /* Map key -> "0|6|12|16|18" */, schluessel) {
  const fuellt = ohne.filter((m) => quelle.has(schluessel(m)));
  const vergleich = mit.filter((m) => quelle.has(schluessel(m)));
  const gleich = vergleich.filter((m) => quelle.get(schluessel(m)) === fskVon(m));
  const verteilung = {};
  for (const m of fuellt) verteilung[quelle.get(schluessel(m))] = (verteilung[quelle.get(schluessel(m))] || 0) + 1;
  console.log(`\n== ${name}`);
  console.log(`   Einträge in der Quelle für unsere Filme: ${fuellt.length + vergleich.length}`);
  console.log(`   würde füllen: ${fuellt.length} von ${ohne.length} Lücken -- Verteilung ${JSON.stringify(verteilung)}`);
  console.log(`   Kontrolle: bei ${vergleich.length} Filmen mit vorhandener FSK stimmen ${gleich.length} überein (${vergleich.length ? Math.round((gleich.length / vergleich.length) * 100) : 0} %)`);
  const abw = {};
  for (const m of vergleich) if (quelle.get(schluessel(m)) !== fskVon(m)) abw[`${fskVon(m)}->${quelle.get(schluessel(m))}`] = (abw[`${fskVon(m)}->${quelle.get(schluessel(m))}`] || 0) + 1;
  console.log(`   Abweichungen (vorhanden->Quelle): ${JSON.stringify(abw)}`);
  for (const m of vergleich.filter((m) => quelle.get(schluessel(m)) !== fskVon(m)).slice(0, 12)) console.log(`     ABW | ${m.title} (${String(m.releaseDate || "").slice(0, 4)}) | bei uns ${fskVon(m)} | Quelle ${quelle.get(schluessel(m))}`);
  for (const m of fuellt.slice(0, 15)) console.log(`     NEU | ${m.title} (${String(m.releaseDate || "").slice(0, 4)}) | ${quelle.get(schluessel(m))} | ${m.channelName}`);
  return fuellt;
}

async function wikidata() {
  const q = `SELECT ?tmdb ?l WHERE { ?f wdt:P4947 ?tmdb; wdt:P1981 ?fsk. ?fsk rdfs:label ?l. FILTER(LANG(?l)="de") }`;
  const res = await fetch(`https://query.wikidata.org/sparql?query=${encodeURIComponent(q)}`, {
    headers: { Accept: "text/csv", "User-Agent": "tubefilme-fsk-messlauf/1.0 (https://www.tubefilme.de)" },
  });
  if (!res.ok) throw new Error(`Wikidata HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const zeilen = (await res.text()).trim().split("\n").slice(1);
  const labels = {};
  const jeFilm = new Map(); // tmdbId -> Set(FSK)
  for (const z of zeilen) {
    const i = z.indexOf(",");
    const tmdb = z.slice(0, i).trim();
    const label = z.slice(i + 1).trim().replace(/^"|"$/g, "");
    labels[label] = (labels[label] || 0) + 1;
    const zahl = (label.match(/\b(0|6|12|16|18)\b/) || [])[1];
    if (!zahl) continue;
    if (!jeFilm.has(tmdb)) jeFilm.set(tmdb, new Set());
    jeFilm.get(tmdb).add(zahl);
  }
  console.log(`\nWikidata: ${zeilen.length} Zeilen, ${jeFilm.size} Filme mit TMDB-Nummer und FSK. Bezeichnungen: ${JSON.stringify(labels)}`);
  // Mehrere Freigaben (Schnittfassungen): die höchste nehmen
  const aus = new Map();
  let mehrfach = 0;
  for (const [t, s] of jeFilm) {
    if (s.size > 1) mehrfach++;
    aus.set(t, String(Math.max(...[...s].map(Number))));
  }
  console.log(`   davon mit mehreren Freigaben: ${mehrfach} (höchste zählt)`);
  return aus;
}

async function youtube() {
  if (!KEY) throw new Error("YOUTUBE_API_KEY fehlt");
  const aus = new Map();
  const arten = {};
  let einheiten = 0;
  for (let i = 0; i < filme.length; i += 50) {
    const ids = filme.slice(i, i + 50).map((m) => m.videoId);
    const res = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=contentDetails&id=${ids.join(",")}&key=${KEY}`);
    if (!res.ok) throw new Error(`YouTube HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    einheiten++;
    for (const v of (await res.json()).items || []) {
      const r = v.contentDetails.contentRating || {};
      for (const [k, w] of Object.entries(r)) arten[`${k}=${w}`] = (arten[`${k}=${w}`] || 0) + 1;
      const fsk = { fsk0: "0", fsk6: "6", fsk12: "12", fsk16: "16", fsk18: "18" }[r.fskRating];
      if (fsk) aus.set(v.id, fsk);
      else if (r.ytRating === "ytAgeRestricted") aus.set(v.id, "18");
    }
  }
  console.log(`\nYouTube: ${einheiten} Einheiten. Alle gemeldeten Einstufungen: ${JSON.stringify(arten)}`);
  return aus;
}

const ergebnis = {};
try {
  const w = await wikidata();
  ergebnis.wikidata = bericht("Wikidata (P1981 über TMDB-Nummer)", w, (m) => String(m.tmdbId || "")).length;
} catch (e) {
  console.log(`Wikidata fehlgeschlagen: ${e.message}`);
}
try {
  const y = await youtube();
  ergebnis.youtube = bericht("YouTube (fskRating, ytAgeRestricted als 18)", y, (m) => m.videoId).length;
} catch (e) {
  console.log(`YouTube fehlgeschlagen: ${e.message}`);
}
console.log(`\nZusammenfassung: ${JSON.stringify(ergebnis)}`);
