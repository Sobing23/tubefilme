// TMDB-Nummer über Wikidata finden (seit 10.12.2026).
//
// Genutzt von scripts/match-wikidata.js (übernimmt sichere Treffer) und
// scripts/tmdb-wikidata-messlauf.js (misst die Verlässlichkeit). Beide nutzen
// dieselben Regeln -- die Zahlen des Messlaufs gelten also für die Übernahme.
//
// Wikidata kennt zu vielen Filmen den deutschen Titel (Bezeichnung, Alias),
// den englischen und den Originaltitel, Jahr, Regie, Laufzeit -- und die
// TMDB-Nummer (P4947). TMDB selbst führt deutsche Titel oft nicht.
//
// Abgleich je Film: Titel (genau, nach Normalisierung) -> Kandidaten. Dann
// Bestätigung aus dem, was das VIDEO hergibt (Jahr und Regie aus Titel und
// Beschreibung, Videolänge):
//   bestätigt   = Jahr ±1, oder Regie stimmt, oder Laufzeit ±5 min
//   Widerspruch = Jahr weicht um mehr als 1 ab, oder Regie bekannt und anders
// Stufen:
//   "sicher"                genau ein Kandidat ohne Widerspruch, bestätigt
//   "sicher (aus mehreren)" mehrere ohne Widerspruch, genau einer bestätigt
//   "nur Titel"             genau ein Kandidat, nichts bestätigt
//   "mehrdeutig"            mehrere Kandidaten, keiner allein bestätigt
//   "Widerspruch"           alle Kandidaten widersprechen
//   "kein Titel"            Titel bei Wikidata unbekannt

import fs from "fs";
import { normTitel, minuten } from "./doppel.js";
import { personGenannt } from "./namen.js";
import { angabenAusVideo } from "./video-angaben.js";

const ABFRAGEN = {
  de: `SELECT ?tmdb ?w WHERE { ?f wdt:P4947 ?tmdb; rdfs:label ?w. FILTER(LANG(?w)="de") }`,
  alias: `SELECT ?tmdb ?w WHERE { ?f wdt:P4947 ?tmdb; skos:altLabel ?w. FILTER(LANG(?w)="de") }`,
  en: `SELECT ?tmdb ?w WHERE { ?f wdt:P4947 ?tmdb; rdfs:label ?w. FILTER(LANG(?w)="en") }`,
  original: `SELECT ?tmdb ?w WHERE { ?f wdt:P4947 ?tmdb; wdt:P1476 ?w. }`,
  jahr: `SELECT ?tmdb ?w WHERE { ?f wdt:P4947 ?tmdb; wdt:P577 ?d. BIND(YEAR(?d) AS ?w) }`,
  regie: `SELECT ?tmdb ?w WHERE { ?f wdt:P4947 ?tmdb; wdt:P57 ?r. ?r rdfs:label ?w. FILTER(LANG(?w)="en" || LANG(?w)="de") }`,
  minuten: `SELECT ?tmdb ?w WHERE { ?f wdt:P4947 ?tmdb; wdt:P2047 ?w. }`,
};

// Mindestzahl Zeilen je Abfrage, rund 85 % des Messlaufs vom 10.12.2026.
// Wikidata liefert bei Überlast manchmal eine abgeschnittene Antwort mit
// Status 200 (Scan vom 10.12.2026: deutsche Titel 40.789 statt 115.758,
// Regie 61.669 statt 190.050). Mit unvollständigen Daten fehlen Kandidaten
// und Widersprüche -- die gemessenen Trefferquoten gelten dann nicht mehr.
// Solche Antworten zählen deshalb als ausgefallen.
const MINDEST_ZEILEN = { de: 98000, alias: 32000, en: 220000, original: 160000, jahr: 290000, regie: 160000, minuten: 140000 };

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

