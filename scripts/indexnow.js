// Meldet geänderte Seiten an IndexNow (Bing, Yandex, Seznam, Naver u. a.;
// Google nimmt nicht teil). Seit 01.12.2026.
//
// Läuft in den Workflows NACH dem Commit, nur wenn einer entstanden ist:
//   node scripts/indexnow.js            -> meldet die Seiten aus HEAD
//   node scripts/indexnow.js --trocken  -> zeigt die Liste nur an
//   node scripts/indexnow.js --trocken <commit>  -> Liste für einen anderen Commit
//
// Welche Seiten: alle in diesem Commit neu angelegten, geänderten oder
// gelöschten Seiten unter film/, genre/, jahrzehnt/, thema/, person/, kanal/, quellen sowie Startseite
// und /alle. Gelöschte werden mitgemeldet, damit sie schneller aus dem Index
// fallen. Impressum/Datenschutz (noindex) und review.html bleiben außen vor.
//
// Nachweis gegenüber IndexNow: die Datei <SCHLUESSEL>.txt im Hauptverzeichnis
// mit dem Schlüssel als Inhalt. Schlüssel und Datei gehören zusammen -- wird
// einer geändert, muss der andere mit.
//
// Ein Fehlschlag bricht den Workflow nicht ab (continue-on-error) -- die
// Meldung ist nur eine Beschleunigung, die Sitemap bleibt der Normalweg.

import { execFileSync } from "child_process";

const SCHLUESSEL = "347e79cc767bc24145f6e4b283849af7";
const HOST = "www.tubefilme.de";
const BASE_URL = `https://${HOST}`;
const ENDPUNKT = "https://api.indexnow.org/indexnow";
const MAX_URLS = 10000; // Obergrenze je Anfrage laut IndexNow

const argumente = process.argv.slice(2);
const trocken = argumente.includes("--trocken");
const commit = argumente.find((a) => !a.startsWith("--")) || "HEAD";

// Dateipfad -> öffentliche Adresse (Vercel mit cleanUrls), sonst null
export function adresseFuer(pfad) {
  if (pfad === "index.html") return `${BASE_URL}/`;
  if (pfad === "alle.html") return `${BASE_URL}/alle`;
  if (pfad === "quellen.html") return `${BASE_URL}/quellen`;
  if (pfad === "neu.html") return `${BASE_URL}/neu`;
  const m = pfad.match(/^(film|genre|jahrzehnt|thema|person|kanal|liste)\/(.+)\.html$/);
  if (!m) return null;
  if (m[2] === "index") return `${BASE_URL}/${m[1]}`;
  return `${BASE_URL}/${m[1]}/${m[2]}`;
}

function geaenderteDateien(ref) {
  // --no-renames: eine umbenannte Seite zählt als gelöscht + neu, so werden
  // beide Adressen gemeldet
  const aus = execFileSync("git", ["diff", "--name-only", "--no-renames", `${ref}~1`, ref], {
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return aus.split("\n").filter(Boolean);
}

async function main() {
  const adressen = [...new Set(geaenderteDateien(commit).map(adresseFuer).filter(Boolean))];
  console.log(`IndexNow: ${adressen.length} geänderte Seiten in ${commit}`);
  if (!adressen.length) return;

  const liste = adressen.slice(0, MAX_URLS);
  if (adressen.length > MAX_URLS) console.log(`  nur die ersten ${MAX_URLS} werden gemeldet`);

  if (trocken) {
    for (const a of liste.slice(0, 15)) console.log("  " + a);
    if (liste.length > 15) console.log(`  ... und ${liste.length - 15} weitere`);
    return;
  }

  const antwort = await fetch(ENDPUNKT, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ host: HOST, key: SCHLUESSEL, keyLocation: `${BASE_URL}/${SCHLUESSEL}.txt`, urlList: liste }),
  });
  const text = (await antwort.text()).slice(0, 300);
  // 200 = angenommen, 202 = angenommen, Schlüssel wird noch geprüft
  if (antwort.status === 200 || antwort.status === 202) {
    console.log(`IndexNow: ${liste.length} Adressen gemeldet (HTTP ${antwort.status})`);
  } else {
    console.log(`::warning::IndexNow lehnte ab: HTTP ${antwort.status} ${text}`);
    process.exitCode = 1;
  }
}

// Nur beim direkten Aufruf melden, nicht beim Import (Tests)
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.log(`::warning::IndexNow nicht erreichbar: ${e.message}`);
    process.exitCode = 1;
  });
}
