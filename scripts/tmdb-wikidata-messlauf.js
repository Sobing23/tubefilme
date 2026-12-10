// TMDB-Wikidata-Messlauf (10.12.2026): Wie viele Filme ohne TMDB-Zuordnung
// lassen sich über Wikidata sicher zuordnen?
//
//   node scripts/tmdb-wikidata-messlauf.js
//   WIKIDATA_DIR=ordner node scripts/tmdb-wikidata-messlauf.js   (Test ohne Netz)
//
// Ändert NICHTS. Gibt nur einen Bericht ins Log aus.
//
// Idee: Wikidata kennt zu vielen Filmen den deutschen Titel (Bezeichnung und
// Alias), den Originaltitel, das Jahr, die Regie und die Laufzeit -- und die
// TMDB-Nummer (P4947). TMDB selbst führt deutsche Titel oft nicht, darum fand
// match-tmdb.js diese Filme nicht.
//
// Regeln: scripts/lib/wikidata-abgleich.js (dieselben wie bei der Übernahme).
//
// Abgleich je Film: Titel (genau, nach Normalisierung) -> Kandidaten. Dann
// Bestätigung aus dem, was das VIDEO hergibt (Jahr und Regie aus Titel und
// Beschreibung, Videolänge):
//   bestätigt   = Jahr ±1, oder Regie stimmt, oder Laufzeit ±5 min
//   Widerspruch = Jahr weicht um mehr als 1 ab, oder Regie bekannt und anders
// Stufen:
//   "sicher"     genau ein Kandidat ohne Widerspruch, und er ist bestätigt
//   "nur Titel"  genau ein Kandidat, nichts bestätigt, nichts widerspricht
//   "mehrdeutig" mehrere Kandidaten ohne Widerspruch, keiner allein bestätigt
//   "Widerspruch" alle Kandidaten widersprechen
//
// Kontrolle: Derselbe Abgleich läuft für die Filme MIT TMDB-Zuordnung, als
// hätten sie keine -- mit denselben Angaben aus dem Video, nicht mit den
// TMDB-Daten. Wie oft trifft jede Stufe die vorhandene TMDB-Nummer? Das ist
// das Maß für die Verlässlichkeit.

import fs from "fs";
import { ladeWikidata, pruefeFilm } from "./lib/wikidata-abgleich.js";

const filme = JSON.parse(fs.readFileSync("data/filme.json", "utf-8")).filter((m) => m.verfuegbar !== false);
const kandidatenDatei = JSON.parse(fs.readFileSync("data/candidates.json", "utf-8"));
const beschreibung = new Map((Array.isArray(kandidatenDatei) ? kandidatenDatei : Object.values(kandidatenDatei)).map((v) => [v.videoId, v.description || ""]));
const abgelehnt = JSON.parse(fs.readFileSync("data/rejected-matches.json", "utf-8"));

