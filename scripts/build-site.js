// Erzeugt aus data/filme.json alles, was die öffentliche Seite braucht:
//
//   data/index.json     schlanker Index für das Kachelraster
//   data/index-suche.json  Originaltitel, Besetzung, Regie für die Suche auf /alle
//   film/<slug>.html    eine echte Seite pro Film
//   sitemap.xml         Verzeichnis aller Seiten für Suchmaschinen
//   robots.txt
//
// Warum echte Seiten statt eines Overlays: Menschen suchen bei Google nach
// "<Titel> ganzer Film deutsch". Ohne eigene Seite je Film ist für eine
// Suchmaschine nur EINE Seite vorhanden -- der gesamte Bestand bleibt
// unsichtbar. Jede Filmseite bringt Titel, Beschreibung, Jahr, Besetzung und
// strukturierte Daten (schema.org) direkt im HTML mit, ohne dass dafür erst
// JavaScript laufen muss.
//
// INKREMENTELL: Eine Seite wird nur geschrieben, wenn sie fehlt oder sich ihr
// Inhalt geändert hat. Dadurch entstehen beim nächtlichen Lauf nur für neue
// Filme Änderungen, und das Repository wächst nicht bei jedem Durchlauf.

import fs from "fs/promises";
import fsSync from "fs";
import path from "path";
import crypto from "crypto";
import { themenZuordnen } from "./lib/themen.js";
import { listenAuswaehlen } from "./lib/listen.js";
import { faktenVorbereiten, filmFakten, istBestaetigt, videoMinuten } from "./lib/film-fakten.js";
import { ladeWerbung, ladeManifest, aktuelleKampagne, sichereId } from "./lib/werbung.js";

const FILME_PATH = "data/filme.json";
const WEITERLEITUNGEN_PATH = "data/weiterleitungen.json";
const VERCEL_PATH = "vercel.json";
const INDEX_PATH = "data/index.json";
// Suchfelder (Originaltitel, Besetzung, Regie) getrennt vom Index, in
// derselben Reihenfolge -- /alle lädt sie erst, wenn jemand sucht.
const SUCH_PATH = "data/index-suche.json";
const TMDB_W500 = "https://image.tmdb.org/t/p/w500/";
const FILM_DIR = "film";
const BASE_URL = "https://www.tubefilme.de";

const GENRES = {
  28: "Action", 12: "Abenteuer", 16: "Animation", 35: "Komödie", 80: "Krimi",
  18: "Drama", 10751: "Familie", 14: "Fantasy", 36: "Historie",
  27: "Horror", 10402: "Musik", 9648: "Mystery", 10749: "Romantik", 878: "Science Fiction",
  10770: "TV-Film", 53: "Thriller", 10752: "Kriegsfilm", 37: "Western",
};

const SEITEN_CSS = `:root{--bg:#121212;--bg-card:#1e1e1e;--text:#f2f2f2;--text-dim:#9a9a9a;--accent:#e5533c}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font-family:-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.5}
/* Fußzeile immer am unteren Rand (seit 06.12.2026): Auf kurzen Seiten wie
   /liste saß sie sonst mitten im Bild. width:100% hält Blöcke mit
   max-width + margin:auto auf voller Breite (in einer Flex-Spalte würden
   sie sonst auf Inhaltsbreite schrumpfen). */
body{min-height:100vh;display:flex;flex-direction:column}
body>*{width:100%;box-sizing:border-box;flex-shrink:0}
body>footer{margin-top:auto}
header.top{position:sticky;top:0;z-index:10;background:var(--bg);display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:16px 20px;border-bottom:1px solid #2a2a2a}
header.top .marke{font-size:20px;font-weight:bold;color:var(--text);text-decoration:none;white-space:nowrap;display:inline-flex;align-items:center}
/* Filmstreifen-Symbol vor dem Schriftzug (seit 06.12.2026) */
header.top .marke-symbol{flex:none;margin-right:8px}
/* Unter 1400 px nur der Würfel ohne "Zufall" -- sonst rutschen bei 1280 px
   Breite Entdecken/Merkliste in eine zweite Zeile (Symbol kostet 32 px) */
@media(max-width:1400px){header.top .knopf-text{display:none}}
header.top .marke span{color:var(--accent)}
header.top .kopf-form{display:contents}
header.top .search-wrap{position:relative;flex:1;min-width:180px;max-width:360px}
header.top .search-wrap input{width:100%;padding:10px 14px;border-radius:8px;border:1px solid #333;background:#1a1a1a;color:var(--text);font-size:14px}
header.top select,header.top .knopf{padding:10px 14px;border-radius:8px;border:1px solid #333;background:#1a1a1a;color:var(--text);font-size:14px;font-family:inherit}
header.top .knopf{padding:10px 16px;text-decoration:none;white-space:nowrap;line-height:normal}
header.top .knopf:hover{border-color:var(--accent)}
header.top nav{margin-left:auto;display:flex;gap:14px;align-items:center}
header.top nav a{color:var(--text-dim);text-decoration:none;font-size:14px;white-space:nowrap}
header.top nav a.knopf{color:var(--text)}
header.top nav a:hover{color:var(--text)}
header.top .umbruch,header.top .filter-knopf{display:none}
/* Handy (seit 01.12.2026): oben Logo, Alle Filme, Merkliste; darunter
   Suche, Filter, Zufall. Genre/FSK/Jahre/Sortierung erst nach Tippen auf
   "Filter" -- vorher war der Kopf rund 210 px hoch, jetzt rund 110 px. */
@media(max-width:640px){
  header.top{position:static;gap:8px;padding:10px 14px}
  header.top .marke{font-size:18px;order:0;min-height:44px;display:inline-flex;align-items:center}
  header.top nav{order:1;margin-left:auto;gap:12px}
  header.top nav a.knopf{padding:8px 12px}
  /* Tippflächen mind. 44 px hoch (06.12.2026, vorher 21 px) */
  header.top nav a{min-height:44px;display:inline-flex;align-items:center}
  header.top .umbruch{display:block;order:2;flex-basis:100%;height:0}
  header.top .search-wrap{order:3;flex:1 1 0;min-width:0;max-width:none}
  header.top .filter-knopf{order:4;display:inline-flex;align-items:center;gap:6px;padding:10px 12px;border-radius:8px;border:1px solid #333;background:#1a1a1a;color:var(--text);font-size:14px;font-family:inherit;cursor:pointer}
  header.top.filter-offen .filter-knopf{border-color:var(--accent);color:var(--accent)}
  header.top .kopf-form .knopf.zufall{order:5;padding:10px 12px}
  header.top .knopf-text{display:none}
  header.top .umbruch-filter{display:none;order:6}
  header.top.filter-offen .umbruch-filter{display:block}
  header.top select{display:none;order:7;flex:1 1 calc(50% - 4px);min-width:0;width:calc(50% - 4px)}
  header.top.filter-offen select{display:block}
}
main{max-width:960px;margin:0 auto;padding:24px 20px 60px}
h1{font-size:26px;margin:0 0 6px}
.sub{color:var(--text-dim);font-size:14px;margin-bottom:18px}
.sub a{color:inherit;text-decoration:underline;text-decoration-color:#555;text-underline-offset:3px}
.sub a:hover{color:var(--accent);text-decoration-color:var(--accent)}
main.kategorie{max-width:1400px}
.brotkrumen{font-size:13px;color:var(--text-dim);margin-bottom:10px}
.brotkrumen a{color:var(--text-dim);text-decoration:none}
.brotkrumen a:hover{color:var(--accent)}
.kategorie-text{color:#cfcfcf;max-width:820px;margin:0 0 22px;line-height:1.65}
.raster{display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:22px 14px}
.raster .kachel{display:block;text-decoration:none;color:var(--text)}
.raster .kachel img,.raster .kachel-yt{width:100%;height:auto;aspect-ratio:2/3;object-fit:cover;border-radius:6px;background:#222;display:block}
.raster .kachel-yt{position:relative;overflow:hidden;background:#111}
.raster .kachel-yt img.bg{position:absolute;inset:0;width:100%;height:100%;filter:blur(14px) brightness(.45);transform:scale(1.15)}
.raster .kachel-yt img.fg{position:absolute;top:50%;left:50%;width:145%;height:auto;aspect-ratio:auto;transform:translate(-50%,-50%);background:none}
.raster .kachel-titel{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-size:13px;margin-top:6px;line-height:1.3}
.raster .kachel-jahr{display:block;font-size:12px;color:var(--text-dim)}
.kategorie-alle{margin:28px 0 8px;text-align:center}
.knopf-gross{display:inline-block;padding:12px 22px;border-radius:10px;background:#c43c27;color:#fff;text-decoration:none;font-weight:600}
.verwandt{margin-top:34px}
.verwandt h2{font-size:18px;margin:0 0 12px}
.genre-karten{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px;margin-top:18px}
.genre-karte{display:flex;flex-direction:column;gap:2px;padding:14px;border-radius:12px;background:linear-gradient(135deg,#202020,#181818);border:1px solid #2a2a2a;text-decoration:none;color:var(--text);transition:border-color .15s,transform .15s}
.genre-karte:hover{border-color:var(--accent);transform:translateY(-2px)}
.genre-karte-bilder{display:flex;gap:6px;margin-bottom:10px}
.genre-karte-bilder img{width:62px;height:93px;object-fit:cover;border-radius:5px;background:#222}
.genre-karte b{font-size:16px;font-weight:600}
.genre-karte>span:last-child{font-size:13px;color:var(--text-dim)}
@media(max-width:640px){.genre-karten{grid-template-columns:repeat(2,1fr);gap:10px}.genre-karte{padding:10px}.genre-karte-bilder{gap:4px}.genre-karte-bilder img{width:calc((100% - 8px)/3);height:auto;aspect-ratio:2/3}.genre-karte b{font-size:14px}}
.jahrzehnte{display:flex;flex-wrap:wrap;gap:8px}
.jahrzehnte a{display:inline-flex;align-items:baseline;gap:6px;padding:9px 14px;border-radius:999px;background:#1c1c1c;border:1px solid #2e2e2e;color:var(--text);text-decoration:none;font-size:14px;font-weight:600}
.jahrzehnte a span{font-size:12px;color:var(--text-dim);font-weight:normal}
.jahrzehnte a:hover{border-color:var(--accent)}
@media(max-width:640px){.raster{grid-template-columns:repeat(3,1fr);gap:16px 10px}.raster .kachel-titel{font-size:12px}}
.frei{margin:0 0 4px;font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:var(--text-dim);font-weight:600}
.player{position:relative;width:100%;aspect-ratio:16/9;background:#000;border-radius:8px;overflow:hidden;cursor:pointer}
.player img{width:100%;height:100%;object-fit:cover;display:block}
.player .play{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.35)}
.player .play svg{width:72px;height:72px;filter:drop-shadow(0 4px 14px rgba(0,0,0,.5));transition:transform .15s}
.player .play:hover svg,.player .play:focus-visible svg{transform:scale(1.08)}
.player iframe{width:100%;height:100%;border:0;display:block}
.hinweis{background:#2a1f1c;border:1px solid #5c3a33;border-radius:8px;padding:18px 20px}
.hinweis strong{color:#e5533c;display:block;margin-bottom:6px}
.hinweis p{margin:0;color:#ddd}
.meta{margin-top:20px;color:#ddd}
.meta p{margin:0 0 14px}
.meta .label{color:var(--text-dim);font-size:13px}
.meta a.person{color:inherit;text-decoration:underline;text-decoration-color:#555;text-underline-offset:3px}
.meta a.person:hover{color:var(--accent);text-decoration-color:var(--accent)}
.wissen{background:var(--bg-card);border-radius:10px;padding:14px 16px;margin:0 0 14px}
.wissen h2{font-size:15px;margin:0 0 8px}
.meta .wissen p{margin:0 0 6px}
.meta .wissen p:last-child{margin:0}
.meta .melden{font-size:13px;color:var(--text-dim)}
.meta .melden button{background:none;border:1px solid #3a3a3a;border-radius:6px;color:var(--text);padding:4px 10px;font:inherit;cursor:pointer}
.meta .melden button:hover{border-color:var(--accent)}
.similar{margin-top:34px}
.similar h2{font-size:15px;color:var(--text-dim);font-weight:normal;margin:0 0 10px}
.similar-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:12px}
.similar-grid a{text-decoration:none;color:var(--text)}
.similar-grid img{width:100%;aspect-ratio:2/3;object-fit:cover;border-radius:6px;background:#222;display:block}
.similar-grid div{font-size:12px;margin-top:4px;line-height:1.3}
footer{border-top:1px solid #2a2a2a;padding:18px 20px;color:var(--text-dim);font-size:12px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 20px}
footer a{color:var(--text-dim)}
footer .recht{margin-left:auto;white-space:nowrap}
footer .fuss-nav a,footer .recht a{color:inherit}
.quellen .regeln{margin:0 0 10px;padding-left:20px;line-height:1.55;color:#d4d4d4;font-size:15px}
.quellen .regeln li{margin:6px 0}
.quellen .faq details{border-bottom:1px solid #2a2a2a;padding:10px 0}
.quellen .faq summary{cursor:pointer;font-weight:600}
.quellen .faq p{color:#d4d4d4;line-height:1.55;font-size:15px}
.sprung{display:flex;flex-wrap:wrap;gap:6px 14px;margin:0 0 18px;font-size:14px}
.sprung a{color:var(--text-dim);display:inline-block;padding:4px 0}
.kategorie-text a{color:var(--text)}
.leise{color:var(--text-dim);font-weight:normal}
.liste{list-style:none;margin:20px 0 0;padding:0}
.eintrag{display:grid;grid-template-columns:34px 110px 1fr;gap:14px;padding:18px 0;border-bottom:1px solid #2a2a2a;align-items:start}
.eintrag .platz{font-size:22px;font-weight:700;color:var(--text-dim);text-align:right}
.eintrag-bild{display:block;border-radius:6px;overflow:hidden;aspect-ratio:2/3;background:#1c1c1c}
.eintrag-bild img{width:100%;height:100%;object-fit:cover;display:block}
.eintrag-text h2{font-size:18px;margin:0 0 6px}
.eintrag-text h2 a{color:var(--text);text-decoration:none}
.eintrag-text p{margin:0 0 8px;color:#d4d4d4;line-height:1.5;font-size:15px}
.eintrag-text .eckdaten{font-size:13px;color:var(--text-dim)}
.eintrag-text .eckdaten a.person{color:inherit}
.eintrag-text .ansehen{color:var(--accent);font-weight:600;text-decoration:none;font-size:14px}
@media (max-width:640px){.eintrag{grid-template-columns:26px 84px 1fr;gap:10px}.eintrag .platz{font-size:18px}.eintrag-text h2{font-size:16px}.eintrag-text p{font-size:14px}}
.abschnitt{font-size:18px;margin:24px 0 12px}
.rechtstext{max-width:760px;margin:0 auto;padding:24px 20px 48px;line-height:1.6}
.rechtstext h1{font-size:26px;margin:0 0 18px}
.rechtstext h2{font-size:18px;margin:30px 0 8px}
.rechtstext p,.rechtstext li{color:#d4d4d4;font-size:15px}
.rechtstext a{color:var(--text)}
.rechtstext .stand{color:var(--text-dim);font-size:13px;margin-top:36px}
`;
// Versionskennung für den Link auf style.css (seit 05.12.2026): Die Datei
// darf so ein Jahr im Browser-Cache bleiben (vercel.json) -- ändert sich das
// CSS, ändert sich die Kennung und damit die Adresse.
const CSS_VERSION = crypto.createHash("sha1").update(SEITEN_CSS).digest("hex").slice(0, 8);

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

// Erzeugt aus dem Titel einen sprechenden Adressbestandteil. Die videoId
// hängt hinten dran, damit gleichnamige Filme sich nicht überschreiben.
// Erzeugt aus dem Titel einen lesbaren Adressbestandteil -- OHNE Video-ID.
// Nur wenn derselbe Titel mehrfach vorkommt (89 von 5526 Filmen), bekommen
// die weiteren eine laufende Nummer. So heißt es "/film/das-china-syndrom"
// statt "/film/das-china-syndrom-2VwXectO6Rk": besser lesbar, besser zu
// merken und ein deutlicheres Signal für Suchmaschinen.
function makeSlug(title) {
  const basis = String(title || "film")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return basis || "film";
}

// Erkennt Adressen aus der ersten Fassung, die noch auf eine Video-ID enden.
//
// Bewusst NICHT über einen Vergleich mit der aktuellen Video-ID: Wurde ein
// totes Video zuvor im selben Lauf gegen einen anderen Upload getauscht,
// steht in der Adresse noch die ALTE ID -- der Vergleich ginge dann ins
// Leere. Stattdessen wird geprüft, ob die Adresse dem sauberen Titel
// entspricht (oder dessen nummerierter Variante). Tut sie das nicht, stammt
// sie aus der alten Vergabe und wird neu erzeugt.
function istAlteAdresse(slug, titel) {
  if (typeof slug !== "string" || !slug) return false;
  const basis = makeSlug(titel);
  if (slug === basis) return false;
  return !new RegExp(`^${basis.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-\\d+$`).test(slug);
}

// Jahr laut TMDB, sonst das im Video genannte (videoJahr, fill-from-video.js)
function jahrVon(m) {
  return (m.releaseDate || "").slice(0, 4) || (m.videoJahr ? String(m.videoJahr) : "");
}

// Laufzeit in Minuten: TMDB, sonst Videolänge
function minutenVon(m) {
  if (m.runtime > 0) return m.runtime;
  const x = String(m.duration || "").match(/PT(?:(\d+)H)?(?:(\d+)M)?/);
  return x ? (parseInt(x[1] || 0, 10) * 60 + parseInt(x[2] || 0, 10)) : 0;
}

function genreNamen(ids) {
  return (ids || []).map((id) => GENRES[id]).filter(Boolean);
}

// YouTube-Vorschaubild mit Rückfall. "maxresdefault" fehlt bei vielen
// älteren Videos -- YouTube liefert dann KEINEN sauberen Fehler, sondern ein
// graues 120x90-Platzhalterbild, bei dem onerror je nach Browser nicht
// auslöst. Deshalb zusätzlich nach dem Laden die Breite prüfen und auf die
// immer vorhandene "hqdefault"-Fassung wechseln.
function ytRueckfall(videoId) {
  const hq = `https://i.ytimg.com/vi/${escapeHtml(videoId)}/hqdefault.jpg`;
  const wechsel = `if(!this.dataset.r){this.dataset.r=1;this.src='${hq}'}`;
  return `onload="if(this.naturalWidth<=120){${wechsel}}" onerror="${wechsel}"`;
}

function posterFuer(m) {
  if (m.posterUrl) return m.posterUrl;
  if (m.videoId) return `https://i.ytimg.com/vi/${m.videoId}/maxresdefault.jpg`;
  return "";
}

// Kurzbeschreibung für Suchergebnisse und Vorschaukarten in sozialen Netzen.
// Favicon, Handy-Startbildschirm und Web-App-Manifest (seit 01.12.2026).
// Motiv: Filmstreifen mit Play-Zeichen in der Akzentfarbe -- bewusst kein
// weißes "t" auf Farbe (zu nah am Tumblr-Logo) und kein weißes Dreieck auf
// Rot (zu nah an YouTube). Quelle: favicon.svg im Wurzelverzeichnis.
const ICON_KOPF = `<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
<meta name="theme-color" content="#121212">`;

// TITEL UND BESCHREIBUNG FÜR SUCHERGEBNISSE (neu seit 23.12.2026)
// Vorher waren 7.496 Titel länger als 65 Zeichen, und die Beschreibung
// begann bei jedem Film mit demselben Satz. Jetzt steht vorn, was die Seite
// von anderen unterscheidet: Besetzung, Sprache, Länge, Regie.
// Sprache: "auf Deutsch" steht nicht bei Stummfilmen und nicht bei Videos,
// deren Titel eine andere Sprache nennt.
const SPRACHE_UNKLAR = new Set(["JIXkq4EcOZc"]); // Battle of the Undead: Videotext nur englisch
function spracheText(m) {
  const t = m.youtubeTitle || "";
  if (/\benglisch\b|in english/i.test(t)) return " auf Englisch";
  if (SPRACHE_UNKLAR.has(m.videoId) || /stummfilm/i.test(t)) return "";
  return " auf Deutsch";
}

const TITEL_LAENGE = 65;
function seitenTitel(m) {
  const jahr = jahrVon(m);
  const name = `${m.title}${jahr ? ` (${jahr})` : ""}`;
  const s = spracheText(m);
  const stufen = [`${name} – ganzer Film${s} kostenlos`, `${name} – ganzer Film${s}`, `${name} – ganzer Film`, name];
  return stufen.find((x) => x.length <= TITEL_LAENGE) || stufen[2];
}

