// IMDb-Messlauf (seit 04.12.2026): Lohnt sich IMDb als zweite Datenbank?
//
//   node scripts/imdb-messlauf.js <title.basics.tsv.gz> <title.akas.tsv.gz>
//
// Schlägt alle verfügbaren Filme ohne TMDB-Daten in den IMDb-Datensätzen
// (https://datasets.imdbws.com, nur für private/nicht-kommerzielle Nutzung)
// nach -- über Originaltitel und deutsche/österreichische/schweizerische
// Titelfassungen. Für jeden eindeutigen Treffer wird bei TMDB über die
// IMDb-Nummer nachgesehen (/find), ob es dort einen Eintrag gibt und ob der
// Film schon in der Bibliothek steht.
//
// Ändert KEINE Daten. Ergebnis: imdb-messlauf.json (Artefakt im Workflow) und
// je Film eine Zeile "ZEILE | ..." im Protokoll.
//
// Treffer nur bei: exaktem (normalisiertem) Titel, genau EINEM IMDb-Film
// (Spielfilm oder TV-Film) mit Laufzeit auf 5 Minuten wie das Video, und --
// falls das Video ein Jahr nennt -- Jahr auf 1 Jahr. Dieselben Hürden wie bei
// der Kopfzeilen-Regel in match-tmdb.js.

import fs from "fs";
import zlib from "zlib";
import readline from "readline";
import { kopfzeileAusBeschreibung, ermittleKopfzeilenKanaele } from "./lib/kopfzeile.js";

const [BASICS, AKAS] = process.argv.slice(2);
const TMDB_BASE = "https://api.themoviedb.org/3";
const BEARER = process.env.TMDB_BEARER_TOKEN;
const DELAY_MS = process.env.TEST_OHNE_PAUSE ? 0 : 120;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FILMTYPEN = new Set(["movie", "tvMovie"]);
const REGIONEN = new Set(["DE", "AT", "CH"]);

// Vergleichsform eines Titels
const norm = (s) =>
  (s || "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/&/g, " und ")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

function videoMinuten(dauer) {
  const x = (dauer || "").match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!x) return 0;
  return (+x[1] || 0) * 60 + (+x[2] || 0) + (+x[3] || 0) / 60;
}

// Wie kopfzeilenVarianten in match-tmdb.js (hier knapp nachgebaut, damit
// der Messlauf nichts am Abgleich berührt)
function varianten(titel) {
  const aus = new Set();
  const artikelVorn = (t) => {
    const m = t.match(/^(.+?),\s*(The|A|An|Der|Die|Das|Ein|Eine|Le|La|Les|Il|El)$/i);
    return m ? `${m[2]} ${m[1]}` : t;
  };
  let kern = titel || "";
  const kl = kern.match(/^(.+?)\s*\(([^()]+)\)\s*$/);
  if (kl) {
    kern = kl[1];
    if (kl[2].trim().split(/\s+/).length >= 2) aus.add(artikelVorn(kl[2].trim()));
  }
  kern = artikelVorn(kern.trim());
  aus.add(kern);
  const teil = kern.split(/\s+[-–—:]\s+|:\s+/)[0];
  if (teil !== kern && teil.split(/\s+/).length >= 2) aus.add(teil);
  return [...aus].filter((t) => norm(t).length >= 2);
}

// Jahr aus dem Videotitel/der Kopfzeile, nur wenn eindeutig in Klammern
function jahrAus(...texte) {
  for (const t of texte) {
    const m = (t || "").match(/\((19[2-9]\d|20[0-2]\d)\)/);
    if (m) return +m[1];
  }
  return null;
}

async function* zeilen(datei) {
  const rl = readline.createInterface({ input: fs.createReadStream(datei).pipe(zlib.createGunzip()), crlfDelay: Infinity });
  let kopf = null;
  for await (const z of rl) {
    const f = z.split("\t");
    if (!kopf) {
      kopf = f;
      continue;
    }
    yield Object.fromEntries(kopf.map((k, i) => [k, f[i] === "\\N" ? null : f[i]]));
  }
}

async function tmdbFind(tconst) {
  const res = await fetch(`${TMDB_BASE}/find/${tconst}?external_source=imdb_id&language=de-DE`, {
    headers: { Authorization: `Bearer ${BEARER}`, accept: "application/json" },
  });
  if (res.status === 429) {
    await sleep(1000);
    return tmdbFind(tconst);
  }
  if (!res.ok) return null;
  const j = await res.json();
  return (j.movie_results || [])[0] || null;
}

