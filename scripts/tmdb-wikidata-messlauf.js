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
import { normTitel, minuten } from "./lib/doppel.js";
import { personGenannt } from "./lib/namen.js";
import { angabenAusVideo } from "./lib/video-angaben.js";

const filme = JSON.parse(fs.readFileSync("data/filme.json", "utf-8")).filter((m) => m.verfuegbar !== false);
const kandidatenDatei = JSON.parse(fs.readFileSync("data/candidates.json", "utf-8"));
const beschreibung = new Map((Array.isArray(kandidatenDatei) ? kandidatenDatei : Object.values(kandidatenDatei)).map((v) => [v.videoId, v.description || ""]));
const abgelehnt = JSON.parse(fs.readFileSync("data/rejected-matches.json", "utf-8"));

// ---------- Wikidata laden ----------

const ABFRAGEN = {
  de: `SELECT ?tmdb ?w WHERE { ?f wdt:P4947 ?tmdb; rdfs:label ?w. FILTER(LANG(?w)="de") }`,
  alias: `SELECT ?tmdb ?w WHERE { ?f wdt:P4947 ?tmdb; skos:altLabel ?w. FILTER(LANG(?w)="de") }`,
  en: `SELECT ?tmdb ?w WHERE { ?f wdt:P4947 ?tmdb; rdfs:label ?w. FILTER(LANG(?w)="en") }`,
  original: `SELECT ?tmdb ?w WHERE { ?f wdt:P4947 ?tmdb; wdt:P1476 ?w. }`,
  jahr: `SELECT ?tmdb ?w WHERE { ?f wdt:P4947 ?tmdb; wdt:P577 ?d. BIND(YEAR(?d) AS ?w) }`,
  regie: `SELECT ?tmdb ?w WHERE { ?f wdt:P4947 ?tmdb; wdt:P57 ?r. ?r rdfs:label ?w. FILTER(LANG(?w)="en" || LANG(?w)="de") }`,
  minuten: `SELECT ?tmdb ?w WHERE { ?f wdt:P4947 ?tmdb; wdt:P2047 ?w. }`,
};

function csvZeilen(text) {
  // Zwei Spalten "tmdb,w"; w kann in Anführungszeichen stehen
  const out = [];
  for (const z of text.split("\n").slice(1)) {
    const i = z.indexOf(",");
    if (i < 0) continue;
    const tmdb = z.slice(0, i).trim();
    let w = z.slice(i + 1).trim();
    if (w.startsWith('"') && w.endsWith('"')) w = w.slice(1, -1).replace(/""/g, '"');
    if (/^\d+$/.test(tmdb) && w) out.push([tmdb, w]);
  }
  return out;
}