// Namen in lateinischer Schrift, keine Platzhalter
const nameLesbar = (n) => n && /^[\p{Script=Latin}\s.'’\-]+$/u.test(n) && !/^(k\.?\s?a\.?|n\/?a|unbekannt|unknown|various|diverse)$/i.test(n.trim());
const BESCHREIBUNG_LAENGE = 160;
function metaBeschreibung(m) {
  const jahr = jahrVon(m);
  // Zeichentrick: Bei TMDB stehen dort die Originalstimmen, die in der
  // deutschen Fassung nicht zu hören sind.
  const trick = (m.genreIds || []).includes(16);
  const cast = trick ? [] : (m.cast || []).filter(nameLesbar).slice(0, 2);
  const regie = (m.director || []).filter(nameLesbar)[0];
  const min = Math.round(videoMinuten(m.duration));
  const name = `${m.title}${jahr ? ` (${jahr})` : ""}`;
  const angebot = `: ganzer Film${spracheText(m)}${min ? `, ${min} Minuten` : ""}, kostenlos und legal auf YouTube.`;
  let text = [cast.length ? `${name} mit ${cast.join(" und ")}${angebot}` : "", cast.length > 1 ? `${name} mit ${cast[0]}${angebot}` : "", `${name}${angebot}`]
    .find((x) => x && x.length <= BESCHREIBUNG_LAENGE) || `${name}${angebot}`;
  const passt = (zusatz) => text.length + 1 + zusatz.length <= BESCHREIBUNG_LAENGE;
  if (regie && passt(`Regie: ${regie}.`)) text += ` Regie: ${regie}.`;
  const rest = (m.overview || "").replace(/\s+/g, " ").trim();
  const platz = BESCHREIBUNG_LAENGE - text.length - 1;
  if (rest && platz >= 40) return `${text} ${rest.length > platz ? rest.slice(0, platz - 1).replace(/\s+\S*$/, "").replace(/[\s,;:–-]+$/, "") + "…" : rest}`;
  const genres = genreNamen(m.genreIds).slice(0, 2).join(", ");
  return !rest && genres && passt(`${genres}.`) ? `${text} ${genres}.` : text;
}

// VIDEO-DATEN (seit 01.12.2026): Die Filmseite ist eine "Wiedergabeseite"
// im Sinne von Google -- ihr Hauptinhalt ist genau ein Video. Solche Seiten
// können mit eigenem Vorschaubild in den Video-Ergebnissen erscheinen, auch
// wenn das Video von YouTube eingebettet ist. Pflicht: name, thumbnailUrl,
// uploadDate; dazu embedUrl, duration, description. Dieselben Angaben
// stehen in sitemap-videos.xml. Gesperrte Filme bekommen keine Video-Daten.
// https://developers.google.com/search/docs/appearance/video
function videoDaten(m) {
  const jahr = jahrVon(m);
  const vorschau = [`https://i.ytimg.com/vi/${m.videoId}/hqdefault.jpg`];
  if (m.posterUrl) vorschau.push(m.posterUrl);
  return {
    "@type": "VideoObject",
    name: `${m.title}${jahr ? ` (${jahr})` : ""} – ganzer Film auf Deutsch`,
    description: m.overview || metaBeschreibung(m),
    thumbnailUrl: vorschau,
    ...(m.publishedAt ? { uploadDate: m.publishedAt } : {}),
    ...(m.duration ? { duration: m.duration } : {}),
    embedUrl: `https://www.youtube.com/embed/${m.videoId}`,
    inLanguage: "de",
    isAccessibleForFree: true,
    ...(m.channelName
      ? { author: { "@type": "Organization", name: m.channelName, ...(m.channelId ? { url: `https://www.youtube.com/channel/${m.channelId}` } : {}) } }
      : {}),
  };
}

function xmlText(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

function sekunden(iso) {
  const t = (iso || "").match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  return t ? (+t[1] || 0) * 3600 + (+t[2] || 0) * 60 + (+t[3] || 0) : 0;
}

// Video-Sitemap (Google-Format): eine eigene Datei, damit sitemap.xml nicht
// mit 8.000 langen Einträgen wächst. Ohne lastmod -- sie ändert sich nur,
// wenn Filme dazukommen oder wegfallen.
function videoSitemap(filme) {
  const eintraege = filme
    .filter((m) => m.verfuegbar !== false && m.slug && m.videoId && m.publishedAt)
    .map((m) => {
      const v = videoDaten(m);
      const s = sekunden(m.duration);
      return `  <url>
    <loc>${BASE_URL}/${FILM_DIR}/${m.slug}</loc>
    <video:video>
      <video:thumbnail_loc>${xmlText(v.thumbnailUrl[0])}</video:thumbnail_loc>
      <video:title>${xmlText(v.name)}</video:title>
      <video:description>${xmlText(String(v.description).slice(0, 2000))}</video:description>
      <video:player_loc>${xmlText(v.embedUrl)}</video:player_loc>${s > 0 && s <= 28800 ? `
      <video:duration>${s}</video:duration>` : ""}${m.publishedAt ? `
      <video:publication_date>${xmlText(m.publishedAt)}</video:publication_date>` : ""}
      <video:requires_subscription>no</video:requires_subscription>
      <video:live>no</video:live>
    </video:video>
  </url>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">
${eintraege}
</urlset>
`;
}

// Namen unter "Mit" und "Regie" als Links auf die Suche (seit 25.11.2026):
// "Leslie Nielsen" -> /alle?q=leslie+nielsen, im selben Fenster. Die Suche
// in alle.html vergleicht ohne Groß-/Kleinschreibung mit Besetzung und
// Regie, findet also alle Filme mit dieser Person.
//
// Seit 05.12.2026 führen Namen mit eigener Personenseite (siehe
// personenErmitteln) auf /person/<name>, alle anderen weiter zur Suche.
function personenLinks(namen) {
  return namen
    .map((n) => {
      const p = PERSONEN.get(n);
      if (p) return `<a class="person" href="/${PERSON_DIR}/${p.slug}">${escapeHtml(n)}</a>`;
      const q = encodeURIComponent(n.toLowerCase().trim()).replace(/%20/g, "+");
      return `<a class="person" href="/alle?q=${q}">${escapeHtml(n)}</a>`;
    })
    .join(", ");
}

// PERSONENSEITEN (seit 05.12.2026): /person/john-wayne usw. für jeden
// Schauspieler und jede Regie mit mindestens PERSON_MIN veröffentlichten
// Filmen. Gesucht wird "John Wayne Filme kostenlos", "Heinz Rühmann ganze
// Filme deutsch" -- dafür gab es bisher nur die Suche in /alle, die Google
// nicht sieht. Gezählt werden die ersten 5 der Besetzung (mehr speichert
// match-tmdb.js nicht) und die Regie; wer beides war, zählt einmal.
// Ausgelassen: Platzhalter ("K.A.") und Namen ohne lateinische Buchstaben
// (der Slug wäre leer).
// 6 statt 8 seit 06.12.2026 (726 statt 334 Seiten)
const PERSON_MIN = 6;
const PERSON_DIR = "person";
const PERSON_PLATZHALTER = /^(k\.?\s?a\.?|n\/?a|unbekannt|unknown|various|diverse)$/i;
let PERSONEN = new Map(); // Name -> { name, slug, filme, spielt, regie }

// KANALSEITEN UND QUELLEN (seit 05.12.2026): /kanal/netzkino usw. für jeden
// Kanal mit mindestens KANAL_MIN veröffentlichten Filmen, dazu /quellen
// ("Welche YouTube-Kanäle sind legal?") mit allen Kanälen, Rechteinhabern
// (config/quellen.json) und unseren Aufnahmeregeln. Gesucht wird
// "Netzkino Filme Liste"; die Quellenseite stärkt das Vertrauen.
// Jeder Kanal bekommt eine Nummer: im Index (data/index.json, Feld k) und in
// data/kanaele.json ([{ s: slug, n: name }]) -- damit filtert /alle?kanal=.
const KANAL_DIR = "kanal";
const KANAL_MIN = 10;
// 120 statt 400 (05.12.2026): Mit 400 Kacheln hatte /kanal/netzkino rund
// 1.800 DOM-Elemente und im Lighthouse-Test nur 74 Punkte Leistung.
const KANAL_MAX = 120; // Filme auf einer Kanalseite; der Rest über /alle?kanal=
let KANAELE = new Map(); // Name -> { name, slug, nr, channelId, filme, rechte }

function kanaeleErmitteln(filme) {
  let rechte = {};
  try {
    rechte = JSON.parse(fsSync.readFileSync("config/quellen.json", "utf-8")).kanaele || {};
  } catch {}
  const verfuegbar = filme.filter((m) => m.verfuegbar !== false && !m.titelUnsicher && m.slug);
  const roh = new Map();
  for (const m of verfuegbar) {
    if (!m.channelName) continue;
    if (!roh.has(m.channelName)) roh.set(m.channelName, { name: m.channelName, channelId: m.channelId || null, filme: [] });
    const k = roh.get(m.channelName);
    k.filme.push(m);
    if (!k.channelId && m.channelId) k.channelId = m.channelId;
  }
  const aus = new Map();
  const vergeben = new Set();
  [...roh.values()]
    .sort((a, b) => b.filme.length - a.filme.length || a.name.localeCompare(b.name, "de"))
    .forEach((k, nr) => {
      let slug = makeSlug(k.name);
      for (let i = 2; vergeben.has(slug); i++) slug = `${makeSlug(k.name)}-${i}`;
      vergeben.add(slug);
      aus.set(k.name, { ...k, slug, nr, rechte: rechte[k.name] || null, seite: k.filme.length >= KANAL_MIN });
    });
  return aus;
}

// Verweis auf einen Kanal: eigene Seite, sonst gefilterte Liste
const kanalUrl = (k) => (k.seite ? `/${KANAL_DIR}/${k.slug}` : `/alle?kanal=${k.slug}`);

function kanalText(k) {
  const zahl = k.filme.length.toLocaleString("de-DE");
  const jahre = k.filme.map((m) => parseInt(jahrVon(m), 10)).filter((j) => j > 1880 && j < 2100);
  const zeitraum = jahre.length ? ` aus den Jahren ${Math.min(...jahre)} bis ${Math.max(...jahre)}` : "";
  const saetze = [`${k.name} zeigt auf YouTube ${zahl} ganze Filme auf Deutsch${zeitraum}, die bei tubefilme verzeichnet sind – kostenlos und ohne Anmeldung.`];
  const genreZahl = new Map();
  for (const m of k.filme) for (const id of m.genreIds || []) if (GENRES[id] && GENRE_SEITEN[GENRES[id]]) genreZahl.set(GENRES[id], (genreZahl.get(GENRES[id]) || 0) + 1);
  const haeufig = [...genreZahl].filter(([, n]) => n >= k.filme.length / 5).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([g]) => GENRE_SEITEN[g][1]);
  if (haeufig.length) saetze.push(`Die meisten davon sind ${haeufig.length > 1 ? `${haeufig.slice(0, -1).join(", ")} und ${haeufig.at(-1)}` : haeufig[0]}.`);
  saetze.push(k.rechte ? `Rechteinhaber: ${k.rechte}.` : "Der Kanal nennt keinen Rechteinhaber; wir haben ihn nach unseren Aufnahmeregeln geprüft.");
  const beste = [...k.filme].sort((a, b) => gewichteteNote(b) - gewichteteNote(a)).slice(0, 3).map((m) => `„${m.title}“`);
  if (beste.length >= 2) saetze.push(`Am besten bewertet: ${beste.join(", ")}.`);
  return saetze.join(" ");
}

// NEU AUF TUBEFILME (seit 05.12.2026): data/aufgenommen.json merkt sich je
// Video den Tag, an dem es zum ersten Mal veröffentlicht (abspielbar, Titel
// sicher) in der Bibliothek stand. Daraus entstehen /neu (die letzten
// NEU_TAGE Tage) und der RSS-Feed /feed.xml. Erstbefüllung am 05.12.2026 aus
// der Git-Geschichte von data/filme.json (ein Stand je Tag ab 20.11.);
// was damals schon da war, trägt sein YouTube-Uploaddatum.
const NEU_TAGE = 14;
const NEU_PFAD = "data/aufgenommen.json";
let AUFGENOMMEN = {};

function aufgenommenFortschreiben(filme) {
  try {
    AUFGENOMMEN = JSON.parse(fsSync.readFileSync(NEU_PFAD, "utf-8"));
  } catch {
    AUFGENOMMEN = {};
  }
  const heute = berlinDatum();
  let neu = 0;
  for (const m of filme) {
    if (m.verfuegbar === false || m.titelUnsicher || !m.slug || AUFGENOMMEN[m.videoId]) continue;
    AUFGENOMMEN[m.videoId] = heute;
    neu++;
  }
  return neu;
}

// Je TMDB-Film nur ein Upload (der zuerst aufgenommene)
function neueFilme(filme) {
  const grenze = new Date(Date.parse(berlinDatum()) - (NEU_TAGE - 1) * 86400000).toISOString().slice(0, 10);
  const gesehen = new Set();
  return filme
    .filter((m) => m.verfuegbar !== false && !m.titelUnsicher && m.slug && (AUFGENOMMEN[m.videoId] || "") >= grenze)
    .sort((a, b) => AUFGENOMMEN[b.videoId].localeCompare(AUFGENOMMEN[a.videoId]) || gewichteteNote(b) - gewichteteNote(a))
    .filter((m) => {
      const k = m.tmdbId || m.videoId;
      if (gesehen.has(k)) return false;
      gesehen.add(k);
      return true;
    });
}

const datumLang = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

function neuSeite(filme) {
  const url = `${BASE_URL}/neu`;
  const liste = neueFilme(filme);
  const jeTag = new Map();
  for (const m of liste) (jeTag.get(AUFGENOMMEN[m.videoId]) || jeTag.set(AUFGENOMMEN[m.videoId], []).get(AUFGENOMMEN[m.videoId])).push(m);
  const z = (n) => n.toLocaleString("de-DE");
  const daten = [
    {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: "Neu auf YouTube: kostenlose Filme der letzten 14 Tage",
      url,
      inLanguage: "de",
      dateModified: berlinDatum(),
      isPartOf: { "@type": "WebSite", name: "tubefilme", url: `${BASE_URL}/` },
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Startseite", item: `${BASE_URL}/` },
        { "@type": "ListItem", position: 2, name: "Neu", item: url },
      ],
    },
  ];
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Neu auf YouTube: ${z(liste.length)} kostenlose Filme der letzten ${NEU_TAGE} Tage | tubefilme</title>
<meta name="description" content="Diese ganzen Filme auf Deutsch sind in den letzten ${NEU_TAGE} Tagen kostenlos auf YouTube dazugekommen – täglich aktualisiert, auch als RSS-Feed.">
<link rel="canonical" href="${url}">
<link rel="alternate" type="application/rss+xml" title="tubefilme: neue Filme" href="${BASE_URL}/feed.xml">
<meta property="og:type" content="website">
<meta property="og:title" content="Neu auf YouTube: kostenlose Filme der letzten ${NEU_TAGE} Tage">
<meta property="og:url" content="${url}">
<link rel="preconnect" href="https://image.tmdb.org">
${ICON_KOPF}
<link rel="stylesheet" href="/${FILM_DIR}/style.css?v=${CSS_VERSION}">
<script type="application/ld+json">${JSON.stringify(daten).replace(/</g, "\\u003c")}</script>
</head>
<body>
${kopfbereich()}
<main class="kategorie">
  <nav class="brotkrumen" aria-label="Pfad"><a href="/">Startseite</a> › <span>Neu</span></nav>
  <h1>Neu auf YouTube</h1>
  <p class="kategorie-text">In den letzten ${NEU_TAGE} Tagen sind <strong>${z(liste.length)} ganze Filme auf Deutsch</strong> kostenlos auf YouTube dazugekommen – neu hochgeladen oder aus einem Kanal, den wir neu aufgenommen haben. Die Liste wird täglich aktualisiert. Du kannst sie auch als <a href="/feed.xml">RSS-Feed</a> abonnieren.</p>
  ${[...jeTag]
    .map(
      ([tag, l]) => `<section class="verwandt"><h2>${escapeHtml(datumLang(tag))} <span class="leise">· ${z(l.length)} Film${l.length === 1 ? "" : "e"}</span></h2>
  <div class="raster">
    ${l.slice(0, 60).map((m, i) => kachel(m, i < 6)).join("\n    ")}
  </div>${l.length > 60 ? `<p class="kategorie-text">… und ${z(l.length - 60)} weitere an diesem Tag – <a href="/alle?sort=neu-aufgenommen">alle neuen Filme durchsuchen</a>.</p>` : ""}</section>`
    )
    .join("\n  ")}
</main>
<footer>
  <span><a href="/alle">Alle Filme durchsuchen</a> -- Filmdaten: TMDB -- Wiedergabe über YouTube</span>
  ${FUSS_RECHT}
</footer>
</body>
</html>
`;
}

// RSS 2.0: die 60 zuletzt aufgenommenen Filme
function rssFeed(filme) {
  const x = (t) => String(t ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const liste = neueFilme(filme).slice(0, 60);
  const rfc = (iso) => new Date(`${iso}T06:00:00Z`).toUTCString();
  const eintraege = liste
    .map((m) => {
      const jahr = jahrVon(m);
      const genres = (m.genreIds || []).map((g) => GENRES[g]).filter(Boolean).slice(0, 3).join(", ");
      const text = [genres, kurzText(m.overview, 400)].filter(Boolean).join(" – ");
      return `  <item>
    <title>${x(m.title)}${jahr ? ` (${jahr})` : ""}</title>
    <link>${BASE_URL}/${FILM_DIR}/${m.slug}</link>
    <guid isPermaLink="false">tubefilme-${x(m.videoId)}</guid>
    <pubDate>${rfc(AUFGENOMMEN[m.videoId])}</pubDate>
    <description>${x(text)}</description>
  </item>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
  <title>tubefilme: neue kostenlose Filme auf YouTube</title>
  <link>${BASE_URL}/neu</link>
  <atom:link href="${BASE_URL}/feed.xml" rel="self" type="application/rss+xml"/>
  <description>Ganze Filme auf Deutsch, die neu kostenlos auf YouTube laufen – täglich aktualisiert.</description>
  <language>de-de</language>
${eintraege}
</channel>
</rss>
`;
}

// BESTENLISTEN (seit 05.12.2026): /liste/<slug> aus config/listen.json
// (Auswahl in scripts/lib/listen.js, prüfen mit node scripts/listen-pruefen.js)
// und die Übersicht /liste. Jeder Eintrag: Platz, Poster, Eckdaten, Note,
// die ersten Sätze der Beschreibung. Stand-Monat im Titel, weil sich die
// Listen täglich erneuern.
let LISTEN = [];

function listenErmitteln(filme) {
  try {
    const themen = JSON.parse(fsSync.readFileSync("config/themen.json", "utf-8"));
    return listenAuswaehlen(filme, JSON.parse(fsSync.readFileSync("config/listen.json", "utf-8")), themen).filter((l) => l.filme.length >= 10);
  } catch (e) {
    console.warn("Bestenlisten nicht gebaut:", e.message);
    return [];
  }
}

const standMonat = () => new Date(`${berlinDatum()}T12:00:00Z`).toLocaleDateString("de-DE", { month: "long", year: "numeric", timeZone: "UTC" });

function kurzText(t, max = 240) {
  const s = (t || "").replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  const schnitt = s.slice(0, max);
  const ende = Math.max(schnitt.lastIndexOf(". "), schnitt.lastIndexOf("! "), schnitt.lastIndexOf("? "));
  return ende > 80 ? schnitt.slice(0, ende + 1) : schnitt.replace(/\s+\S*$/, "") + " …";
}

function listenSeite(l) {
  const url = `${BASE_URL}/liste/${l.slug}`;
  const stand = standMonat();
  const titel = l.titel.replace(/^Die besten /, `Die ${l.filme.length} besten `);
  const daten = [
    {
      "@context": "https://schema.org",
      "@type": "ItemList",
      name: l.titel,
      url,
      numberOfItems: l.filme.length,
      itemListElement: l.filme.map((m, i) => ({ "@type": "ListItem", position: i + 1, url: `${BASE_URL}/${FILM_DIR}/${m.slug}`, name: m.title })),
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Startseite", item: `${BASE_URL}/` },
        { "@type": "ListItem", position: 2, name: "Bestenlisten", item: `${BASE_URL}/liste` },
        { "@type": "ListItem", position: 3, name: l.kurz, item: url },
      ],
    },
  ];
  const eintrag = (m, i) => {
    const jahr = jahrVon(m);
    const genres = (m.genreIds || []).map((g) => GENRES[g]).filter(Boolean).slice(0, 2).join(", ");
    const fsk = m.fsk != null && m.fsk !== "" ? `FSK ${m.fsk}` : "";
    const laufzeit = m.runtime ? `${m.runtime} Min.` : "";
    const regie = (m.director || []).slice(0, 1);
    const mit = (m.cast || []).slice(0, 3);
    return `<li class="eintrag">
    <span class="platz">${i + 1}</span>
    <a class="eintrag-bild" href="/${FILM_DIR}/${m.slug}">${kachelBild(m, i < 3)}</a>
    <div class="eintrag-text">
      <h2><a href="/${FILM_DIR}/${m.slug}">${escapeHtml(m.title)}</a>${jahr ? ` <span class="leise">(${jahr})</span>` : ""}</h2>
      <p class="eckdaten">${[genres, fsk, laufzeit].filter(Boolean).map(escapeHtml).join(" · ")}${m.voteAverage ? ` · ★ ${m.voteAverage.toFixed(1).replace(".", ",")} <span class="leise">(${(m.voteCount || 0).toLocaleString("de-DE")} Stimmen bei TMDB)</span>` : ""}</p>
      ${regie.length || mit.length ? `<p class="eckdaten">${regie.length ? `Regie: ${personenLinks(regie)}` : ""}${regie.length && mit.length ? " · " : ""}${mit.length ? `Mit: ${personenLinks(mit)}` : ""}</p>` : ""}
      ${m.overview ? `<p>${escapeHtml(kurzText(m.overview))}</p>` : ""}
      <p><a class="ansehen" href="/${FILM_DIR}/${m.slug}">&#9654; Jetzt kostenlos ansehen</a></p>
    </div>
  </li>`;
  };
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(titel)} (${stand}) | tubefilme</title>
<meta name="description" content="${escapeHtml(kurzText(l.einleitung, 150))} Täglich geprüft, alle sofort abspielbar.">
<link rel="canonical" href="${url}">
<meta property="og:type" content="article">
<meta property="og:title" content="${escapeHtml(titel)} (${stand})">
<meta property="og:url" content="${url}">
<link rel="preconnect" href="https://image.tmdb.org">
${ICON_KOPF}
<link rel="stylesheet" href="/${FILM_DIR}/style.css?v=${CSS_VERSION}">
<script type="application/ld+json">${JSON.stringify(daten).replace(/</g, "\\u003c")}</script>
</head>
<body>
${kopfbereich()}
<main class="kategorie bestenliste">
  <nav class="brotkrumen" aria-label="Pfad"><a href="/">Startseite</a> › <a href="/liste">Bestenlisten</a> › <span>${escapeHtml(l.kurz)}</span></nav>
  <h1>${escapeHtml(titel)}</h1>
  <p class="kategorie-text">${escapeHtml(l.einleitung)}</p>
  <p class="kategorie-text leise">Stand: ${escapeHtml(berlinDatum().split("-").reverse().join("."))}. Wir prüfen täglich, ob alle Filme noch laufen – verschwindet einer von YouTube, rückt der nächste nach. Bewertung: TMDB, gewichtet nach Zahl der Stimmen.</p>
  <ol class="liste">
  ${l.filme.map(eintrag).join("\n  ")}
  </ol>
  <section class="verwandt"><h2>Weitere Bestenlisten</h2><div class="jahrzehnte">${LISTEN.filter((x) => x.slug !== l.slug)
    .map((x) => `<a href="/liste/${x.slug}">${escapeHtml(x.kurz)}</a>`)
    .join("")}</div></section>
</main>
<footer>
  <span><a href="/alle">Alle Filme durchsuchen</a> -- Filmdaten: TMDB -- Wiedergabe über YouTube</span>
  ${FUSS_RECHT}
</footer>
</body>
</html>
`;
}

function listenUebersicht() {
  const url = `${BASE_URL}/liste`;
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Bestenlisten: die besten kostenlosen Filme auf YouTube (${standMonat()}) | tubefilme</title>
<meta name="description" content="Die besten kostenlosen Filme auf YouTube nach Genre: ${escapeHtml(LISTEN.map((l) => l.kurz).join(", "))} – täglich geprüft, alle auf Deutsch.">
<link rel="canonical" href="${url}">
${ICON_KOPF}
<link rel="stylesheet" href="/${FILM_DIR}/style.css?v=${CSS_VERSION}">
</head>
<body>
${kopfbereich()}
<main class="kategorie">
  <nav class="brotkrumen" aria-label="Pfad"><a href="/">Startseite</a> › <span>Bestenlisten</span></nav>
  <h1>Bestenlisten</h1>
  <p class="kategorie-text">Die bestbewerteten kostenlosen Filme auf YouTube, nach Genre und Anlass – täglich geprüft, alle auf Deutsch und sofort abspielbar.</p>
  <div class="jahrzehnte">${LISTEN.map((l) => `<a href="/liste/${l.slug}" aria-label="${escapeHtml(l.titel)}">${escapeHtml(l.kurz)}</a>`).join("")}</div>
</main>
<footer>
  <span><a href="/alle">Alle Filme durchsuchen</a> -- Filmdaten: TMDB -- Wiedergabe über YouTube</span>
  ${FUSS_RECHT}
</footer>
</body>
</html>
`;
}

// THEMENSEITEN (seit 05.12.2026): /thema/italowestern, /thema/maerchenfilme
// usw. aus config/themen.json (Regeln: scripts/lib/themen.js, prüfen mit
// node scripts/themen-pruefen.js). Anders als die Monats-Specials ganzjährig.
// Unter THEMA_MIN Filmen keine Seite. Alle Filme stehen auf der Seite (bis
// THEMA_MAX), weil /alle nicht nach diesen Themen filtern kann.
const THEMA_MIN = 10;
const THEMA_MAX = 400;
let THEMEN = []; // [{ slug, name, text, filme }]
const THEMEN_JE_FILM = new Map(); // videoId -> [{ slug, name }]

function themenErmitteln(filme) {
  let config = { themen: [] };
  try {
    config = JSON.parse(fsSync.readFileSync("config/themen.json", "utf-8"));
  } catch {
    return [];
  }
  const verfuegbar = filme.filter((m) => m.verfuegbar !== false && !m.titelUnsicher && m.slug);
  const aus = themenZuordnen(verfuegbar, config)
    .filter(({ filme: t }) => t.length >= THEMA_MIN)
    .map(({ thema, filme: t }) => ({ slug: thema.slug, name: thema.name, text: thema.text, filme: t.map((x) => x.m) }));
  THEMEN_JE_FILM.clear();
  for (const t of aus) for (const m of t.filme) (THEMEN_JE_FILM.get(m.videoId) || THEMEN_JE_FILM.set(m.videoId, []).get(m.videoId)).push({ slug: t.slug, name: t.name });
  return aus;
}

function personenErmitteln(filme) {
  const verfuegbar = filme.filter((m) => m.verfuegbar !== false && !m.titelUnsicher && m.slug);
  const roh = new Map();
  for (const m of verfuegbar) {
    const regie = new Set(m.director || []);
    for (const n of new Set([...(m.cast || []), ...regie])) {
      const name = String(n || "").trim();
      if (!name || PERSON_PLATZHALTER.test(name) || !/[a-z]/i.test(name)) continue;
      if (!roh.has(name)) roh.set(name, { name, filme: [], spielt: 0, regie: 0 });
      const p = roh.get(name);
      p.filme.push(m);
      if ((m.cast || []).includes(n)) p.spielt++;
      if (regie.has(n)) p.regie++;
    }
  }
  const aus = new Map();
  const vergeben = new Set();
  // Meiste Filme zuerst: Teilen sich zwei Namen einen Slug, behält ihn der
  // mit mehr Filmen, der andere bekommt -2
  for (const p of [...roh.values()].filter((p) => p.filme.length >= PERSON_MIN).sort((a, b) => b.filme.length - a.filme.length || a.name.localeCompare(b.name))) {
    let slug = makeSlug(p.name);
    for (let i = 2; vergeben.has(slug); i++) slug = `${makeSlug(p.name)}-${i}`;
    vergeben.add(slug);
    aus.set(p.name, { ...p, slug });
  }
  return aus;
}

// Einleitung einer Personenseite: Zahl, Zeitraum, häufigste Genres, Rolle
// und bekannteste Titel -- alles aus den Daten, je Person verschieden.
function personText(p) {
  const zahl = p.filme.length.toLocaleString("de-DE");
  const jahre = p.filme.map((m) => parseInt(jahrVon(m), 10)).filter((j) => j > 1880 && j < 2100);
  const von = jahre.length ? Math.min(...jahre) : null;
  const bis = jahre.length ? Math.max(...jahre) : null;
  const zeitraum = von ? (von === bis ? ` aus dem Jahr ${von}` : ` aus den Jahren ${von} bis ${bis}`) : "";
  const nurRegie = p.spielt === 0;
  const saetze = [`${zahl} Filme ${nurRegie ? "von" : "mit"} ${p.name}${zeitraum} laufen kostenlos und auf Deutsch auf YouTube.`];
  const genreZahl = new Map();
  for (const m of p.filme) for (const id of m.genreIds || []) if (GENRES[id] && GENRE_SEITEN[GENRES[id]]) genreZahl.set(GENRES[id], (genreZahl.get(GENRES[id]) || 0) + 1);
  const haeufig = [...genreZahl].filter(([, n]) => n >= p.filme.length / 4).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([g]) => GENRE_SEITEN[g][1]);
  if (haeufig.length) saetze.push(`Die meisten davon sind ${haeufig.join(" und ")}.`);
  if (nurRegie) saetze.push(`${p.name} führte bei allen Regie.`);
  else if (p.regie > 0) {
    const spielt = p.spielt === p.filme.length ? "spielt in allen mit" : `spielt in ${p.spielt} davon mit`;
    const regie = p.regie === 1 ? "führte bei einem davon selbst Regie" : `führte bei ${p.regie} davon selbst Regie`;
    saetze.push(`${p.name} ${spielt} und ${regie}.`);
  }
  const beste = [...p.filme].sort((a, b) => gewichteteNote(b) - gewichteteNote(a)).slice(0, 3).map((m) => `„${m.title}“`);
  if (beste.length >= 2) saetze.push(`Am besten bewertet: ${beste.join(", ")}.`);
  return saetze.join(" ");
}

// "Gut zu wissen" (seit 23.12.2026, scripts/lib/film-fakten.js): Fassung,
// Einordnung, Drehbuch und weitere Filme derselben Personen.
let FAKTEN = null;
let VIDEOTEXTE = new Map(); // videoId -> Titel + Beschreibung
async function faktenLaden(filme) {
  for (const datei of await fs.readdir("data/raw")) {
    if (!datei.endsWith(".json")) continue;
    for (const v of JSON.parse(await fs.readFile(`data/raw/${datei}`, "utf-8"))) VIDEOTEXTE.set(v.videoId, `${v.title || ""} ${v.description || ""}`);
  }
  const genres = {};
  for (const [id, name] of Object.entries(GENRES)) if (GENRE_SEITEN[name]) genres[id] = GENRE_SEITEN[name][1];
  FAKTEN = faktenVorbereiten(filme, { note: gewichteteNote, genres });
}
function faktenBlock(m) {
  if (!FAKTEN) return "";
  const zeilen = filmFakten(m, FAKTEN, { bestaetigt: istBestaetigt(m, VIDEOTEXTE.get(m.videoId)) });
  const teil = (t) => {
    if (typeof t === "string") return escapeHtml(t);
    if (t.film) return `<a class="person" href="/${FILM_DIR}/${t.film.slug}">${escapeHtml(t.film.title)}</a>`;
    return KANAELE.has(t.kanal) ? `<a class="person" href="${kanalUrl(KANAELE.get(t.kanal))}">${escapeHtml(t.kanal)}</a>` : escapeHtml(t.kanal);
  };
  return `<section class="wissen"><h2>Gut zu wissen</h2>${zeilen.map((z) => `<p><span class="label">${z.label}:</span> ${z.teile.map(teil).join("")}</p>`).join("")}</section>`;
}

function filmSeite(m, aehnliche) {
  const jahr = jahrVon(m);
  const genres = genreNamen(m.genreIds);
  const poster = posterFuer(m);
  const titelMitJahr = jahr ? `${m.title} (${jahr})` : m.title;
  const beschreibung = metaBeschreibung(m);
  const url = `${BASE_URL}/${FILM_DIR}/${m.slug}`;

  // Brotkrumen (seit 06.12.2026): Startseite › erstes Genre mit eigener
  // Seite › Film -- sichtbar und als BreadcrumbList
  const krumeGenre = genres.find((g) => GENRE_SEITEN[g]) || null;
  const krumen = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Startseite", item: `${BASE_URL}/` },
      ...(krumeGenre ? [{ "@type": "ListItem", position: 2, name: GENRE_SEITEN[krumeGenre][1], item: `${BASE_URL}${genreSeitenLink(krumeGenre)}` }] : []),
      { "@type": "ListItem", position: krumeGenre ? 3 : 2, name: m.title, item: url },
    ],
  };
  // "Auf YouTube seit ..." -- Upload-Monat des Videos
  const hochgeladen = /^\d{4}-\d{2}/.test(m.publishedAt || "")
    ? new Date(`${m.publishedAt.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString("de-DE", { month: "long", year: "numeric", timeZone: "UTC" })
    : "";

  // Strukturierte Daten, damit Suchmaschinen den Inhalt als Film erkennen
  const strukturiert = {
    "@context": "https://schema.org",
    "@type": "Movie",
    name: m.title,
    ...(m.originalTitle && m.originalTitle !== m.title ? { alternateName: m.originalTitle } : {}),
    ...(m.overview ? { description: m.overview } : {}),
    ...(poster ? { image: poster } : {}),
    ...(m.releaseDate ? { datePublished: m.releaseDate } : m.videoJahr ? { datePublished: String(m.videoJahr) } : {}),
    // Seit 06.12.2026 für Suchmaschinen und KI-Crawler: Laufzeit, FSK,
    // Sprache, "kostenlos" und der Verweis auf den TMDB-Eintrag (macht
    // gleichnamige Filme eindeutig)
    ...(minutenVon(m) ? { duration: `PT${minutenVon(m)}M` } : {}),
    ...(m.fsk != null && m.fsk !== "" ? { contentRating: `FSK ${String(m.fsk).replace(/\D/g, "")}` } : {}),
    inLanguage: "de",
    isAccessibleForFree: true,
    ...(m.tmdbId ? { sameAs: [`https://www.themoviedb.org/movie/${m.tmdbId}`] } : {}),
    ...(genres.length ? { genre: genres } : {}),
    ...(m.director && m.director.length
      ? { director: m.director.map((n) => ({ "@type": "Person", name: n })) }
      : {}),
    ...(m.cast && m.cast.length
      ? { actor: m.cast.map((n) => ({ "@type": "Person", name: n })) }
      : {}),
    // Bis 01.12.2026 stand hier immer "ratingCount: 1" -- jetzt die echte
    // Stimmenzahl von TMDB (fetch-votes.js), sonst keine Bewertung.
    ...(m.voteAverage && m.voteCount > 0
      ? {
          aggregateRating: {
            "@type": "AggregateRating",
            ratingValue: m.voteAverage,
            bestRating: 10,
            worstRating: 0,
            ratingCount: m.voteCount,
          },
        }
      : {}),
    ...(m.verfuegbar !== false && m.publishedAt ? { video: videoDaten(m) } : {}),
    url,
  };

  const infoZeile = [
    jahr,
    m.duration ? dauerLesbar(m.duration) : "",
    genres.length ? "@@GENRES@@" : "",
    m.fsk ? `FSK ${String(m.fsk).replace(/\D/g, "")}` : "",
    m.voteAverage ? `★ ${Number(m.voteAverage).toFixed(1)}` : "",
  ].filter(Boolean).join(" · ");

  const nichtVerfuegbar = m.verfuegbar === false;
  const grundText = {
    geloescht: "Dieser Film wurde beim anbietenden Kanal entfernt.",
    gesperrt_de: "Dieser Film ist in Deutschland nicht abrufbar.",
    nicht_einbettbar: "Dieser Film lässt sich hier nicht abspielen -- der Kanal erlaubt die Einbindung auf anderen Seiten nicht.",
    nicht_oeffentlich: "Dieser Film ist beim anbietenden Kanal nicht mehr öffentlich.",
  }[m.nichtVerfuegbarGrund] || "Dieser Film ist derzeit nicht abrufbar.";

  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(seitenTitel(m))}</title>
<meta name="description" content="${escapeHtml(beschreibung)}">
${nichtVerfuegbar ? '<meta name="robots" content="noindex, follow">' : ""}
<link rel="canonical" href="${url}">
<meta property="og:type" content="video.movie">
<meta property="og:title" content="${escapeHtml(seitenTitel(m))}">
<meta property="og:description" content="${escapeHtml(beschreibung)}">
${poster ? `<meta property="og:image" content="${escapeHtml(poster)}">` : ""}
<meta property="og:url" content="${url}">
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">${JSON.stringify(strukturiert)}</script>
<script type="application/ld+json">${JSON.stringify(krumen).replace(/</g, "\\u003c")}</script>
${ICON_KOPF}
<link rel="stylesheet" href="/film/style.css?v=${CSS_VERSION}">
</head>
<body>
${kopfbereich()}
<main>
  <nav class="brotkrumen" aria-label="Pfad"><a href="/">Startseite</a>${krumeGenre ? ` › <a href="${genreSeitenLink(krumeGenre)}">${escapeHtml(GENRE_SEITEN[krumeGenre][1])}</a>` : ""} › <span>${escapeHtml(m.title)}</span></nav>
  <h1>${escapeHtml(m.title)}</h1>
  ${nichtVerfuegbar ? "" : `<p class="frei">Ganzer Film · kostenlos auf YouTube · Deutsch</p>`}
  <div class="sub">${escapeHtml(infoZeile).replace("@@GENRES@@", genres.map((g) => `<a href="${genreSeitenLink(g)}">${escapeHtml(g)}</a>`).join(", "))}</div>

  ${nichtVerfuegbar ? `<div class="hinweis">
    <strong>Derzeit nicht abspielbar</strong>
    <p>${escapeHtml(grundText)} Vielleicht ist einer der Filme unten etwas für dich.</p>
  </div>` : `<div class="player" id="player" data-video="${escapeHtml(m.videoId)}">
    ${poster ? `<img src="${escapeHtml(poster)}" alt="" ${m.posterUrl ? "" : ytRueckfall(m.videoId)}>` : ""}
    <div class="play" role="button" tabindex="0" aria-label="Film abspielen">
      <svg viewBox="0 0 72 72" aria-hidden="true"><circle cx="36" cy="36" r="34" fill="#e5533c"/><path fill="#fff" d="M29 22v28l22-14z"/></svg>
    </div>
  </div>`}

  <div class="meta">
    <p>${escapeHtml(m.overview || "Für diesen Film liegt keine Beschreibung vor.")}</p>
    ${m.cast && m.cast.length ? `<p><span class="label">Mit:</span> ${personenLinks(m.cast)}</p>` : ""}
    ${m.director && m.director.length ? `<p><span class="label">Regie:</span> ${personenLinks(m.director)}</p>` : ""}
    ${THEMEN_JE_FILM.has(m.videoId) ? `<p><span class="label">Themen:</span> ${THEMEN_JE_FILM.get(m.videoId).map((t) => `<a class="person" href="/thema/${t.slug}">${escapeHtml(t.name)}</a>`).join(", ")}</p>` : ""}
    ${m.originalTitle && m.originalTitle !== m.title ? `<p><span class="label">Originaltitel:</span> ${escapeHtml(m.originalTitle)}</p>` : ""}
    ${nichtVerfuegbar ? "" : faktenBlock(m)}
    ${nichtVerfuegbar ? `<p><span class="label">Quelle:</span> ${KANAELE.has(m.channelName) ? `<a class="person" href="${kanalUrl(KANAELE.get(m.channelName))}">${escapeHtml(m.channelName)}</a>` : escapeHtml(m.channelName)} auf YouTube${hochgeladen ? `, dort seit ${escapeHtml(hochgeladen)}` : ""}</p>` : ""}
    <p class="melden"><button type="button" data-film="${escapeHtml(m.title)}" data-video="${escapeHtml(m.videoId)}" onclick="fehlerMelden(this)">Fehler melden</button> <span>Falscher Film, falsches Poster, keine deutsche Tonspur?</span></p>
  </div>

  ${aehnliche.length ? `<div class="similar">
    <h2>Ähnliche Filme</h2>
    <div class="similar-grid">
      ${aehnliche.map((a) => `<a href="/${FILM_DIR}/${a.slug}">
        <img src="${escapeHtml(posterFuer(a))}" loading="lazy" alt="">
        <div>${escapeHtml(a.title)}</div>
      </a>`).join("")}
    </div>
  </div>` : ""}
</main>
<footer>
  <span><a href="/">Alle Filme auf tubefilme.de</a> · Wiedergabe über YouTube</span>
  <script>
  // "Fehler melden" (seit 05.12.2026): öffnet eine vorausgefüllte E-Mail.
  // Die Adresse wird erst beim Klick zusammengesetzt -- als Klartext auf
  // 8.000 Seiten würde sie von Spam-Sammlern eingelesen.
  function fehlerMelden(b){var a=["admin","andreassobing.de"].join("@");var t="Fehler bei tubefilme: "+b.dataset.film;var x="Film: "+b.dataset.film+"\nSeite: "+location.href+"\nVideo: https://www.youtube.com/watch?v="+b.dataset.video+"\n\nWas stimmt nicht? (z. B. falscher Film, falsches Poster, keine deutsche Tonspur, Video gesperrt)\n\n";location.href="mailto:"+a+"?subject="+encodeURIComponent(t)+"&body="+encodeURIComponent(x)}
  </script>
  ${FUSS_RECHT}
</footer>
<script>
// Das Video wird erst auf Klick geladen. Ein sofort eingebundener Player
// würde die Seite deutlich verlangsamen und Daten laden, die die meisten
// Besucher gar nicht abrufen.
var playerEl = document.getElementById("player");
if (playerEl) playerEl.addEventListener("click", function () {
  var id = this.dataset.video;
  // youtube-nocookie.com: YouTube setzt erst beim Abspielen Cookies
  this.innerHTML = '<iframe src="https://www.youtube-nocookie.com/embed/' + id +
    '?autoplay=1" allow="autoplay; encrypted-media" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>';
}, { once: true });
// Tastatur: Enter oder Leertaste auf dem Abspielknopf (seit 05.12.2026)
var playKnopf = document.querySelector(".player .play");
if (playKnopf) playKnopf.addEventListener("keydown", function (e) {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); playerEl.click(); }
});
</script>
</body>
</html>`;
}

function dauerLesbar(iso) {
  const m = String(iso).match(/PT(?:(\d+)H)?(?:(\d+)M)?/);
  if (!m) return "";
  const h = parseInt(m[1] || 0, 10);
  const min = parseInt(m[2] || 0, 10);
  return h > 0 ? `${h} Std ${min} Min` : `${min} Min`;
}

// Ähnliche Filme (neu seit 06.12.2026). Vorher zählten nur gemeinsame Genres,
// sortiert nach roher TMDB-Note: Unter "Zwölf Uhr mittags" standen damit
// Western mit einer einzigen 10er-Stimme ("Die schwarze Bande") und die
// Kartell-Satire "El Infierno". Jetzt Punkte für:
//   - gemeinsame Besetzung/Regie (je 4, höchstens 8),
//   - gemeinsame Genres, gewichtet danach, wie viel der Genres sich deckt (bis 6),
//   - gemeinsames Thema aus config/themen.json (3),
//   - zeitliche Nähe (bis 2, ab 25 Jahren Abstand 0),
//   - gewichtete Note mal 0,8 (rund 4 bis 6,5) -- unter gleich nahen Filmen
//     gewinnt der besser bewertete.
// Nur veröffentlichte Filme, je TMDB-Film ein Upload, nie derselbe Film.
// aehnlichVorbereiten() legt die Mengen einmal an (8.500 x 8.500 Vergleiche).
let AEHNLICH = null;
function aehnlichVorbereiten(alle) {
  const liste = alle.filter((a) => a.verfuegbar !== false && !a.titelUnsicher && a.slug && (a.genreIds || []).length);
  AEHNLICH = liste.map((a) => ({
    a,
    genres: new Set(a.genreIds),
    leute: new Set([...(a.cast || []), ...(a.director || [])]),
    themen: new Set((THEMEN_JE_FILM.get(a.videoId) || []).map((t) => t.slug)),
    jahr: parseInt(jahrVon(a), 10) || 0,
    note: gewichteteNote(a),
  }));
}
function findeAehnliche(film, alle, anzahl) {
  const genres = new Set(film.genreIds || []);
  if (genres.size === 0 || !AEHNLICH) return [];
  const leute = new Set([...(film.cast || []), ...(film.director || [])]);
  const themen = new Set((THEMEN_JE_FILM.get(film.videoId) || []).map((t) => t.slug));
  const jahr = parseInt(jahrVon(film), 10) || 0;
  const treffer = [];
  for (const x of AEHNLICH) {
    if (x.a.videoId === film.videoId || (film.tmdbId && x.a.tmdbId === film.tmdbId)) continue;
    let g = 0;
    for (const id of x.genres) if (genres.has(id)) g++;
    let p = 0;
    for (const n of x.leute) if (leute.has(n)) p++;
    if (g === 0 && p === 0) continue;
    let t = 0;
    for (const sl of x.themen) if (themen.has(sl)) t = 1;
    const vereinigt = genres.size + x.genres.size - g;
    const nah = jahr && x.jahr ? Math.max(0, 1 - Math.abs(jahr - x.jahr) / 25) : 0;
    treffer.push({ x, punkte: Math.min(p, 2) * 4 + (g / vereinigt) * 6 + t * 3 + nah * 2 + x.note * 0.8 });
  }
  treffer.sort((a, b) => b.punkte - a.punkte);
  const gesehen = new Set();
  const aus = [];
  for (const { x } of treffer) {
    const k = x.a.tmdbId || x.a.videoId;
    if (gesehen.has(k)) continue;
    gesehen.add(k);
    aus.push(x.a);
    if (aus.length >= anzahl) break;
  }
  return aus;
}

// Vorschaubild beim Teilen (seit 06.12.2026): Seiten ohne eigenes Bild
// (Entdecken, Bestenlisten, Personen, Neu, Quellen, 404 ...) zeigten in
// WhatsApp & Co. gar kein Bild. Sie bekommen og-image.png (1200 x 630).
const OG_STANDARD = `<meta property="og:image" content="${BASE_URL}/og-image.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">`;
function mitVorschaubild(pfad, inhalt) {
  if (!pfad.endsWith(".html") || !inhalt.includes("</head>")) return inhalt;
  let zusatz = "";
  if (!inhalt.includes('property="og:image"')) zusatz += OG_STANDARD + "\n";
  if (!inhalt.includes('name="twitter:card"')) zusatz += '<meta name="twitter:card" content="summary_large_image">\n';
  return zusatz ? inhalt.replace("</head>", zusatz + "</head>") : inhalt;
}

// Werbeplatz (seit 17.12.2026, Regeln in scripts/lib/werbung.js): ein Banner
// vor dem Fuß jeder Seite -- auf Filmseiten also unter "Ähnliche Filme", weit
// weg vom Player. Eigene Bilddatei statt Ad-Tag: kein fremdes Skript, nichts
// geht beim Seitenaufruf an NordVPN, erst beim Klick. <picture> lädt nur das
// passende Format (Handy 300x250, ab 760 px 728x90), und erst beim Scrollen.
// Ohne Datei (Download fehlgeschlagen) oder mit aktiv=false: kein Banner.
const WERBUNG = (() => {
  const cfg = ladeWerbung();
  const k = aktuelleKampagne(cfg);
  if (!k) return null;
  const manifest = ladeManifest();
  const da = (platz) => {
    const m = k.banner?.[platz] && manifest[sichereId(k.banner[platz])];
    return m && fsSync.existsSync(m.datei) ? { src: "/" + m.datei, b: m.b, h: m.h } : null;
  };
  const klein = da("handy");
  const gross = da("desktop");
  const breit = da("breit");
  if (!klein && !gross) return null;
  return { cfg, klein, gross, breit, name: k.name };
})();
const OHNE_WERBUNG = new Set(["impressum.html", "datenschutz.html", "404.html"]);
function seitenArt(pfad) {
  const teil = pfad.split(/[\\/]/)[0];
  if (pfad === "index.html") return "start";
  return teil.replace(/\.html$/, "");
}
// Ein Werbeplatz als HTML. art landet als aff_sub2 im Link (Bericht bei
// NordVPN: welche Seite, welcher Platz). Leer, wenn keine Werbung aktiv ist.
// Seit 17.12.2026 auch mitten in Startseite und /genre (art "start-mitte",
// "genre-mitte"); der Platz vor dem Fuß kommt über mitWerbung() dazu.
function werbeBlock(art) {
  if (!WERBUNG) return "";
  const { cfg, klein, gross, breit } = WERBUNG;
  const href = `${cfg.link}&aff_sub2=${encodeURIComponent(art)}`;
  // Anzeigebreite: Desktop-Motiv in Originalgröße bis 728 px, Handy-Motiv
  // bis 360 px (Datei ist doppelt so breit, für scharfe Darstellung)
  const mass = (x, max) => {
    const b = Math.min(max, x.b);
    return `width="${b}" height="${Math.round((x.h * b) / x.b)}"`;
  };
  const stil = 'style="display:block;margin:0 auto;max-width:100%;height:auto"';
  const alt = escapeHtml(cfg.alt || cfg.partner);
  const bild = klein && gross
    ? `<picture>${breit ? `<source media="(min-width:1200px)" srcset="${breit.src}" ${mass(breit, 1000)}>` : ""}<source media="(min-width:760px)" srcset="${gross.src}" ${mass(gross, 728)}><img src="${klein.src}" ${mass(klein, 360)} loading="lazy" decoding="async" alt="${alt}" ${stil}></picture>`
    : `<img src="${(klein || gross).src}" ${mass(klein || gross, klein ? 360 : 728)} loading="lazy" decoding="async" alt="${alt}" ${stil}>`;
  return `<aside aria-label="Anzeige" style="max-width:${breit ? 1032 : 760}px;margin:40px auto 8px;padding:0 16px;text-align:center"><div style="font-size:12px;color:#9a9a9a;margin-bottom:4px">Anzeige</div><a href="${escapeHtml(href)}" rel="sponsored nofollow noopener" target="_blank">${bild}</a></aside>\n`;
}

function mitWerbung(pfad, inhalt) {
  if (!WERBUNG || !pfad.endsWith(".html") || OHNE_WERBUNG.has(pfad) || !inhalt.includes("<footer>")) return inhalt;
  const art = seitenArt(pfad);
  const i = inhalt.lastIndexOf("<footer>");
  let neu = inhalt.slice(0, i) + werbeBlock(art) + inhalt.slice(i);
  // Textlink im Fuß, vor Impressum/Datenschutz
  const text = WERBUNG.cfg.textlink;
  if (text && neu.includes('<span class="recht">')) {
    const href = `${WERBUNG.cfg.link}&aff_sub2=${encodeURIComponent(art + "-text")}`;
    neu = neu.replace('<span class="recht">', `<span class="anzeige-text">Anzeige: <a href="${escapeHtml(href)}" rel="sponsored nofollow noopener" target="_blank" style="color:inherit">${escapeHtml(text)}</a></span><span class="recht">`);
  }
  return neu;
}

async function schreibeWennGeaendert(pfad, roh) {
  const inhalt = mitWerbung(pfad, mitVorschaubild(pfad, roh));
  try {
    const alt = await fs.readFile(pfad, "utf-8");
    if (alt === inhalt) return false;
  } catch {
    // Datei existiert noch nicht
  }
  await fs.writeFile(pfad, inhalt, "utf-8");
  return true;
}


// -- Startseite --
//
// Die Startseite wird als fertiges HTML erzeugt und lädt KEINE Daten nach.
// Bei über 5000 Filmen wäre ein einziges endloses Raster erschlagend, und ein
// clientseitiger Aufbau würde erst nach dem Download des gesamten Index
// beginnen. So ist die Seite sofort da -- und Suchmaschinen sehen den Inhalt
// unmittelbar, ohne JavaScript ausführen zu müssen.

const REIHEN_GENRES = [
  ["Action", 28], ["Komödie", 35], ["Thriller", 53], ["Drama", 18],
  ["Horror", 27], ["Science Fiction", 878], ["Western", 37],
  ["Familie", 10751], ["Krimi", 80], ["Romantik", 10749],
];

const FILME_JE_REIHE = 12;


// Kopfbereich, identisch auf Startseite und Filmseiten.
//
// Das Suchfeld ist ein gewöhnliches Formular: Es schickt die Eingabe per
// GET an /alle, wo die Trefferliste sie auswertet. Dadurch funktioniert die
// Suche ohne JavaScript und verhält sich für Besucher überall gleich --
// auf /alle filtert dasselbe Feld unmittelbar, hier führt es zur Trefferseite.
//
// Die vier Filterfelder von /alle fehlen hier bewusst: Auf Startseite und
// Filmseiten gibt es keine Liste, auf die sie wirken könnten. Sie sähen
// gleich aus, verhielten sich aber anders -- das wäre irreführender als ihr
// Fehlen.
// Gemeinsamer Seitenkopf (seit 25.11.2026): Startseite und Filmseiten
// zeigen denselben Kopf wie /alle -- Suche, Genre, FSK, Jahrzehnt,
// Sortierung, Zufall, dahinter "Alle Filme" und "Merkliste". Auf diesen
// Seiten ist er ein Formular, das auf /alle führt: Wer ein Genre wählt oder
// sucht, landet dort mit genau dieser Auswahl (alle.html liest genre, fsk,
// jahrzehnt, sort, q, merkliste und zufall aus der Adresse). Leere Felder
// werden vor dem Absenden abgeschaltet, damit die Adresse kurz bleibt.
// Genres und Jahrzehnte werden beim Bauen aus dem Bestand ermittelt -- nach
// derselben Regel wie populateGenreFilter/populateJahrFilter in alle.html.
let KOPF_GENRES = [];
let KOPF_JAHRZEHNTE = [];

function kopfAuswahlErmitteln(filme) {
  const genres = new Set();
  const jahrzehnte = new Set();
  for (const m of filme) {
    if (m.verfuegbar === false) continue;
    (m.genreIds || []).forEach((id) => GENRES[id] && genres.add(GENRES[id]));
    const j = parseInt(jahrVon(m), 10);
    if (j > 1880 && j < 2100) jahrzehnte.add(Math.floor(j / 10) * 10);
  }
  KOPF_GENRES = [...genres].sort((a, b) => a.localeCompare(b, "de"));
  KOPF_JAHRZEHNTE = [...jahrzehnte].sort((a, b) => b - a);
}

function kopfbereich() {
  const absenden = `onchange="this.form.requestSubmit ? this.form.requestSubmit() : this.form.submit()"`;
  return `<header class="top">
  <a class="marke" href="/"><svg class="marke-symbol" viewBox="6 6 52 52" width="24" height="24" aria-hidden="true" focusable="false"><rect x="6" y="6" width="52" height="52" rx="9" fill="#e5533c"/><rect x="11" y="9" width="6" height="5" rx="1.2" fill="#121212"/><rect x="11" y="50" width="6" height="5" rx="1.2" fill="#121212"/><rect x="22" y="9" width="6" height="5" rx="1.2" fill="#121212"/><rect x="22" y="50" width="6" height="5" rx="1.2" fill="#121212"/><rect x="36" y="9" width="6" height="5" rx="1.2" fill="#121212"/><rect x="36" y="50" width="6" height="5" rx="1.2" fill="#121212"/><rect x="47" y="9" width="6" height="5" rx="1.2" fill="#121212"/><rect x="47" y="50" width="6" height="5" rx="1.2" fill="#121212"/><rect x="6" y="17" width="52" height="30" fill="#121212"/><path d="M27 23.5v17l14-8.5z" fill="#e5533c"/></svg>tube<span>filme</span></a>
  <span class="umbruch" aria-hidden="true"></span>
  <form class="kopf-form" action="/alle" method="get" role="search" onsubmit="for(const e of this.elements){if(e.name&&!e.value)e.disabled=true}">
    <div class="search-wrap">
      <input type="search" name="q" placeholder="Film oder Person suchen" aria-label="Filme durchsuchen">
    </div>
    <button type="button" class="filter-knopf" aria-expanded="false" onclick="var h=this.closest('header'),o=h.classList.toggle('filter-offen');this.setAttribute('aria-expanded',o)"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg><span>Filter</span></button>
    <span class="umbruch umbruch-filter" aria-hidden="true"></span>
    <select name="genre" aria-label="Genre" ${absenden}>
      <option value="">Alle Genres</option>
      ${KOPF_GENRES.map((g) => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`).join("")}
    </select>
    <select name="fsk" aria-label="FSK" ${absenden}>
      <option value="">Alle FSK</option>
      ${[0, 6, 12, 16, 18].map((f) => `<option value="${f}">FSK ${f}</option>`).join("")}
    </select>
    <select name="jahrzehnt" aria-label="Jahrzehnt" ${absenden}>
      <option value="">Alle Jahre</option>
      ${KOPF_JAHRZEHNTE.map((d) => `<option value="${d}">${d}er</option>`).join("")}
    </select>
    <select name="sort" aria-label="Sortierung" ${absenden}>
      <option value="">Sortierung: Empfohlen</option>
      <option value="bewertung">Beste Bewertung</option>
      <option value="az">Titel A–Z</option>
      <option value="za">Titel Z–A</option>
      <option value="neu">Neueste zuerst</option>
      <option value="alt">Älteste zuerst</option>
      <option value="neu-aufgenommen">Neu aufgenommen</option>
    </select>
    <a class="knopf zufall" href="/alle?zufall=1" aria-label="Zufällige Filme">&#127922;<span class="knopf-text"> Zufall</span></a>
  </form>
  <nav>
    <a href="/genre">Entdecken</a>
    <a class="knopf" href="/alle?merkliste=1">&#9829; Merkliste</a>
  </nav>
</header>
<script>addEventListener("pageshow",function(){document.querySelectorAll(".kopf-form [disabled]").forEach(function(e){e.disabled=false})})</script>`;
}

// TMDB liefert Poster in festen Breiten (w92, w154, w185, w342, w500, w780).
// Gespeichert ist w500 (~60 KB). Eine Kachel ist aber nur 108-132 px breit:
// w185 (~15 KB) reicht am Desktop, w342 (~35 KB) für scharfe Handy-
// Bildschirme. Am 01.12.2026 lud die Startseite am Handy 139 Poster in w500,
// zusammen rund 10 MB.
function tmdbGroesse(url, breite) {
  return (url || "").replace(/\/t\/p\/(?:w\d+|original)\//, `/t/p/w${breite}/`);
}

function kachel(m) {
  const jahr = jahrVon(m);
  // Ohne TMDB-Poster: Vorschaubild im Querformat vollständig einpassen und den
  // Rand mit einer unscharfen Fassung füllen -- wie in der Trefferliste /alle.
  const bild = m.posterUrl
    ? `<img src="${escapeHtml(tmdbGroesse(m.posterUrl, 185))}" srcset="${escapeHtml(tmdbGroesse(m.posterUrl, 185))} 185w, ${escapeHtml(tmdbGroesse(m.posterUrl, 342))} 342w" sizes="(max-width:640px) 108px, 132px" width="132" height="198" loading="lazy" decoding="async" alt="">`
    : // "mqdefault" (320x180) ist 16:9 ohne schwarze Balken und rund ein
      // Zehntel so groß wie "maxresdefault" -- für eine 132-px-Kachel genug.
      `<span class="kachel-yt">
      <img class="bg" src="https://i.ytimg.com/vi/${escapeHtml(m.videoId)}/mqdefault.jpg" loading="lazy" decoding="async" alt="" aria-hidden="true">
      <img class="fg" src="https://i.ytimg.com/vi/${escapeHtml(m.videoId)}/mqdefault.jpg" loading="lazy" decoding="async" alt="">
    </span>`;
  return `<a class="kachel" href="/${FILM_DIR}/${m.slug}">
    ${bild}
    <span class="kachel-titel">${escapeHtml(m.title)}</span>
    <span class="kachel-jahr">${jahr}</span>
  </a>`;
}

// Poster für die Bestenlisten (110 px breit, am Handy 84 px)
function kachelBild(m, sofort = false) {
  const laden = sofort ? 'fetchpriority="high"' : 'loading="lazy"';
  if (m.posterUrl) return `<img src="${escapeHtml(tmdbGroesse(m.posterUrl, 185))}" srcset="${escapeHtml(tmdbGroesse(m.posterUrl, 185))} 185w, ${escapeHtml(tmdbGroesse(m.posterUrl, 342))} 342w" sizes="110px" width="110" height="165" ${laden} decoding="async" alt="${escapeHtml(m.title)}">`;
  return `<img src="https://i.ytimg.com/vi/${escapeHtml(m.videoId)}/mqdefault.jpg" width="110" height="165" ${laden} decoding="async" alt="${escapeHtml(m.title)}">`;
}

function reihe(titel, filme, mehrLink) {
  if (filme.length === 0) return "";
  return `<section class="reihe">
    <h2>${escapeHtml(titel)}${mehrLink ? ` <a class="mehr" href="${mehrLink}" aria-label="${escapeHtml(titel)}: alle ansehen">alle ansehen</a>` : ""}</h2>
    <div class="reihe-strip">${filme.map(kachel).join("")}</div>
  </section>`;
}

// MONATS-SPECIAL (seit 01.12.2026): oben auf der Startseite ein Wisch-
// Karussell mit 4 Filmen zum Thema des Monats (Dezember: Weihnachten,
// Oktober: Halloween ...). Regeln je Monat in config/specials.json.
//
// Bewusst kein automatisch drehender Slider mit Bibliothek: Die 4 Filme
// stehen fertig im HTML, geblättert wird mit CSS-Scroll-Snap (am Handy per
// Wischen), ein paar Zeilen Skript nur für Punkte und Pfeile. Nur das
// erste Bild lädt sofort, die anderen erst beim Blättern.
//
// Stichwörter gelten ab Wortanfang: "santa" allein träfe "Höllenfahrt nach
// Santa Fé", "advent" träfe "Adventureland" -- deshalb gezielte Wörter und
// Ausschlüsse statt eines nackten Suchbegriffs.
//
// Die Auswahl wechselt täglich (der Scan baut die Seite jeden Morgen neu):
// 4 aus den 20 besten Treffern, gemischt mit dem Datum als Startwert.
// Zum Testen eines anderen Monats: THEMA_DATUM=2026-10-15 node scripts/build-site.js
let SPECIALS = {};

function berlinDatum() {
  const roh = process.env.THEMA_DATUM;
  if (roh && /^\d{4}-\d{2}-\d{2}$/.test(roh)) return roh;
  // en-CA liefert JJJJ-MM-TT
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date());
}

function stichwortRegex(woerter) {
  if (!woerter || woerter.length === 0) return null;
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${woerter.join("|")})`, "iu");
}

function zufallMitStartwert(startwert) {
  let a = startwert >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normTitelSpecial(t) {
  return (t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

export function themaDesMonats(filme, datum = berlinDatum()) {
  const monat = String(parseInt(datum.slice(5, 7), 10));
  const def = SPECIALS[monat];
  if (!def || def.aus) return null;
  // Drei getrennte Listen, weil dieselbe Buchstabenfolge je Feld etwas
  // anderes heißt: "hai" ist im deutschen Titel ein Hai, im italienischen
  // Originaltitel "du hast" ("Sei iellato amico, hai incontrato
  // Sacramento"); "Shark" ist in einer Beschreibung auch ein Rollenname.
  //   woerter          deutscher Titel
  //   originalWoerter  Originaltitel (meist englisch)
  //   inhaltWoerter    Beschreibung -- nur eindeutige Begriffe
  const wort = stichwortRegex(def.woerter);
  const wortOriginal = stichwortRegex(def.originalWoerter);
  const wortInhalt = stichwortRegex(def.inhaltWoerter);
  const raus = stichwortRegex(def.ausschluss);
  const genres = new Set(def.genres || []);

  const treffer = [];
  for (const m of filme) {
    if (m.verfuegbar === false || m.titelUnsicher) continue;
    if (raus && raus.test(`${m.title || ""} \u2016 ${m.originalTitle || ""}`)) continue;
    const perWort =
      Boolean(wort && wort.test(m.title || "")) ||
      Boolean(wortOriginal && wortOriginal.test(m.originalTitle || "")) ||
      Boolean(wortInhalt && wortInhalt.test(m.overview || ""));
    const perGenre = (m.genreIds || []).some((g) => genres.has(g));
    if (perWort || perGenre) treffer.push({ m, perWort });
  }
  if (treffer.length === 0) return null;

  const ohneGenres = new Set(def.ohneGenresImSlider ?? [27]);
  const maxFsk = def.maxFsk ?? 12;
  const fskZahl = (m) => {
    const z = parseInt(String(m.fsk || "").replace(/\D/g, ""), 10);
    return Number.isFinite(z) ? z : null;
  };
  const geeignet = (minBewertung) =>
    treffer.filter(({ m }) => {
      if (!m.backdropUrl || !m.slug) return false;
      if ((m.voteAverage || 0) < minBewertung) return false;
      if ((m.genreIds || []).some((g) => ohneGenres.has(g))) return false;
      const f = fskZahl(m);
      if (f !== null && f > maxFsk) return false;
      if (/\bteil\W{0,3}\d/i.test(m.title)) return false;
      return true;
    });
  let kandidaten = geeignet(def.minBewertung ?? 5.8);
  if (kandidaten.length < 4) kandidaten = geeignet(0);

  // Gewichtete Note statt TMDB-Durchschnitt (seit 05.12.2026): Mit der
  // reinen Note standen Filme mit einer einzigen 10 vorn ("Waldwinter",
  // "Herzrasen", "Die schwarze Bande") -- bei den Genre-Monaten (Western,
  // Krimi, Valentinstag) fast der ganze Slider. Mittelwert hier lokal
  // berechnet, weil die Themenseiten vor notenMittelSetzen gebaut werden.
  let summe = 0;
  let stimmen = 0;
  for (const m of filme) {
    if (m.voteCount > 0 && m.voteAverage) {
      summe += m.voteAverage * m.voteCount;
      stimmen += m.voteCount;
    }
  }
  const mittel = stimmen > 0 ? summe / stimmen : 6;
  const note = (m) => {
    const v = m.voteCount || 0;
    return (v / (v + MINDEST_STIMMEN)) * (m.voteAverage || 0) + (MINDEST_STIMMEN / (v + MINDEST_STIMMEN)) * mittel;
  };
  kandidaten.sort((a, b) => Number(b.perWort) - Number(a.perWort) || note(b.m) - note(a.m));
  const gesehen = new Set();
  const pool = [];
  for (const { m } of kandidaten) {
    const k = normTitelSpecial(m.title);
    if (gesehen.has(k)) continue;
    gesehen.add(k);
    pool.push(m);
    if (pool.length === 20) break;
  }
  const zufall = zufallMitStartwert(parseInt(datum.replace(/\D/g, ""), 10));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(zufall() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return {
    monat,
    titel: def.titel,
    untertitel: def.untertitel || "",
    ids: new Set(treffer.map((t) => t.m.videoId)),
    stichwortIds: new Set(treffer.filter((t) => t.perWort).map((t) => t.m.videoId)),
    anzahl: treffer.length,
    slider: pool.slice(0, 4),
  };
}

function specialBlock(thema) {
  if (!thema || thema.slider.length === 0) return "";
  const MONATE = ["", "Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
  const bild = (url, w) => url.replace(/\/t\/p\/(w\d+|original)\//, `/t/p/w${w}/`);
  // Bildverkleinerung über Vercel (seit 05.12.2026): Das TMDB-Szenenbild
  // (w780, ~120 KB JPEG) war am Handy das LCP-Element und brauchte 3,3 s
  // (PageSpeed mobil). /_vercel/image liefert dasselbe Bild als AVIF/WebP in
  // der passenden Breite, ~40 KB. Erlaubte Breiten/Qualität und TMDB als
  // Quelle stehen in vercel.json unter "images" -- beides muss passen.
  // Nur für die 4 Karussell-Bilder (Hobby-Kontingent 5.000 Umwandlungen im
  // Monat, hier ~4 Bilder x 3 Breiten x 2 Formate am Tag). Schlägt die
  // Umwandlung fehl (z. B. 402 bei erschöpftem Kontingent), lädt onerror
  // das Original von TMDB.
  const optimiert = (url, w) => `/_vercel/image?url=${encodeURIComponent(bild(url, 1280))}&w=${w}&q=70`;
  const slides = thema.slider
    .map((m, i) => {
      const meta = [jahrVon(m), genreNamen(m.genreIds).slice(0, 2).join(", "), m.fsk ? `FSK ${String(m.fsk).replace(/\D/g, "")}` : ""]
        .filter(Boolean)
        .join(" · ");
      // Erstes Bild: sofort laden und synchron dekodieren -- mit
      // decoding="async" wartete das Zeichnen im Test bis zu 2 s länger.
      const laden = i === 0 ? `fetchpriority="high" decoding="sync"` : `loading="lazy" decoding="async"`;
      return `<a class="slide" href="/${FILM_DIR}/${m.slug}" aria-label="${escapeHtml(m.title)} ansehen">
      <img src="${escapeHtml(optimiert(m.backdropUrl, 960))}" srcset="${[640, 960, 1280].map((w) => `${escapeHtml(optimiert(m.backdropUrl, w))} ${w}w`).join(", ")}" sizes="(max-width:640px) 100vw, 1400px" width="1280" height="720" ${laden} alt="" onerror="this.onerror=null;this.removeAttribute('srcset');this.src='${escapeHtml(bild(m.backdropUrl, 780))}'">
      <span class="slide-text">
        <span class="slide-titel">${escapeHtml(m.title)}</span>
        <span class="slide-meta">${escapeHtml(meta)}</span>
        <span class="slide-knopf">&#9654; Jetzt ansehen</span>
      </span>
    </a>`;
    })
    .join("\n    ");
  const punkte = thema.slider
    .map((m, i) => `<button type="button" aria-label="Film ${i + 1} von ${thema.slider.length}"${i === 0 ? ' aria-current="true"' : ""}></button>`)
    .join("");
  return `<section class="special" aria-roledescription="Karussell" aria-label="${escapeHtml(thema.titel)}">
  <div class="special-kopf">
    <div>
      <span class="special-monat">${MONATE[+thema.monat]}-Special</span>
      <h2>${escapeHtml(thema.titel)}</h2>
      ${thema.untertitel ? `<p>${escapeHtml(thema.untertitel)}</p>` : ""}
    </div>
    <a class="special-alle" href="/alle?thema=${encodeURIComponent(thema.titel)}">Alle ${thema.anzahl} Filme &rarr;</a>
  </div>
  <div class="special-buehne">
    <div class="slides" id="specialSlides">
    ${slides}
    </div>
    <button type="button" class="special-pfeil links" data-r="-1" aria-label="Vorheriger Film">&#8249;</button>
    <button type="button" class="special-pfeil rechts" data-r="1" aria-label="Nächster Film">&#8250;</button>
  </div>
  <div class="special-punkte">${punkte}</div>
</section>
<script>(function(){var s=document.getElementById("specialSlides");if(!s)return;var p=[].slice.call(document.querySelectorAll(".special-punkte button")),t;function geh(i){s.scrollTo({left:i*s.clientWidth,behavior:"smooth"})}function akt(){var i=Math.round(s.scrollLeft/s.clientWidth);p.forEach(function(b,j){b.setAttribute("aria-current",j===i?"true":"false")})}s.addEventListener("scroll",function(){clearTimeout(t);t=setTimeout(akt,80)},{passive:true});p.forEach(function(b,j){b.addEventListener("click",function(){geh(j)})});[].forEach.call(document.querySelectorAll(".special-pfeil"),function(b){b.addEventListener("click",function(){var i=Math.round(s.scrollLeft/s.clientWidth)+(+b.getAttribute("data-r"));geh((i+p.length)%p.length)})})})();</script>`;
}

// Gewichtete Note (seit 01.12.2026): TMDB-Durchschnitt, gezogen zum
// Mittelwert aller Filme, je weniger Stimmen ein Film hat -- wie bei IMDb.
// Ein Film mit einer einzigen 10 landet so nicht mehr auf Platz 1.
//   gewichtet = (v / (v + m)) * R + (m / (v + m)) * C
// v = Stimmen, R = Note, m = MINDEST_STIMMEN, C = Durchschnitt aller Filme.
// Ohne Stimmenzahl (noch nicht geholt) zählt nur der Mittelwert.
const MINDEST_STIMMEN = 50;
let NOTEN_MITTEL = 6;

function notenMittelSetzen(filme) {
  const mit = filme.filter((m) => m.voteCount > 0 && m.voteAverage);
  const summe = mit.reduce((a, m) => a + m.voteAverage * m.voteCount, 0);
  const stimmen = mit.reduce((a, m) => a + m.voteCount, 0);
  if (stimmen > 0) NOTEN_MITTEL = summe / stimmen;
}

function gewichteteNote(m) {
  const v = m.voteCount || 0;
  const r = m.voteAverage || 0;
  return (v / (v + MINDEST_STIMMEN)) * r + (MINDEST_STIMMEN / (v + MINDEST_STIMMEN)) * NOTEN_MITTEL;
}

function topKachel(m, platz) {
  return `<a class="top-kachel" href="/${FILM_DIR}/${m.slug}">
    <span class="platz" aria-hidden="true">${platz}</span>
    <img src="${escapeHtml(tmdbGroesse(m.posterUrl, 185))}" srcset="${escapeHtml(tmdbGroesse(m.posterUrl, 185))} 185w, ${escapeHtml(tmdbGroesse(m.posterUrl, 342))} 342w" sizes="(max-width:640px) 108px, 132px" width="132" height="198" loading="lazy" decoding="async" alt="Platz ${platz}: ${escapeHtml(m.title)}">
    <span class="kachel-titel">${escapeHtml(m.title)}</span>
    <span class="kachel-jahr">${jahrVon(m)} · &#9733; ${(m.voteAverage || 0).toFixed(1).replace(".", ",")}</span>
  </a>`;
}

// Startseite (Aufbau seit 01.12.2026): Text und Inhalte im Wechsel statt
// 13 gleichförmiger Posterreihen -- Monats-Special, Einleitung, Neu,
// Genres, Top 10, Jahrzehnte, Klassiker, häufige Fragen. Die Texte sind
// zugleich der Suchmaschinentext der Seite; die Fragen stehen zusätzlich
// als FAQPage-Daten (schema.org) im Kopf.
// KATEGORIESEITEN (seit 01.12.2026): /genre/western, /jahrzehnt/1980er,
// /thema/weihnachtsfilme. Bis dahin führten Genre-Links auf
// /alle?genre=..., eine Liste, die erst im Browser entsteht und unter einer
// Adresse mit Parameter steht -- Suchmaschinen werten das kaum. Diese Seiten
// sind fertiges HTML mit eigener Überschrift, kurzem Text, den 60 besten
// Filmen (gewichtete Note) und dem Link auf die vollständige Liste.
const KATEGORIE_MAX = 60;

const GENRE_SEITEN = {
  Action: ["actionfilme", "Actionfilme", "Verfolgungsjagden, Schießereien und Kampfszenen: von Martial-Arts-Klassikern über Agentenfilme bis zu modernen Actionthrillern."],
  Abenteuer: ["abenteuerfilme", "Abenteuerfilme", "Schatzsuchen, Expeditionen und Reisen in ferne Länder – Abenteuer für die ganze Familie und für Erwachsene."],
  Animation: ["animationsfilme", "Animationsfilme", "Zeichentrick, Computeranimation und Stop-Motion – vor allem Filme für Kinder und Familien."],
  Komödie: ["komoedien", "Komödien", "Von Slapstick und Klamauk über romantische Komödien bis zu schwarzem Humor."],
  Krimi: ["krimis", "Krimis", "Ermittler, Detektive und Verbrecher: klassische Whodunits, Gangsterfilme und Polizeidramen."],
  Drama: ["dramen", "Dramen", "Geschichten über Menschen in Ausnahmesituationen, Familien, Schicksale und große Gefühle."],
  Familie: ["familienfilme", "Familienfilme", "Filme, die Kinder und Erwachsene gemeinsam schauen können – Märchen, Tierfilme und Abenteuer."],
  Fantasy: ["fantasyfilme", "Fantasyfilme", "Magie, Fabelwesen und fremde Welten – von Märchenverfilmungen bis zu Sagen und Legenden."],
  Historie: ["historienfilme", "Historienfilme", "Filme über historische Ereignisse und Persönlichkeiten, vom Altertum bis ins 20. Jahrhundert."],
  Horror: ["horrorfilme", "Horrorfilme", "Geister, Monster und Psychoterror – vom klassischen Gruselfilm bis zum modernen Horror. Viele Titel sind erst ab 16 oder 18 Jahren freigegeben."],
  Musik: ["musikfilme", "Musikfilme", "Filme rund um Musik, Bands und Bühnen – Musicals, Tanzfilme und Musikerbiografien."],
  Mystery: ["mysteryfilme", "Mysteryfilme", "Rätselhafte Ereignisse, ungeklärte Fälle und übernatürliche Spannung."],
  Romantik: ["liebesfilme", "Liebesfilme", "Romanzen, Liebeskomödien und große Gefühle – vom Heimatfilm bis zur modernen Romcom."],
  "Science Fiction": ["science-fiction-filme", "Science-Fiction-Filme", "Raumschiffe, Zeitreisen, Roboter und Zukunftsvisionen – von B-Movie-Klassikern bis zu aktuellen Produktionen."],
  "TV-Film": ["tv-filme", "TV-Filme", "Spielfilme, die fürs Fernsehen produziert wurden: Krimis, Romanzen, Familien- und Weihnachtsfilme."],
  Thriller: ["thriller", "Thriller", "Spannung bis zur letzten Minute: Psychothriller, Verschwörungen, Entführungen und Katz-und-Maus-Spiele."],
  Kriegsfilm: ["kriegsfilme", "Kriegsfilme", "Filme über Kriege und ihre Folgen, vom Ersten Weltkrieg bis zu modernen Konflikten."],
  Western: ["western", "Western", "Cowboys, Revolverhelden und der Wilde Westen – amerikanische Klassiker und Italowestern."],
};

function genreSeitenLink(name) {
  const g = GENRE_SEITEN[name];
  return g ? `/genre/${g[0]}` : `/alle?genre=${encodeURIComponent(name)}`;
}

function rasterKachel(m) {
  return kachel(m).replace('class="kachel"', 'class="kachel raster-kachel"');
}

function kategorieSeite({ pfad, titel, h1, text, filme, alleLink, alleText, verwandt, brotkrumen, einleitung = null, ueber = null, verwandtTitel = "Weiter stöbern", max = KATEGORIE_MAX }) {
  const zahl = filme.length.toLocaleString("de-DE");
  const url = `${BASE_URL}${pfad}`;
  const gezeigt = [...filme].sort((a, b) => gewichteteNote(b) - gewichteteNote(a)).slice(0, max);
  const beschreibung = `${h1}: ${zahl} ganze Filme kostenlos auf Deutsch, legal auf YouTube – ohne Konto, ohne Abo. ${text}`.slice(0, 158).replace(/\s+\S*$/, "") + "…";
  const daten = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        name: h1,
        url,
        description: text,
        inLanguage: "de",
        dateModified: berlinDatum(),
        isPartOf: { "@type": "WebSite", name: "tubefilme", url: `${BASE_URL}/` },
        ...(ueber ? { about: ueber } : {}),
        mainEntity: {
          "@type": "ItemList",
          numberOfItems: filme.length,
          itemListElement: gezeigt.slice(0, 20).map((m, i) => ({ "@type": "ListItem", position: i + 1, url: `${BASE_URL}/${FILM_DIR}/${m.slug}`, name: m.title })),
        },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [{ name: "tubefilme", url: `${BASE_URL}/` }, ...brotkrumen, { name: h1, url }].map((b, i) => ({ "@type": "ListItem", position: i + 1, name: b.name, item: b.url })),
      },
    ],
  };
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(titel)} | tubefilme</title>
<meta name="description" content="${escapeHtml(beschreibung)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:title" content="${escapeHtml(titel)}">
<meta property="og:description" content="${escapeHtml(beschreibung)}">
<meta property="og:url" content="${url}">
${gezeigt[0] && gezeigt[0].posterUrl ? `<meta property="og:image" content="${escapeHtml(gezeigt[0].posterUrl)}">` : ""}
<link rel="preconnect" href="https://image.tmdb.org">
${ICON_KOPF}
<link rel="stylesheet" href="/film/style.css?v=${CSS_VERSION}">
<script type="application/ld+json">${JSON.stringify(daten).replace(/</g, "\\u003c")}</script>
</head>
<body>
${kopfbereich()}
<main class="kategorie">
  <nav class="brotkrumen" aria-label="Pfad"><a href="/">Startseite</a>${brotkrumen.map((b) => ` › <a href="${b.url.replace(BASE_URL, "")}">${escapeHtml(b.name)}</a>`).join("")} › <span>${escapeHtml(h1)}</span></nav>
  <h1>${escapeHtml(h1)}</h1>
  <p class="kategorie-text">${einleitung ?? `<strong>${zahl} ganze Filme</strong>, die auf YouTube kostenlos und auf Deutsch laufen. ${escapeHtml(text)} Hier stehen die ${Math.min(KATEGORIE_MAX, filme.length)} bestbewerteten; alle findest du in der vollständigen Liste.`}</p>
  <div class="raster">
    ${gezeigt.map(rasterKachel).join("\n    ")}
  </div>
  ${filme.length > gezeigt.length ? `<p class="kategorie-alle"><a class="knopf-gross" href="${alleLink}">${escapeHtml(alleText)} &rarr;</a></p>` : ""}
  ${verwandt.length ? `<section class="verwandt"><h2>${escapeHtml(verwandtTitel)}</h2><div class="jahrzehnte">${verwandt.map((v) => `<a href="${v.url}">${escapeHtml(v.name)}${v.zahl ? `<span>${v.zahl.toLocaleString("de-DE")}</span>` : ""}</a>`).join("")}</div></section>` : ""}
</main>
<footer>
  <span><a href="/alle">Alle kostenlosen YouTube-Filme durchsuchen</a> -- Filmdaten: TMDB -- Wiedergabe über YouTube</span>
  ${FUSS_RECHT}
</footer>
</body>
</html>`;
}

// Impressum und Datenschutz (seit 01.12.2026). Verlinkt unten rechts in
// jeder Fußzeile (FUSS_RECHT, auch fest in alle.html). Mit noindex, damit
// Name und Anschrift nicht als Suchtreffer erscheinen; nicht in der Sitemap.
// Seit 05.12.2026 steht davor ein Block mit den Übersichtsseiten (Genres,
// Themen, Personen, Quellen) -- auch fest in alle.html nachgezogen.
const FUSS_NAV = `<span class="fuss-nav"><a href="/neu">Neu</a> · <a href="/liste">Bestenlisten</a> · <a href="/genre">Genres</a> · <a href="/genre#themen">Themen</a> · <a href="/person">Schauspieler &amp; Regie</a> · <a href="/quellen">Quellen</a></span>`;
const FUSS_RECHT = `${FUSS_NAV}<span class="recht"><a href="/impressum">Impressum</a> · <a href="/datenschutz">Datenschutz</a></span>`;

const BETREIBER = {
  name: "Andreas Sobing",
  strasse: "Schliemannstr. 9",
  ort: "27749 Delmenhorst",
  mail: "admin@andreassobing.de",
};

function rechtsSeite(titel, pfad, inhalt) {
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${titel} | tubefilme</title>
<meta name="robots" content="noindex, follow">
<link rel="canonical" href="${BASE_URL}${pfad}">
${ICON_KOPF}
<link rel="stylesheet" href="/${FILM_DIR}/style.css?v=${CSS_VERSION}">
</head>
<body>
${kopfbereich()}
<main class="rechtstext">
${inhalt}
</main>
<footer>
  <span><a href="/">Startseite</a></span>
  ${FUSS_RECHT}
</footer>
</body>
</html>
`;
}

function impressumSeite() {
  const b = BETREIBER;
  return rechtsSeite(
    "Impressum",
    "/impressum",
    `<h1>Impressum</h1>
<h2>Angaben gemäß § 5 DDG</h2>
<p>${b.name}<br>${b.strasse}<br>${b.ort}<br>Deutschland</p>
<h2>Kontakt</h2>
<p>E-Mail: <a href="mailto:${b.mail}">${b.mail}</a></p>
<h2>Verantwortlich für den Inhalt nach § 18 Abs. 2 MStV</h2>
<p>${b.name}, Anschrift wie oben</p>
<h2>Hinweis zu den Filmen</h2>
<p>tubefilme.de ist ein Verzeichnis. Die Filme liegen nicht auf dieser Seite, sondern werden von den jeweiligen Kanälen auf YouTube bereitgestellt und über den YouTube-Player abgespielt. Für die Inhalte der Videos und der YouTube-Kanäle sind deren Betreiber verantwortlich. Sollte ein Video unrechtmäßig hochgeladen worden sein, entfernen wir den Eintrag nach einem Hinweis an die oben genannte E-Mail-Adresse umgehend.</p>
<h2>Filmdaten</h2>
<p>Beschreibungen, Poster, Besetzung und Bewertungen stammen von <a href="https://www.themoviedb.org" rel="noopener">The Movie Database (TMDB)</a>. Dieses Produkt nutzt die TMDB-API, ist aber weder von TMDB unterstützt noch zertifiziert.</p>
<h2>Verbraucherstreitbeilegung</h2>
<p>Wir sind nicht bereit und nicht verpflichtet, an Streitbeilegungsverfahren vor einer Verbraucherschlichtungsstelle teilzunehmen.</p>`
  );
}

function datenschutzSeite() {
  const b = BETREIBER;
  return rechtsSeite(
    "Datenschutz",
    "/datenschutz",
    `<h1>Datenschutzerklärung</h1>
<p>Kurz gesagt: tubefilme.de setzt keine Cookies, nutzt keine Besucherstatistik und kein Tracking und hat keine Anmeldung. Daten fallen nur dort an, wo es technisch nötig ist, und beim Abspielen eines Films bei YouTube.</p>

<h2>1. Verantwortlicher</h2>
<p>${b.name}, ${b.strasse}, ${b.ort}<br>E-Mail: <a href="mailto:${b.mail}">${b.mail}</a></p>

<h2>2. Hosting und Server-Protokolle</h2>
<p>Die Seite wird bei Vercel Inc., 440 N Barranca Avenue #4133, Covina, CA 91723, USA, gehostet. Beim Aufruf jeder Seite verarbeitet Vercel technisch notwendige Daten: IP-Adresse, Datum und Uhrzeit, aufgerufene Adresse, übertragene Datenmenge, Browser und Betriebssystem sowie die zuvor besuchte Seite. Das ist nötig, um die Seite auszuliefern und vor Missbrauch zu schützen (Art. 6 Abs. 1 lit. f DSGVO; berechtigtes Interesse an einem sicheren und stabilen Betrieb). Vercel ist nach dem EU-US Data Privacy Framework zertifiziert; die Übermittlung in die USA stützt sich auf den Angemessenheitsbeschluss der EU-Kommission (Art. 45 DSGVO). Wir werten diese Protokolle nicht aus. Mehr dazu: <a href="https://vercel.com/legal/privacy-notice" rel="noopener">Datenschutzhinweise von Vercel</a>.</p>

<h2>3. Filmposter von TMDB</h2>
<p>Poster und Bilder werden direkt von den Servern von The Movie Database (image.tmdb.org) geladen. Dabei erhält TMDB technisch bedingt deine IP-Adresse und die Information, welches Bild abgerufen wurde. Rechtsgrundlage ist Art. 6 Abs. 1 lit. f DSGVO (berechtigtes Interesse an einer bebilderten Übersicht ohne eigene Bilddatenbank). Mehr dazu: <a href="https://www.themoviedb.org/privacy-policy" rel="noopener">Datenschutzerklärung von TMDB</a>.</p>

<h2>4. YouTube</h2>
<p>Die Filme werden über YouTube abgespielt. Anbieter ist die Google Ireland Limited, Gordon House, Barrow Street, Dublin 4, Irland.</p>
<p><strong>Vorschaubilder:</strong> Für Filme ohne TMDB-Poster wird das Vorschaubild des Videos von YouTube-Servern (i.ytimg.com) geladen. Dabei erhält Google deine IP-Adresse; Cookies werden dabei nicht gesetzt.</p>
<p><strong>Player:</strong> Der YouTube-Player wird erst geladen, wenn du auf „Abspielen“ klickst. Vorher wird keine Verbindung zum Player aufgebaut. Wir nutzen den erweiterten Datenschutzmodus (youtube-nocookie.com). Ab dem Klick verarbeitet Google Daten wie IP-Adresse, Geräteinformationen und Wiedergabedaten und kann Cookies oder ähnliche Speicher nutzen; bist du bei Google angemeldet, kann der Abruf deinem Konto zugeordnet werden. Google kann Daten in die USA übermitteln; Google ist nach dem EU-US Data Privacy Framework zertifiziert. Rechtsgrundlage ist deine Einwilligung durch den Klick (Art. 6 Abs. 1 lit. a DSGVO, § 25 Abs. 1 TDDDG); sie gilt nur für das jeweilige Video. Mehr dazu: <a href="https://policies.google.com/privacy" rel="noopener">Datenschutzerklärung von Google</a>.</p>

<h2>5. Merkliste</h2>
<p>Die Merkliste wird nur in deinem Browser gespeichert (localStorage), nicht auf unserem Server. Gespeichert werden die Kennungen der gemerkten Filme. Das ist für die von dir gewünschte Funktion unbedingt erforderlich (§ 25 Abs. 2 Nr. 2 TDDDG). Du kannst die Merkliste jederzeit löschen, indem du die Herzen wieder abwählst oder die Websitedaten in deinem Browser löschst.</p>

<h2>6. Keine Cookies, keine Analyse</h2>
<p>tubefilme.de setzt selbst keine Cookies und nutzt keine Analyse- oder Tracking-Dienste. Schriftarten, Programmbibliotheken und Werbebanner werden von unserem eigenen Server geladen.</p>
${WERBUNG ? `<p><strong>Werbung (Partnerlinks):</strong> Auf vielen Seiten steht ein als „Anzeige“ gekennzeichnetes Banner von ${escapeHtml(WERBUNG.cfg.partner)}. Das Bild liegt auf unserem Server; beim Aufruf der Seite werden keine Daten an ${escapeHtml(WERBUNG.cfg.partner)} übertragen. Erst wenn du auf das Banner klickst, wirst du über einen Partnerlink zu ${escapeHtml(WERBUNG.cfg.partner)} weitergeleitet. Dabei erfährt der Anbieter, dass du von tubefilme.de kommst, und kann auf seiner Seite Cookies setzen, um einen späteren Kauf uns zuzuordnen; wir erhalten dann eine Provision, aber keine Daten über dich. Für die Verarbeitung auf den Seiten des Anbieters gilt dessen Datenschutzerklärung.</p>` : ""}

<h2>7. Kontakt per E-Mail</h2>
<p>Schreibst du uns eine E-Mail, verarbeiten wir deine Angaben, um die Anfrage zu beantworten (Art. 6 Abs. 1 lit. f DSGVO), und löschen sie, wenn sie nicht mehr gebraucht werden.</p>

<h2>8. Deine Rechte</h2>
<p>Du hast das Recht auf Auskunft (Art. 15 DSGVO), Berichtigung (Art. 16), Löschung (Art. 17), Einschränkung der Verarbeitung (Art. 18), Datenübertragbarkeit (Art. 20) und Widerspruch gegen Verarbeitungen auf Grundlage berechtigter Interessen (Art. 21). Eine Einwilligung kannst du jederzeit mit Wirkung für die Zukunft widerrufen. Wende dich dazu an die oben genannte E-Mail-Adresse.</p>
<p>Außerdem kannst du dich bei einer Datenschutz-Aufsichtsbehörde beschweren, zum Beispiel bei der für uns zuständigen: Der Landesbeauftragte für den Datenschutz Niedersachsen, Prinzenstraße 5, 30159 Hannover.</p>

<h2>9. Verschlüsselung</h2>
<p>Die Seite wird ausschließlich verschlüsselt über HTTPS ausgeliefert.</p>

<p class="stand">Stand: Dezember 2026</p>`
  );
}

// Übersicht /genre (seit 01.12.2026): Ziel des Menüpunkts "Genres", der
// "Alle Filme" ersetzt hat -- durch rund 7.000 Filme scrollt niemand. Zeigt
// alle Genre-Seiten mit Filmzahl und drei Beispielpostern, darunter
// Jahrzehnte und Themen (Sprungmarken #jahrzehnte und #themen für die
// Brotkrumen der Kategorieseiten).
function genreUebersicht(filme, kategorien) {
  const verfuegbar = filme.filter((m) => m.verfuegbar !== false && !m.titelUnsicher && m.slug);
  const zahl = (n) => n.toLocaleString("de-DE");
  const nachPfad = new Map(kategorien.map(([p, , n]) => [p, n]));
  const genreKarten = Object.entries(GENRE_SEITEN)
    .map(([name, [slug, plural]]) => {
      const n = nachPfad.get(`/genre/${slug}`);
      if (!n) return null;
      const id = Number(Object.keys(GENRES).find((k) => GENRES[k] === name));
      const beispiele = verfuegbar
        .filter((m) => m.posterUrl && (m.genreIds || []).includes(id))
        .sort((a, b) => gewichteteNote(b) - gewichteteNote(a))
        .slice(0, 3);
      return { slug, plural, n, beispiele };
    })
    .filter(Boolean)
    .sort((a, b) => b.n - a.n);
  const liste = (prefix) => kategorien.filter(([p]) => p.startsWith(prefix));
  const h1Text = (html) => ((html.match(/<h1>([^<]*)<\/h1>/) || [])[1] || "").replace(/ kostenlos auf YouTube$/, "");
  const url = `${BASE_URL}/genre`;
  const daten = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: "Filme nach Genre",
    url,
    inLanguage: "de",
    hasPart: genreKarten.map((g) => ({ "@type": "CollectionPage", name: `${g.plural} kostenlos auf YouTube`, url: `${BASE_URL}/genre/${g.slug}` })),
  };
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Filme nach Genre, Thema und Schauspieler: kostenlose YouTube-Filme auf Deutsch | tubefilme</title>
<meta name="description" content="Kostenlose YouTube-Filme auf Deutsch nach Genre: ${escapeHtml(genreKarten.slice(0, 6).map((g) => g.plural).join(", "))} und mehr, dazu Filme nach Jahrzehnt und Thema.">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:title" content="Filme nach Genre, Thema und Schauspieler: kostenlose YouTube-Filme auf Deutsch">
<meta property="og:url" content="${url}">
<link rel="preconnect" href="https://image.tmdb.org">
${ICON_KOPF}
<link rel="stylesheet" href="/${FILM_DIR}/style.css?v=${CSS_VERSION}">
<script type="application/ld+json">${JSON.stringify(daten).replace(/</g, "\\u003c")}</script>
</head>
<body>
${kopfbereich()}
<main class="kategorie">
  <nav class="brotkrumen" aria-label="Pfad"><a href="/">Startseite</a> › <span>Entdecken</span></nav>
  <h1>Filme entdecken</h1>
  <p class="kategorie-text">Alle kostenlosen YouTube-Filme auf Deutsch, nach Genre, Thema, Person und Jahrzehnt geordnet. Jede Seite zeigt die bestbewerteten Filme zuerst. Einen bestimmten Film findest du über das Suchfeld oben.</p>
  <nav class="sprung" aria-label="Auf dieser Seite"><a href="#genres">Genres</a><a href="#themen">Themen</a><a href="#personen">Schauspieler &amp; Regie</a><a href="#jahrzehnte">Jahrzehnte</a><a href="#kanaele">Kanäle</a></nav>
  <h2 id="genres" class="abschnitt">Genres</h2>
  <div class="genre-karten">
    ${genreKarten
      .map(
        (g, i) => `<a class="genre-karte" href="/genre/${g.slug}"><span class="genre-karte-bilder">${g.beispiele
          .map((m) => `<img src="${escapeHtml(tmdbGroesse(m.posterUrl, 185))}" width="62" height="93" ${i < 4 ? "" : 'loading="lazy" '}decoding="async" alt="">`)
          .join("")}</span><b>${escapeHtml(g.plural)}</b><span>${zahl(g.n)} Filme</span></a>`
      )
      .join("\n    ")}
  </div>
  ${werbeBlock("genre-mitte")}
  ${
    liste("/thema/").length
      ? `<section class="verwandt" id="themen"><h2>Themen</h2><div class="jahrzehnte">${liste("/thema/")
          .map(([p, html, n]) => `<a href="${p}">${escapeHtml(h1Text(html))}<span>${zahl(n)}</span></a>`)
          .join("")}</div></section>`
      : ""
  }
  ${
    PERSONEN.size
      ? `<section class="verwandt" id="personen"><h2>Schauspieler und Regie</h2><div class="jahrzehnte">${[...PERSONEN.values()]
          .sort((a, b) => b.filme.length - a.filme.length)
          .slice(0, 24)
          .map((p) => `<a href="/${PERSON_DIR}/${p.slug}">${escapeHtml(p.name)}<span>${zahl(p.filme.length)}</span></a>`)
          .join("")}<a href="/${PERSON_DIR}">Alle ${zahl(PERSONEN.size)} Personen &rarr;</a></div></section>`
      : ""
  }
  <section class="verwandt" id="jahrzehnte"><h2>Filme nach Jahrzehnt</h2><div class="jahrzehnte">${liste("/jahrzehnt/")
    .map(([p, , n]) => `<a href="${p}">${p.split("/").pop()}<span>${zahl(n)}</span></a>`)
    .join("")}</div></section>
  <section class="verwandt" id="kanaele"><h2>Kanäle</h2><div class="jahrzehnte">${[...KANAELE.values()]
    .filter((k) => k.seite)
    .slice(0, 20)
    .map((k) => `<a href="/${KANAL_DIR}/${k.slug}">${escapeHtml(k.name)}<span>${zahl(k.filme.length)}</span></a>`)
    .join("")}<a href="/quellen">Alle ${zahl(KANAELE.size)} Quellen &rarr;</a></div></section>
</main>
<footer>
  <span><a href="/alle">Alle Filme durchsuchen</a> -- Filmdaten: TMDB -- Wiedergabe über YouTube</span>
  ${FUSS_RECHT}
</footer>
</body>
</html>
`;
}

// Vorab gezeichnete Karten für /alle (seit 01.12.2026): Vorher war das
// Raster leer, bis die Filmliste geladen war (am Handy rund 4,5 s). Jetzt
// stehen die ersten 24 Karten der Standardansicht fertig in alle.html,
// zwischen <!--vorab--> und <!--/vorab-->, dazu die Filmzahl zwischen
// <!--anzahl--> und <!--/anzahl-->. Reihenfolge und Markup bilden das
// Skript in alle.html genau nach (sortiereIntern "bewertung" über den Index:
// Mittelwert C über alle Indexfilme, Filme ohne Note mit -1 ans Ende,
// Werbetitel ganz hinten; movieCardHtml/posterHtml) -- so springt beim
// Ersetzen nichts.
function vorabKarten(filme) {
  const imIndex = filme.filter((m) => m.verfuegbar !== false);
  const M = 50;
  let summe = 0;
  let stimmen = 0;
  for (const m of imIndex) if (m.voteCount && m.voteAverage) { summe += m.voteAverage * m.voteCount; stimmen += m.voteCount; }
  const C = stimmen ? summe / stimmen : 6;
  const w = (m) => (m.voteAverage ? ((m.voteCount || 0) / ((m.voteCount || 0) + M)) * m.voteAverage + (M / ((m.voteCount || 0) + M)) * C : -1);
  const sortiert = [...imIndex].sort((a, b) => w(b) - w(a));
  const reihe = sortiert.filter((m) => !m.titelUnsicher).concat(sortiert.filter((m) => m.titelUnsicher)).slice(0, 24);
  const html = reihe
    .map((m, i) => {
      const laden = i < 6 ? 'fetchpriority="high"' : 'loading="lazy"';
      let bild;
      if (m.posterUrl) {
        const klein = tmdbGroesse(m.posterUrl, 185);
        const mittel = tmdbGroesse(m.posterUrl, 342);
        bild = `<img class="" src="${mittel}" srcset="${klein} 185w, ${mittel} 342w" sizes="(max-width:640px) 33vw, 200px" ${laden} decoding="async" alt="${escapeHtml(m.title)}">`;
      } else {
        const gespeichert = `https://i.ytimg.com/vi/${m.videoId}/hqdefault.jpg`;
        const hoch = `https://i.ytimg.com/vi/${m.videoId}/maxresdefault.jpg`;
        const wechsel = `if(!this.dataset.r){this.dataset.r=1;this.src='${gespeichert}'}`;
        const fallback = `onload="if(this.naturalWidth<=120){${wechsel}}" onerror="${wechsel}"`;
        bild = `<div class="poster-yt "><img class="poster-yt-bg" src="${hoch}" ${fallback} alt="" aria-hidden="true"><img class="poster-yt-img" src="${hoch}" ${fallback} ${laden} alt="${escapeHtml(m.title)}"></div>`;
      }
      return `<a class="card" href="/${FILM_DIR}/${m.slug}"><div class="poster-frame">${m.matchConfidence === "niedrig" ? '<div class="low-confidence" title="Zuordnung unsicher">?</div>' : ""}${m.fsk ? `<div class="fsk-badge">FSK ${escapeHtml(String(m.fsk))}</div>` : ""}<button class="fav " data-fav="${m.videoId}" aria-label="Merken" aria-pressed="false">♥</button>${bild}</div><div class="meta"><div>${escapeHtml(m.title)}</div><div class="year">${jahrVon(m)} · ${escapeHtml(genreNamen(m.genreIds).slice(0, 2).join(", "))}</div></div></a>`;
    })
    .join("");
  return { html, anzahl: imIndex.length, ids: reihe.map((m) => m.videoId) };
}

// llms.txt (seit 01.12.2026): Kurzbeschreibung der Seite für KI-Systeme im
// vorgeschlagenen Format (https://llmstxt.org): Was ist tubefilme, welche
// Seiten gibt es, Fakten zur Herkunft der Filme. Kostet nichts; ob große
// KI-Suchen die Datei lesen, ist nicht belegt (Stand 2026).
function baueLlmsTxt(filme, kategorien) {
  const verfuegbar = filme.filter((m) => m.verfuegbar !== false && !m.titelUnsicher);
  const zahl = verfuegbar.length.toLocaleString("de-DE");
  let quellen = 0;
  try {
    quellen = JSON.parse(fsSync.readFileSync("config/channels.json", "utf-8")).channels.length;
  } catch {
    quellen = 0;
  }
  const abschnitt = (prefix) =>
    kategorien
      .filter(([p]) => p.startsWith(prefix))
      .map(([p, html, n]) => {
        const titel = (html.match(/<h1>([^<]*)<\/h1>/) || [])[1] || p;
        return `- [${titel.replace(/&amp;/g, "&")}](${BASE_URL}${p}): ${n.toLocaleString("de-DE")} Filme`;
      })
      .join("\n");
  const datum = berlinDatum().split("-").reverse().join(".");
  return `# tubefilme

> tubefilme.de ist ein Verzeichnis kostenloser YouTube-Filme auf Deutsch: ${zahl} ganze Spielfilme, die auf YouTube frei und mit deutschem Ton zu sehen sind. Jede Filmseite bettet das YouTube-Video ein und nennt Inhaltsangabe, Besetzung, Regie, Laufzeit, Genre, FSK-Freigabe und Bewertung. Kein Konto, kein Abo. Stand: ${datum}, täglich aktualisiert.

Wichtige Fakten:

- tubefilme stellt selbst keine Filmdateien bereit; die Filme laufen über den eingebetteten YouTube-Player und werden von den jeweiligen YouTube-Kanälen kostenlos angeboten, häufig von Filmverleihern und Rechteinhabern.
- Quellen: ${quellen ? `${quellen} ` : ""}YouTube-Kanäle und Playlists mit ganzen Spielfilmen auf Deutsch. Filme ohne deutsche Synchronfassung (Originalton mit Untertiteln) werden nicht aufgenommen.
- Täglich prüft ein automatischer Lauf neue Uploads und ob alle Filme noch abspielbar sind; verschwundene Filme werden nach Möglichkeit durch einen anderen Upload desselben Films ersetzt.
- Filmdaten (Poster, Inhaltsangabe, Besetzung, Bewertung) stammen aus TMDB, Altersfreigaben von der FSK.

## Hauptseiten

- [Startseite](${BASE_URL}/): Monats-Special, neue Filme, Top 10, Genres, Jahrzehnte, häufige Fragen
- [Alle Filme](${BASE_URL}/alle): durchsuchbar nach Titel, Schauspieler und Regie; filterbar nach Genre, FSK und Jahrzehnt
- [Schauspieler und Regie](${BASE_URL}/${PERSON_DIR}): eine Seite je Person mit mindestens ${PERSON_MIN} Filmen
- Filmseiten: ${BASE_URL}/film/<titel>, z. B. ${BASE_URL}/film/die-zwoelf-geschworenen

## Genres

${abschnitt("/genre/")}

## Jahrzehnte

${abschnitt("/jahrzehnt/")}

## Themen

${abschnitt("/thema/")}

## Neu und Bestenlisten

- [Neu auf YouTube: Filme der letzten ${NEU_TAGE} Tage](${BASE_URL}/neu) (täglich aktualisiert, RSS: ${BASE_URL}/feed.xml)
${LISTEN.map((l) => `- [${l.titel}](${BASE_URL}/liste/${l.slug})`).join("\n")}

## Kanäle und Quellen

- [Welche YouTube-Kanäle sind legal? Alle Quellen mit Rechteinhaber](${BASE_URL}/quellen)
${abschnitt(`/${KANAL_DIR}/`).replace(/: alle Filme kostenlos auf YouTube\]/g, "]")}

## Schauspieler und Regie

- [Übersicht aller Personen](${BASE_URL}/${PERSON_DIR})
${abschnitt(`/${PERSON_DIR}/`).replace(/: Filme kostenlos auf YouTube\]/g, "]")}
`;
}

// Baut alle Kategorieseiten und gibt [pfad, html, anzahl] zurück.
function baueKategorieseiten(filme) {
  const verfuegbar = filme.filter((m) => m.verfuegbar !== false && !m.titelUnsicher && m.slug);
  const seiten = [];

  // Genres
  const nachGenre = new Map();
  for (const m of verfuegbar) for (const id of m.genreIds || []) if (GENRES[id]) (nachGenre.get(GENRES[id]) || nachGenre.set(GENRES[id], []).get(GENRES[id])).push(m);
  const genreListe = [...nachGenre].filter(([name, l]) => GENRE_SEITEN[name] && l.length >= 15).sort((a, b) => b[1].length - a[1].length);
  const genreVerweise = genreListe.map(([name, l]) => ({ name: GENRE_SEITEN[name][1], url: genreSeitenLink(name), zahl: l.length }));
  for (const [name, liste] of genreListe) {
    const [slug, plural, text] = GENRE_SEITEN[name];
    seiten.push({
      pfad: `/genre/${slug}`,
      titel: `${plural} kostenlos auf YouTube: ${liste.length.toLocaleString("de-DE")} ganze Filme auf Deutsch`,
      h1: `${plural} kostenlos auf YouTube`,
      text,
      filme: liste,
      alleLink: `/alle?genre=${encodeURIComponent(name)}`,
      alleText: `Alle ${liste.length.toLocaleString("de-DE")} ${plural} durchsuchen und filtern`,
      verwandt: genreVerweise.filter((v) => v.url !== `/genre/${slug}`),
      brotkrumen: [{ name: "Genres", url: `${BASE_URL}/genre` }],
    });
  }

  // Jahrzehnte
  const nachDek = new Map();
  for (const m of verfuegbar) {
    const j = parseInt(jahrVon(m), 10);
    if (j > 1880 && j < 2100) {
      const d = Math.floor(j / 10) * 10;
      (nachDek.get(d) || nachDek.set(d, []).get(d)).push(m);
    }
  }
  const dekListe = [...nachDek].filter(([, l]) => l.length >= 10).sort((a, b) => a[0] - b[0]);
  const dekVerweise = dekListe.map(([d, l]) => ({ name: `${d}er`, url: `/jahrzehnt/${d}er`, zahl: l.length }));
  for (const [d, liste] of dekListe) {
    const kurz = d >= 1950 && d < 2000 ? `${String(d).slice(2)}er` : `${d}er`;
    const beste = [...liste].sort((a, b) => gewichteteNote(b) - gewichteteNote(a)).slice(0, 3).map((m) => m.title);
    seiten.push({
      pfad: `/jahrzehnt/${d}er`,
      titel: `Filme der ${kurz} kostenlos auf YouTube: ${liste.length.toLocaleString("de-DE")} ganze Filme auf Deutsch`,
      h1: `Filme der ${d}er-Jahre kostenlos auf YouTube`,
      text: `Spielfilme aus den Jahren ${d} bis ${d + 9}${beste.length ? `, darunter ${beste.join(", ")}` : ""}.`,
      filme: liste,
      alleLink: `/alle?jahrzehnt=${d}`,
      alleText: `Alle ${liste.length.toLocaleString("de-DE")} Filme der ${d}er durchsuchen und filtern`,
      verwandt: dekVerweise.filter((v) => v.url !== `/jahrzehnt/${d}er`),
      brotkrumen: [{ name: "Jahrzehnte", url: `${BASE_URL}/genre#jahrzehnte` }],
    });
  }

  // Themen aus config/specials.json, die eine eigene Seite haben ("seite")
  for (const [monat, def] of Object.entries(SPECIALS)) {
    if (!def || !def.seite || def.aus) continue;
    const t = themaDesMonats(filme, `2026-${String(monat).padStart(2, "0")}-15`);
    if (!t) continue;
    // Wie im Slider: ohne die ausgeschlossenen Genres (Standard Horror) --
    // "Jessy - Die Treppe in den Tod" (Black Christmas) ist ein Weihnachts-
    // film, gehört aber nicht auf Platz 2 der Weihnachtsseite.
    const ohne = new Set(def.ohneGenresImSlider ?? [27]);
    const liste = verfuegbar.filter((m) => t.stichwortIds.has(m.videoId) && !(m.genreIds || []).some((g) => ohne.has(g)));
    if (liste.length < 10) continue;
    seiten.push({
      pfad: `/thema/${def.seite.slug}`,
      titel: `${def.seite.name} kostenlos auf YouTube: ${liste.length.toLocaleString("de-DE")} ganze Filme auf Deutsch`,
      h1: `${def.seite.name} kostenlos auf YouTube`,
      text: def.seite.text,
      filme: liste,
      alleLink: `/alle?thema=${encodeURIComponent(def.titel)}`,
      alleText: `Alle ${def.seite.name} durchsuchen`,
      verwandt: genreVerweise.slice(0, 8),
      brotkrumen: [{ name: "Themen", url: `${BASE_URL}/genre#themen` }],
    });
  }

  // Ganzjährige Themen aus config/themen.json (siehe themenErmitteln)
  const themenVerweise = THEMEN.map((t) => ({ name: t.name, url: `/thema/${t.slug}`, zahl: t.filme.length }));
  for (const t of THEMEN) {
    const zahl = t.filme.length.toLocaleString("de-DE");
    const beste = [...t.filme].sort((a, b) => gewichteteNote(b) - gewichteteNote(a)).slice(0, 3).map((m) => `„${m.title}“`);
    seiten.push({
      pfad: `/thema/${t.slug}`,
      titel: `${t.name} kostenlos auf YouTube: ${zahl} ganze Filme auf Deutsch`,
      h1: `${t.name} kostenlos auf YouTube`,
      text: t.text,
      einleitung: `<strong>${zahl} ${escapeHtml(t.name)}</strong>, die auf YouTube kostenlos und auf Deutsch laufen. ${escapeHtml(t.text)}${beste.length >= 2 ? ` Am besten bewertet: ${escapeHtml(beste.join(", "))}.` : ""} Die bestbewerteten stehen zuerst.`,
      filme: t.filme,
      max: THEMA_MAX,
      alleLink: "/alle",
      alleText: "Alle Filme durchsuchen",
      verwandt: themenVerweise.filter((v) => v.url !== `/thema/${t.slug}`),
      verwandtTitel: "Weitere Themen",
      brotkrumen: [{ name: "Themen", url: `${BASE_URL}/genre#themen` }],
    });
  }

  // Kanäle (siehe kanaeleErmitteln)
  const kanalVerweise = [...KANAELE.values()].filter((k) => k.seite).map((k) => ({ name: k.name, url: `/${KANAL_DIR}/${k.slug}`, zahl: k.filme.length }));
  for (const k of KANAELE.values()) {
    if (!k.seite) continue;
    const zahl = k.filme.length.toLocaleString("de-DE");
    const text = kanalText(k);
    const zeigt = Math.min(KANAL_MAX, k.filme.length);
    const yt = k.channelId ? ` <a href="https://www.youtube.com/channel/${escapeHtml(k.channelId)}" rel="noopener">Zum YouTube-Kanal</a>.` : "";
    seiten.push({
      pfad: `/${KANAL_DIR}/${k.slug}`,
      titel: `${k.name} Filme: Liste aller ${zahl} kostenlosen Filme auf YouTube`,
      h1: `${k.name}: alle Filme kostenlos auf YouTube`,
      text,
      einleitung: `${escapeHtml(text)} ${zeigt < k.filme.length ? `Hier stehen die ${zeigt} bestbewerteten; alle findest du in der vollständigen Liste.` : "Die bestbewerteten stehen zuerst."}${yt} <a href="/quellen">Wie wir Kanäle auswählen</a>.`,
      ueber: { "@type": "Organization", name: k.name, ...(k.channelId ? { url: `https://www.youtube.com/channel/${k.channelId}` } : {}) },
      filme: k.filme,
      max: KANAL_MAX,
      alleLink: `/alle?kanal=${k.slug}`,
      alleText: `Alle ${zahl} Filme von ${k.name} durchsuchen`,
      verwandt: [...kanalVerweise.filter((v) => v.url !== `/${KANAL_DIR}/${k.slug}`).slice(0, 15), { name: "Alle Quellen", url: "/quellen" }],
      verwandtTitel: "Weitere Kanäle",
      brotkrumen: [{ name: "Quellen", url: `${BASE_URL}/quellen` }],
    });
  }

  // Personen (siehe personenErmitteln). "Oft gemeinsam mit": andere
  // Personen mit eigener Seite, die in mindestens 2 derselben Filme stehen.
  for (const p of PERSONEN.values()) {
    const partner = new Map();
    for (const m of p.filme) for (const n of new Set([...(m.cast || []), ...(m.director || [])])) if (n !== p.name && PERSONEN.has(n)) partner.set(n, (partner.get(n) || 0) + 1);
    const verwandt = [...partner]
      .filter(([, n]) => n >= 2)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 12)
      .map(([n, z]) => ({ name: n, url: `/${PERSON_DIR}/${PERSONEN.get(n).slug}`, zahl: z }));
    const zahl = p.filme.length.toLocaleString("de-DE");
    const text = personText(p);
    const zeigt = Math.min(KATEGORIE_MAX, p.filme.length);
    seiten.push({
      pfad: `/${PERSON_DIR}/${p.slug}`,
      titel: `${p.name} Filme kostenlos auf YouTube: ${zahl} ganze Filme auf Deutsch`,
      h1: `${p.name}: Filme kostenlos auf YouTube`,
      text,
      einleitung: `${escapeHtml(text)} ${zeigt < p.filme.length ? `Hier stehen die ${zeigt} bestbewerteten; alle findest du in der vollständigen Liste.` : "Die bestbewerteten stehen zuerst."}`,
      ueber: { "@type": "Person", name: p.name },
      filme: p.filme,
      alleLink: `/alle?q=${encodeURIComponent(p.name.toLowerCase()).replace(/%20/g, "+")}`,
      alleText: `Alle ${zahl} Filme ${p.spielt ? "mit" : "von"} ${p.name} durchsuchen`,
      verwandt: [...verwandt, { name: "Alle Schauspieler und Regie", url: `/${PERSON_DIR}` }],
      verwandtTitel: verwandt.length ? "Oft gemeinsam mit" : "Weiter stöbern",
      brotkrumen: [{ name: "Schauspieler und Regie", url: `${BASE_URL}/${PERSON_DIR}` }],
    });
  }

  return seiten.map((s) => [s.pfad, kategorieSeite(s), s.filme.length]);
}

