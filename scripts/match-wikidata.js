// TMDB-Nummer für Filme ohne Zuordnung über Wikidata finden (seit 10.12.2026).
//
//   node scripts/match-wikidata.js
//   WIKIDATA_DIR=ordner node scripts/match-wikidata.js   (Test ohne Netz)
//
// Schreibt data/wikidata-matches.json und -- nur bei der Nachprüfung --
// data/rejected-matches.json. Angewendet werden die Treffer von
// match-tmdb.js (im Scan direkt danach): Film-Daten von TMDB holen, Eintrag
// mit matchSource "wikidata" ersetzen. Danach laufen dieselben Prüfungen wie
// bei jeder normalen Zuordnung (verify-plausibility.js) -- anders als die
// Handzuordnungen aus manual-matches.json sind sie davon NICHT ausgenommen.
//
// Regeln und Stufen: scripts/lib/wikidata-abgleich.js. Übernommen werden nur
// Stufen mit mindestens 95 % Trefferquote im Messlauf vom 10.12.2026.
//
// Aufbau von data/wikidata-matches.json:
//   treffer:    videoId -> TMDB-Nummer (wird von match-tmdb.js angewendet)
//   titel:      videoId -> Bibliothekstitel VOR der Zuordnung (danach steht
//               dort der TMDB-Titel; die Nachprüfung braucht den alten)
//   bestaetigt: videoId -> Datum, an dem der Treffer mit VOLLSTÄNDIGEN
//               Wikidata-Daten bestätigt wurde
//   geprueft:   videoId -> letztes Prüfdatum (auch ohne Treffer)
//
// Nachprüfung: Treffer ohne "bestaetigt" (der erste Scan am 10.12.2026 lief
// mit abgeschnittenen Wikidata-Antworten) werden mit vollständigen Daten
// erneut geprüft. Hält einer nicht, kommt er in rejected-matches.json;
// match-tmdb.js nimmt die Zuordnung dann zurück und sucht den Film neu.
//
// Wikidata wird nur abgefragt, wenn es etwas zu tun gibt (ungeprüfte oder vor
// über 30 Tagen geprüfte Filme, unbestätigte Treffer; 7 Abfragen, rund
// 2,5 Minuten). Fällt eine Abfrage aus oder ist sie abgeschnitten, ändert das
// Skript nichts.

import fs from "fs";
import { ladeWikidata, pruefeFilm, wirdUebernommen } from "./lib/wikidata-abgleich.js";