async function lade(name) {
  if (process.env.WIKIDATA_DIR) return csvZeilen(fs.readFileSync(`${process.env.WIKIDATA_DIR}/${name}.csv`, "utf-8"));
  for (let versuch = 1; versuch <= 2; versuch++) {
    try {
      const res = await fetch(`https://query.wikidata.org/sparql?query=${encodeURIComponent(ABFRAGEN[name])}`, {
        headers: { Accept: "text/csv", "User-Agent": "tubefilme-messlauf/1.0 (https://www.tubefilme.de)" },
        signal: AbortSignal.timeout(120000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const zeilen = csvZeilen(await res.text());
      console.log(`Wikidata ${name}: ${zeilen.length} Zeilen`);
      return zeilen;
    } catch (e) {
      console.log(`Wikidata ${name}: Versuch ${versuch} fehlgeschlagen (${e.message})`);
    }
  }
  return null;
}

// Titel-Varianten: "Man Inside, The" -> "The Man Inside"; Jahr in Klammern weg;
// Untertitel nach " - " oder ": " als schwächere Variante
function varianten(titel) {
  const roh = (titel || "").replace(/\s*\((?:18|19|20)\d\d\)\s*$/, "").trim();
  const vorn = roh.replace(/^(.*),\s*(the|a|an|der|die|das|le|la|les|il)$/i, "$2 $1");
  const voll = [...new Set([roh, vorn].map(normTitel))].filter((t) => t.length >= 2);
  const kurz = [...new Set([roh, vorn].map((t) => t.split(/\s+[-–:]\s+|:\s+/)[0]).map(normTitel))].filter((t) => t.length >= 4 && !voll.includes(t));
  return { voll, kurz };
}

async function main() {
  const daten = {};
  for (const name of Object.keys(ABFRAGEN)) daten[name] = await lade(name);
  const fehlt = Object.entries(daten).filter(([, v]) => !v).map(([k]) => k);
  if (daten.de === null) {
    console.log("Ohne deutsche Titel kein Messlauf möglich.");
    return;
  }
  if (fehlt.length) console.log(`Fehlende Abfragen: ${fehlt.join(", ")} -- Bericht ohne diese Angaben.`);

  // Titel -> Set(tmdb), je Quelle getrennt zählbar
  const titelIndex = new Map();
  for (const quelle of ["de", "alias", "en", "original"]) {
    for (const [tmdb, w] of daten[quelle] || []) {
      const t = normTitel(w);
      if (t.length < 2) continue;
      if (!titelIndex.has(t)) titelIndex.set(t, new Set());
      titelIndex.get(t).add(tmdb);
    }
  }
  const jahre = new Map();
  for (const [tmdb, w] of daten.jahr || []) {
    const j = parseInt(w, 10);
    if (j > 1880) (jahre.get(tmdb) || jahre.set(tmdb, new Set()).get(tmdb)).add(j);
  }
  const regie = new Map();
  for (const [tmdb, w] of daten.regie || []) (regie.get(tmdb) || regie.set(tmdb, new Set()).get(tmdb)).add(w);
  const laenge = new Map();
  for (const [tmdb, w] of daten.minuten || []) {
    const n = parseFloat(w);
    if (n > 20 && n < 400) (laenge.get(tmdb) || laenge.set(tmdb, new Set()).get(tmdb)).add(n);
  }
  console.log(`Index: ${titelIndex.size} Titel, ${jahre.size} mit Jahr, ${regie.size} mit Regie, ${laenge.size} mit Laufzeit`);

  function pruefe(m) {
    const video = angabenAusVideo(m.youtubeTitle, beschreibung.get(m.videoId));
    const jahr = video.jahr;
    const regieVideo = video.regie;
    const min = minuten(m.duration);
    const weg = new Set((abgelehnt[m.videoId] || []).map(String));
    const { voll, kurz } = varianten(m.title);
    let kandidaten = new Set();
    let ueber = "voll";
    for (const t of voll) for (const id of titelIndex.get(t) || []) kandidaten.add(id);
    if (kandidaten.size === 0) {
      ueber = "kurz";
      for (const t of kurz) for (const id of titelIndex.get(t) || []) kandidaten.add(id);
    }
    kandidaten = [...kandidaten].filter((id) => !weg.has(id));
    if (kandidaten.length === 0) return { stufe: "kein Titel", ueber: "-" };

    const bewertet = kandidaten.map((id) => {
      const js = [...(jahre.get(id) || [])];
      const rs = [...(regie.get(id) || [])];
      const ls = [...(laenge.get(id) || [])];
      const gruende = [];
      let widerspruch = false;
      if (jahr && js.length) {
        if (js.some((j) => Math.abs(j - jahr) <= 1)) gruende.push("Jahr");
        else widerspruch = true;
      }
      if (regieVideo.length && rs.length) {
        if (regieVideo.some((r) => personGenannt(r, rs))) gruende.push("Regie");
        else widerspruch = true;
      }
      if (min && ls.some((l) => Math.abs(l - min) <= 5)) gruende.push("Laufzeit");
      return { id, gruende, widerspruch, js, rs: rs.slice(0, 2), ls };
    });
    const ok = bewertet.filter((b) => !b.widerspruch);
    if (ok.length === 0) return { stufe: "Widerspruch", ueber, bewertet };
    const bestaetigt = ok.filter((b) => b.gruende.length);
    if (ok.length === 1 && bestaetigt.length === 1) return { stufe: "sicher", ueber, wahl: ok[0] };
    if (ok.length > 1 && bestaetigt.length === 1) return { stufe: "sicher (aus mehreren)", ueber, wahl: bestaetigt[0] };
    if (ok.length === 1) return { stufe: "nur Titel", ueber, wahl: ok[0] };
    return { stufe: "mehrdeutig", ueber, anzahl: ok.length };
  }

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