// Quellenseite /quellen (quellen.html, seit 05.12.2026): unsere
// Aufnahmeregeln und Zahlen. Die Tabelle aller Kanäle mit Rechteinhaber und
// YouTube-Link wurde am 05.12.2026 auf Wunsch wieder entfernt -- die
// vollständige Quellenliste soll nicht frei einsehbar sein. Die Regeln geben
// wieder, wie im README unter "Bewusst nicht aufgenommen" geprüft wurde --
// ändert sich das Vorgehen, hier mitändern. Keine abgelehnten Kanäle nennen.
function quellenSeite() {
  const url = `${BASE_URL}/quellen`;
  const alle = [...KANAELE.values()].sort((a, b) => b.filme.length - a.filme.length || a.name.localeCompare(b.name, "de"));
  const gesamt = alle.reduce((n, k) => n + k.filme.length, 0);
  const mitRechten = alle.filter((k) => k.rechte).length;
  let abgelehnt = 0;
  try {
    abgelehnt = JSON.parse(fsSync.readFileSync("config/abgelehnte-kanaele.json", "utf-8")).kanaele.length;
  } catch {}
  const z = (n) => n.toLocaleString("de-DE");

  const fragen = [
    [
      "Ist das Anschauen legal?",
      `tubefilme stellt keine Filmdateien bereit. Jeder Film läuft im eingebetteten YouTube-Player und wird dort vom jeweiligen Kanal selbst angeboten. Bei ${mitRechten} der ${alle.length} Kanäle nennt der Kanal selbst einen Rechteinhaber oder Lizenzgeber, meist einen Filmverleih. Die übrigen nennen keinen; sie haben wir nach den Regeln unten geprüft. Eine rechtliche Garantie können wir nicht geben – wir sind keine Anwälte.`,
    ],
    [
      "Warum verschwinden manchmal Filme?",
      "Lizenzen laufen aus, Kanäle löschen Videos oder YouTube sperrt sie auf Wunsch eines Rechteinhabers. Wir prüfen täglich alle Filme und ersetzen einen verschwundenen nach Möglichkeit durch einen anderen Upload desselben Films.",
    ],
    [
      "Ich habe einen Kanal oder Film, der hier nicht hingehört.",
      `Schreib uns an ${BETREIBER.mail} – mit Link zum Film oder Kanal. Wir prüfen jeden Hinweis und nehmen Filme mit zweifelhaften Rechten heraus.`,
    ],
  ];
  const daten = [
    {
      "@context": "https://schema.org",
      "@type": "WebPage",
      name: "Welche YouTube-Kanäle sind legal? Unsere Quellen",
      url,
      inLanguage: "de",
      dateModified: berlinDatum(),
      isPartOf: { "@type": "WebSite", name: "tubefilme", url: `${BASE_URL}/` },
    },
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: fragen.map(([f, a]) => ({ "@type": "Question", name: f, acceptedAnswer: { "@type": "Answer", text: a } })),
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Startseite", item: `${BASE_URL}/` },
        { "@type": "ListItem", position: 2, name: "Quellen", item: url },
      ],
    },
  ];
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Welche YouTube-Kanäle sind legal? Unsere ${alle.length} Quellen für kostenlose Filme | tubefilme</title>
<meta name="description" content="Aus welchen YouTube-Kanälen tubefilme ${z(gesamt)} kostenlose Filme auf Deutsch verzeichnet, wer die Rechte hält und nach welchen Regeln wir Kanäle aufnehmen.">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:title" content="Welche YouTube-Kanäle sind legal? Unsere Quellen">
<meta property="og:url" content="${url}">
${ICON_KOPF}
<link rel="stylesheet" href="/${FILM_DIR}/style.css?v=${CSS_VERSION}">
<script type="application/ld+json">${JSON.stringify(daten).replace(/</g, "\\u003c")}</script>
</head>
<body>
${kopfbereich()}
<main class="kategorie quellen">
  <nav class="brotkrumen" aria-label="Pfad"><a href="/">Startseite</a> › <span>Quellen</span></nav>
  <h1>Welche YouTube-Kanäle sind legal? Unsere Quellen</h1>
  <p class="kategorie-text">Alle <strong>${z(gesamt)} Filme</strong> bei tubefilme stammen aus <strong>${alle.length} YouTube-Kanälen</strong>, die wir einzeln geprüft haben – die meisten gehören Filmverleihern und Rechteinhabern wie PLAION PICTURES, LEONINE, STUDIOCANAL oder der DEFA-Stiftung. Wir verzeichnen nur Filme auf Deutsch und betten sie über YouTube ein; selbst stellen wir keine Dateien bereit.</p>

  <section class="verwandt"><h2>So wählen wir Kanäle aus</h2>
  <ul class="regeln">
    <li><b>Rechteinhaber erkennbar:</b> Am liebsten Kanäle von Verleihern und Rechteinhabern selbst oder mit Lizenzhinweis in Kanal- oder Videobeschreibung.</li>
    <li><b>Keine Kinohits großer Studios ohne Lizenz:</b> Lädt ein Kanal ohne Rechtehinweis aktuelle Studiofilme hoch, nehmen wir ihn nicht auf.</li>
    <li><b>Keine Mitschnitte:</b> Keine Fernseh- oder VHS-Aufnahmen von Sammlern.</li>
    <li><b>Filmname muss erkennbar sein:</b> Kanäle, die den Filmtitel systematisch hinter Werbesätzen verstecken, fallen raus – das ist oft ein Zeichen für fehlende Rechte. Drei solcher Kanäle haben wir wieder entfernt, nachdem YouTube dort auffällig viele Videos gesperrt hatte.</li>
    <li><b>Ganze Spielfilme auf Deutsch:</b> Keine Serienfolgen, Ausschnitte oder Dokumentationen, keine Fassungen nur mit Untertiteln.</li>
  </ul>
  <p class="kategorie-text">${abgelehnt ? `Bisher haben wir ${abgelehnt} Kanäle geprüft und bewusst nicht aufgenommen. ` : ""}Jeden Tag prüfen wir automatisch, ob alle Filme noch abspielbar sind.</p>
  </section>

  <section class="verwandt faq"><h2>Häufige Fragen</h2>
  ${fragen.map(([f, a]) => `<details><summary>${escapeHtml(f)}</summary><p>${escapeHtml(a)}</p></details>`).join("\n  ")}
  </section>