const DATEI = "data/wikidata-matches.json";
const SPERRE = "data/rejected-matches.json";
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
  stand._hinweis =
    "Von scripts/match-wikidata.js geschrieben. treffer: videoId -> TMDB-Nummer (von match-tmdb.js angewendet). titel: Bibliothekstitel vor der Zuordnung. bestaetigt: mit vollständigen Wikidata-Daten bestätigt am. geprueft: letztes Prüfdatum. Einen falschen Treffer sperrt man über data/rejected-matches.json, nicht durch Löschen hier.";
  stand.treffer ||= {};
  stand.titel ||= {};
  stand.bestaetigt ||= {};
  stand.geprueft ||= {};

  const filme = lies("data/filme.json", []);
  const gesperrt = lies(SPERRE, {});
  const istGesperrt = (v, id) => (gesperrt[v] || []).map(Number).includes(Number(id));
  const grenze = new Date(Date.now() - NEU_PRUEFEN_TAGE * 864e5).toISOString().slice(0, 10);

  // Ein Treffer, der später gesperrt wurde, zählt als nicht vorhanden: Der
  // Film wird ohne diese Nummer neu geprüft.
  const trefferGilt = (v) => stand.treffer[v] && !istGesperrt(v, stand.treffer[v]);
  const offen = filme.filter(
    (m) =>
      !m.tmdbId &&
      m.verfuegbar !== false &&
      ((stand.treffer[m.videoId] && !trefferGilt(m.videoId)) || (!trefferGilt(m.videoId) && (!stand.geprueft[m.videoId] || stand.geprueft[m.videoId] < grenze)))
  );
  const nachpruefen = Object.keys(stand.treffer).filter((v) => trefferGilt(v) && !stand.bestaetigt[v] && stand.titel[v]);
  console.log(`${filme.filter((m) => !m.tmdbId).length} Filme ohne TMDB-Zuordnung, ${offen.length} davon zu prüfen; ${nachpruefen.length} Treffer nachzuprüfen.`);
  if (offen.length === 0 && nachpruefen.length === 0) return;

  const { index, fehlt } = await ladeWikidata();
  if (!index || fehlt.length) {
    console.log(`Wikidata unvollständig (${fehlt.join(", ") || "keine Titel"}) -- nichts geändert.`);
    return;
  }

  const kandidaten = lies("data/candidates.json", []);
  const video = new Map((Array.isArray(kandidaten) ? kandidaten : Object.values(kandidaten)).map((v) => [v.videoId, v]));
  const beschreibung = (v) => (video.get(v) || {}).description || "";

  // 1. Nachprüfung bestehender Treffer mit vollständigen Daten
  let gehalten = 0;
  let zurueck = 0;
  for (const v of nachpruefen) {
    const vid = video.get(v);
    if (!vid) continue;
    const film = { videoId: v, title: stand.titel[v], youtubeTitle: vid.title, duration: vid.duration };
    const r = pruefeFilm(film, index, beschreibung(v), (gesperrt[v] || []).map(Number));
    if (wirdUebernommen(r) && Number(r.wahl.id) === Number(stand.treffer[v])) {
      stand.bestaetigt[v] = heute;
      gehalten++;
      continue;
    }
    zurueck++;
    gesperrt[v] = [...(gesperrt[v] || []), Number(stand.treffer[v])];
    console.log(`   ZURÜCK | ${stand.titel[v]} -> TMDB ${stand.treffer[v]} hält mit vollständigen Daten nicht (${r.stufe}${r.wahl ? `, jetzt ${r.wahl.id}` : ""})`);
    delete stand.treffer[v];
    delete stand.bestaetigt[v];
    delete stand.geprueft[v]; // beim nächsten Lauf ohne diese Nummer neu prüfen
  }
  if (nachpruefen.length) console.log(`Nachprüfung: ${gehalten} bestätigt, ${zurueck} zurückgenommen (in ${SPERRE}).`);

  // 2. Filme ohne Zuordnung
  const stufen = {};
  let neu = 0;
  for (const m of offen) {
    const sperre = (gesperrt[m.videoId] || []).map(Number);
    const r = pruefeFilm(m, index, beschreibung(m.videoId), sperre);
    stufen[r.stufe] = (stufen[r.stufe] || 0) + 1;
    stand.geprueft[m.videoId] = heute;
    if (!wirdUebernommen(r) || sperre.includes(Number(r.wahl.id))) {
      if (stand.treffer[m.videoId]) delete stand.treffer[m.videoId]; // gesperrter Alt-Treffer
      continue;
    }
    stand.treffer[m.videoId] = Number(r.wahl.id);
    stand.titel[m.videoId] = m.title;
    stand.bestaetigt[m.videoId] = heute;
    neu++;
    console.log(`   NEU | ${m.title} | ${m.channelName} -> TMDB ${r.wahl.id} ${r.wahl.js.join("/")} [${r.stufe}, ${r.ueber}, ${r.wahl.gruende.join("+")}]`);
  }
  if (offen.length) console.log(`Geprüft: ${offen.length} ${JSON.stringify(stufen)} -- ${neu} neue Treffer, ${Object.keys(stand.treffer).length} insgesamt.`);

  fs.writeFileSync(DATEI, JSON.stringify(stand, null, 2) + "\n", "utf-8");
  if (zurueck) fs.writeFileSync(SPERRE, JSON.stringify(gesperrt, null, 2) + "\n", "utf-8");
}

main();