async function main() {
  if (!BASICS || !AKAS) throw new Error("Aufruf: node scripts/imdb-messlauf.js <title.basics.tsv.gz> <title.akas.tsv.gz>");
  const filme = JSON.parse(fs.readFileSync("data/filme.json", "utf-8"));
  const kandidaten = JSON.parse(fs.readFileSync("data/candidates.json", "utf-8"));
  const videoById = new Map(kandidaten.map((v) => [v.videoId, v]));
  const kopfKanaele = ermittleKopfzeilenKanaele(kandidaten);
  const tmdbInBibliothek = new Map(filme.filter((m) => m.tmdbId).map((m) => [m.tmdbId, m]));

  // 1. Suchbegriffe je Film
  const ziele = filme.filter((m) => m.verfuegbar !== false && !m.tmdbId);
  const suchbegriffe = new Set();
  for (const m of ziele) {
    const v = videoById.get(m.videoId);
    const kopf = v && kopfKanaele.has(m.channelName) ? kopfzeileAusBeschreibung(v.description, v.title) : null;
    m._suche = [...new Set([...varianten(m.title), ...(kopf ? varianten(kopf) : [])].map(norm))].filter((q) => q.length >= 2);
    m._jahr = jahrAus(m.youtubeTitle, kopf);
    m._minuten = videoMinuten(m.duration);
    m._kopf = kopf;
    m._suche.forEach((q) => suchbegriffe.add(q));
  }
  console.log(`IMDb-Messlauf: ${ziele.length} Filme ohne TMDB-Daten, ${suchbegriffe.size} Suchbegriffe.`);

  // 2. IMDb: Filme/TV-Filme (Laufzeit, Jahr) und passende Titel
  const imdbFilm = new Map(); // tconst -> {typ, jahr, laufzeit, titel}
  const titelIndex = new Map(); // norm. Titel -> Set(tconst)
  const merke = (titel, tconst) => {
    const n = norm(titel);
    if (!suchbegriffe.has(n)) return;
    if (!titelIndex.has(n)) titelIndex.set(n, new Set());
    titelIndex.get(n).add(tconst);
  };
  let zahl = 0;
  for await (const r of zeilen(BASICS)) {
    if (++zahl % 2000000 === 0) console.log(`  basics: ${zahl} Zeilen`);
    if (!FILMTYPEN.has(r.titleType) || r.isAdult === "1") continue;
    imdbFilm.set(r.tconst, { typ: r.titleType, jahr: r.startYear ? +r.startYear : null, laufzeit: r.runtimeMinutes ? +r.runtimeMinutes : null, titel: r.primaryTitle, original: r.originalTitle });
    merke(r.primaryTitle, r.tconst);
    merke(r.originalTitle, r.tconst);
  }
  console.log(`  IMDb-Filme (Spielfilm/TV-Film): ${imdbFilm.size}`);
  zahl = 0;
  const deTitel = new Map(); // tconst -> deutscher Titel (für den Bericht)
  for await (const r of zeilen(AKAS)) {
    if (++zahl % 5000000 === 0) console.log(`  akas: ${zahl} Zeilen`);
    if (!imdbFilm.has(r.titleId)) continue;
    if (!(REGIONEN.has(r.region) || r.language === "de" || r.isOriginalTitle === "1")) continue;
    merke(r.title, r.titleId);
    if (REGIONEN.has(r.region) && !deTitel.has(r.titleId)) deTitel.set(r.titleId, r.title);
  }

  // 3. Abgleich je Film
  const bericht = [];
  const z = {};
  const zaehle = (k) => (z[k] = (z[k] || 0) + 1);
  for (const m of ziele) {
    const zeile = { videoId: m.videoId, titel: m.title, kanal: m.channelName, minuten: Math.round(m._minuten), jahr: m._jahr, kopfzeile: m._kopf || null };
    const alle = new Set();
    for (const q of m._suche) for (const t of titelIndex.get(q) || []) alle.add(t);
    zeile.imdbTitelTreffer = alle.size;
    if (!alle.size) {
      zeile.kategorie = "nicht bei IMDb";
    } else {
      const passend = [...alle].filter((t) => {
        const f = imdbFilm.get(t);
        if (!f.laufzeit || m._minuten < 60 || Math.abs(f.laufzeit - m._minuten) > 5) return false;
        if (m._jahr && f.jahr && Math.abs(f.jahr - m._jahr) > 1) return false;
        return true;
      });
      zeile.passend = passend.length;
      if (passend.length === 0) zeile.kategorie = "bei IMDb, aber Laufzeit/Jahr passt nicht";
      else if (passend.length > 1) zeile.kategorie = "bei IMDb mehrdeutig";
      else {
        const t = passend[0];
        const f = imdbFilm.get(t);
        zeile.imdb = { tconst: t, titel: f.titel, original: f.original, deTitel: deTitel.get(t) || null, jahr: f.jahr, laufzeit: f.laufzeit, typ: f.typ };
        const tm = await tmdbFind(t);
        await sleep(DELAY_MS);
        if (!tm) zeile.kategorie = "eindeutig bei IMDb, aber nicht bei TMDB";
        else {
          zeile.tmdb = { id: tm.id, titel: tm.title, jahr: (tm.release_date || "").slice(0, 4) || null };
          const vorhanden = tmdbInBibliothek.get(tm.id);
          zeile.kategorie = vorhanden ? "eindeutig, TMDB-Film schon in der Bibliothek (Duplikat)" : "eindeutig, neuer TMDB-Film";
          if (vorhanden) zeile.tmdb.schonAuf = vorhanden.channelName;
        }
      }
    }
    zaehle(zeile.kategorie);
    bericht.push(zeile);
  }

  fs.writeFileSync("imdb-messlauf.json", JSON.stringify({ erstellt: new Date().toISOString(), anzahl: bericht.length, kategorien: z, filme: bericht }, null, 1));
  console.log(`\nIMDb-Messlauf abgeschlossen (${bericht.length} Filme):`);
  for (const [k, v] of Object.entries(z).sort((a, b) => b[1] - a[1])) console.log(`   ${String(v).padStart(5)}  ${k}`);
  for (const b of bericht.filter((x) => x.imdb)) {
    console.log(
      ["ZEILE", b.kategorie, b.kanal, b.titel, b.kopfzeile || "", `${b.minuten}m`, b.jahr || "", b.imdb.tconst, b.imdb.titel, b.imdb.deTitel || "", b.imdb.jahr, `${b.imdb.laufzeit}m`, b.imdb.typ, b.tmdb ? `${b.tmdb.id} ${b.tmdb.titel} (${b.tmdb.jahr})` : "-", b.tmdb && b.tmdb.schonAuf ? `schon: ${b.tmdb.schonAuf}` : ""].join(" | ")
    );
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