</main>
<footer>
  <span><a href="/alle">Alle Filme durchsuchen</a> -- Filmdaten: TMDB -- Wiedergabe über YouTube</span>
  ${FUSS_RECHT}
</footer>
</body>
</html>
`;
}

// Fehlerseite 404.html (seit 06.12.2026): Vercel liefert sie für jede
// unbekannte Adresse aus -- vor allem für Filmseiten, deren Film gelöscht
// wurde. Vorher kam die nackte Vercel-Fehlerseite ohne Weg zurück.
function fehlerSeite(filme) {
  const beste = filme
    .filter((m) => m.verfuegbar !== false && !m.titelUnsicher && m.slug && m.posterUrl)
    .sort((a, b) => gewichteteNote(b) - gewichteteNote(a))
    .slice(0, 12);
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Seite nicht gefunden | tubefilme</title>
<meta name="robots" content="noindex">
${ICON_KOPF}
<link rel="stylesheet" href="/${FILM_DIR}/style.css?v=${CSS_VERSION}">
</head>
<body>
${kopfbereich()}
<main class="kategorie">
  <h1>Diese Seite gibt es nicht (mehr)</h1>
  <p class="kategorie-text">Vielleicht war hier ein Film, der von YouTube verschwunden ist – das passiert, wenn eine Lizenz ausläuft. Such oben nach dem Titel oder stöbere weiter:</p>
  <div class="jahrzehnte"><a href="/alle">Alle Filme</a><a href="/neu">Neu auf YouTube</a><a href="/liste">Bestenlisten</a><a href="/genre">Genres und Themen</a><a href="/person">Schauspieler &amp; Regie</a></div>
  <section class="verwandt"><h2>Die bestbewerteten Filme</h2>
  <div class="raster">
    ${beste.map((m) => kachel(m)).join("\n    ")}
  </div></section>
</main>
<footer>
  <span><a href="/alle">Alle Filme durchsuchen</a> -- Filmdaten: TMDB -- Wiedergabe über YouTube</span>
  ${FUSS_RECHT}
</footer>
</body>
</html>
`;
}

