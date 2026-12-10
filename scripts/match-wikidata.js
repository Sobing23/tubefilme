// TMDB-Nummer für Filme ohne Zuordnung über Wikidata finden (seit 10.12.2026).
//
//   node scripts/match-wikidata.js
//   WIKIDATA_DIR=ordner node scripts/match-wikidata.js   (Test ohne Netz)
//
// Schreibt nur data/wikidata-matches.json. Angewendet werden die Treffer von
// match-tmdb.js (im Scan direkt danach): Film-Daten von TMDB holen, Eintrag
// mit matchSource "wikidata" ersetzen. Danach laufen dieselben Prüfungen wie
// bei jeder normalen Zuordnung (verify-plausibility.js) -- anders als die
// Handzuordnungen aus manual-matches.json sind sie davon NICHT ausgenommen.
//
// Regeln und Stufen: scripts/lib/wikidata-abgleich.js. Übernommen werden nur
// Stufen mit mindestens 95 % Trefferquote im Messlauf vom 10.12.2026.
//
// Wikidata wird nur abgefragt, wenn es Filme gibt, die noch nie oder zuletzt
// vor mehr als 30 Tagen geprüft wurden (7 Abfragen, rund 2,5 Minuten).
// Fällt eine Abfrage aus, ändert das Skript nichts -- ohne Jahr oder Regie
// wären die Stufen nicht mehr die gemessenen.

import fs from "fs";
import { ladeWikidata, pruefeFilm, wirdUebernommen } from "./lib/wikidata-abgleich.js";

const DATEI = "data/wikidata-matches.json";
const NEU_PRUEFEN_TAGE = 30;
const heute = new Date().toISOString().slice(0, 10);

const lies = (p, leer) => {
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8"));
  } catch {
    return leer;
  }
};

async function main() {
  const stand = lies(DATEI, {});
  stand._hinweis ||= "Von scripts/match-wikidata.js geschrieben. treffer: videoId -> TMDB-Nummer (von match-tmdb.js angewendet). geprueft: videoId -> letztes Prüfdatum. Einen falschen Treffer sperrt man über data/rejected-matches.json, nicht durch Löschen hier.";
  stand.treffer ||= {};
  stand.geprueft ||= {};

  const filme = lies("data/filme.json", []);
  const gesperrt = lies("data/rejected-matches.json", {});
  const grenze = new Date(Date.now() - NEU_PRUEFEN_TAGE * 864e5).toISOString().slice(0, 10);
  // Ein Treffer, der später gesperrt wurde (rejected-matches.json), zählt als
  // nicht vorhanden: Der Film wird ohne diese Nummer neu geprüft.
  const trefferGilt = (id) => stand.treffer[id] && !(gesperrt[id] || []).map(Number).includes(Number(stand.treffer[id]));
  const gesperrterTreffer = (id) => stand.treffer[id] && !trefferGilt(id);
  const offen = filme.filter(
    (m) =>
      !m.tmdbId &&
      m.verfuegbar !== false &&
      (gesperrterTreffer(m.videoId) || (!trefferGilt(m.videoId) && (!stand.geprueft[m.videoId] || stand.geprueft[m.videoId] < grenze)))
  );
  console.log(`${filme.filter((m) => !m.tmdbId).length} Filme ohne TMDB-Zuordnung, ${offen.length} davon zu prüfen.`);
  if (offen.length === 0) return;

  const { index, fehlt } = await ladeWikidata();
  if (!index || fehlt.length) {
    console.log(`Wikidata unvollständig (${fehlt.join(", ") || "keine Titel"}) -- nichts geändert.`);
    return;
  }

  const kandidaten = lies("data/candidates.json", []);
  const beschreibung = new Map((Array.isArray(kandidaten) ? kandidaten : Object.values(kandidaten)).map((v) => [v.videoId, v.description || ""]));

  const stufen = {};
  let neu = 0;
  for (const m of offen) {
    const sperre = (gesperrt[m.videoId] || []).map(Number);
    const r = pruefeFilm(m, index, beschreibung.get(m.videoId), sperre);
    stufen[r.stufe] = (stufen[r.stufe] || 0) + 1;
    stand.geprueft[m.videoId] = heute;
    if (!wirdUebernommen(r) || sperre.includes(Number(r.wahl.id))) {
      if (stand.treffer[m.videoId]) delete stand.treffer[m.videoId]; // gesperrter Alt-Treffer
      continue;
    }
    stand.treffer[m.videoId] = Number(r.wahl.id);
    neu++;
    console.log(`   NEU | ${m.title} | ${m.channelName} -> TMDB ${r.wahl.id} ${r.wahl.js.join("/")} [${r.stufe}, ${r.ueber}, ${r.wahl.gruende.join("+")}]`);
  }
  console.log(`Geprüft: ${offen.length} ${JSON.stringify(stufen)} -- ${neu} neue Treffer, ${Object.keys(stand.treffer).length} insgesamt.`);
  fs.writeFileSync(DATEI, JSON.stringify(stand, null, 2) + "\n", "utf-8");
}

main();
