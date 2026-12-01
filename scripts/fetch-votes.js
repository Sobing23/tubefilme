// Holt für TMDB-zugeordnete Filme die Zahl der Bewertungen (voteCount) und
// frischt die Durchschnittsnote (voteAverage) auf.
//
// Grund (01.12.2026): Gespeichert war nur die Note. Die "besten" Filme
// waren damit Filme mit einer einzigen 10-Punkte-Stimme ("Dr. Berg - Nur
// das Leben zählt", "Feiertag", "Is was, Kanzler?" ...). Mit der
// Stimmenzahl gewichtet build-site.js die Note (gewichteteNote): Ein Film
// braucht genug Stimmen, bevor seine Note zählt.
//
// Inkrementell und gedeckelt: je Lauf höchstens MAX_JE_LAUF Anfragen
// (rund 5 Minuten), zuerst Filme ohne Stimmenzahl, danach die am längsten
// nicht aufgefrischten (älter als ERNEUT_NACH_TAGEN). Der Bestand ist so
// nach wenigen Läufen vollständig und bleibt danach aktuell.
//
//   node scripts/fetch-votes.js

import fs from "fs/promises";

const BEARER_TOKEN = process.env.TMDB_BEARER_TOKEN;
const FILME_PATH = "data/filme.json";
const TMDB_BASE = "https://api.themoviedb.org/3";
const DELAY_MS = 110;
const MAX_JE_LAUF = 2500;
const ERNEUT_NACH_TAGEN = 60;

if (!BEARER_TOKEN) {
  console.error("Fehler: TMDB_BEARER_TOKEN ist nicht gesetzt.");
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function holeStimmen(tmdbId, versuch = 0) {
  const res = await fetch(`${TMDB_BASE}/movie/${tmdbId}`, {
    headers: { Authorization: `Bearer ${BEARER_TOKEN}`, accept: "application/json" },
  });
  if (res.status === 429 && versuch < 5) {
    await sleep(1000);
    return holeStimmen(tmdbId, versuch + 1);
  }
  if (res.status === 404) return { voteCount: 0, voteAverage: null }; // bei TMDB gelöscht
  if (!res.ok) throw new Error(`TMDB Fehler ${res.status}`);
  const json = await res.json();
  return { voteCount: json.vote_count || 0, voteAverage: json.vote_average ?? null };
}

async function main() {
  const filme = JSON.parse(await fs.readFile(FILME_PATH, "utf-8"));
  const alter = (m) => (Date.now() - Date.parse(m.stimmenStand || 0)) / 86400000;
  const ohne = filme.filter((m) => m.tmdbId && m.voteCount === undefined);
  const veraltet = filme
    .filter((m) => m.tmdbId && m.voteCount !== undefined && alter(m) >= ERNEUT_NACH_TAGEN)
    .sort((a, b) => alter(b) - alter(a));
  const offen = [...ohne, ...veraltet].slice(0, MAX_JE_LAUF);
  console.log(`Ohne Stimmenzahl: ${ohne.length}, veraltet: ${veraltet.length}, jetzt: ${offen.length}`);
  if (offen.length === 0) return;

  const heute = new Date().toISOString().slice(0, 10);
  let fehler = 0;
  for (let i = 0; i < offen.length; i++) {
    const m = offen[i];
    try {
      const s = await holeStimmen(m.tmdbId);
      m.voteCount = s.voteCount;
      if (s.voteAverage !== null) m.voteAverage = s.voteAverage;
      m.stimmenStand = heute;
    } catch (e) {
      fehler++;
    }
    if ((i + 1) % 500 === 0) {
      console.log(`... ${i + 1} / ${offen.length}`);
      await fs.writeFile(FILME_PATH, JSON.stringify(filme, null, 2), "utf-8");
    }
    await sleep(DELAY_MS);
  }
  await fs.writeFile(FILME_PATH, JSON.stringify(filme, null, 2), "utf-8");
  console.log(`Stimmenzahl ergänzt: ${offen.length - fehler}, Fehler: ${fehler}, noch offen: ${Math.max(0, ohne.length - offen.length)}`);
}

main();