// Übersicht /person (person/index.html): alle Personen mit eigener Seite,
// nach Zahl der Filme, getrennt nach Schauspiel und reiner Regie.
function personenUebersicht() {
  const url = `${BASE_URL}/${PERSON_DIR}`;
  const alle = [...PERSONEN.values()].sort((a, b) => b.filme.length - a.filme.length || a.name.localeCompare(b.name, "de"));
  const spielen = alle.filter((p) => p.spielt > 0);
  const regie = alle.filter((p) => p.spielt === 0);
  const knoepfe = (liste) => liste.map((p) => `<a href="/${PERSON_DIR}/${p.slug}">${escapeHtml(p.name)}<span>${p.filme.length.toLocaleString("de-DE")}</span></a>`).join("");
  const daten = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: "Schauspieler und Regie",
    url,
    inLanguage: "de",
    hasPart: alle.slice(0, 50).map((p) => ({ "@type": "CollectionPage", name: `${p.name}: Filme kostenlos auf YouTube`, url: `${BASE_URL}/${PERSON_DIR}/${p.slug}` })),
  };
  const beispiele = spielen.slice(0, 6).map((p) => p.name).join(", ");
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Schauspieler und Regie: kostenlose YouTube-Filme auf Deutsch | tubefilme</title>
<meta name="description" content="Kostenlose YouTube-Filme auf Deutsch nach Schauspieler und Regie: ${escapeHtml(beispiele)} und ${(alle.length - 6).toLocaleString("de-DE")} weitere – ganze Filme, legal und ohne Abo.">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:title" content="Schauspieler und Regie: kostenlose YouTube-Filme auf Deutsch">
<meta property="og:url" content="${url}">
${ICON_KOPF}
<link rel="stylesheet" href="/${FILM_DIR}/style.css?v=${CSS_VERSION}">
<script type="application/ld+json">${JSON.stringify(daten).replace(/</g, "\\u003c")}</script>
</head>
<body>
${kopfbereich()}
<main class="kategorie">
  <nav class="brotkrumen" aria-label="Pfad"><a href="/">Startseite</a> › <span>Schauspieler und Regie</span></nav>
  <h1>Schauspieler und Regie</h1>
  <p class="kategorie-text">Kostenlose YouTube-Filme auf Deutsch, nach Person geordnet: alle ${alle.length.toLocaleString("de-DE")} Schauspielerinnen, Schauspieler und Regisseure mit mindestens ${PERSON_MIN} Filmen bei uns. Die Zahl nennt die Filme. Alle anderen findest du über das Suchfeld oben.</p>
  <section class="verwandt" id="schauspiel"><h2>Schauspiel</h2><div class="jahrzehnte">${knoepfe(spielen)}</div></section>
  ${regie.length ? `<section class="verwandt" id="regie"><h2>Regie</h2><div class="jahrzehnte">${knoepfe(regie)}</div></section>` : ""}