// WIKIDATA_DIR=ordner: CSV-Dateien statt Netz (Test ohne Wikidata)
async function lade(name) {
  if (process.env.WIKIDATA_DIR) return csvZeilen(fs.readFileSync(`${process.env.WIKIDATA_DIR}/${name}.csv`, "utf-8"));
  for (let versuch = 1; versuch <= 3; versuch++) {
    if (versuch > 1) await new Promise((ok) => setTimeout(ok, 20000));
    try {
      const res = await fetch(`https://query.wikidata.org/sparql?query=${encodeURIComponent(ABFRAGEN[name])}`, {
        headers: { Accept: "text/csv", "User-Agent": "tubefilme/1.0 (https://www.tubefilme.de)" },
        signal: AbortSignal.timeout(120000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const zeilen = csvZeilen(await res.text());
      if (zeilen.length < MINDEST_ZEILEN[name]) throw new Error(`nur ${zeilen.length} Zeilen, mindestens ${MINDEST_ZEILEN[name]} erwartet -- Antwort vermutlich abgeschnitten`);
      console.log(`Wikidata ${name}: ${zeilen.length} Zeilen`);
      return zeilen;
    } catch (e) {
      console.log(`Wikidata ${name}: Versuch ${versuch} fehlgeschlagen (${e.message})`);
    }
  }
  return null;
}

const mengeAdd = (map, k, v) => (map.get(k) || map.set(k, new Set()).get(k)).add(v);

// Lädt alle Abfragen und baut den Index. Liefert null, wenn die deutschen
// Titel fehlen (dann ist kein Abgleich möglich). `fehlt` nennt ausgefallene
// Abfragen -- wer streng sein muss (match-wikidata.js), bricht dann ab.
export async function ladeWikidata() {
  const daten = {};
  for (const name of Object.keys(ABFRAGEN)) daten[name] = await lade(name);
  const fehlt = Object.entries(daten).filter(([, v]) => !v).map(([k]) => k);
  if (daten.de === null) return { index: null, fehlt };

  const titel = new Map();
  for (const quelle of ["de", "alias", "en", "original"]) {
    for (const [tmdb, w] of daten[quelle] || []) {
      const t = normTitel(w);
      if (t.length >= 2) mengeAdd(titel, t, tmdb);
    }
  }
  const jahre = new Map();
  for (const [tmdb, w] of daten.jahr || []) {
    const j = parseInt(w, 10);
    if (j > 1880) mengeAdd(jahre, tmdb, j);
  }
  const regie = new Map();
  for (const [tmdb, w] of daten.regie || []) mengeAdd(regie, tmdb, w);
  const laenge = new Map();
  for (const [tmdb, w] of daten.minuten || []) {
    const n = parseFloat(w);
    if (n > 20 && n < 400) mengeAdd(laenge, tmdb, n);
  }
  console.log(`Index: ${titel.size} Titel, ${jahre.size} mit Jahr, ${regie.size} mit Regie, ${laenge.size} mit Laufzeit`);
  return { index: { titel, jahre, regie, laenge }, fehlt };
}

// Titel-Varianten: "Man Inside, The" -> "The Man Inside"; Jahr in Klammern weg;
// Untertitel nach " - " oder ": " als schwächere Variante
export function varianten(titel) {
  const roh = (titel || "").replace(/\s*\((?:18|19|20)\d\d\)\s*$/, "").trim();
  const vorn = roh.replace(/^(.*),\s*(the|a|an|der|die|das|le|la|les|il)$/i, "$2 $1");
  const voll = [...new Set([roh, vorn].map(normTitel))].filter((t) => t.length >= 2);
  const kurz = [...new Set([roh, vorn].map((t) => t.split(/\s+[-–:]\s+|:\s+/)[0]).map(normTitel))].filter((t) => t.length >= 4 && !voll.includes(t));
  return { voll, kurz };
}

// m: Eintrag aus filme.json; beschreibung: Text der YouTube-Beschreibung;
// gesperrt: Liste abgelehnter TMDB-Nummern für dieses Video
export function pruefeFilm(m, index, beschreibung, gesperrt = []) {
  const video = angabenAusVideo(m.youtubeTitle, beschreibung);
  const jahr = video.jahr;
  const regieVideo = video.regie;
  const min = minuten(m.duration);
  const weg = new Set(gesperrt.map(String));
  const { voll, kurz } = varianten(m.title);
  let kandidaten = new Set();
  let ueber = "voll";
  for (const t of voll) for (const id of index.titel.get(t) || []) kandidaten.add(id);
  if (kandidaten.size === 0) {
    ueber = "kurz";
    for (const t of kurz) for (const id of index.titel.get(t) || []) kandidaten.add(id);
  }
  kandidaten = [...kandidaten].filter((id) => !weg.has(id));
  if (kandidaten.length === 0) return { stufe: "kein Titel", ueber: "-" };

  const bewertet = kandidaten.map((id) => {
    const js = [...(index.jahre.get(id) || [])];
    const rs = [...(index.regie.get(id) || [])];
    const ls = [...(index.laenge.get(id) || [])];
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

// Bestätigung stark (Jahr oder Regie) oder schwach (nur Laufzeit --
// Neuverfilmungen sind oft ähnlich lang)
export const starkBestaetigt = (r) => !!r.wahl && r.wahl.gruende.some((g) => g !== "Laufzeit");

// Welche Treffer werden übernommen? Nur Stufen, die im Messlauf vom
// 10.12.2026 an 7.307 bekannten Zuordnungen mindestens 95 % trafen:
//   sicher, voller Titel (Jahr/Regie 99 %, nur Laufzeit 99 %)
//   sicher, gekürzter Titel, Jahr/Regie (95 %)
//   sicher aus mehreren, voller Titel, Jahr/Regie (98 %)
// Nicht übernommen: gekürzter Titel nur Laufzeit (90 %), aus mehreren nur
// Laufzeit (72 %/53 %), "nur Titel" (90 %/52 %).
export function wirdUebernommen(r) {
  if (!r.wahl) return false;
  if (r.stufe === "sicher" && r.ueber === "voll") return true;
  if (r.stufe === "sicher" && r.ueber === "kurz") return starkBestaetigt(r);
  if (r.stufe === "sicher (aus mehreren)" && r.ueber === "voll") return starkBestaetigt(r);
  return false;
}