async function main() {
  const { index, fehlt } = await ladeWikidata();
  if (!index) {
    console.log("Ohne deutsche Titel kein Messlauf möglich.");
    return;
  }
  if (fehlt.length) console.log(`Fehlende Abfragen: ${fehlt.join(", ")} -- Bericht ohne diese Angaben.`);
  const pruefe = (m) => pruefeFilm(m, index, beschreibung.get(m.videoId), abgelehnt[m.videoId] || []);

  const ohne = filme.filter((m) => !m.tmdbId);
  const mit = filme.filter((m) => m.tmdbId);
  const STUFEN = ["sicher", "sicher (aus mehreren)", "nur Titel", "mehrdeutig", "Widerspruch", "kein Titel"];
  // Untergruppen: Titel voll/kurz, bei "sicher" zusätzlich, ob Jahr oder
  // Regie bestätigen (stark) oder nur die Laufzeit (schwach -- Neuverfilmungen
  // sind oft ähnlich lang)
  const art = (r) => (r.wahl && r.stufe.startsWith("sicher") ? (r.wahl.gruende.some((g) => g !== "Laufzeit") ? " Jahr/Regie" : " nur Laufzeit") : "");
  const schluessel = (r) => `${r.stufe}|${r.ueber}${art(r)}`;
  const UNTER = ["voll Jahr/Regie", "voll nur Laufzeit", "kurz Jahr/Regie", "kurz nur Laufzeit", "voll", "kurz", "-"];

  // Kontrolle
  const kontrolle = {};
  const fehlgriffe = [];
  for (const m of mit) {
    const r = pruefe(m);
    const k = schluessel(r);
    kontrolle[k] ||= { n: 0, richtig: 0 };
    kontrolle[k].n++;
    if (r.wahl) {
      if (String(r.wahl.id) === String(m.tmdbId)) kontrolle[k].richtig++;
      else if (r.stufe.startsWith("sicher")) fehlgriffe.push(`${m.title} | bei uns ${m.tmdbId} (${String(m.releaseDate || "").slice(0, 4)}) | Wikidata ${r.wahl.id} ${r.wahl.js.join("/")} ${r.wahl.gruende.join("+")} | ${m.channelName}`);
    }
  }
  console.log(`\n== Kontrolle an ${mit.length} Filmen MIT TMDB-Zuordnung (nur Angaben aus dem Video)`);
  for (const s of STUFEN)
    for (const u of UNTER) {
      const k = kontrolle[`${s}|${u}`];
      if (!k) continue;
      const mitWahl = ["sicher", "sicher (aus mehreren)", "nur Titel"].includes(s);
      console.log(`   ${s.padEnd(22)} ${u.padEnd(18)}: ${String(k.n).padStart(5)}${mitWahl ? `  -> richtig ${k.richtig} (${Math.round((k.richtig / k.n) * 100)} %)` : ""}`);
    }
  console.log(`   Fehlgriffe "sicher" (Beispiele):`);
  for (const z of fehlgriffe.slice(0, 15)) console.log(`     FALSCH | ${z}`);

  // Filme ohne TMDB
  const ergebnis = {};
  const beispiele = {};
  const kanaele = {};
  const vergeben = new Map(mit.map((m) => [String(m.tmdbId), m.title]));
  let schonImBestand = 0;
  for (const m of ohne) {
    const r = pruefe(m);
    const k = schluessel(r);
    ergebnis[k] = (ergebnis[k] || 0) + 1;
    (beispiele[r.stufe] ||= []).push(
      `${m.title} | ${m.channelName}` + (r.wahl ? ` | -> TMDB ${r.wahl.id} ${r.wahl.js.join("/")} ${r.wahl.rs.join(", ")} [${r.wahl.gruende.join("+") || "nur Titel"}]` : r.anzahl ? ` | ${r.anzahl} Kandidaten` : "")
    );
    if (r.stufe.startsWith("sicher")) {
      kanaele[m.channelName] = (kanaele[m.channelName] || 0) + 1;
      if (vergeben.has(String(r.wahl.id))) schonImBestand++;
    }
  }
  console.log(`\n== ${ohne.length} Filme OHNE TMDB-Zuordnung`);
  for (const s of STUFEN)
    for (const u of UNTER) if (ergebnis[`${s}|${u}`]) console.log(`   ${s.padEnd(22)} ${u.padEnd(18)}: ${ergebnis[`${s}|${u}`]}`);
  console.log(`   davon "sicher" mit einer TMDB-Nummer, die schon ein anderer Film bei uns hat: ${schonImBestand}`);
  console.log(`   "sicher" je Kanal: ${JSON.stringify(Object.entries(kanaele).sort((a, b) => b[1] - a[1]).slice(0, 12))}`);
  for (const s of STUFEN.slice(0, 5)) {
    console.log(`\n   Beispiele ${s}:`);
    for (const z of (beispiele[s] || []).slice(0, 20)) console.log(`     ${z}`);
  }
}

main();