</main>
<footer>
  <span><a href="/alle">Alle Filme durchsuchen</a> -- Filmdaten: TMDB -- Wiedergabe über YouTube</span>
  ${FUSS_RECHT}
</footer>
</body>
</html>
`;
}

// Filmfinder (seit 18.12.2026): drei Fragen -> drei Filme. Die Auswahl je
// Kombination (5 Stimmungen x 3 Längen x 2 Runden) wird beim Bau als
// /filmfinder.json geschrieben und erst beim ersten Klick geladen; jede
// Runde zieht zufällig 3 aus den 24 bekanntesten passenden Filmen mit
// gewichteter Note ab 6,2.
const FINDER_STIMMUNG = {
  spannung: { name: "Spannung", genres: [53, 80, 28, 9648] },
  lachen: { name: "Lachen", genres: [35] },
  gefuehl: { name: "Gefühl", genres: [18, 10749] },
  gaensehaut: { name: "Gänsehaut", genres: [27] },
  abenteuer: { name: "Abenteuer", genres: [12, 37, 14, 878, 10752] },
};
const FINDER_ZEIT = { kurz: "unter 1,5 Std.", mittel: "1,5 bis 2 Std.", egal: "egal" };
const FINDER_RUNDE = { allein: "allein oder zu zweit", familie: "mit Kindern" };

function filmfinderDaten(filme) {
  const basis = filme.filter((m) => m.verfuegbar !== false && !m.titelUnsicher && m.posterUrl && m.slug && m.tmdbId && (m.voteCount || 0) >= 20);
  const out = {};
  for (const [sk, st] of Object.entries(FINDER_STIMMUNG))
    for (const zk of Object.keys(FINDER_ZEIT))
      for (const rk of Object.keys(FINDER_RUNDE)) {
        const pool = basis
          .filter((m) => (m.genreIds || []).some((g) => st.genres.includes(g)))
          .filter((m) => {
            const min = minutenVon(m);
            if (zk === "kurz") return min > 0 && min < 90;
            if (zk === "mittel") return min >= 90 && min <= 120;
            return true;
          })
          .filter((m) => {
            if (rk !== "familie") return true;
            const fsk = parseInt(String(m.fsk ?? "").replace(/\D/g, ""), 10);
            return !Number.isNaN(fsk) && fsk <= 6 && !(m.genreIds || []).includes(27);
          })
          // Bekannte, gut bewertete Filme statt nur der bestbewerteten: nach
          // Bewertung allein kamen bei "Lachen" fast nur Stummfilme der 1920er
          .filter((m) => gewichteteNote(m) >= 6.2)
          .sort((a, b) => (b.voteCount || 0) - (a.voteCount || 0))
          .slice(0, 24)
          .map((m) => [m.slug, m.title, jahrVon(m), tmdbGroesse(m.posterUrl, 185)]);
        out[`${sk}-${zk}-${rk}`] = pool;
      }
  return out;
}

function filmfinderBlock() {
  const gruppe = (name, legende, werte, erster) =>
    `<fieldset><legend>${legende}</legend><div class="wahl">${Object.entries(werte)
      .map(([k, v], i) => `<label><input type="radio" name="${name}" value="${k}"${i === erster ? " checked" : ""}><span>${escapeHtml(typeof v === "string" ? v : v.name)}</span></label>`)
      .join("")}</div></fieldset>`;
  return `<section class="block finder" aria-labelledby="finder-titel">
  <h2 id="finder-titel">Was schauen wir heute?</h2>
  <form id="finder" onsubmit="return false">
    ${gruppe("stimmung", "Worauf hast du Lust?", FINDER_STIMMUNG, 0)}
    ${gruppe("zeit", "Wie viel Zeit hast du?", FINDER_ZEIT, 2)}
    ${gruppe("runde", "Wer schaut mit?", FINDER_RUNDE, 0)}
    <button type="submit" class="finder-los">3 Filme vorschlagen</button>
  </form>
  <div class="finder-ergebnis" id="finder-ergebnis" aria-live="polite"></div>
</section>
<script>
(function(){var f=document.getElementById("finder"),out=document.getElementById("finder-ergebnis"),daten=null,zuletzt="";
function esc(t){return String(t).replace(/[&<>"]/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]})}
function zeigen(){var k=["stimmung","zeit","runde"].map(function(n){return f.elements[n].value}).join("-"),pool=(daten[k]||[]).slice();
if(pool.length===0){out.innerHTML='<p class="finder-hinweis" style="grid-column:1/-1">Dazu haben wir gerade keinen passenden Film. Probier eine andere Auswahl.</p>';return}
var wahl=[];while(wahl.length<3&&pool.length){var i=Math.floor(Math.random()*pool.length);var x=pool.splice(i,1)[0];if(pool.length>=3&&zuletzt.indexOf("|"+x[0]+"|")>=0&&wahl.length<3){continue}wahl.push(x)}
zuletzt="|"+wahl.map(function(x){return x[0]}).join("|")+"|";
out.innerHTML=wahl.map(function(x){return '<a href="/film/'+esc(x[0])+'"><img src="'+esc(x[3])+'" width="160" height="240" alt="" loading="lazy">'+esc(x[1])+'<small>'+esc(x[2])+'</small></a>'}).join("");
f.querySelector(".finder-los").textContent="Andere Vorschläge"}
f.addEventListener("submit",function(){if(daten){zeigen();return}fetch("/filmfinder.json").then(function(r){return r.json()}).then(function(d){daten=d;zeigen()}).catch(function(){out.innerHTML='<p class="finder-hinweis">Vorschläge konnten nicht geladen werden.</p>'})});
f.addEventListener("change",function(){f.querySelector(".finder-los").textContent="3 Filme vorschlagen";zuletzt=""});})();
</script>`;
}

function baueStartseite(filme, thema = null) {
  // Nur abspielbare Filme mit echtem Titel
  const verfuegbar = filme.filter((m) => m.verfuegbar !== false && !m.titelUnsicher);
  const jahr = (m) => parseInt(jahrVon(m), 10) || 0;
  const zahl = (n) => n.toLocaleString("de-DE");
  notenMittelSetzen(verfuegbar);

  // Seit 05.12.2026 nach dem Tag der Aufnahme bei uns (data/aufgenommen.json),
  // innerhalb eines Tages nach YouTube-Upload -- wie /neu
  const neu = [...verfuegbar]
    .sort((a, b) => String(AUFGENOMMEN[b.videoId] || "").localeCompare(String(AUFGENOMMEN[a.videoId] || "")) || String(b.publishedAt || "").localeCompare(String(a.publishedAt || "")))
    .slice(0, FILME_JE_REIHE);

  // Top 10: nur Filme mit genug Stimmen, nach gewichteter Note. Sind noch
  // zu wenige Stimmenzahlen geholt, entfällt der Block.
  const top10 = verfuegbar
    .filter((m) => m.posterUrl && m.slug && m.voteCount >= MINDEST_STIMMEN * 2)
    .sort((a, b) => gewichteteNote(b) - gewichteteNote(a))
    .slice(0, 10);

  const klassiker = verfuegbar
    .filter((m) => jahr(m) > 0 && jahr(m) < 1980 && m.posterUrl)
    .sort((a, b) => gewichteteNote(b) - gewichteteNote(a))
    .slice(0, FILME_JE_REIHE);

  // Genres mit Filmzahl, häufigste zuerst
  const genreZahl = new Map();
  for (const m of verfuegbar) for (const id of m.genreIds || []) if (GENRES[id]) genreZahl.set(GENRES[id], (genreZahl.get(GENRES[id]) || 0) + 1);
  const genres = [...genreZahl].filter(([, n]) => n >= 15).sort((a, b) => b[1] - a[1]);

  // Jahrzehnte mit Filmzahl
  const dekZahl = new Map();
  for (const m of verfuegbar) {
    const j = jahr(m);
    if (j > 1880 && j < 2100) dekZahl.set(Math.floor(j / 10) * 10, (dekZahl.get(Math.floor(j / 10) * 10) || 0) + 1);
  }
  const jahrzehnte = [...dekZahl].filter(([, n]) => n >= 10).sort((a, b) => a[0] - b[0]);
  const erstesJahrzehnt = jahrzehnte.length ? jahrzehnte[0][0] : 1920;

  let quellen = 0;
  try {
    quellen = JSON.parse(fsSync.readFileSync("config/channels.json", "utf-8")).channels.length;
  } catch {
    quellen = 0;
  }

  const anzahl = zahl(verfuegbar.length);
  const beschreibung =
    `Kostenlose YouTube-Filme auf Deutsch: ${anzahl} ganze Spielfilme, legal auf YouTube, ` +
    `nach Genre, FSK und Jahrzehnt sortiert – ohne Konto, ohne Abo, täglich neue Filme.`;

  const fragen = [
    [
      "Ist das legal?",
      "tubefilme stellt selbst keine Filmdateien bereit. Jeder Film wird direkt von YouTube eingebettet und dort von dem jeweiligen Kanal selbst kostenlos angeboten, häufig von Filmverleihern und Rechteinhabern. Kanäle, bei denen wir Zweifel an den Rechten haben, nehmen wir nicht auf.",
    ],
    [
      "Kostet das etwas? Brauche ich ein Konto?",
      "Nein. Alle Filme sind kostenlos und ohne Anmeldung abspielbar. Die Wiedergabe läuft über YouTube; dort kann Werbung erscheinen. Deine Merkliste wird nur in deinem Browser gespeichert.",
    ],
    [
      "Warum ist ein Film plötzlich weg?",
      "Kanäle löschen oder sperren Videos gelegentlich, etwa wenn eine Lizenz ausläuft. Wir prüfen täglich, ob alle Filme noch abspielbar sind, und ersetzen einen verschwundenen Film nach Möglichkeit automatisch durch einen anderen Upload desselben Films.",
    ],
    [
      "Woher kommen die Filme?",
      `Aus ${quellen ? `derzeit ${quellen}` : "zahlreichen"} YouTube-Kanälen und Playlists, die ganze Spielfilme auf Deutsch kostenlos zeigen. Poster, Inhaltsangabe, Besetzung und Bewertung stammen aus der Filmdatenbank TMDB, die Altersfreigabe von der FSK. Jeden Tag kommen neue Filme dazu.`,
    ],
  ];
  const strukturDaten = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": `${BASE_URL}/#organisation`,
        name: "tubefilme",
        url: `${BASE_URL}/`,
        logo: `${BASE_URL}/icon-512.png`,
        description: "Verzeichnis kostenloser YouTube-Filme auf Deutsch: ganze Spielfilme, die von den anbietenden Kanälen frei auf YouTube gezeigt werden.",
      },
      {
        "@type": "WebSite",
        name: "tubefilme",
        url: `${BASE_URL}/`,
        inLanguage: "de",
        dateModified: berlinDatum(),
        publisher: { "@id": `${BASE_URL}/#organisation` },
        potentialAction: {
          "@type": "SearchAction",
          target: `${BASE_URL}/alle?q={search_term_string}`,
          "query-input": "required name=search_term_string",
        },
      },
      {
        "@type": "FAQPage",
        mainEntity: fragen.map(([f, a]) => ({ "@type": "Question", name: f, acceptedAnswer: { "@type": "Answer", text: a } })),
      },
    ],
  };

  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>YouTube-Filme kostenlos: ${anzahl} ganze Filme auf Deutsch | tubefilme</title>
<meta name="description" content="${escapeHtml(beschreibung)}">
<link rel="canonical" href="${BASE_URL}/">
<link rel="alternate" type="application/rss+xml" title="tubefilme: neue Filme" href="${BASE_URL}/feed.xml">
<meta property="og:type" content="website">
<meta property="og:title" content="Kostenlose YouTube-Filme: ${anzahl} ganze Filme auf Deutsch">
<meta property="og:image" content="${BASE_URL}/og-image.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta property="og:description" content="${escapeHtml(beschreibung)}">
<meta property="og:url" content="${BASE_URL}/">
<link rel="preconnect" href="https://image.tmdb.org">
<!-- Google Search Console: Bestätigung der Property https://www.tubefilme.de/ (01.12.2026) -- nicht entfernen -->
<meta name="google-site-verification" content="T1UN8VfURmQHs0M82x0DUnbzso7C1t6k5wYw2CfvTVQ">
${ICON_KOPF}
<!-- Stylesheet eingebettet statt verlinkt (seit 05.12.2026): Die 3 KB
     style.css hielten den ersten Bildaufbau am Handy um 160 ms auf. -->
<style>${SEITEN_CSS}</style>
<script type="application/ld+json">${JSON.stringify(strukturDaten).replace(/</g, "\\u003c")}</script>
<style>
main#inhalt{max-width:none;margin:0;padding:0}
.special{max-width:1400px;margin:0 auto;padding:18px 20px 4px}
.special-kopf{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;margin-bottom:10px}
.special-monat{font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--text-dim);font-weight:600}
.special h2{font-size:22px;margin:2px 0 0;line-height:1.2}
.special-kopf p{margin:2px 0 0;color:var(--text-dim);font-size:14px}
.special-alle{color:var(--text-dim);text-decoration:none;font-size:14px;white-space:nowrap;display:inline-block;padding:6px 0}
.special-alle:hover{color:var(--accent)}
.special-buehne{position:relative}
.slides{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;scroll-behavior:smooth;-webkit-overflow-scrolling:touch;border-radius:10px;scrollbar-width:none;background:#1a1a1a}
.slides::-webkit-scrollbar{display:none}
.slide{position:relative;flex:0 0 100%;scroll-snap-align:start;aspect-ratio:21/9;max-height:460px;color:#fff;text-decoration:none;overflow:hidden}
.slide img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block}
.slide::after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,rgba(0,0,0,.78) 0%,rgba(0,0,0,.35) 45%,rgba(0,0,0,0) 70%),linear-gradient(0deg,rgba(0,0,0,.55) 0%,rgba(0,0,0,0) 40%)}
.slide-text{position:absolute;left:0;bottom:0;z-index:1;padding:28px 32px;max-width:60%;display:flex;flex-direction:column;gap:6px}
.slide-titel{font-size:30px;font-weight:700;line-height:1.15;text-shadow:0 2px 8px rgba(0,0,0,.6)}
.slide-meta{font-size:14px;color:#ddd}
.slide-knopf{align-self:flex-start;margin-top:8px;background:var(--accent);color:#fff;font-weight:600;font-size:15px;padding:10px 18px;border-radius:8px}
.slide:hover .slide-knopf{filter:brightness(1.1)}
.special-pfeil{position:absolute;top:50%;transform:translateY(-50%);z-index:2;width:44px;height:44px;border-radius:50%;border:1px solid rgba(255,255,255,.25);background:rgba(0,0,0,.45);color:#fff;font-size:26px;line-height:1;cursor:pointer}
.special-pfeil.links{left:12px}.special-pfeil.rechts{right:12px}
.special-pfeil:hover{border-color:var(--accent)}
.special-punkte{display:flex;justify-content:center;gap:4px;margin-top:4px}
.special-punkte button{width:28px;height:28px;padding:0;border:0;background:none;cursor:pointer;position:relative}
.special-punkte button::after{content:"";position:absolute;top:50%;left:50%;width:8px;height:8px;margin:-4px 0 0 -4px;border-radius:50%;background:#555}
.special-punkte button[aria-current="true"]::after{background:var(--accent);width:22px;margin-left:-11px;border-radius:4px}
.intro{max-width:1400px;margin:0 auto;padding:22px 20px 4px}
.intro h1{font-size:22px;margin:0 0 6px}
.intro p{margin:0;color:var(--text-dim);font-size:14px}
.reihe{max-width:1400px;margin:0 auto;padding:22px 0 4px;content-visibility:auto;contain-intrinsic-size:auto 290px}
.reihe h2{font-size:16px;margin:0 0 10px;padding:0 20px;font-weight:600}
.reihe h2 .mehr{font-size:13px;color:var(--text-dim);text-decoration:none;font-weight:normal;margin-left:4px;display:inline-block;padding:6px 4px}
.reihe h2 .mehr:hover{color:var(--accent)}
.reihe-strip{display:flex;gap:12px;overflow-x:auto;padding:0 20px 10px;scroll-snap-type:x proximity;-webkit-overflow-scrolling:touch}
.reihe-strip::-webkit-scrollbar{height:8px}
.reihe-strip::-webkit-scrollbar-thumb{background:#333;border-radius:4px}
.kachel{flex:0 0 132px;text-decoration:none;color:var(--text);scroll-snap-align:start}
.kachel img{width:132px;height:198px;object-fit:cover;border-radius:6px;background:#222;display:block}
.kachel-yt{position:relative;display:block;width:132px;height:198px;overflow:hidden;border-radius:6px;background:#111}
.kachel-yt img.bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;filter:blur(14px) brightness(.45);transform:scale(1.15);border-radius:0}
.kachel-yt img.fg{position:absolute;top:50%;left:50%;width:145%;height:auto;object-fit:contain;transform:translate(-50%,-50%);border-radius:0;background:none}
.kachel-titel{display:block;font-size:12px;margin-top:6px;line-height:1.3;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.kachel-jahr{display:block;font-size:12px;color:var(--text-dim)}
@media(max-width:640px){
  .kachel{flex:0 0 108px}
  .kachel img,.kachel-yt{width:108px;height:162px}
  .kachel-yt img.fg{width:145%;height:auto}
  .reihe h2{padding:0 14px}
  .reihe-strip{padding:0 14px 10px}
  .intro{padding:16px 14px 4px}
  .special{padding:14px 14px 4px}
  .special h2{font-size:19px}
  .special-kopf p{display:none}
  .special-alle{font-size:13px}
  .slide{aspect-ratio:16/10}
  .slide::after{background:linear-gradient(0deg,rgba(0,0,0,.85) 0%,rgba(0,0,0,.4) 50%,rgba(0,0,0,0) 75%)}
  .slide-text{max-width:none;padding:16px;gap:4px}
  .slide-titel{font-size:20px}
  .slide-meta{font-size:12px}
  .slide-knopf{font-size:14px;padding:8px 14px;margin-top:6px}
  .special-pfeil{display:none}
}
.text{max-width:1400px;margin:0 auto;padding:26px 20px 6px}
.text h1{font-size:26px;line-height:1.25;margin:0 0 10px;max-width:820px}
.text h2{font-size:20px;margin:0 0 10px}
.text p{margin:0 0 10px;color:#cfcfcf;font-size:15px;line-height:1.65;max-width:820px}
.text p strong{color:var(--text);font-weight:600}
.block{max-width:1400px;margin:0 auto;padding:26px 20px 6px}
.block h2{font-size:18px;margin:0 0 12px;font-weight:600}
.block h2 .mehr{font-size:13px;color:var(--text-dim);text-decoration:none;font-weight:normal;margin-left:4px;display:inline-block;padding:6px 4px}
.genre-raster{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px}
.genre-kachel{display:flex;flex-direction:column;gap:2px;padding:14px 16px;border-radius:10px;background:linear-gradient(135deg,#202020,#181818);border:1px solid #2a2a2a;text-decoration:none;color:var(--text);transition:border-color .15s,transform .15s}
.genre-kachel:hover{border-color:var(--accent);transform:translateY(-2px)}
.genre-kachel b{font-size:15px;font-weight:600}
.genre-kachel span{font-size:12px;color:var(--text-dim)}
/* Unterzeile unter der Überschrift (seit 18.12.2026) */
.vorteile{list-style:none;padding:0;margin:4px 0 14px;display:flex;flex-wrap:wrap;gap:6px 18px;font-size:15px;font-weight:600}
.vorteile li::before{content:"✓ ";color:var(--text-dim)}
/* Filmfinder (seit 18.12.2026) */
.finder fieldset{border:0;padding:0;margin:0 0 12px}
.finder legend{font-size:13px;color:var(--text-dim);margin-bottom:6px}
.finder .wahl{display:flex;flex-wrap:wrap;gap:8px}
.finder label{cursor:pointer}
.finder input{position:absolute;opacity:0;pointer-events:none}
.finder label span{display:inline-block;padding:9px 14px;border-radius:999px;background:#1e1e1e;border:1px solid #2a2a2a;font-size:14px}
.finder input:checked+span{background:#f2f2f2;color:#121212;border-color:#f2f2f2;font-weight:600}
.finder input:focus-visible+span{outline:2px solid #f2f2f2;outline-offset:2px}
.finder-los{background:var(--accent);color:#fff;border:0;border-radius:8px;padding:11px 20px;font-size:15px;font-weight:600;cursor:pointer;margin-top:4px}
.finder-los:hover{filter:brightness(1.1)}
.finder-ergebnis{display:grid;grid-template-columns:repeat(3,minmax(0,160px));gap:12px;margin-top:16px}
.finder-ergebnis a{color:var(--text);text-decoration:none;font-size:14px}
.finder-ergebnis img{width:100%;height:auto;aspect-ratio:2/3;object-fit:cover;border-radius:8px;display:block;margin-bottom:6px;background:#1e1e1e}
.finder-ergebnis small{display:block;color:var(--text-dim);font-size:12px}
.finder-hinweis{color:var(--text-dim);font-size:14px;margin-top:12px}
.jahrzehnte{display:flex;flex-wrap:wrap;gap:8px}
.jahrzehnte a{display:inline-flex;align-items:baseline;gap:6px;padding:9px 14px;border-radius:999px;background:#1c1c1c;border:1px solid #2e2e2e;color:var(--text);text-decoration:none;font-size:14px;font-weight:600}
.jahrzehnte a span{font-size:12px;color:var(--text-dim);font-weight:normal}
.jahrzehnte a:hover{border-color:var(--accent)}
.top-strip{display:flex;gap:6px;overflow-x:auto;padding:0 20px 10px 34px;scroll-snap-type:x proximity;-webkit-overflow-scrolling:touch}
.top-strip::-webkit-scrollbar{height:8px}
.top-strip::-webkit-scrollbar-thumb{background:#333;border-radius:4px}
.top-kachel{position:relative;flex:0 0 auto;display:grid;grid-template-columns:auto 132px;grid-template-rows:auto auto auto;column-gap:0;text-decoration:none;color:var(--text);scroll-snap-align:start}
.top-kachel .platz{grid-row:1;grid-column:1;align-self:end;font-size:110px;line-height:.8;font-weight:900;color:#121212;-webkit-text-stroke:2px #5a5a5a;margin-right:-14px;z-index:0;letter-spacing:-6px;padding-left:6px}
.top-kachel img{grid-row:1;grid-column:2;width:132px;height:198px;object-fit:cover;border-radius:6px;background:#222;position:relative;z-index:1}
.top-kachel .kachel-titel,.top-kachel .kachel-jahr{grid-column:2}
.top-kachel:hover .platz{-webkit-text-stroke-color:var(--accent)}
.faq details{max-width:900px}
.faq details{border-bottom:1px solid #2a2a2a;padding:4px 0}
.faq summary{cursor:pointer;list-style:none;padding:12px 28px 12px 0;font-size:15px;font-weight:600;position:relative}
.faq summary::-webkit-details-marker{display:none}
.faq summary::after{content:"+";position:absolute;right:4px;top:8px;font-size:22px;color:var(--text-dim);font-weight:400}
.faq details[open] summary::after{content:"\\2212"}
.faq details p{margin:0 0 14px;color:#cfcfcf;font-size:14px;line-height:1.65}
.tmdb-hinweis{max-width:1400px;margin:18px auto 0;padding:0 20px;font-size:12px;color:var(--text-dim)}
.entdecken h2{display:flex;align-items:baseline;gap:12px;margin-top:22px}
.entdecken h2:first-child{margin-top:0}
.entdecken .mehr{font-size:13px;font-weight:normal;color:var(--text-dim);display:inline-block;padding:6px 0}
.quellen-hinweis{margin:18px 0 0;color:var(--text-dim);font-size:14px;line-height:1.5}
.quellen-hinweis a{color:var(--text)}
@media(max-width:640px){
  .text,.block{padding:20px 14px 4px}
  .text h1{font-size:21px}
  .text p{font-size:14px}
  .genre-raster{grid-template-columns:repeat(2,1fr);gap:8px}
  .genre-kachel{padding:12px 14px}
  .top-strip{padding:0 14px 10px 26px}
  .top-kachel{grid-template-columns:auto 108px}
  .top-kachel img{width:108px;height:162px}
  .top-kachel .platz{font-size:88px;margin-right:-12px}
  .tmdb-hinweis{padding:0 14px}
}
</style>
</head>
<body>
${kopfbereich()}

<main id="inhalt">
${specialBlock(thema)}

<section class="text">
  <h1>Kostenlose YouTube-Filme: ganze Filme auf Deutsch an einem Ort</h1>
  <ul class="vorteile" aria-label="Das Wichtigste in Kürze"><li>${anzahl} Filme in voller Länge</li><li>kostenlos, ohne Anmeldung</li><li>legal, direkt von den Rechteinhabern</li></ul>
  <p>tubefilme ist das Verzeichnis für <strong>kostenlose YouTube-Filme auf Deutsch</strong>: ${anzahl} Spielfilme in voller Länge, die auf YouTube frei und mit deutschem Ton zu sehen sind – Komödien, Krimis, Western, Familienfilme und Klassiker von den ${erstesJahrzehnt}er-Jahren bis heute. Die Filme stammen von YouTube-Kanälen, die sie selbst frei anbieten, häufig von Filmverleihern und Rechteinhabern. Wir zeigen sie übersichtlich, mit Inhaltsangabe, Besetzung und Altersfreigabe.</p>
  <p>Du brauchst <strong>kein Konto und kein Abo</strong>. Such nach Titel, Schauspieler oder Regie, filtere nach Genre, FSK und Jahrzehnt, setz Filme auf deine Merkliste oder lass dir per Würfel etwas vorschlagen. Jeden Tag kommen neue Filme dazu; Filme, die bei YouTube verschwinden, ersetzen wir nach Möglichkeit automatisch durch einen anderen Upload.</p>
</section>

${reihe("Neu dazugekommen", neu, "/neu")}

<section class="block">
  <h2>Nach Genre stöbern <a class="mehr" href="/genre" aria-label="Alle Genres ansehen">alle ansehen</a></h2>
  <div class="genre-raster">
    ${genres.slice(0, 6).map(([name, n]) => `<a class="genre-kachel" href="${genreSeitenLink(name)}"><b>${escapeHtml(name)}</b><span>${zahl(n)} Filme</span></a>`).join("\n    ")}
  </div>
</section>

${filmfinderBlock()}

${
  top10.length === 10
    ? `<section class="reihe">
  <h2>Top 10 nach Bewertung <a class="mehr" href="/alle?sort=bewertung" aria-label="Top 10 nach Bewertung: alle ansehen">alle ansehen</a></h2>
  <div class="top-strip">${top10.map((m, i) => topKachel(m, i + 1)).join("")}</div>
</section>`
    : ""
}

${werbeBlock("start-mitte")}
<section class="block">
  <h2>Mehr entdecken</h2>
  <div class="genre-raster">
    <a class="genre-kachel" href="/genre#jahrzehnte"><b>Jahrzehnte</b><span>${jahrzehnte.length} Jahrzehnte</span></a>
    ${LISTEN.length ? `<a class="genre-kachel" href="/liste"><b>Bestenlisten</b><span>${LISTEN.length} Listen</span></a>` : ""}
    <a class="genre-kachel" href="/genre#themen"><b>Themen</b><span>${THEMEN.length} Themen</span></a>
    <a class="genre-kachel" href="/${PERSON_DIR}"><b>Schauspieler &amp; Regie</b><span>${zahl(PERSONEN.size)} Personen</span></a>
  </div>
  <p class="quellen-hinweis">Alle Filme stammen aus ${KANAELE.size} geprüften YouTube-Kanälen – die größten sind ${(() => {
    const k = [...KANAELE.values()].filter((x) => x.seite).slice(0, 4).map((x) => `<a href="/${KANAL_DIR}/${x.slug}">${escapeHtml(x.name)}</a>`);
    return k.length > 1 ? `${k.slice(0, -1).join(", ")} und ${k.at(-1)}` : k.join("");
  })()}. <a href="/quellen">Welche Kanäle sind legal?</a></p>
</section>

${reihe("Klassiker vor 1980", klassiker, "/alle?sort=alt")}

<section class="block faq">
  <h2>Häufige Fragen</h2>
  ${fragen.map(([f, a]) => `<details><summary>${escapeHtml(f)}</summary><p>${escapeHtml(a)}</p></details>`).join("\n  ")}
</section>

<p class="tmdb-hinweis">Filmdaten und Poster: <a href="https://www.themoviedb.org/" rel="noopener" style="color:inherit">TMDB</a>. Dieses Angebot nutzt die TMDB-API, ist aber nicht von TMDB unterstützt oder zertifiziert.</p>
</main>

<footer>
  <span><a href="/alle">Alle ${anzahl} Filme durchsuchen</a> -- Wiedergabe über YouTube -- Stand: ${berlinDatum().split("-").reverse().join(".")}, täglich aktualisiert</span>
  ${FUSS_RECHT}
</footer>
</body>
</html>`;
}

async function main() {
  let filme = JSON.parse(await fs.readFile(FILME_PATH, "utf-8"));

  // Adressbestandteil je Film festlegen -- EINMALIG und danach unveränderlich.
  //
  // Der Slug wird in data/filme.json gespeichert und nie wieder neu berechnet.
  // Grund: Wird ein totes Video durch den Upload eines anderen Kanals ersetzt,
  // ändert sich die videoId. Würde die Adresse daraus neu gebildet, bekäme der
  // Film eine andere Adresse -- bestehende Verweise liefen ins Leere und die
  // bei Suchmaschinen aufgebaute Sichtbarkeit wäre verloren. Genau das soll
  // der Austausch ja verhindern.
  // Alte Adressen (mit angehängter Video-ID) einmalig verwerfen
  //
  // Seit 12.11.2026 bekommt eine so verworfene Adresse eine Weiterleitung
  // auf die neue (vorher lief sie auf eine 404), ebenso jede Adresse eines
  // Eintrags, den merge-duplicates.js zusammengeführt hat. Beides steht in
  // data/weiterleitungen.json; weggefallene Adressen werden nie neu vergeben.
  let weiterleitungen = [];
  try {
    weiterleitungen = JSON.parse(await fs.readFile(WEITERLEITUNGEN_PATH, "utf-8"));
  } catch {
    // noch keine Weiterleitungen
  }
  const stichtag = new Date().toISOString().slice(0, 10);
  let neueWeiterleitungen = 0;
  filme.forEach((m) => {
    if (istAlteAdresse(m.slug, m.title)) {
      weiterleitungen.push({ von: m.slug, zielVideoId: m.videoId, zielSlug: null, seit: stichtag, grund: "Titel geändert" });
      neueWeiterleitungen++;
      delete m.slug;
    }
  });

  const vergeben = new Set([...filme.map((m) => m.slug).filter(Boolean), ...weiterleitungen.map((w) => w.von)]);
  let neueSlugs = 0;
  filme.forEach((m) => {
    if (m.slug) return; // bereits vergeben, bleibt für immer
    if (m.titelUnsicher) return; // Warteliste: keine Adresse aus einem Werbesatz
    const basis = makeSlug(m.title);
    let slug = basis;
    let n = 1;
    while (vergeben.has(slug)) {
      n++;
      slug = `${basis}-${n}`;
    }
    vergeben.add(slug);
    m.slug = slug;
    neueSlugs++;
  });

  // Neu vergebene Adressen zurückschreiben, damit sie dauerhaft feststehen
  if (neueSlugs > 0) {
    await fs.writeFile(FILME_PATH, JSON.stringify(filme, null, 2), "utf-8");
  }

  // Weiterleitungen auflösen: Ziel über die Video-ID (repair-unavailable.js
  // zieht sie bei einem Austausch nach), sonst über die gemerkte Adresse.
  // Ketten (A -> B, B weggefallen -> C) werden bis zum Ende verfolgt. Eine
  // Adresse, die ein lebender Film trägt, wird nie umgeleitet.
  const slugNachVideo = new Map(filme.map((m) => [m.videoId, m.slug]));
  const lebend = new Set(filme.map((m) => m.slug));
  const nachVon = new Map(weiterleitungen.map((w) => [w.von, w]));
  for (const w of weiterleitungen) {
    const s = slugNachVideo.get(w.zielVideoId);
    if (s) w.zielSlug = s;
  }
  function ziel(w, tiefe = 0) {
    if (tiefe > 10 || !w.zielSlug) return null;
    if (lebend.has(w.zielSlug)) return w.zielSlug;
    const weiter = nachVon.get(w.zielSlug);
    return weiter ? ziel(weiter, tiefe + 1) : null;
  }
  const regeln = [];
  for (const w of weiterleitungen) {
    if (lebend.has(w.von)) continue;
    const z = ziel(w);
    if (z && z !== w.von) regeln.push({ source: `/${FILM_DIR}/${w.von}`, destination: `/${FILM_DIR}/${z}`, permanent: true });
  }
  await fs.writeFile(WEITERLEITUNGEN_PATH, JSON.stringify(weiterleitungen, null, 2), "utf-8");

  // In vercel.json nur die eigenen Film-Weiterleitungen ersetzen, alles
  // andere (Header, fremde Weiterleitungen) bleibt. Vercel erlaubt 2.048.
  const vercel = JSON.parse(await fs.readFile(VERCEL_PATH, "utf-8"));
  const fremde = (vercel.redirects || []).filter((r) => !String(r.source).startsWith(`/${FILM_DIR}/`));
  if (fremde.length + regeln.length > 2048) {
    throw new Error(`Zu viele Weiterleitungen für vercel.json: ${fremde.length + regeln.length} (Grenze 2.048)`);
  }
  vercel.redirects = [...fremde, ...regeln];
  if (vercel.redirects.length === 0) delete vercel.redirects;
  await schreibeWennGeaendert(VERCEL_PATH, JSON.stringify(vercel, null, 2) + "\n");
  console.log(`Weiterleitungen: ${regeln.length} aktiv${neueWeiterleitungen ? `, ${neueWeiterleitungen} neu wegen geänderter Titel` : ""}`);

  await fs.mkdir(FILM_DIR, { recursive: true });

  // Gemeinsames Stylesheet: einmal geschrieben, vom Browser einmal geladen
  // und für alle Filmseiten wiederverwendet.
  await schreibeWennGeaendert(path.join(FILM_DIR, "style.css"), SEITEN_CSS);

  // WARTELISTE (seit 25.11.2026): Filme, deren Titel noch ein Werbesatz ist
  // ("titelUnsicher"), werden nicht veröffentlicht -- keine Kachel, keine
  // Filmseite, kein Eintrag in der Sitemap. Ein Film ohne Namen ist im
  // Archiv weder zu suchen noch zu finden. Sie bleiben in data/filme.json,
  // damit die Titelregeln sie bei jedem Lauf erneut prüfen; sobald der Titel
  // feststeht, erscheinen sie von selbst. Bis dahin galt: aus den
  // Empfehlungsreihen heraus, aber über /alle erreichbar.
  const alleFilme = filme;
  filme = alleFilme.filter((m) => !m.titelUnsicher);
  console.log(`Warteliste (Titel unklar, nicht veröffentlicht): ${alleFilme.length - filme.length}`);

  kopfAuswahlErmitteln(filme);
  KANAELE = kanaeleErmitteln(filme);
  {
    const neuHeute = aufgenommenFortschreiben(filme);
    await schreibeWennGeaendert(NEU_PFAD, JSON.stringify(Object.fromEntries(Object.entries(AUFGENOMMEN).sort())) + "\n");
    console.log(`Neu aufgenommen heute:  ${neuHeute}`);
  }

  try {
    SPECIALS = JSON.parse(await fs.readFile("config/specials.json", "utf-8"));
  } catch {
    SPECIALS = {};
  }
  const thema = themaDesMonats(filme);
  console.log(thema ? `Monats-Special:         ${thema.titel} (${thema.anzahl} Filme), Slider: ${thema.slider.map((m) => m.title).join(" | ")}` : "Monats-Special:         keins");

  // 1. Schlanker Index fürs Raster
  // Nicht verfügbare Filme erscheinen nicht mehr im Kachelraster -- niemand
  // soll auf einen Film klicken, der ohnehin nicht abspielbar ist. Ihre
  // Seite bleibt aber bestehen, damit Verweise von außen nicht ins Leere
  // laufen.
  // SCHLANKER INDEX (seit 01.12.2026): /alle lud beim Öffnen 3,2 MB.
  // Jetzt fehlen im Index
  //   - das YouTube-Vorschaubild (ergibt sich aus der Video-ID),
  //   - die feste Adresse vor dem Posternamen (nur "abc123" statt
  //     "https://image.tmdb.org/t/p/w500/abc123.jpg"),
  //   - Originaltitel, Besetzung und Regie -- die stehen in
  //     data/index-suche.json, gleiche Reihenfolge, und werden erst bei der
  //     ersten Suche geladen.
  const imIndex = filme.filter((m) => m.verfuegbar !== false);
  const posterKurz = (u) => (u && u.startsWith(TMDB_W500) && u.endsWith(".jpg") ? u.slice(TMDB_W500.length, -4) : u || null);
  const index = imIndex.map((m) => ({
    v: m.videoId,
    s: m.slug,
    t: m.title,
    y: jahrVon(m) || null,
    p: posterKurz(m.posterUrl),
    ...(m.titelUnsicher ? { u: 1 } : {}),
    ...(thema && thema.ids.has(m.videoId) ? { x: 1 } : {}),
    g: m.genreIds || [],
    f: m.fsk || null,
    r: m.voteAverage || null,
    ...(m.voteCount ? { n: m.voteCount } : {}),
    c: m.matchConfidence,
    ...(KANAELE.has(m.channelName) ? { k: KANAELE.get(m.channelName).nr } : {}),
    // Zeitpunkt des YouTube-Uploads (Minuten seit 1970) für die Sortierung
    // "Neu aufgenommen" -- dieselbe Reihenfolge wie die Startseiten-Reihe
    // "Neu dazugekommen". Minuten statt Tage, weil viele Filme am selben Tag
    // hochgeladen werden; als Zahl statt Datum, damit der Index klein bleibt.
    ...(m.publishedAt ? { a: Math.floor(Date.parse(m.publishedAt) / 60000) } : {}),
  }));
  await fs.writeFile(INDEX_PATH, JSON.stringify(index), "utf-8");
  // Kanalnummern für /alle?kanal=<slug> (Feld k im Index)
  await schreibeWennGeaendert(
    "data/kanaele.json",
    JSON.stringify([...KANAELE.values()].sort((a, b) => a.nr - b.nr).map((k) => ({ s: k.slug, n: k.name })))
  );
  const suche = imIndex.map((m) => [m.originalTitle && m.originalTitle !== m.title ? m.originalTitle : 0, m.cast || [], m.director || []]);
  await fs.writeFile(SUCH_PATH, JSON.stringify(suche), "utf-8");

  // Personenseiten festlegen, bevor die Filmseiten gebaut werden -- die
  // Namen auf den Filmseiten verlinken auf sie (personenLinks)
  notenMittelSetzen(filme.filter((m) => m.verfuegbar !== false && !m.titelUnsicher));
  await faktenLaden(filme);
  PERSONEN = personenErmitteln(filme);
  THEMEN = themenErmitteln(filme);
  LISTEN = listenErmitteln(filme);
  console.log(`Themenseiten:           ${THEMEN.length} (${THEMEN.map((t) => `${t.slug} ${t.filme.length}`).join(", ")})`);

  aehnlichVorbereiten(filme);

  // 2. Eine Seite je Film
  let neu = 0;
  let geaendert = 0;
  for (const m of filme) {
    const aehnliche = findeAehnliche(m, filme, 6);
    const html = filmSeite(m, aehnliche);
    const pfad = path.join(FILM_DIR, `${m.slug}.html`);
    let existierte = true;
    try {
      await fs.access(pfad);
    } catch {
      existierte = false;
    }
    const veraendert = await schreibeWennGeaendert(pfad, html);
    if (veraendert) existierte ? geaendert++ : neu++;
  }

  // 3. Verwaiste Seiten entfernen (gelöschte Filme)
  const erwartet = new Set(filme.map((m) => `${m.slug}.html`));
  let entfernt = 0;
  for (const datei of await fs.readdir(FILM_DIR)) {
    if (datei.endsWith(".html") && !erwartet.has(datei)) {
      await fs.unlink(path.join(FILM_DIR, datei));
      entfernt++;
    }
  }

  // 3b. Startseite als fertiges HTML
  await schreibeWennGeaendert("index.html", baueStartseite(filme, thema));
  await schreibeWennGeaendert("filmfinder.json", JSON.stringify(filmfinderDaten(filme)));

  // 3c. Kategorieseiten (/genre/..., /jahrzehnt/..., /thema/...); nicht mehr
  // benötigte Seiten fallen weg
  const kategorien = baueKategorieseiten(filme);
  const katErwartet = new Set();
  for (const [pfad, html] of kategorien) {
    const datei = `${pfad.slice(1)}.html`;
    katErwartet.add(datei);
    await fs.mkdir(path.dirname(datei), { recursive: true });
    await schreibeWennGeaendert(datei, html);
  }
  // Übersicht /genre (genre/index.html, von Vercel als /genre ausgeliefert)
  await schreibeWennGeaendert("genre/index.html", genreUebersicht(filme, kategorien));
  await schreibeWennGeaendert("impressum.html", impressumSeite());
  await schreibeWennGeaendert("datenschutz.html", datenschutzSeite());
  katErwartet.add("genre/index.html");
  await fs.mkdir(PERSON_DIR, { recursive: true });
  await schreibeWennGeaendert(`${PERSON_DIR}/index.html`, personenUebersicht());
  katErwartet.add(`${PERSON_DIR}/index.html`);
  await schreibeWennGeaendert("quellen.html", quellenSeite());
  await schreibeWennGeaendert("neu.html", neuSeite(filme));
  await schreibeWennGeaendert("404.html", fehlerSeite(filme));
  await schreibeWennGeaendert("feed.xml", rssFeed(filme));
  await fs.mkdir("liste", { recursive: true });
  await schreibeWennGeaendert("liste/index.html", listenUebersicht());
  katErwartet.add("liste/index.html");
  for (const l of LISTEN) {
    await schreibeWennGeaendert(`liste/${l.slug}.html`, listenSeite(l));
    katErwartet.add(`liste/${l.slug}.html`);
  }
  console.log(`Neu (${NEU_TAGE} Tage):          ${neueFilme(filme).length} Filme; Bestenlisten: ${LISTEN.map((l) => `${l.slug} ${l.filme.length}`).join(", ")}`);
  for (const ordner of ["genre", "jahrzehnt", "thema", PERSON_DIR, KANAL_DIR, "liste"]) {
    let dateien = [];
    try {
      dateien = await fs.readdir(ordner);
    } catch {
      continue;
    }
    for (const d of dateien) if (d.endsWith(".html") && !katErwartet.has(`${ordner}/${d}`)) await fs.unlink(path.join(ordner, d));
  }
  // Vorab-Karten in alle.html einsetzen (siehe vorabKarten)
  {
    const alle = await fs.readFile("alle.html", "utf-8");
    const v = vorabKarten(filme);
    const neu = alle
      .replace(/<!--vorab-->[\s\S]*?<!--\/vorab-->/, () => `<!--vorab-->${v.html}<!--/vorab-->`)
      .replace(/<!--anzahl-->[\s\S]*?<!--\/anzahl-->/, () => `<!--anzahl-->${v.anzahl.toLocaleString("de-DE")} Filme<!--/anzahl-->`);
    await schreibeWennGeaendert("alle.html", neu);
  }
  const ohnePersonen = kategorien.filter(([p]) => !p.startsWith(`/${PERSON_DIR}/`));
  console.log(`Kategorieseiten:        ${ohnePersonen.length} (${ohnePersonen.map(([p, , n]) => `${p} ${n}`).join(", ")})`);
  console.log(`Personenseiten:         ${PERSONEN.size} (ab ${PERSON_MIN} Filmen)`);

  // 4. Sitemap und robots.txt
  const heute = new Date().toISOString().slice(0, 10);
  const sitemap =
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    `  <url><loc>${BASE_URL}/</loc><lastmod>${heute}</lastmod><priority>1.0</priority></url>\n` +
    `  <url><loc>${BASE_URL}/alle</loc><lastmod>${heute}</lastmod><priority>0.9</priority></url>\n` +
    `  <url><loc>${BASE_URL}/genre</loc><lastmod>${heute}</lastmod><priority>0.9</priority></url>\n` +
    `  <url><loc>${BASE_URL}/${PERSON_DIR}</loc><lastmod>${heute}</lastmod><priority>0.8</priority></url>\n` +
    `  <url><loc>${BASE_URL}/quellen</loc><lastmod>${heute}</lastmod><priority>0.7</priority></url>\n` +
    `  <url><loc>${BASE_URL}/neu</loc><lastmod>${heute}</lastmod><changefreq>daily</changefreq><priority>0.8</priority></url>\n` +
    `  <url><loc>${BASE_URL}/liste</loc><lastmod>${heute}</lastmod><priority>0.8</priority></url>\n` +
    LISTEN.map((l) => `  <url><loc>${BASE_URL}/liste/${l.slug}</loc><lastmod>${heute}</lastmod><priority>0.8</priority></url>\n`).join("") +
    kategorien.map(([pfad]) => `  <url><loc>${BASE_URL}${pfad}</loc><lastmod>${heute}</lastmod><priority>0.8</priority></url>\n`).join("") +
    filme
      .filter((m) => m.verfuegbar !== false)
      .map((m) => `  <url><loc>${BASE_URL}/${FILM_DIR}/${m.slug}</loc><lastmod>${heute}</lastmod><priority>0.7</priority></url>`)
      .join("\n") +
    `\n</urlset>\n`;
  await schreibeWennGeaendert("sitemap.xml", sitemap);
  await schreibeWennGeaendert("sitemap-videos.xml", videoSitemap(filme));
  // robots.txt: Alle dürfen alles außer /review und /alle mit Zusatz. KI-Crawler stehen
  // zusätzlich ausdrücklich da (seit 01.12.2026) -- inhaltlich gleich, aber
  // eindeutig für Betreiber, die nur nach ihrem eigenen Namen suchen.
  //
  // /alle mit Zusatz (?q=, ?merkliste=, ?zufall=, ?genre=, ?kanal= ...) ist
  // gesperrt (seit 07.12.2026): über 41.000 Links auf Personensuchen ließen
  // Google Hunderte Suchergebnisse crawlen statt Filmseiten (Search Console:
  // 202 "gecrawlt -- nicht indexiert", 74 "alternative Seite mit kanonischem
  // Tag"). Alle Varianten verweisen kanonisch auf /alle; /alle selbst bleibt
  // erlaubt ("/alle?" ist länger als "/", die Sperre gewinnt nur dort).
  const kiCrawler = ["GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "Claude-SearchBot", "Claude-User", "PerplexityBot", "Google-Extended", "Applebot-Extended", "Bingbot"];
  const robotsRegeln = `Allow: /\nDisallow: /review\nDisallow: /alle?\nDisallow: /alle.html?\n`;
  await schreibeWennGeaendert(
    "robots.txt",
    `User-agent: *\n${robotsRegeln}\n` +
      kiCrawler.map((b) => `User-agent: ${b}\n${robotsRegeln}`).join("\n") +
      `\nSitemap: ${BASE_URL}/sitemap.xml\nSitemap: ${BASE_URL}/sitemap-videos.xml\n`
  );
  await schreibeWennGeaendert("llms.txt", baueLlmsTxt(filme, kategorien));

  const groesse = (JSON.stringify(index).length / 1048576).toFixed(2);
  console.log(`Adressen neu vergeben:   ${neueSlugs}`);
  console.log(`Index geschrieben:      ${index.length} Filme, ${groesse} MB -> ${INDEX_PATH}`);
  console.log(`Filmseiten neu:         ${neu}`);
  console.log(`Filmseiten aktualisiert:${geaendert}`);
  console.log(`Verwaiste entfernt:     ${entfernt}`);
  console.log(`Sitemap:                ${index.length + 1} Adressen`);
  console.log(`Nicht verfügbar (ohne Raster/Sitemap): ${filme.length - index.length}`);
}

main();
