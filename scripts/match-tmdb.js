// Schritt 3 der Pipeline: für jeden Kandidaten aus data/candidates.json
// den passenden TMDB-Eintrag suchen und Metadaten (Cover, Beschreibung,
// Erscheinungsjahr, Bewertung) anhängen.
//
// Titel-Extraktion in drei Stufen (Netzkino-Beschreibungen sind zum Glück
// sehr konsistent aufgebaut):
//   1. "TITEL (JAHR)\nOriginaltitel: X"  -> Jahr + Originaltitel, beste Qualität
//   2. "Originaltitel: X" ohne direkt davorstehendes Jahr -> Jahr wird separat gesucht
//   3. Fallback: Video-Titel, alles ab der ersten Klammer abgeschnitten
//
// Unsichere/fehlende Treffer landen in data/unmatched.json statt falsch
// zugeordnet zu werden. data/manual-matches.json (videoId -> tmdbId) hat
// immer Vorrang vor der automatischen Suche.
//
// KANALÜBERGREIFENDES DEDUP: Lädt derselbe Film (gleiche tmdbId) über zwei
// verschiedene Kanäle in die Bibliothek, bleibt nur der zuerst gefundene
// Eintrag in data/filme.json ("erster Kanal gewinnt"). Der zweite Fund
// landet in data/duplicates.json, damit nichts kommentarlos verschwindet.
//
// INKREMENTELL: Videos, die schon in data/filme.json, data/unmatched.json
// ODER data/duplicates.json stehen, werden nicht erneut gegen TMDB gesucht.

import { erschienNachUpload } from "./lib/upload-datum.js";
import { kopfzeileAusBeschreibung, ermittleKopfzeilenKanaele } from "./lib/kopfzeile.js";
import fs from "fs/promises";
import { titelHinterVorsatz } from "./lib/titel-vorsatz.js";
import { extractPeople, personenAnteil } from "./lib/namen.js";

// -- Anbieter-Profile --
//
// Die Kanäle unterscheiden sich systematisch darin, wie sie Titel und
// Beschreibung aufbauen. Statt diese Eigenheiten über den Code zu verstreuen,
// stehen sie als "profil" beim jeweiligen Kanal in config/channels.json:
//
//   { "name": "Artflix", "channelId": "UC...", "profil": {
//       "pipeAlsTitelvariante": false } }
//
// Bekannte Schalter:
//   pipeAlsTitelvariante  Stehen hinter einem "|" alternative Filmtitel
//                         (true, Standard) oder nur Genre-/Werbeangaben
//                         (false, z.B. Artflix, Bigtime, FFF Kino)?
//
// Fehlt ein Profil, gelten die Standardwerte -- neue Kanäle funktionieren
// also ohne Eintrag, lassen sich bei Bedarf aber gezielt nachschärfen.
const CHANNELS_PATH = "config/channels.json";
const REJECTED_PATH = "data/rejected-matches.json";
let PROFILE = new Map();

// Zuordnungen, die die automatische Nachprüfung bereits als falsch erkannt
// hat (Schlüssel: videoId, Wert: Liste verworfener TMDB-IDs). Diese Filme
// werden bei der Suche übersprungen, damit nicht erneut derselbe
// Fehltreffer entsteht und stattdessen der nächstbeste Kandidat zum Zug kommt.
let GESPERRT = {};

async function ladeSperrliste() {
  try {
    GESPERRT = JSON.parse(await fs.readFile(REJECTED_PATH, "utf-8"));
  } catch {
    GESPERRT = {};
  }
}

function istGesperrt(videoId, tmdbId) {
  const liste = GESPERRT[videoId];
  return Array.isArray(liste) && liste.includes(tmdbId);
}

async function ladeProfile() {
  try {
    const cfg = JSON.parse(await fs.readFile(CHANNELS_PATH, "utf-8"));
    PROFILE = new Map((cfg.channels || []).map((c) => [c.channelId, c.profil || {}]));
  } catch {
    // ohne Konfiguration gelten überall die Standardwerte
  }
}

function channelProfile(channelId) {
  return PROFILE.get(channelId) || {};
}

const BEARER_TOKEN = process.env.TMDB_BEARER_TOKEN;
const CANDIDATES_PATH = "data/candidates.json";
const MANUAL_MATCHES_PATH = "data/manual-matches.json";
// Treffer aus Wikidata (scripts/match-wikidata.js, seit 10.12.2026). Werden
// wie manuelle Overrides angewendet, aber mit matchSource "wikidata" -- damit
// gelten für sie alle Prüfungen (verify-plausibility.js), und eine Sperre in
// rejected-matches.json hat Vorrang.
const WIKIDATA_MATCHES_PATH = "data/wikidata-matches.json";
const OUT_MATCHED = "data/filme.json";
const OUT_UNMATCHED = "data/unmatched.json";
const OUT_DUPLICATES = "data/duplicates.json";
const ZURUECKGESTELLT_PATH = "data/zurueckgestellt.json"; // siehe absorb-unmatched.js
const ZURUECKGESTELLT_TAGE = 90;
const IGNORED_PATH = "data/ignored.json"; // manuell als "nicht auffindbar" markierte Videos (Review-Seite)
const KORREKTUREN_PATH = "data/titel-korrekturen.json"; // von Hand ermittelte Titel für Werbesatz-Videos

const TMDB_BASE = "https://api.themoviedb.org/3";
const DELAY_MS = process.env.TEST_OHNE_PAUSE ? 0 : 120; // kleine Pause zwischen Requests, um TMDB nicht zu stressen

if (!BEARER_TOKEN) {
  console.error("Fehler: TMDB_BEARER_TOKEN ist nicht gesetzt.");
  process.exit(1);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// -- Titel/Jahr aus der YouTube-Beschreibung extrahieren --

// Entfernt ein versehentlich mitgefangenes "(JAHR)" am Ende des Suchtexts --
// passiert, wenn Netzkino Originaltitel und Jahr in einer Zeile schreibt.
// "A Boy Called Sailboat (2018)" als TMDB-Suchtext ist etwas anderes als
// "A Boy Called Sailboat" mit Jahr als separatem Filter.
function stripTrailingYear(text) {
  return text.replace(/\s*\(\d{4}\)\s*$/, "").trim();
}

// extractPeople() steht seit 21.10.2026 in scripts/lib/namen.js.

// Manche (ältere) Netzkino-Beschreibungen nennen das Jahr nicht in Klammern
// direkt am Titel, sondern im Fließtext: "Actionthriller von X aus dem
// Jahr 2009." -- betrifft 538 Kandidaten, bisher komplett ungenutzt.
function extractProseYear(desc) {
  const m = desc.match(/aus dem Jahr\s+(\d{4})/i);
  return m ? m[1] : null;
}

// Viele Kanäle schreiben das Erscheinungsjahr direkt in den Videotitel:
//   "Morningstar (2024) [Western] | ..."
//   "Helden der Hölle (1988) [Action] [Kriegsfilm] | ..."
// Das ist ein sehr verlässliches Signal und war bisher komplett ungenutzt --
// betrifft allein bei den nicht zugeordneten Filmen 174 Fälle.
function extractTitleYear(title) {
  const t = title || "";
  // Drei Schreibweisen, in dieser Reihenfolge:
  //   "Morningstar (2024)"                    -- Jahr in Klammern
  //   "Ich heirate Herrn Direktor, 1960 | …"  -- Jahr mit Komma am Titelende
  //   "Seine Hoheit war ein Mädchen | 1954 |" -- Jahr als eigenes Segment
  // Die beiden letzten nutzt vor allem Heimatfilme. Ohne sie ging der Titel
  // samt ", 1960" an TMDB, und bei den oft mehrfach verfilmten Stoffen aus
  // den 40ern bis 60ern fehlte das Jahr als Beleg für die Zuordnung.
  const m =
    t.match(/\((19|20)(\d{2})\)/) ||
    t.match(/,\s*(19|20)(\d{2})\s*(?:\||$)/) ||
    t.match(/\|\s*(19|20)(\d{2})\s*(?:\||$)/);
  if (!m) return null;
  const jahr = m[1] + m[2];
  const aktuell = new Date().getFullYear();
  // Unplausible Jahre ignorieren (z.B. Zahlen, die zufällig wie ein Jahr
  // aussehen, aber Teil des Titels sind)
  if (parseInt(jahr, 10) < 1900 || parseInt(jahr, 10) > aktuell + 1) return null;
  return jahr;
}

// Ermittelt das Jahr aus allen verfügbaren Quellen, in absteigender
// Verlässlichkeit.
function resolveYear(desc, title) {
  return extractProseYear(desc) || extractTitleYear(title);
}

// Manche Kanäle (z.B. Kino Deutsch) nennen den Originaltitel nicht als eigene
// Zeile, sondern im Fließtext: "Der Swimmingpool (Originaltitel: La Piscine,
// 1969), das ikonische Psychodrama von ...". Ohne Bereinigung wurde der ganze
// Rest des Satzes zum Suchbegriff -- teils über 500 Zeichen, was TMDB mit
// Fehler 400 ablehnt. Normale Originaltitel-Zeilen bleiben unverändert.
function bereinigeOriginaltitel(roh) {
  const mitJahr = roh.match(/^(.{1,120}?),\s*((?:19|20)\d{2})\)/);
  if (mitJahr) return { titel: mitJahr[1].trim(), jahr: mitJahr[2] };
  const zu = roh.indexOf(")");
  if (zu > 0 && !roh.slice(0, zu).includes("(")) return { titel: roh.slice(0, zu).trim(), jahr: null };
  return { titel: roh, jahr: null };
}

function extractSearchInfo(video) {
  const desc = video.description || "";
  const fallbackQuery = primaryTitleSegment(video.title);
  const people = extractPeople(desc, video.title);

  // "Originaltitel:" (Netzkino & Co.) oder "Originalname Film:" (Free Films
  // Action) -- unterschiedliche Kanäle, gleiches Feld.
  let m = desc.match(/\(\s*(\d{4})\s*\)\s*[\r\n]+(?:Originaltitel|Originalname Film):\s*(.+?)\s*[\r\n]/);
  if (m) {
    return {
      year: m[1],
      query: stripTrailingYear(m[2].trim()),
      fallbackQuery,
      ...people,
      source: "originaltitel+jahr",
    };
  }

  m = desc.match(/(?:Originaltitel|Originalname Film):\s*(.+?)\s*[\r\n]/);
  if (m) {
    const contextEnd = desc.indexOf(m[0]) + 50;
    const yearMatch = desc.slice(0, contextEnd).match(/\((\d{4})\)/);
    const ot = bereinigeOriginaltitel(m[1].trim());
    return {
      year: ot.jahr || (yearMatch ? yearMatch[1] : resolveYear(desc, video.title)),
      query: stripTrailingYear(ot.titel),
      fallbackQuery,
      ...people,
      source: "originaltitel-ohne-jahr",
    };
  }

  return { year: resolveYear(desc, video.title), query: fallbackQuery, fallbackQuery, ...people, source: "titel-fallback" };
}

// Schneidet den Video-Titel am ersten "(" ODER "|" ab, je nachdem was zuerst
// kommt -- fängt sowohl Netzkinos "Titel (GENRE ganzer Film...)" als auch
// Comfy Movies' "Titel | Ganzer Film auf Deutsch" Format ab.
// Entfernt Genre-Marker in eckigen Klammern, die manche Kanäle in den Titel
// setzen: "Morningstar (2024) [Western] [Action] | ..." -- die stören sowohl
// die TMDB-Suche als auch die Segment-Zerlegung.
function stripGenreBrackets(text) {
  return (text || "").replace(/\[[^\]]{1,30}\]/g, " ").replace(/\s{2,}/g, " ").trim();
}

// Entfernt Emoji und Symbole am Titelanfang. Mehrere Kanäle stellen ihren
// Titeln solche Zeichen voran ("💀 Blind - Du bist niemals allein"). Als Teil
// des Suchbegriffs verhindern sie jeden Treffer bei TMDB.
function stripLeadingSymbols(text) {
  return (text || "")
    .replace(/^[^\p{L}\p{N}(]+/u, "")
    .trim();
}

// Entfernt ein mit Komma angehängtes Jahr am Titelende ("Der laufende Berg,
// 1941" -> "Der laufende Berg"). Das Jahr selbst wird separat über
// extractTitleYear() gewonnen und als Filter an TMDB übergeben.
function stripTrailingCommaYear(text) {
  return (text || "").replace(/,\s*(19|20)\d{2}\s*$/, "").trim();
}

function primaryTitleSegment(title) {
  const cleaned = stripLeadingSymbols(stripGenreBrackets(title));
  const candidates = ["(", "|"]
    .map((ch) => cleaned.indexOf(ch))
    .filter((i) => i !== -1);

  let segment = candidates.length === 0 ? cleaned : cleaned.slice(0, Math.min(...candidates));
  segment = segment.trim();

  // Absicherung: manche Titel beginnen mit einem Marker in Klammern
  // ("(x) The Binding (2016) ..."). Dann wäre das Segment leer und die
  // TMDB-Suche liefe mit leerem Suchbegriff ins Nichts. In dem Fall lieber
  // den Marker überspringen und danach erneut schneiden.
  if (segment.length < 2) {
    const ohneMarker = cleaned.replace(/^\s*\([^)]{0,12}\)\s*/, "").trim();
    const idx = ["(", "|"].map((ch) => ohneMarker.indexOf(ch)).filter((i) => i !== -1);
    segment = (idx.length === 0 ? ohneMarker : ohneMarker.slice(0, Math.min(...idx))).trim();
  }

  return stripTrailingCommaYear(segment || cleaned);
}

// -- Zusätzliche Such-Varianten für hartnäckige Fälle --

// "JET LI - Once Upon a Time in China & America" -> "Once Upon a Time in China & America"
// Netzkino stellt bei vielen Actionfilmen den Schauspielernamen in Großbuchstaben
// voran. Das killt die TMDB-Suche, weil der echte Titel dann nicht mehr vorne steht.
function stripActorPrefix(text) {
  const m = text.match(/^([A-ZÄÖÜ][A-ZÄÖÜ.\s]{1,40})\s+(?:ist|in|-)\s+(.+)$/);
  return m ? m[2].trim() : null;
}

// "Yi jiu si er / AT: Back to 1942" -> ["Yi jiu si er", "Back to 1942"]
// Netzkino gibt bei asiatischen Filmen manchmal Originalsprache + Alternativtitel
// getrennt durch "/" an. Der Alternativtitel (oft Englisch) ist bei TMDB meist
// deutlich eher zu finden als die romanisierte Originalsprache.
function splitSlashVariants(text) {
  if (!text.includes("/")) return [];
  return text
    .split("/")
    .map((s) => s.replace(/^\s*AT:\s*/i, "").trim())
    .filter(Boolean);
}

// Generische Füllwörter, die bei Comfy Movies nach einem "|" stehen können
// und selbst kein Suchbegriff sind (z.B. "Ganzer Film auf Deutsch").
const GENERIC_SEGMENT = /ganzer film|ganze filme|in voller l[äa]nge|kostenlos anschauen|^komplett/i;

// Reine Genre- und Gattungsbezeichnungen. Solche Wörter stehen bei vielen
// Kanälen als eigenes Segment im Titel ("... | Sandalenfilm auf Deutsch |
// Kriegsfilm") und sind als Suchbegriff wertlos bis schädlich: Eine Suche
// nach "Kriegsfilm" findet zuverlässig irgendeinen Film, der das Wort im
// Titel trägt -- und der hat mit dem gesuchten nichts zu tun.
const GENERIC_TERMS = new Set([
  "action", "actionfilm", "actionthriller", "abenteuer", "abenteuerfilm",
  "agentenfilm", "animation", "animationsfilm", "biografie", "doku",
  "dokumentarfilm", "dokumentation", "drama", "eastern", "endzeitfilm",
  "erotik", "familie", "familienfilm", "fantasy", "fantasyfilm", "film",
  "filmklassiker", "gangsterfilm", "giallo", "historienfilm", "horror",
  "horrorfilm", "katastrophenfilm", "kinderfilm", "klassiker", "komödie",
  "komoedie", "krimi", "kriminalfilm", "krieg", "kriegsdrama", "kriegsfilm",
  "kultfilm", "liebesdrama", "liebesfilm", "martial arts", "monumentalfilm",
  "musical", "mystery", "piratenfilm", "psychothriller", "ritterfilm",
  "romanze", "romantik", "sandalenfilm", "satire", "science fiction",
  "sci-fi", "scifi", "slasher", "spielfilm", "stummfilm", "thriller",
  "tierfilm", "western", "zombiefilm", "deutsch", "hd", "neu",
  "heimatfilm", "heimatfilme", "musikfilm", "jugendfilm", "kriminalkomödie",
]);

// Prüft, ob ein Suchbegriff ausschließlich aus solchen Allerweltsbegriffen
// besteht -- dann darf er gar nicht erst an TMDB geschickt werden.
function istGenerischerBegriff(q) {
  const norm = (q || "").toLowerCase().replace(/[^a-zäöüß0-9 -]/g, " ").replace(/\s{2,}/g, " ").trim();
  if (!norm) return true;
  if (GENERIC_TERMS.has(norm)) return true;
  // auch Kombinationen wie "Action Thriller" oder "Horror Film"
  const teile = norm.split(/\s+/);
  return teile.length <= 3 && teile.every((t) => GENERIC_TERMS.has(t));
}

// "Eisfieber: Eine Liebe im Schnee | Ice Castles (1978) | Ganzer Film..."
// -> ["Eisfieber: Eine Liebe im Schnee", "Ice Castles"]
// Comfy Movies schreibt bei manchen (oft älteren/US-)Filmen den echten
// englischen Originaltitel direkt hinter einem "|" -- der ist bei TMDB
// meist viel eher zu finden als der deutsche Verleihtitel davor.
// Normalisiert für den Vergleich mit dem Kanalnamen
function kanalNorm(s) {
  return (s || "").toLowerCase().replace(/[^a-z0-9äöüß]/g, "");
}

function splitPipeVariants(rawTitle, channelName) {
  if (!rawTitle.includes("|")) return [];
  const kanal = kanalNorm(channelName);
  return rawTitle
    .split("|")
    // Genre-Marker und Werbeklammern VOR dem Jahr entfernen: Aus "Arizona Kid
    // (1939) [Western]" wurde sonst der Suchbegriff "Arizona Kid (1939)
    // [Western]", weil das Jahr nicht am Ende stand -- TMDB fand nichts.
    .map((s) =>
      stripTrailingYear(
        stripGenreBrackets(s.trim())
          .replace(/\((?:[^)]*(?:ganzer|ganze|deutsch|kostenlos|voller länge|filme auf)[^)]*)\)/gi, " ")
          .replace(/\s{2,}/g, " ")
          .trim()
      )
    )
    .filter((s) => s && !GENERIC_SEGMENT.test(s))
    // Reine Jahreszahl als eigenes Segment ("Hurra! Ich bin Papa! | 1939 |")
    // ist ein Erscheinungsjahr, kein Titel. Als Suchbegriff fand "1939"
    // zuverlässig einen Film namens "1939" -- mit voller Punktzahl für die
    // Titelübereinstimmung. Das Jahr wird separat über extractTitleYear()
    // gewonnen und als Filter genutzt.
    .filter((s) => !/^(19|20)\d{2}$/.test(s))
    // Kanalname als Segment ("… | HeimatfilmeTV") ist ebenfalls kein Titel
    .filter((s) => {
      if (kanal.length < 4) return true;
      return !kanalNorm(s).startsWith(kanal);
    });
}

// "Shampoo: Das totale Liebeschaos!" -> "Shampoo"
// Niedrigste Priorität, weil ein Doppelpunkt auch mal echter Titelbestandteil
// sein kann -- wird deshalb erst probiert, wenn alles andere fehlschlägt.
function stripColonSubtitle(text) {
  if (!text) return null;
  const idx = text.indexOf(":");
  if (idx < 2) return null;
  const before = text.slice(0, idx).trim();
  return before.length >= 2 ? before : null;
}

// Mehrere Kanäle hängen Werbetext direkt an den Titel an, getrennt durch
// Gedankenstrich statt Klammer oder Pipe:
//   "Destroyer – mit Nicole Kidman & Sebastian Stan, ganzer Film auf Deutsch..."
//   "Fear of Rain - Die Angst in Dir – ganzer Film auf Deutsch kostenlos..."
// Ohne Bereinigung geht der komplette Werbetext als Suchbegriff an TMDB und
// liefert null Treffer.
//
// Bewusst NICHT an Kommata getrennt: deutsche Filmtitel enthalten häufig
// welche ("Der Spion, der niemals stirbt") -- die würden sonst verstümmelt.
// Der "mit Schauspieler, ..."-Fall wird trotzdem erfasst, weil das Segment
// nach dem Gedankenstrich mit "mit " beginnt.
const MARKETING_SEGMENT =
  /ganzer?\b|ganze\b|auf deutsch|kostenlos|\bin hd\b|voller länge|komplett|^mit\s|jetzt (an)?schauen/i;

function stripMarketingSuffix(title, channelName) {
  const parts = title.split(/\s*[–—|]\s+|\s+-\s+/);
  if (parts.length <= 1) return title.trim();
  const kanal = (channelName || "").toLowerCase().replace(/[^a-z0-9äöüß]/g, "");
  const clean = [];
  for (const p of parts) {
    if (MARKETING_SEGMENT.test(p)) break;
    const seg = p.trim();
    // Reine Jahreszahl und Kanalname sind kein Titelbestandteil und werden
    // übersprungen. Sonst entstand aus "Hurra! Ich bin Papa! | 1939 |
    // HeimatfilmeTV" der Titel "Hurra! Ich bin Papa! - 1939 - HeimatfilmeTV".
    // Nur NACHGESTELLTE Jahreszahlen überspringen -- eine führende gehört zum
    // Titel ("2047 - Sights of Death", "1945 - Frozen Front").
    if (clean.length > 0 && /^(19|20)\d{2}$/.test(seg)) continue;
    if (kanal.length >= 4) {
      const s = seg.toLowerCase().replace(/[^a-z0-9äöüß]/g, "");
      if (s.startsWith(kanal)) continue;
    }
    clean.push(seg);
  }
  return clean.length ? clean.join(" - ").trim() : title.trim();
}

// Letzter, bewusst aggressiver Versuch: nur das allererste Segment vor dem
// ersten Gedankenstrich/Bindestrich, unabhängig davon, ob ein späteres
// Segment als Werbetext erkannt wurde. Notwendig für Kanäle wie Moviedome,
// die GAR KEINE strukturierten Felder (kein "Originaltitel:", keine
// Klammer-Jahresangabe) verwenden, sondern reinen Fließtext:
//   "Valley of Love - Tal der Liebe - brillanter Spielfilm mit Gérard
//    Depardieu - Ganzer Film" -> "Valley of Love" (der echte Originaltitel)
// Ohne diesen Schritt bleibt selbst stripMarketingSuffix() an "Tal der
// Liebe" hängen, weil dieses Segment kein Werbe-Schlüsselwort enthält.
// Wird zuletzt eingereiht: alle spezifischeren Varianten werden immer zuerst
// probiert, das hier greift nur, wenn sonst nichts einen Treffer brachte.
function firstDashSegment(title) {
  const first = (title || "").split(/\s*[–—|]\s+|\s+-\s+/)[0];
  return first ? first.trim() : (title || "").trim();
}

// Zieht den echten Filmtitel aus reißerischen Videotiteln heraus. Zwei
// Muster, die mehrere Kanäle verwenden:
//
//   "... • HORROR FILM DEUTSCH: Das Ouija House"   -> nach dem Doppelpunkt
//   "Wow! Bester Rache-Thriller! (Ganzer Film: Galveston)" -> in der Klammer
//
// Ohne das landete die Werbeüberschrift als Filmtitel in der Bibliothek --
// und die TMDB-Suche lief mit einem Text, der den Filmnamen gar nicht enthält.
function titelAusWerbung(titel) {
  if (!titel) return null;

  // In Klammern hinter "Film:" bzw. "Ganzer Film:"
  let m = titel.match(/\((?:ganzer\s+)?film:\s*([^)]{2,70})\)/i);
  if (m) return m[1].trim();

  // Nach dem letzten Doppelpunkt, sofern davor Werbeformulierungen stehen
  m = titel.match(/^(?:.*(?:ganzer film|film deutsch|voller länge|kostenlos|auf deutsch)[^:]{0,25}):\s*(.{2,70})$/i);
  if (m) return m[1].trim();

  return null;
}


// Liest feste Titelzeilen aus der Beschreibung. Zwei Formen:
//
//   "DER VERLORENE ZUG (2022)"          -> ["DER VERLORENE ZUG"]
//      Netzkino, Dzango, Starkino u.a.: deutscher Verleihtitel mit Jahr
//
//   "Tornado (Cyclone, 1978)"           -> ["Tornado", "Cyclone"]
//      FFF Kino: deutscher Titel, Originaltitel und Jahr. Für diesen Kanal
//      die EINZIGE Quelle des Originaltitels -- ein Feld "Originaltitel:"
//      gibt es dort nicht.
//
// Streng definiert: Die ganze Zeile besteht nur aus Titel und GENAU EINEM
// Jahr. Jahresspannen ("Lederstrumpf (1994-1995)", eine Serie) und andere
// Klammerinhalte ("... (DDR)") fallen dadurch heraus, ebenso Zeilen mit
// Doppelpunkt ("Produktionsland/-jahr: DDR 1989", "Regie: ...").
function titelzeilenAusBeschreibung(desc) {
  const zeilen = (desc || "").split(/\n+/).map((z) => z.trim()).filter(Boolean);
  const gefunden = [];
  const pruefe = (t) => {
    const x = (t || "").trim();
    if (x.length < 2 || /https?:\/\/|#|:\s/.test(x)) return;
    if (istGenerischerBegriff(x)) return;
    gefunden.push(x);
  };
  for (const zeile of zeilen.slice(0, 8)) {
    let m = zeile.match(/^([^()]{2,70}?)\s*\(([^(),]{2,70}?),\s*(19|20)\d{2}\)$/);
    if (m) { pruefe(m[1]); pruefe(m[2]); break; }
    m = zeile.match(/^([^()]{2,70}?)\s*\((19|20)\d{2}\)$/);
    if (m) { pruefe(m[1]); break; }
  }
  return gefunden;
}

// Baut eine deduplizierte, priorisierte Liste an Suchbegriffen aus allen
// bekannten Varianten (Originaltitel, bereinigter YouTube-Titel, und deren
// Ableitungen).
const MAX_SUCHBEGRIFF = 150;

// "EIN UNGLEICHES PAAR mit Michael Douglas"            -> "EIN UNGLEICHES PAAR"
// "Tourist Trap #ganzerfilm #halloween"                -> "Tourist Trap"
// Gefunden am 13.11.2026 bei STUDIOCANAL Germany (Star hinter dem Titel) und
// Pandastorm Pictures (Hashtags mitten im Titel). Der Star muss aus Vor- und
// Nachname bestehen, sonst würde "Tanz mit Laura" zu "Tanz". Ein Hashtag am
// Titelanfang bleibt ("#Roxy" ist ein Filmtitel).
function ohneHashtagUndStar(text) {
  if (!text) return null;
  let t = text.replace(/\s#[\p{L}\d_]+/gu, " ");
  t = t.replace(/\s+mit\s+\p{Lu}[\p{L}.'-]+\s+\p{Lu}[\p{L}.'-]+.*$/u, "");
  t = t.replace(/\s{2,}/g, " ").replace(/[\s\-–|]+$/, "").trim();
  return t.length >= 2 && t !== text.trim() ? t : null;
}

// -- Kopfzeilen-Kanäle (seit 04.12.2026) --
//
// Bei Kanälen wie CinemaLegenden ist der Videotitel ein Werbesatz ("Er musste
// eine Tasche mit illegaler Ware transportieren ...") und der Film heißt so
// wie die erste Beschreibungszeile ("Glassland"). Bisher wurde mit dem
// Werbesatz zuerst gesucht, die Kopfzeile kam erst ganz am Schluss -- und die
// Ein-Wort-Regel verglich den Treffer mit dem Werbesatz und lehnte ab. Jetzt
// wird für diese Kanäle zuerst mit der Kopfzeile gesucht, in bereinigten
// Varianten, und die Belegregeln beziehen sich auf die Kopfzeile.
//
// Varianten (Beispiele aus den Daten):
//   "Ready 2 Die (DE)"                        -> "Ready 2 Die"
//   "DANGEROUS MAN, A (Leonine)"              -> "A Dangerous Man"
//   "Man Inside, The"                         -> "The Man Inside"
//   "Exorcism in Utero (Exorcismo En El Vientre)" -> beide Titel
//   "Payroll - Korrupt bis in den Tod"        -> zusätzlich "Payroll"
function kopfzeilenVarianten(kopf) {
  if (!kopf) return [];
  const varianten = [];
  const add = (q) => {
    const t = (q || "").replace(/\s{2,}/g, " ").trim();
    if (t.length >= 2 && !varianten.includes(t)) varianten.push(t);
  };
  const artikelVorn = (t) => {
    const m = t.match(/^(.+?),\s*(The|A|An|Der|Die|Das|Ein|Eine|Le|La|Les|Il|El)$/i);
    return m ? `${m[2]} ${m[1]}` : t;
  };
  // Klammer am Ende: Länderkürzel/Verleih fallen weg, ein Alternativtitel
  // (mind. zwei Wörter) wird zusätzlich gesucht
  let kern = kopf;
  let alternativ = null;
  const kl = kopf.match(/^(.+?)\s*\(([^()]+)\)\s*$/);
  if (kl) {
    kern = kl[1];
    if (kl[2].trim().split(/\s+/).length >= 2) alternativ = kl[2].trim();
  }
  kern = artikelVorn(kern.trim());
  add(kern);
  if (alternativ) add(artikelVorn(alternativ));
  // Untertitel hinter " - " abtrennen
  const teil = kern.split(/\s+[-–—]\s+/)[0];
  if (teil !== kern) add(teil);
  return varianten;
}

function kopfzeileFuer(video) {
  if (!KOPFZEILEN_KANAELE.has(video.channelName)) return null;
  return kopfzeileAusBeschreibung(video.description, video.title);
}

function buildQueryCandidates(info, video) {
  const candidates = [];
  const seen = new Set();
  const add = (q) => {
    if (!q) return;
    // Zentrale Sperre: Allerweltsbegriffe kommen gar nicht erst als
    // Suchbegriff in Frage, egal aus welcher Zerlegung sie stammen.
    if (istGenerischerBegriff(q)) return;
    // Ein Begriff ohne Buchstaben (nur Jahreszahl, nur Nummer) ist nie ein
    // brauchbarer Suchbegriff: TMDB liefert darauf beliebige Filme, deren
    // Titel nach Normalisierung ebenfalls nur aus Ziffern besteht (nicht-
    // lateinische Schriften fallen weg). So entstand am 10.10. "2019" ->
    // "착한처제 2019" als "exakter" Treffer.
    if (!/[a-z]/.test(normalizeTitle(q))) return;
    // Sicherheitsnetz: Kein echter Filmtitel ist so lang. Solche Begriffe
    // stammen aus mitgefangenem Fließtext; TMDB lehnt über 500 Zeichen ab.
    if (q.length > MAX_SUCHBEGRIFF) return;
    const key = q.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(q);
  };

  const profil = channelProfile(video.channelId);

  // Kopfzeilen-Kanäle: die Kopfzeile ist der Filmtitel, der Videotitel ein
  // Werbesatz -- also zuerst mit ihr suchen (siehe kopfzeilenVarianten).
  kopfzeilenVarianten(kopfzeileFuer(video)).forEach(add);

  // Werbetitel zuerst: Steht der echte Name erkennbar im Videotitel, ist er
  // die verlässlichste Quelle -- verlässlicher als der Rest des Titels.
  add(titelAusWerbung(video.title));

  // Filmtitel hinter einem Vorsatz aus Star, Genre oder Werbesatz
  // ("Roy Rogers | Arizona Kid (1939) [Western]" -> "Arizona Kid"). Steht
  // vorn, weil der übliche erste Suchbegriff hier nur der Vorsatz ist. Gilt
  // auch für Comfy Movies: Dort ist der Teil hinter "|" der Originaltitel --
  // als Suchbegriff mit Jahr genau richtig, nur nicht als angezeigter Titel.
  const vorsatz = titelHinterVorsatz(video.title, {});
  if (vorsatz) add(vorsatz.titel);

  add(info.query);
  add(stripActorPrefix(info.query));
  splitSlashVariants(info.query).forEach(add);

  if (info.fallbackQuery) {
    add(info.fallbackQuery);
    add(stripActorPrefix(info.fallbackQuery));
    splitSlashVariants(info.fallbackQuery).forEach(add);
  }

  // Weitere Titelsegmente hinter einem Strich sind NUR bei manchen Anbietern
  // alternative Filmtitel (Comfy Movies etwa schreibt dort den englischen
  // Originaltitel). Bei anderen -- Artflix, Bigtime, FFF Kino -- stehen dort
  // ausschließlich Genre- und Werbeangaben, die als Suchbegriff in die Irre
  // führen. Das steuert das Anbieter-Profil in config/channels.json.
  if (profil.pipeAlsTitelvariante !== false) {
    splitPipeVariants(video.title, video.channelName).forEach(add);
  }

  // Werbetext-bereinigte Varianten. Bewusst NACH den bisherigen Varianten
  // eingereiht und nicht als deren Ersatz: Filme, die mit ihrem bisherigen
  // Suchbegriff schon sicher gefunden werden, brechen die Suche vorher ab
  // und bleiben damit unverändert.
  add(stripMarketingSuffix(info.fallbackQuery || ""));
  add(stripMarketingSuffix(video.title, video.channelName));

  // Zuletzt: Doppelpunkt-Untertitel abtrennen, niedrigste Priorität
  add(stripColonSubtitle(info.fallbackQuery));
  add(stripColonSubtitle(info.query));

  // Kurze Kopfzeile der Beschreibung -- greift bei Kanälen, deren Videotitel
  // gar keinen Filmnamen enthält. Bewusst weit hinten eingereiht, damit sie
  // bestehende, funktionierende Zuordnungen nicht verdrängt.
  if (KOPFZEILEN_KANAELE.has(video.channelName)) {
    add(kopfzeileAusBeschreibung(video.description, video.title));
  }

  // Feste Titelzeile "TITEL (JAHR)" -- gilt für alle Kanäle, weil sie so
  // streng definiert ist, dass sie keine Werbung oder Überschriften erfasst.
  titelzeilenAusBeschreibung(video.description).forEach(add);

  // Ohne Hashtags und ohne angehängten Star ("... mit Michael Douglas").
  // Weit hinten, damit bestehende Zuordnungen unverändert bleiben.
  add(ohneHashtagUndStar(info.fallbackQuery));
  add(ohneHashtagUndStar(firstDashSegment(video.title)));

  // Allerletzter Versuch, bevor aufgegeben wird: reines Erst-Segment
  add(firstDashSegment(video.title));

  return candidates;
}

// Normalisiert einen Titel für den Exakt-Vergleich (Groß/Klein, Akzente,
// Satzzeichen spielen dabei keine Rolle).
function normalizeTitle(s) {
  return (s || "")
    .toLowerCase()
    // ß vor der Zeichenbereinigung zu "ss" auflösen -- sonst würde es
    // ersatzlos wegfallen ("muß" -> "mu") und wäre nicht mehr mit der
    // Schreibweise "muss" vergleichbar. Betrifft viele deutsche Titel.
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

async function tmdbSearch(query, year) {
  const params = new URLSearchParams({ query, language: "de-DE", include_adult: "false" });
  if (year) params.set("primary_release_year", year);

  const res = await fetch(`${TMDB_BASE}/search/movie?${params}`, {
    headers: { Authorization: `Bearer ${BEARER_TOKEN}`, accept: "application/json" },
  });

  if (res.status === 429) {
    await sleep(1000);
    return tmdbSearch(query, year);
  }
  if (!res.ok) {
    throw new Error(`TMDB Fehler ${res.status}: ${await res.text()}`);
  }

  const json = await res.json();
  return json.results || [];
}

// -- Bewertung eines einzelnen TMDB-Suchtreffers --
//
// Der frühere Ansatz nahm blind results[0] -- die Reihenfolge von TMDB
// richtet sich aber nach Popularität, nicht nach Passgenauigkeit. Dadurch
// gewannen z.B. obskure gleichnamige Kurzfilme gegen den gesuchten Spielfilm.
// Stattdessen bewerten wir JEDEN Treffer und nehmen den besten.
// Wörter des Videotitels (erstes Segment vor Klammer/Pipe), die weder im
// Suchbegriff noch im gefundenen TMDB-Titel/Originaltitel vorkommen.
function fehlendeTitelWoerter(videoTitel, query, r) {
  const hay = normalizeTitle(`${query} ${r.title} ${r.original_title || ""}`);
  const kern = normalizeTitle(stripMarketingSuffix(primaryTitleSegment(videoTitel || "")));
  return bedeutungsWoerter(kern).filter((w) => !hay.includes(w) && !istGenerischerBegriff(w));
}

// Videolänge in Minuten aus "PT1H44M32S".
function videoMinuten(dauer) {
  const x = (dauer || "").match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!x) return 0;
  return (+x[1] || 0) * 60 + (+x[2] || 0) + (+x[3] || 0) / 60;
}

async function fetchRuntime(tmdbId) {
  const res = await fetch(`${TMDB_BASE}/movie/${tmdbId}`, {
    headers: { Authorization: `Bearer ${BEARER_TOKEN}`, accept: "application/json" },
  });
  if (res.status === 429) {
    await sleep(1000);
    return fetchRuntime(tmdbId);
  }
  if (!res.ok) return 0;
  const json = await res.json();
  return Number.isFinite(json.runtime) ? json.runtime : 0;
}

// Artikel und Füllwörter zählen beim Wortvergleich nicht -- "The Family"
// gegen "The Boss Baby: Family Business" hatte sonst zwei von zwei Treffern.
const FUELLWOERTER = new Set("the a an of and der die das ein eine und von le la les el los las il un une il lo".split(" "));

function bedeutungsWoerter(n) {
  return n.split(" ").filter((w) => w.length > 2 && !FUELLWOERTER.has(w));
}

function scoreResult(r, query, expectedYear) {
  const nq = normalizeTitle(query);
  const nt = normalizeTitle(r.title);
  const no = normalizeTitle(r.original_title || "");
  let score = 0;
  let exactTitle = false;

  // 1. Titel
  // Exakt nur, wenn der verglichene TMDB-Titel nach Normalisierung noch
  // Buchstaben enthält -- sonst "stimmt" jeder koreanische oder chinesische
  // Titel mit Jahreszahl mit dem Suchbegriff "2019" überein.
  if (nq && /[a-z]/.test(nq) && (nt === nq || no === nq)) {
    score += 100;
    exactTitle = true;
  } else {
    const qTokens = bedeutungsWoerter(nq);
    if (qTokens.length) {
      const hay = nt + " " + no;
      const hits = qTokens.filter((w) => hay.includes(w)).length;
      // Deckung in beide Richtungen: Ein Suchbegriff, der nur einen Teil des
      // TMDB-Titels abdeckt ("Family" in "Boss Baby Family Business"), ist
      // kein guter Treffer, auch wenn alle seine Wörter vorkommen.
      const tTokens = bedeutungsWoerter(nt.length >= no.length ? no || nt : nt);
      const deckung = tTokens.length ? Math.min(1, qTokens.length / tTokens.length) : 1;
      score += (hits / qTokens.length) * 55 * Math.sqrt(deckung);
    }
  }

  // 2. Jahr
  if (expectedYear) {
    const ry = parseInt((r.release_date || "").slice(0, 4), 10);
    if (ry) {
      const diff = Math.abs(ry - parseInt(expectedYear, 10));
      // Exakter Titel UND passendes Jahr ist der stärkste Beleg, den eine
      // Suche liefern kann -- stärker als jede Popularität. Der Bonus sorgt
      // dafür, dass ein unbekannter Film mit null Bewertungen ("The Family",
      // 2021) nicht gegen einen Blockbuster mit Teil-Übereinstimmung verliert.
      if (exactTitle && diff <= 1) score += 30;
      if (diff === 0) score += 45;
      else if (diff <= 1) score += 35;
      else if (diff <= 3) score += 18;
      else if (diff <= 10) score -= 12;
      else score -= 35;
    } else {
      score -= 10;
    }
  }

  // 3. Substanz des Datensatzes. Ein Film, der auf einem lizenzierten
  // Kanal ausgewertet wird, hat bei TMDB praktisch immer Bewertungen,
  // Genres und eine Beschreibung. Leere Datensätze (Festivalmitschnitte,
  // Kurzfilme, Namensdubletten) sind fast nie der gesuchte Film -- genau
  // die haben früher die falschen Treffer verursacht.
  const votes = r.vote_count || 0;
  if (votes >= 50) score += 18;
  else if (votes >= 10) score += 12;
  else if (votes >= 1) score += 5;
  else score -= 25;

  score += (r.genre_ids || []).length > 0 ? 8 : -15;
  score += (r.overview || "").trim() ? 8 : -15;
  score += Math.min(r.popularity || 0, 30) * 0.25;

  return { score, exactTitle };
}

// Holt die Besetzung eines TMDB-Films, um sie gegen die Namen aus der
// YouTube-Beschreibung abzugleichen. Wird nur bei unklaren Fällen aufgerufen.
async function fetchTmdbPeople(tmdbId) {
  const res = await fetch(`${TMDB_BASE}/movie/${tmdbId}/credits`, {
    headers: { Authorization: `Bearer ${BEARER_TOKEN}`, accept: "application/json" },
  });
  if (res.status === 429) {
    await sleep(1000);
    return fetchTmdbPeople(tmdbId);
  }
  if (!res.ok) return { cast: [], directors: [] };
  const json = await res.json();
  return {
    cast: (json.cast || []).slice(0, 15).map((c) => normalizeTitle(c.name)),
    directors: (json.crew || []).filter((c) => c.job === "Director").map((c) => normalizeTitle(c.name)),
  };
}

// Wie viele der in der Beschreibung genannten Personen tauchen bei TMDB auf?
// Abgleich in scripts/lib/namen.js: Nachname allein reicht nur, wenn der
// Vorname nicht widerspricht ("Rob Freeman" ist nicht Martin Freeman).
function personOverlap(expectedNames, tmdbNames) {
  return personenAnteil(expectedNames, tmdbNames);
}

const MAX_VERWORFEN = 3; // ab so vielen verworfenen Zuordnungen nur noch mit hartem Beleg
const CONFIDENT_SCORE = 140; // ab hier ist der Treffer so klar, dass wir aufhören zu suchen
const MIN_ACCEPT_SCORE = 45; // darunter lieber gar kein Treffer als ein falscher

// Unterhalb dieses Werts reicht die Bewertung allein nicht aus. Ein schwacher
// Treffer entsteht typischerweise durch zufällige Wortüberschneidung -- etwa
// als der Suchbegriff "Verloren Alles" (aus einem reißerischen Videotitel
// ohne echten Filmnamen) auf "Detox: Wenn du alles verloren hast" traf.
// Die Bewertung schlicht anzuheben wäre falsch: Auch richtige Treffer landen
// hier unten, wenn deutscher und Originaltitel weit auseinanderliegen
// ("Winter in Wartime" -> "Mein Kriegswinter"). Der Unterschied ist nicht die
// Höhe der Bewertung, sondern ob es einen UNABHÄNGIGEN Beleg gibt.
const BELEG_NOETIG_UNTER = 90;

// Gibt es außer der reinen Textähnlichkeit noch einen zweiten, unabhängigen
// Hinweis darauf, dass die Zuordnung stimmt?
// Ab wie vielen Jahren Abweichung das Jahr der Zuordnung widerspricht.
// Bewusst nicht kleiner: "Ein Herz schlägt für Dich" wurde 1944 gedreht und
// kam erst 1949 ins Kino -- 5 Jahre Abstand bei richtiger Zuordnung.
const JAHR_WIDERSPRUCH_AB = 6;

function hatUnabhaengigenBeleg(best, info) {
  if (best.personConfirmed) return true; // Besetzung/Regie bestätigt

  const trefferJahr = parseInt((best.r.release_date || "").slice(0, 4), 10);
  const erwartet = parseInt(info.year, 10);
  const jahrBekannt = Number.isFinite(trefferJahr) && Number.isFinite(erwartet);

  // Widerspricht das Jahr deutlich, ist auch ein exakter Titel kein Beleg --
  // es ist dann ein gleichnamiger anderer Film. So entstanden "Der Filou" mit
  // Oliver Hardy (1925) -> Film von 1974, "Duell am Wind River" (1958) ->
  // "Wind River" (2017), "The Three Stooges" (1936) -> Film von 2012.
  if (jahrBekannt && Math.abs(trefferJahr - erwartet) >= JAHR_WIDERSPRUCH_AB) return false;

  if (best.exactTitle) return true; // Titel stimmt exakt (nach Normalisierung)
  if (jahrBekannt && trefferJahr === erwartet) return true; // Jahr stimmt genau

  return false;
}

// zusatzBegriffe: weitere Suchbegriffe, die ganz hinten angehängt werden --
// wird nur von der Nachsuche für übernommene YouTube-Filme genutzt (dort ist
// der bereits bereinigte Bibliothekstitel ein guter letzter Versuch). Im
// normalen Lauf ist die Liste leer und das Verhalten unverändert.
// vorgabe (nur Nachsuche mit von Hand ermitteltem Titel): { titel, jahr }
// ersetzt den Hauptsuchbegriff und -- falls angegeben -- das Jahr. Der Titel
// wird als eigene Zeile gesetzt statt in die Beschreibung geschrieben, denn
// ein vorangestelltes "(2019)" wurde am 10.10. bei Kopfzeilen-Kanälen zur
// Kopfzeile und damit zum Suchbegriff "2019" -- mit exaktem Treffer auf
// einen koreanischen Film, dessen Titel nach Normalisierung nur noch "2019"
// lautete.
async function findBestMatch(video, zusatzBegriffe = [], vorgabe = null) {
  const info = extractSearchInfo(video);
  if (vorgabe) {
    info.query = vorgabe.titel;
    if (vorgabe.jahr) info.year = String(vorgabe.jahr);
    info.source = "korrektur";
  }
  const queryCandidates = buildQueryCandidates(info, video);
  for (const z of zusatzBegriffe) {
    if (!z || istGenerischerBegriff(z) || z.length > MAX_SUCHBEGRIFF || !/[a-z]/.test(normalizeTitle(z))) continue;
    if (queryCandidates.some((q) => q.toLowerCase() === z.toLowerCase())) continue;
    queryCandidates.push(z);
  }

  // Alle gefundenen Filme sammeln (nach tmdbId dedupliziert, bester Wert
  // gewinnt) -- damit steht am Ende eine Rangliste zur Verfügung und nicht
  // nur ein einzelner Favorit.
  const scored = new Map();

  for (const q of queryCandidates) {
    const yearAttempts = info.year ? [true, false] : [false];

    for (const useYear of yearAttempts) {
      const results = await tmdbSearch(q, useYear ? info.year : null);
      await sleep(DELAY_MS);
      if (results.length === 0) continue;

      // ALLE Treffer bewerten, nicht nur den ersten
      for (const r of results.slice(0, 10)) {
        // Bereits als falsch erkannte Zuordnung für genau dieses Video
        if (istGesperrt(video.videoId, r.id)) continue;
        // Film erschien über ein Jahr NACH dem Upload -> kann es nicht sein
        if (erschienNachUpload(r.release_date, video.publishedAt)) continue;
        const { score, exactTitle } = scoreResult(r, q, info.year);
        const vorher = scored.get(r.id);
        if (!vorher || score > vorher.score) {
          scored.set(r.id, { r, score, exactTitle, query: q });
        }
      }
    }

    const bisherBester = [...scored.values()].sort((a, b) => b.score - a.score)[0];
    if (bisherBester && bisherBester.score >= CONFIDENT_SCORE) break; // eindeutig
  }

  if (scored.size === 0) {
    return { match: null, info, reason: "kein TMDB-Treffer" };
  }

  let rangliste = [...scored.values()].sort((a, b) => b.score - a.score);
  let best = rangliste[0];
  let personNote = null;

  // Bei unklarer Lage: Besetzung/Regie gegen TMDB abgleichen -- und zwar für
  // die drei besten Kandidaten, nicht nur für den Favoriten. Sonst würde ein
  // falscher Treffer zwar abgewertet, der richtige aber nie gefunden (z.B.
  // "Night Moves": ohne Vergleich gewinnt die bekanntere Fassung von 1975,
  // obwohl im Titel Jesse Eisenberg steht, der in der von 2013 spielt).
  const hasPeople = info.cast.length > 0 || info.directors.length > 0;
  if (hasPeople && best.score < CONFIDENT_SCORE) {
    for (const kandidat of rangliste.slice(0, 3)) {
      const tmdbPeople = await fetchTmdbPeople(kandidat.r.id);
      await sleep(DELAY_MS);
      const castHit = personOverlap(info.cast, tmdbPeople.cast);
      const dirHit = personOverlap(info.directors, tmdbPeople.directors);

      if ((castHit !== null && castHit >= 0.34) || (dirHit !== null && dirHit >= 0.5)) {
        kandidat.score += 60;
        kandidat.personConfirmed = true;
      } else if (castHit === 0 || dirHit === 0) {
        kandidat.score -= 40;
      }
    }

    rangliste = rangliste.sort((a, b) => b.score - a.score);
    best = rangliste[0];
    personNote = best.personConfirmed
      ? "Besetzung/Regie stimmen mit den Angaben im Video überein"
      : "Besetzung/Regie konnten nicht bestätigt werden -- bitte prüfen";
  }

  // Ein-Wort-Suchbegriff aus einem längeren Videotitel ("Hercules" aus
  // "Hercules - Die grosse Schlacht um Hellas", "Haie" aus "Haie - Tödlich
  // und Schnell"): Der Rest des Titels fehlt im Treffer -- dann ist es fast
  // immer ein anderer, bekannterer Film gleichen Namens. Akzeptiert nur mit
  // Jahr oder Besetzung als Beleg.
  // Kopfzeilen-Kanäle: Maßstab ist die Kopfzeile, nicht der Werbesatz im
  // Videotitel. Sonst "fehlte" bei "Glassland" der halbe Werbesatz im Treffer.
  const kopf = kopfzeileFuer(video);
  const ausKopfzeile = !!kopf && kopfzeilenVarianten(kopf).some((v) => v.toLowerCase() === best.query.toLowerCase());
  if (ausKopfzeile && !best.personConfirmed) {
    const trefferJahr = parseInt((best.r.release_date || "").slice(0, 4), 10);
    const jahrOk = info.year && trefferJahr && Math.abs(trefferJahr - parseInt(info.year, 10)) <= 1;
    if (!jahrOk) {
      const topCandidate = { id: best.r.id, title: best.r.title, release_date: best.r.release_date };
      // Nennt das Video ein Jahr und passt es nicht (mehr als 1 Jahr Abstand,
      // sonst wären wir nicht hier), wird nicht über die Laufzeit angenommen
      // -- strenger als die allgemeine Regel (ab 6 Jahren), weil die Laufzeit
      // allein ein schwacher Beleg ist. Gefunden in der Gegenprobe am 04.12.:
      // "Das Ouija Experiment 6" (Video 2011, TMDB 2015).
      if (info.year && trefferJahr) {
        return { match: null, info, reason: `Titel aus der Beschreibung, aber Jahr widerspricht (Video ${info.year}, TMDB ${trefferJahr})`, topCandidate };
      }
      // Ein-Wort-Titel ("Rosie", "Rain", "Sappho"): Titel und Laufzeit passten
      // bei der Handprüfung am 03.12. auch bei falschen Filmen -- ohne Jahr
      // oder Besetzung nicht annehmen.
      if (bedeutungsWoerter(normalizeTitle(best.query)).length <= 1) {
        return { match: null, info, reason: `Ein-Wort-Titel "${best.query}" aus der Beschreibung ohne Jahr/Besetzung`, topCandidate };
      }
      // Mehrere Wörter: exakter Titel, alle Wörter der Kopfzeile im TMDB-Titel
      // und Laufzeit auf 5 Minuten -- und zwar bei GENAU EINEM Film. Passen
      // mehrere gleichnamige ("Sleeping Beauty" gibt es oft), bleibt es offen.
      // "Alle Wörter", weil "exakt" nur zum Suchbegriff gilt und der eine
      // gekürzte Variante sein kann ("Payroll" aus "Payroll - Korrupt bis in
      // den Tod"); dann zählt die volle Kopfzeile oder ihr Alternativtitel.
      const vmin = videoMinuten(video.duration);
      const varianten = kopfzeilenVarianten(kopf);
      const vollTitel = varianten[0];
      const ganzeTitel = [vollTitel, ...varianten.slice(1).filter((v) => !vollTitel.toLowerCase().startsWith(v.toLowerCase()))];
      const alleWoerter = (k) => {
        const tw = normalizeTitle(`${k.r.title} ${k.r.original_title || ""}`).split(" ");
        return ganzeTitel.some((v) => bedeutungsWoerter(normalizeTitle(v)).every((w) => tw.includes(w)));
      };
      const exakteKandidaten = rangliste.filter((k) => k.exactTitle && alleWoerter(k)).slice(0, 4);
      if (exakteKandidaten.length === 0) {
        return { match: null, info, reason: `Titel aus der Beschreibung ("${vollTitel}") nicht exakt und vollständig bei TMDB, ohne Jahr/Besetzung`, topCandidate };
      }
      for (const k of exakteKandidaten) {
        if (!k.runtime) {
          k.runtime = await fetchRuntime(k.r.id);
          await sleep(DELAY_MS);
        }
      }
      const passend = exakteKandidaten.filter((k) => vmin >= 60 && k.runtime >= 60 && Math.abs(k.runtime - vmin) <= 5);
      if (passend.length !== 1) {
        return {
          match: null,
          info,
          reason:
            passend.length === 0
              ? `Titel aus der Beschreibung exakt, aber Laufzeit passt nicht (TMDB ${exakteKandidaten.map((k) => k.runtime).join("/")} min, Video ${Math.round(vmin)} min)`
              : `Titel aus der Beschreibung passt zu ${passend.length} gleichnamigen Filmen mit ähnlicher Laufzeit`,
          topCandidate,
        };
      }
      const gewaehltJahr = parseInt((passend[0].r.release_date || "").slice(0, 4), 10);
      if (info.year && gewaehltJahr && Math.abs(gewaehltJahr - parseInt(info.year, 10)) > 1) {
        return { match: null, info, reason: `Titel aus der Beschreibung, aber Jahr widerspricht (Video ${info.year}, TMDB ${gewaehltJahr})`, topCandidate };
      }
      best = passend[0];
      best.laufzeitBeleg = true;
    }
  }

  const restWoerter = fehlendeTitelWoerter(ausKopfzeile ? kopf : info.fallbackQuery || video.title, best.query, best.r);
  if (!ausKopfzeile && bedeutungsWoerter(normalizeTitle(best.query)).length <= 1 && restWoerter.length >= 2 && !best.personConfirmed) {
    const trefferJahr = parseInt((best.r.release_date || "").slice(0, 4), 10);
    const jahrOk = info.year && trefferJahr && Math.abs(trefferJahr - parseInt(info.year, 10)) <= 1;
    if (!jahrOk) {
      return {
        match: null,
        info,
        reason: `Ein-Wort-Suchbegriff "${best.query}" ohne Jahr/Besetzung -- Rest des Titels ("${restWoerter.join(" ")}") fehlt im Treffer`,
        topCandidate: { id: best.r.id, title: best.r.title, release_date: best.r.release_date },
      };
    }
  }

  // Mehrdeutiger Titel: mehrere Filme heißen exakt so ("Das Dschungelbuch"
  // 1942/1967/1994/2016) und das Video nennt kein Jahr. Dann entscheidet die
  // Laufzeit -- das einzige Merkmal, das das Video verlässlich mitbringt.
  let mehrdeutigNote = null;
  let mehrdeutigOffen = false;
  const exakte = rangliste.filter((k) => k.exactTitle);
  // Über die Kopfzeile belegte Treffer haben die Mehrdeutigkeit schon oben
  // geprüft (genau ein gleichnamiger Film mit passender Laufzeit).
  if (exakte.length >= 2 && !info.year && !best.personConfirmed && !best.laufzeitBeleg) {
    const vmin = videoMinuten(video.duration);
    if (vmin >= 40) {
      for (const k of exakte.slice(0, 4)) {
        k.runtime = await fetchRuntime(k.r.id);
        await sleep(DELAY_MS);
      }
      const passend = exakte.filter((k) => k.runtime >= 40 && Math.abs(k.runtime - vmin) <= 8);
      if (passend.length >= 1) {
        // Der mit der geringsten Abweichung gewinnt; passen mehrere, bleibt
        // es unsicher ("mittel") und steht so im Hinweis.
        passend.sort((a, b) => Math.abs(a.runtime - vmin) - Math.abs(b.runtime - vmin) || b.score - a.score);
        best = passend[0];
        mehrdeutigNote = `Mehrdeutiger Titel (${exakte.length} Filme) -- Laufzeit entschied: TMDB ${best.runtime} min, Video ${Math.round(vmin)} min`;
        if (passend.length >= 2) {
          mehrdeutigOffen = true;
          mehrdeutigNote += ` (auch möglich: ${passend.slice(1).map((k) => `${k.r.title} ${(k.r.release_date || "").slice(0, 4)}, ${k.runtime} min`).join("; ")})`;
        }
      } else {
        mehrdeutigOffen = true;
        mehrdeutigNote = `Mehrdeutiger Titel (${exakte.length} Filme), Laufzeit passt zu keinem (Video ${Math.round(vmin)} min) -- bitte prüfen`;
      }
    }
  }

  if (best.score < MIN_ACCEPT_SCORE) {
    return {
      match: null,
      info,
      reason: `Kein ausreichend plausibler Treffer (bester Wert ${Math.round(best.score)})`,
      topCandidate: { id: best.r.id, title: best.r.title, release_date: best.r.release_date },
    };
  }

  // Schwacher Treffer ohne zweiten, unabhängigen Beleg wird nicht übernommen.
  // Besser gar keine Zuordnung (der Film wird dann später mit seinen
  // YouTube-Angaben aufgenommen) als ein plausibel aussehender Fehltreffer,
  // der mit falschem Titel, Poster und Beschreibung in der Bibliothek landet.
  if (best.score < BELEG_NOETIG_UNTER && !hatUnabhaengigenBeleg(best, info)) {
    return {
      match: null,
      info,
      reason: `Schwache Übereinstimmung (Wert ${Math.round(best.score)}) ohne Bestätigung durch Titel, Jahr oder Besetzung`,
      topCandidate: { id: best.r.id, title: best.r.title, release_date: best.r.release_date },
    };
  }

  // Konfidenz ergibt sich jetzt aus der Bewertung, nicht mehr nur aus der
  // Herkunft des Suchbegriffs.
  let confidence;
  if (best.score >= CONFIDENT_SCORE || best.personConfirmed) confidence = "hoch";
  else if (best.score >= 95) confidence = "mittel";
  else confidence = "niedrig";
  if (mehrdeutigOffen && confidence === "hoch") confidence = "mittel";
  if (best.laufzeitBeleg && confidence === "hoch") confidence = "mittel";

  const notes = [];
  if (personNote) notes.push(personNote);
  if (mehrdeutigNote) notes.push(mehrdeutigNote);
  if (best.laufzeitBeleg) notes.push(`Titel aus der Beschreibung, belegt durch Laufzeit (TMDB ${best.runtime} min)`);
  if (info.year) {
    const ry = (best.r.release_date || "").slice(0, 4);
    if (ry && Math.abs(parseInt(ry, 10) - parseInt(info.year, 10)) > 1) {
      notes.push(`Jahr weicht ab: erwartet ${info.year}, TMDB ${ry}`);
    }
  }
  if (confidence !== "hoch") {
    notes.push(`Zuordnungswert ${Math.round(best.score)} (Suchbegriff: "${best.query}")`);
  }

  return {
    match: best.r,
    info,
    confidence,
    yearNote: notes.length ? notes.join(" · ") : null,
    // Welche harten Belege es gibt -- die Nachsuche verlangt mehr als nur
    // einen hohen Wert (siehe youtubeNachsuche).
    belege: {
      exactTitle: !!best.exactTitle,
      personConfirmed: !!best.personConfirmed,
      laufzeitBeleg: !!best.laufzeitBeleg,
      mehrdeutigOffen,
      runtime: best.runtime, // nur gesetzt, wenn die Mehrdeutigkeitsprüfung sie geholt hat
    },
  };
}


// Kanäle, bei denen die erste Beschreibungszeile verlässlich der Filmtitel
// ist (Ermittlung in lib/kopfzeile.js).
let KOPFZEILEN_KANAELE = new Set();

async function main() {
  await ladeProfile();
  await ladeSperrliste();
  const candidates = JSON.parse(await fs.readFile(CANDIDATES_PATH, "utf-8"));
  KOPFZEILEN_KANAELE = ermittleKopfzeilenKanaele(candidates);

  let manualMatches = {};
  try {
    manualMatches = JSON.parse(await fs.readFile(MANUAL_MATCHES_PATH, "utf-8"));
  } catch {
    // Datei existiert noch nicht -- kein Problem, einfach ohne manuelle Treffer weitermachen
  }

  // Bereits verarbeitete Videos laden (egal ob erfolgreich zugeordnet, nicht
  // zugeordnet, oder als Duplikat erkannt) -- die werden NICHT erneut gegen
  // TMDB gesucht. Das spart bei jedem Lauf fast alle Requests, sobald der
  // Kanal einmal durchgescannt wurde.
  let matched = [];
  let unmatched = [];
  let duplicates = [];
  try {
    matched = JSON.parse(await fs.readFile(OUT_MATCHED, "utf-8"));
  } catch {
    // erster Lauf, noch keine Datei
  }
  try {
    unmatched = JSON.parse(await fs.readFile(OUT_UNMATCHED, "utf-8"));
  } catch {
    // erster Lauf, noch keine Datei
  }
  try {
    duplicates = JSON.parse(await fs.readFile(OUT_DUPLICATES, "utf-8"));
  } catch {
    // erster Lauf, noch keine Datei
  }

  // Videos, die über die Review-Seite explizit als "nicht auffindbar"
  // markiert wurden -- werden nie wieder automatisch versucht.
  let ignored = [];
  try {
    ignored = JSON.parse(await fs.readFile(IGNORED_PATH, "utf-8"));
  } catch {
    // Datei existiert noch nicht -- kein Problem
  }

  // Zurückgestellte Videos (absorb-unmatched.js): 90 Tage übersprungen,
  // danach aus der Liste genommen und damit wie ein neues Video gesucht.
  let zurueckgestellt = [];
  try {
    zurueckgestellt = JSON.parse(await fs.readFile(ZURUECKGESTELLT_PATH, "utf-8"));
  } catch {
    // Datei existiert noch nicht -- kein Problem
  }
  const nochZurueck = zurueckgestellt.filter((z) => (Date.now() - Date.parse(z.seit)) / 86400000 < ZURUECKGESTELLT_TAGE);
  if (nochZurueck.length !== zurueckgestellt.length) {
    console.log(`Zurückgestellte Videos wieder in der Suche: ${zurueckgestellt.length - nochZurueck.length}`);
    if (!DIAGNOSE) await fs.writeFile(ZURUECKGESTELLT_PATH, JSON.stringify(nochZurueck, null, 2), "utf-8");
  }

  const alreadyProcessed = new Set([
    ...matched.map((m) => m.videoId),
    ...unmatched.map((u) => u.videoId),
    ...duplicates.map((d) => d.videoId),
    ...ignored,
    ...nochZurueck.map((z) => z.videoId),
  ]);

  // Welche Filme (per tmdbId) sind schon in der Bibliothek? "Erster Kanal
  // gewinnt" -- kommt derselbe Film von einem zweiten Kanal, wird er nicht
  // nochmal aufgenommen, sondern in duplicates.json vermerkt.
  const tmdbIdToChannel = new Map(matched.map((m) => [m.tmdbId, m.channelName]));

  // Manuelle Overrides IMMER zuerst anwenden -- unabhängig davon, ob das
  // Video schon (ggf. falsch) zugeordnet wurde. Ohne diesen Schritt würde
  // die Inkrementell-Logik ein bereits verarbeitetes Video nie erneut
  // anfassen, selbst wenn data/manual-matches.json inzwischen eine Korrektur
  // dafür enthält -- der eigentliche Zweck der Datei.
  const candById = new Map(candidates.map((c) => [c.videoId, c]));

  // Sondermodus der Neu-Zuordnung: nur die aus YouTube übernommenen Filme
  // erneut bei TMDB suchen, sonst nichts. Manuelle Overrides und neue Videos
  // hat der vorherige, normale Aufruf im selben Workflow bereits erledigt.
  // Reiner Prüflauf: schreibt nur den Bericht, ändert keine Daten.
  if (DIAGNOSE) {
    await diagnoseOhneTmdb(matched, candById, tmdbIdToChannel);
    return;
  }

  if (NACHSUCHE) {
    const behalten = matched; // wird von youtubeNachsuche direkt verändert
    await youtubeNachsuche(behalten, duplicates, candById, tmdbIdToChannel);
    await fs.writeFile(OUT_MATCHED, JSON.stringify(behalten, null, 2), "utf-8");
    await fs.writeFile(OUT_DUPLICATES, JSON.stringify(duplicates, null, 2), "utf-8");
    return;
  }

  let overridesApplied = 0;
  let genresRepariert = 0;

  let wikidataStand = {};
  try {
    wikidataStand = JSON.parse(await fs.readFile(WIKIDATA_MATCHES_PATH, "utf-8"));
  } catch {
    // noch keine Wikidata-Treffer
  }
  const wikidataTreffer = wikidataStand.treffer || {};
  let wikidataAngewendet = 0;

  // Gesperrte Wikidata-Zuordnungen zurücknehmen (Nachprüfung in
  // match-wikidata.js oder Sperre von Hand): Eintrag entfernen, damit der
  // Film unten als neuer Kandidat normal bei TMDB gesucht wird (und, falls
  // nicht gefunden, über absorb-unmatched.js wieder ohne TMDB aufgenommen).
  // Duplikat-Einträge nur, wenn sie über Wikidata entstanden sind.
  const ueberWikidata = new Set(Object.keys(wikidataStand.titel || {}));
  let wikidataZurueck = 0;
  for (let i = matched.length - 1; i >= 0; i--) {
    const m = matched[i];
    if (m.matchSource === "wikidata" && istGesperrt(m.videoId, m.tmdbId)) {
      console.log(`   Wikidata-Zuordnung zurückgenommen: "${m.title}" (TMDB ${m.tmdbId}) -- wird neu gesucht`);
      tmdbIdToChannel.delete(m.tmdbId);
      alreadyProcessed.delete(m.videoId);
      matched.splice(i, 1);
      wikidataZurueck++;
    }
  }
  for (let i = duplicates.length - 1; i >= 0; i--) {
    const d = duplicates[i];
    if (ueberWikidata.has(d.videoId) && istGesperrt(d.videoId, d.tmdbId)) {
      alreadyProcessed.delete(d.videoId);
      duplicates.splice(i, 1);
      wikidataZurueck++;
    }
  }
  if (wikidataZurueck) console.log(`Wikidata-Zuordnungen zurückgenommen: ${wikidataZurueck}`);
  const overrides = [
    ...Object.entries(manualMatches).map(([videoId, tmdbId]) => [videoId, tmdbId, "manuell"]),
    ...Object.entries(wikidataTreffer)
      // Handzuordnung und Sperre gehen vor
      .filter(([videoId, tmdbId]) => !(videoId in manualMatches) && !istGesperrt(videoId, tmdbId))
      .map(([videoId, tmdbId]) => [videoId, tmdbId, "wikidata"]),
  ];

  for (const [videoId, tmdbId, quelle] of overrides) {
    const existingIdx = matched.findIndex((m) => m.videoId === videoId);
    // Wikidata ersetzt nur Einträge OHNE TMDB-Nummer. Hat der Film inzwischen
    // eine (normale Suche, Handzuordnung), bleibt sie.
    if (quelle === "wikidata" && (existingIdx === -1 || matched[existingIdx].tmdbId)) continue;
    if (existingIdx !== -1 && matched[existingIdx].tmdbId === tmdbId) {
      // Einmalige Reparatur (03.12.2026): Von Hand zugeordnete Filme hatten
      // nie Genres -- die Einzelabfrage liefert "genres" statt "genre_ids",
      // und nur letzteres wurde gelesen. Betroffen waren alle 66 Einträge,
      // sie fehlten damit auf den Genre-Seiten. "genresGeprueft" verhindert,
      // dass Filme ohne Genres bei TMDB jedes Mal neu abgefragt werden.
      const e = matched[existingIdx];
      if (!(e.genreIds || []).length && !e.genresGeprueft) {
        const r = await fetch(`${TMDB_BASE}/movie/${tmdbId}?language=de-DE`, {
          headers: { Authorization: `Bearer ${BEARER_TOKEN}`, accept: "application/json" },
        });
        if (r.ok) {
          const j = await r.json();
          e.genreIds = (j.genres || []).map((g) => g.id);
          e.genresGeprueft = true;
          genresRepariert++;
        }
        await sleep(DELAY_MS);
      }
      continue; // schon korrekt, nichts weiter zu tun
    }
    // Schon als Duplikat dieses Films abgelegt (der Film steht von einem
    // anderen Kanal in der Bibliothek) -- ebenfalls erledigt. Ohne diese
    // Prüfung wurde so ein Eintrag bei jedem Lauf neu von TMDB geholt und
    // erneut als Duplikat eingetragen (seit 03.12.2026 relevant: viele von
    // Hand bestätigte Zuordnungen sind solche Duplikate).
    if (existingIdx === -1 && duplicates.some((d) => d.videoId === videoId && d.tmdbId === tmdbId)) {
      continue;
    }

    const video = candById.get(videoId);
    if (!video) {
      console.log(`   Hinweis: ${quelle === "wikidata" ? "Wikidata-Treffer" : "manueller Override"} für ${videoId} -- Video nicht in candidates.json gefunden, übersprungen.`);
      continue;
    }

    const res = await fetch(`${TMDB_BASE}/movie/${tmdbId}?language=de-DE`, {
      headers: { Authorization: `Bearer ${BEARER_TOKEN}`, accept: "application/json" },
    });
    if (!res.ok) {
      console.log(`   Hinweis: ${quelle === "wikidata" ? "Wikidata-Treffer" : "manueller Override"} für ${videoId} -- TMDB-ID ${tmdbId} nicht abrufbar.`);
      continue;
    }
    const movie = await res.json();
    // Die Einzelabfrage liefert "genres: [{id, name}]", buildEntry liest
    // "genre_ids" (Format der Suche).
    if (!movie.genre_ids && Array.isArray(movie.genres)) movie.genre_ids = movie.genres.map((g) => g.id);

    // Beschreibung des bisherigen Eintrags merken: TMDB hat bei Nischentiteln
    // manchmal keine deutsche -- dann bleibt die bisherige stehen.
    // Hatte der Eintrag eine FALSCHE TMDB-Nummer, gehört auch die alte
    // Beschreibung womöglich zum falschen Film -- dann nicht übernehmen.
    // Die Adresse bleibt dagegen erhalten: Passt sie nicht mehr zum neuen
    // Titel, legt build-site.js eine Weiterleitung an (seit 23.12.2026).
    const alteBeschreibung = existingIdx !== -1 && !matched[existingIdx].tmdbId ? matched[existingIdx].overview : null;
    const alterSlug = existingIdx !== -1 ? matched[existingIdx].slug : null;
    if (existingIdx !== -1) {
      tmdbIdToChannel.delete(matched[existingIdx].tmdbId);
      matched.splice(existingIdx, 1);
    }
    const umIdx = unmatched.findIndex((u) => u.videoId === videoId);
    if (umIdx !== -1) unmatched.splice(umIdx, 1);
    const dpIdx = duplicates.findIndex((d) => d.videoId === videoId);
    if (dpIdx !== -1) duplicates.splice(dpIdx, 1);

    addResult(video, movie, quelle, "hoch");
    const neuerEintrag = matched[matched.length - 1];
    if (alteBeschreibung && neuerEintrag && neuerEintrag.videoId === videoId && !neuerEintrag.overview) {
      neuerEintrag.overview = alteBeschreibung;
    }
    if (alterSlug && neuerEintrag && neuerEintrag.videoId === videoId && !neuerEintrag.slug) neuerEintrag.slug = alterSlug;
    alreadyProcessed.add(videoId);
    if (quelle === "wikidata") {
      wikidataAngewendet++;
      console.log(`   Wikidata-Treffer angewendet: "${video.title}" -> "${movie.title}" (${(movie.release_date || "").slice(0, 4)})`);
    } else {
      overridesApplied++;
      console.log(`   Manueller Override angewendet: "${video.title}" -> "${movie.title}"`);
    }

    await sleep(DELAY_MS);
  }

  const newCandidates = candidates.filter((c) => !alreadyProcessed.has(c.videoId));

  console.log(
    `${candidates.length} Kandidaten insgesamt, ${alreadyProcessed.size} bereits verarbeitet, ` +
      `${newCandidates.length} neu zu prüfen. (${overridesApplied} manuelle Overrides angewendet)`
  );

  if (genresRepariert) console.log(`Genres bei von Hand zugeordneten Filmen nachgetragen: ${genresRepariert}`);
  if (wikidataAngewendet) console.log(`Wikidata-Treffer angewendet: ${wikidataAngewendet}`);
  if (newCandidates.length === 0 && overridesApplied === 0 && wikidataAngewendet === 0 && wikidataZurueck === 0 && genresRepariert === 0) {
    console.log("Nichts Neues zu tun.");
    return;
  }

  let processed = 0;

  for (const video of newCandidates) {
    processed++;
    if (processed % 200 === 0) {
      console.log(`... ${processed} / ${newCandidates.length} verarbeitet`);
    }

    // Manuelle Overrides wurden bereits oben zentral angewendet -- an dieser
    // Stelle sind nur noch Videos, die KEINEN manuellen Override haben.

    try {
      const { match, info, reason, topCandidate, confidence, yearNote, belege } = await findBestMatch(video);
      // Nach drei verworfenen Zuordnungen nur noch mit hartem Beleg: Sonst
      // landet jede Nacht der nächstbeste falsche Film in der Bibliothek, wird
      // von der Prüfung verworfen, und das Spiel beginnt von vorn ("Edgar
      // Wallace: Der Hexer" hatte am 13.10. elf verworfene Zuordnungen).
      const verworfen = (GESPERRT[video.videoId] || []).length;
      const harterBeleg =
        belege &&
        (belege.personConfirmed ||
          (belege.exactTitle && info.year && match && Math.abs(parseInt((match.release_date || "").slice(0, 4), 10) - parseInt(info.year, 10)) <= 1));
      if (match && verworfen >= MAX_VERWORFEN && !harterBeleg) {
        unmatched.push({
          videoId: video.videoId,
          youtubeTitle: video.title,
          suchbegriff: info.query,
          erwartetesJahr: info.year,
          grund: `${verworfen} Zuordnungen bereits verworfen -- "${match.title}" ohne harten Beleg nicht übernommen`,
          tmdbTopKandidat: { id: match.id, title: match.title, release_date: match.release_date },
        });
      } else if (match) {
        addResult(video, match, info.source, confidence, yearNote);
      } else {
        unmatched.push({
          videoId: video.videoId,
          youtubeTitle: video.title,
          suchbegriff: info.query,
          erwartetesJahr: info.year,
          grund: reason,
          tmdbTopKandidat: topCandidate || null,
        });
      }
    } catch (err) {
      unmatched.push({
        videoId: video.videoId,
        youtubeTitle: video.title,
        grund: `Fehler: ${err.message}`,
      });
    }

    await sleep(DELAY_MS);
  }

  // Entscheidet, ob ein gefundener Treffer neu in die Bibliothek kommt
  // oder als kanalübergreifendes Duplikat markiert wird.
  function addResult(video, tmdbMovie, matchSource, matchConfidence, hinweis) {
    const existingChannel = tmdbIdToChannel.get(tmdbMovie.id);
    if (existingChannel) {
      duplicates.push({
        videoId: video.videoId,
        youtubeTitle: video.title,
        channelName: video.channelName,
        tmdbId: tmdbMovie.id,
        title: tmdbMovie.title,
        bereitsVorhandenAufKanal: existingChannel,
      });
      return;
    }
    matched.push(buildEntry(video, tmdbMovie, matchSource, matchConfidence, hinweis));
    tmdbIdToChannel.set(tmdbMovie.id, video.channelName);
  }

  await fs.writeFile(OUT_MATCHED, JSON.stringify(matched, null, 2), "utf-8");
  await fs.writeFile(OUT_UNMATCHED, JSON.stringify(unmatched, null, 2), "utf-8");
  await fs.writeFile(OUT_DUPLICATES, JSON.stringify(duplicates, null, 2), "utf-8");

  console.log(`\nGesamtstand nach diesem Lauf (${newCandidates.length} neu geprüft):`);
  console.log(`Zugeordnet:      ${matched.length}  -> ${OUT_MATCHED}`);
  console.log(`Nicht zugeordnet: ${unmatched.length}  -> ${OUT_UNMATCHED}`);
  console.log(`Duplikate (Kanal-übergreifend): ${duplicates.length}  -> ${OUT_DUPLICATES}`);

  const confidenceCounts = {};
  for (const m of matched) {
    confidenceCounts[m.matchConfidence] = (confidenceCounts[m.matchConfidence] || 0) + 1;
  }
  console.log("Konfidenz-Verteilung:", confidenceCounts);
}

// -- Nachsuche für übernommene YouTube-Filme --
//
// Filme, die bei TMDB nicht gefunden wurden, übernimmt absorb-unmatched.js
// mit ihren YouTube-Angaben (matchSource "youtube"). Danach fasst sie keine
// Suche mehr an -- Verbesserungen an der Zuordnungslogik kommen bei ihnen
// also nie an (Beispiel: "Auf der Reeperbahn nachts um halb eins, 1954 |
// HeimatfilmeTV" blieb ohne Poster, obwohl die heutige Logik den Film findet).
//
// Diese Nachsuche läuft nur in der Neu-Zuordnung (--youtube-nachsuche) und ist
// absichtlich strenger als die normale Suche. Diese Filme sind schon einmal
// gescheitert, und ein Fehltreffer würde einen brauchbaren YouTube-Eintrag
// durch einen falschen Film mit falschem Poster ersetzen. Übernommen wird
// deshalb nur, wenn ALLES zutrifft:
//   - Konfidenz "hoch" nach der normalen Bewertung
//   - und ein harter Beleg: Besetzung/Regie bestätigt ODER exakter Titel
//     mit passendem Jahr (±1). Ein hoher Wert allein reicht nicht -- Teil-
//     titel + bekannter Film + richtiges Jahr erreichen ihn auch ohne der
//     richtige Film zu sein.
// Sonst bleibt der Eintrag unverändert. Es verschwindet nie ein Film: Ist der
// gefundene Film schon in der Bibliothek, wandert der Eintrag nach
// duplicates.json (von dort kann repair-unavailable.js ihn weiterhin als
// Ersatz-Upload nutzen).
//
// Optional: --limit N prüft nur die ersten N Filme (für einen Probelauf).
// Optional: --nur-korrekturen prüft nur Einträge mit von Hand ermitteltem
// Titel (data/titel-korrekturen.json) -- das sind wenige Dutzend, deshalb
// läuft diese Variante auch im nächtlichen Scan.
const NACHSUCHE = process.argv.includes("--youtube-nachsuche");
const DIAGNOSE = process.argv.includes("--diagnose");
const DIAGNOSE_BERICHT = "diagnose-ohne-tmdb.json";
const NACHSUCHE_NUR_KORREKTUREN = process.argv.includes("--nur-korrekturen");
const NACHSUCHE_LIMIT = (() => {
  const i = process.argv.indexOf("--limit");
  const n = i !== -1 ? parseInt(process.argv[i + 1], 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : Infinity;
})();

function istUebernommen(m) {
  return m.matchSource === "youtube" || m.matchConfidence === "youtube";
}

function jahrPasst(info, tmdbMovie) {
  if (!info.year) return false;
  const ry = (tmdbMovie.release_date || "").slice(0, 4);
  if (!ry) return false;
  return Math.abs(parseInt(ry, 10) - parseInt(info.year, 10)) <= 1;
}

// Liefert null, wenn der Treffer übernommen werden darf, sonst den Grund.
function nachsucheAblehnung(res) {
  if (!res.match) {
    return res.reason === "kein TMDB-Treffer"
      ? "kein TMDB-Treffer"
      : "Treffer zu unsicher (schon nach normaler Bewertung abgelehnt)";
  }
  if (res.confidence !== "hoch") return `Konfidenz nur "${res.confidence}"`;
  if (res.belege.personConfirmed) return null;
  if (res.belege.exactTitle && jahrPasst(res.info, res.match)) return null;
  if (res.belege.exactTitle) return "exakter Titel, aber Jahr fehlt oder weicht ab";
  return "kein harter Beleg (weder Besetzung noch exakter Titel mit Jahr)";
}

// Beleg ohne Jahr und Besetzung: exakter Titel, nicht mehrdeutig, und die
// TMDB-Laufzeit liegt auf 5 Minuten bei der Videolänge. Liefert null, wenn
// der Treffer übernommen werden darf, sonst den Grund.
async function laufzeitAblehnung(res, video, bibliotheksTitel) {
  if (!res.match) return res.reason === "kein TMDB-Treffer" ? "kein TMDB-Treffer" : "Treffer zu unsicher (schon nach normaler Bewertung abgelehnt)";
  if (!res.belege.exactTitle) return "ohne Jahr/Besetzung: Titel nicht exakt";
  // "Exakt" heißt in findBestMatch: exakt zum SUCHBEGRIFF -- und der kann eine
  // gekürzte Variante sein (Untertitel nach ":" abgeschnitten). So wurde am
  // 13.10. "The Adventures of Jurassic Pet: Return to the Wild" (Fortsetzung)
  // dem ersten Teil zugeordnet. Hier muss deshalb jedes bedeutungstragende
  // Wort des Bibliothekstitels auch im TMDB-Titel oder -Originaltitel stehen.
  const tmdbWoerter = normalizeTitle(`${res.match.title} ${res.match.original_title || ""}`);
  const fehlend = bedeutungsWoerter(normalizeTitle(bibliotheksTitel)).filter((w) => !tmdbWoerter.includes(w));
  if (fehlend.length) return "ohne Jahr/Besetzung: Titelwörter fehlen im Treffer";
  if (res.belege.mehrdeutigOffen) return "ohne Jahr/Besetzung: mehrere gleichnamige Filme, Laufzeit entscheidet nicht";
  if (!res.belege.runtime) {
    res.belege.runtime = await fetchRuntime(res.match.id);
    await sleep(DELAY_MS);
  }
  const vmin = videoMinuten(video.duration);
  if (!(res.belege.runtime >= 60) || Math.abs(res.belege.runtime - vmin) > 5) {
    return "ohne Jahr/Besetzung: Laufzeit passt nicht";
  }
  return null;
}

async function youtubeNachsuche(matched, duplicates, candById, tmdbIdToChannel) {
  let korrekturen = {};
  try {
    korrekturen = JSON.parse(await fs.readFile(KORREKTUREN_PATH, "utf-8")).titel || {};
  } catch {
    // keine Korrekturdatei
  }

  const ziele = matched
    .filter(istUebernommen)
    // Seit 04.12.2026 auch in der täglichen Nachsuche: übernommene Filme der
    // Kopfzeilen-Kanäle, einmalig je Film ("kopfzeileGeprueft"). So werden die
    // vorhandenen Filme dieser Kanäle einmal mit dem echten Titel gesucht.
    .filter((m) => !NACHSUCHE_NUR_KORREKTUREN || korrekturen[m.videoId] || (KOPFZEILEN_KANAELE.has(m.channelName) && !m.kopfzeileGeprueft))
    .slice(0, NACHSUCHE_LIMIT);
  console.log(
    `Nachsuche: ${ziele.length} aus YouTube übernommene Filme werden erneut bei TMDB gesucht` +
      (NACHSUCHE_NUR_KORREKTUREN ? " (Einträge mit von Hand ermitteltem Titel und noch nicht geprüfte Kopfzeilen-Kanäle)." : ".")
  );

  const ersetzt = [];
  const zuDuplikaten = [];
  const gruende = {};
  let ohneKandidat = 0;
  let fehler = 0;
  const entfernen = new Set();

  let n = 0;
  for (const eintrag of ziele) {
    n++;
    if (n % 100 === 0) console.log(`... ${n} / ${ziele.length}`);

    const video = candById.get(eintrag.videoId);
    if (!video) {
      ohneKandidat++;
      continue;
    }

    // Von Hand ermittelter Titel (data/titel-korrekturen.json): Der
    // Werbesatz im Videotitel taugt nicht als Suchbegriff, der ermittelte
    // Titel samt Jahr dagegen schon -- er wird findBestMatch als Vorgabe
    // übergeben.
    const korrektur = korrekturen[eintrag.videoId] || null;

    // Ohne Jahr und ohne Besetzung bleibt als Beleg nur die Laufzeit: exakter
    // Titel + TMDB-Laufzeit auf 5 Minuten wie das Video. Gesucht wird dann nur
    // mit einem Titel aus mindestens zwei bedeutungstragenden Wörtern -- bei
    // "Congo" oder "Ben" passen zu viele Filme um 90 Minuten.
    // Betraf am 13.10. 925 von 1.482 übernommenen Filmen, die vorher gar
    // nicht gesucht wurden.
    const vorab = extractSearchInfo(video);
    const jahrBekannt = vorab.year || (korrektur && korrektur.jahr);
    const nurLaufzeit = !jahrBekannt && vorab.cast.length === 0 && vorab.directors.length === 0;
    if (nurLaufzeit) {
      const titelWoerter = bedeutungsWoerter(normalizeTitle((korrektur && korrektur.titel) || eintrag.title));
      if (titelWoerter.length < 2 || eintrag.titelUnsicher || videoMinuten(video.duration) < 60) {
        if (KOPFZEILEN_KANAELE.has(eintrag.channelName)) eintrag.kopfzeileGeprueft = true;
        gruende["weder Jahr noch Besetzung, Titel zu kurz für Laufzeitbeleg (nicht gesucht)"] =
          (gruende["weder Jahr noch Besetzung, Titel zu kurz für Laufzeitbeleg (nicht gesucht)"] || 0) + 1;
        continue;
      }
    }

    let res;
    try {
      res = await findBestMatch(video, [eintrag.title], korrektur);
    } catch (err) {
      fehler++;
      console.log(`   Fehler bei "${eintrag.title}": ${err.message}`);
      continue;
    }

    // Treffer über die Kopfzeile wurden in findBestMatch schon streng
    // geprüft (exakter Titel, alle Wörter, Laufzeit auf 5 Minuten).
    let ablehnung = res.match && res.belege.laufzeitBeleg ? null : nachsucheAblehnung(res);
    let laufzeitBeleg = null;
    if (ablehnung && nurLaufzeit) {
      ablehnung = await laufzeitAblehnung(res, video, (korrektur && korrektur.titel) || eintrag.title);
      if (!ablehnung) laufzeitBeleg = `Laufzeit bestätigt (TMDB ${res.belege.runtime} min, Video ${Math.round(videoMinuten(video.duration))} min)`;
    }
    if (ablehnung) {
      // Kopfzeilen-Kanäle werden in der täglichen Nachsuche nur einmal
      // versucht (siehe Filter oben) -- danach erst wieder bei einer
      // vollständigen Nachsuche (Workflow "Neu zuordnen").
      if (KOPFZEILEN_KANAELE.has(eintrag.channelName)) eintrag.kopfzeileGeprueft = true;
      const schluessel = (ablehnung.startsWith("Konfidenz") ? "Konfidenz unter \"hoch\"" : ablehnung) + (nurLaufzeit ? " [Laufzeitweg]" : "");
      gruende[schluessel] = (gruende[schluessel] || 0) + 1;
      await sleep(DELAY_MS);
      continue;
    }

    const tmdb = res.match;
    const vorhandenAuf = tmdbIdToChannel.get(tmdb.id);

    if (vorhandenAuf) {
      // Film ist schon in der Bibliothek -> nicht doppelt führen
      duplicates.push({
        videoId: eintrag.videoId,
        youtubeTitle: eintrag.youtubeTitle,
        channelName: eintrag.channelName,
        tmdbId: tmdb.id,
        title: tmdb.title,
        bereitsVorhandenAufKanal: vorhandenAuf,
      });
      entfernen.add(eintrag);
      zuDuplikaten.push({ alt: eintrag.title, neu: tmdb.title, jahr: (tmdb.release_date || "").slice(0, 4), kanal: vorhandenAuf + (laufzeitBeleg ? " (über Laufzeit)" : "") });
    } else {
      const hinweise = [`Bei der Nachsuche gefunden -- vorher aus YouTube übernommen als "${eintrag.title}"`];
      if (laufzeitBeleg) hinweise.push(laufzeitBeleg);
      if (res.yearNote) hinweise.push(res.yearNote);
      const neu = buildEntry(video, tmdb, res.info.source, "hoch", hinweise.join(" · "));

      // TMDB hat bei Nischentiteln manchmal keine Beschreibung -- dann die
      // bisherige aus YouTube behalten statt ein leeres Feld zu zeigen.
      if (!neu.overview && eintrag.overview) neu.overview = eintrag.overview;

      // Verfügbarkeit gehört zum Video, nicht zum Film -- unverändert mitnehmen.
      if ("verfuegbar" in eintrag) neu.verfuegbar = eintrag.verfuegbar;
      if ("nichtVerfuegbarGrund" in eintrag) neu.nichtVerfuegbarGrund = eintrag.nichtVerfuegbarGrund;

      // Bewusst OHNE slug, cast, director, writer, fsk:
      //  - slug: build-site.js vergibt die Adresse neu aus dem richtigen
      //    Titel (die alte stammt oft aus einem Werbetitel)
      //  - cast/director/writer/fsk: fetch-cast.js und fetch-fsk.js laden
      //    sie im selben Workflow von TMDB nach
      const idx = matched.indexOf(eintrag);
      matched[idx] = neu;
      tmdbIdToChannel.set(tmdb.id, eintrag.channelName);
      ersetzt.push({ alt: eintrag.title, neu: tmdb.title, jahr: (tmdb.release_date || "").slice(0, 4), kanal: eintrag.channelName + (laufzeitBeleg ? ", über Laufzeit" : "") });
    }

    await sleep(DELAY_MS);
  }

  if (entfernen.size > 0) {
    for (let i = matched.length - 1; i >= 0; i--) {
      if (entfernen.has(matched[i])) matched.splice(i, 1);
    }
  }

  const unveraendert = ziele.length - ersetzt.length - zuDuplikaten.length;
  console.log(`\nNachsuche abgeschlossen:`);
  console.log(`Durch TMDB-Daten ersetzt:            ${ersetzt.length}`);
  console.log(`Schon in der Bibliothek -> Duplikat: ${zuDuplikaten.length}`);
  console.log(`Unverändert geblieben:               ${unveraendert}`);
  for (const [grund, anzahl] of Object.entries(gruende).sort((a, b) => b[1] - a[1])) {
    console.log(`   ${String(anzahl).padStart(5)}  ${grund}`);
  }
  if (ohneKandidat) console.log(`   ${String(ohneKandidat).padStart(5)}  Video nicht in candidates.json`);
  if (fehler) console.log(`   ${String(fehler).padStart(5)}  Fehler bei der Abfrage`);
  console.log(`Bibliothek jetzt:                    ${matched.length}`);

  // Vollständige Liste ins Protokoll -- damit sich jede Änderung prüfen lässt.
  if (ersetzt.length) {
    console.log(`\nErsetzt (vorher -> nachher):`);
    for (const e of ersetzt) console.log(`   [${e.kanal}] ${e.alt}  ->  ${e.neu} (${e.jahr || "?"})`);
  }
  if (zuDuplikaten.length) {
    console.log(`\nAls Duplikat verschoben (Film steht schon in der Bibliothek):`);
    for (const e of zuDuplikaten) console.log(`   ${e.alt}  ->  ${e.neu} (${e.jahr || "?"}), vorhanden auf ${e.kanal}`);
  }
}

// -- Diagnose der Filme ohne TMDB-Daten (seit 03.12.2026) --
//
//   node scripts/match-tmdb.js --diagnose [--limit N]
//
// Sucht jeden aus YouTube übernommenen, verfügbaren Film noch einmal mit der
// normalen Logik (findBestMatch) und hält fest, WARUM er nicht zugeordnet
// wird -- samt bestem Kandidaten, dessen Laufzeit und drei Zusatzproben
// (Serie bei TMDB? Artikel nachgestellt? Kandidat schon in der Bibliothek?).
// Ändert KEINE Daten: Ergebnis ist nur die Datei diagnose-ohne-tmdb.json,
// die der Workflow "Diagnose" als Artefakt ablegt.
async function tmdbSearchTv(query) {
  const params = new URLSearchParams({ query, language: "de-DE", include_adult: "false" });
  const res = await fetch(`${TMDB_BASE}/search/tv?${params}`, {
    headers: { Authorization: `Bearer ${BEARER_TOKEN}`, accept: "application/json" },
  });
  if (res.status === 429) {
    await sleep(1000);
    return tmdbSearchTv(query);
  }
  if (!res.ok) return [];
  return (await res.json()).results || [];
}

// "Man Inside, The" -> "The Man Inside"
function artikelNachVorn(titel) {
  const m = (titel || "").match(/^(.+),\s*(The|A|An|Der|Die|Das|Ein|Eine|Le|La|Les|Il|El)$/i);
  return m ? `${m[2]} ${m[1]}` : null;
}

async function diagnoseOhneTmdb(matched, candById, tmdbIdToChannel) {
  let korrekturen = {};
  try {
    korrekturen = JSON.parse(await fs.readFile(KORREKTUREN_PATH, "utf-8")).titel || {};
  } catch {
    // keine Korrekturdatei
  }

  // --nur-kopfzeilen: nur Kopfzeilen-Kanäle; --mit-handzuordnungen: auch die
  // von Hand zugeordneten Filme dieser Kanäle (Gegenprobe: Findet die Regel
  // sie selbst?); --ohne-sperrliste: gesperrte Fehlzuordnungen nicht
  // ausblenden (Gegenprobe: Nimmt die Regel einen bekannten Fehler an?)
  const NUR_KOPF = process.argv.includes("--nur-kopfzeilen");
  const MIT_HAND = process.argv.includes("--mit-handzuordnungen");
  if (process.argv.includes("--ohne-sperrliste")) GESPERRT = {};
  const ziele = matched
    .filter((m) => istUebernommen(m) || (MIT_HAND && m.matchSource === "manuell"))
    .filter((m) => m.verfuegbar !== false)
    .filter((m) => !NUR_KOPF || KOPFZEILEN_KANAELE.has(m.channelName))
    .slice(0, NACHSUCHE_LIMIT);
  console.log(`Diagnose: ${ziele.length} verfügbare Filme ohne TMDB-Daten werden geprüft (keine Datenänderung).`);

  const bericht = [];
  const zaehler = {};
  const zaehle = (k) => (zaehler[k] = (zaehler[k] || 0) + 1);
  let n = 0;

  for (const eintrag of ziele) {
    n++;
    if (n % 100 === 0) console.log(`... ${n} / ${ziele.length}`);
    const zeile = {
      videoId: eintrag.videoId,
      titel: eintrag.title,
      bisherTmdbId: eintrag.tmdbId || null,
      kopfzeile: candById.get(eintrag.videoId) ? kopfzeileFuer(candById.get(eintrag.videoId)) : null,
      youtubeTitel: eintrag.youtubeTitle,
      kanal: eintrag.channelName,
      minuten: Math.round(videoMinuten(eintrag.duration)),
      titelUnsicher: !!eintrag.titelUnsicher,
    };
    const video = candById.get(eintrag.videoId);
    if (!video) {
      zeile.kategorie = "kein Rohdatensatz";
      zaehle(zeile.kategorie);
      bericht.push(zeile);
      continue;
    }

    const korrektur = korrekturen[eintrag.videoId] || null;
    const vorab = extractSearchInfo(video);
    zeile.jahr = (korrektur && korrektur.jahr) || vorab.year || null;
    zeile.personen = vorab.cast.length + vorab.directors.length;
    zeile.quelle = vorab.source;

    let res;
    try {
      res = await findBestMatch(video, [eintrag.title], korrektur);
    } catch (err) {
      zeile.kategorie = "Fehler bei der Abfrage";
      zeile.fehler = err.message;
      zaehle(zeile.kategorie);
      bericht.push(zeile);
      continue;
    }
    zeile.grund = res.reason || null;

    // Kandidat: der Treffer selbst oder der beste abgelehnte
    const kand = res.match || res.topCandidate || null;
    if (kand) {
      const laufzeit = (res.belege && res.belege.runtime) || (await fetchRuntime(kand.id));
      await sleep(DELAY_MS);
      zeile.kandidat = {
        tmdbId: kand.id,
        titel: kand.title,
        originaltitel: kand.original_title || null,
        jahr: (kand.release_date || "").slice(0, 4) || null,
        laufzeit,
        laufzeitDiff: laufzeit ? Math.round(Math.abs(laufzeit - videoMinuten(video.duration))) : null,
        stimmen: kand.vote_count ?? null,
        schonInBibliothekAuf: tmdbIdToChannel.get(kand.id) || null,
      };
      if (res.match) {
        zeile.konfidenz = res.confidence;
        zeile.belege = res.belege;
        zeile.hinweis = res.yearNote;
      }
    }

    // Einordnung nach den Regeln der Nachsuche
    if (!kand) {
      zeile.kategorie = "kein TMDB-Treffer";
    } else if (res.match && (res.belege.laufzeitBeleg || !nachsucheAblehnung(res))) {
      zeile.kategorie = zeile.kandidat.schonInBibliothekAuf
        ? "zuordenbar, aber Film schon in der Bibliothek (Duplikat)"
        : "zuordenbar mit heutigen Regeln (Jahr/Besetzung)";
    } else if (res.match) {
      const lz = await laufzeitAblehnung(res, video, (korrektur && korrektur.titel) || eintrag.title);
      zeile.nachsucheAblehnung = nachsucheAblehnung(res);
      zeile.laufzeitAblehnung = lz;
      if (!lz) {
        zeile.kategorie = zeile.kandidat.schonInBibliothekAuf
          ? "zuordenbar, aber Film schon in der Bibliothek (Duplikat)"
          : "zuordenbar über Laufzeit";
      } else {
        zeile.kategorie = "Treffer vorhanden, Beleg fehlt";
      }
    } else {
      zeile.kategorie = "Kandidat vorhanden, von der Bewertung abgelehnt";
    }

    // Zusatzproben nur für alles, was nicht zuordenbar ist
    if (!zeile.kategorie.startsWith("zuordenbar")) {
      const suchtitel = (korrektur && korrektur.titel) || eintrag.title;
      if (!eintrag.titelUnsicher && /[a-z]/.test(normalizeTitle(suchtitel)) && suchtitel.length <= MAX_SUCHBEGRIFF) {
        const tv = await tmdbSearchTv(suchtitel);
        await sleep(DELAY_MS);
        const nq = normalizeTitle(suchtitel);
        const serie = tv.find((t) => normalizeTitle(t.name) === nq || normalizeTitle(t.original_name || "") === nq);
        if (serie) {
          zeile.serie = { tmdbId: serie.id, name: serie.name, jahr: (serie.first_air_date || "").slice(0, 4) || null, stimmen: serie.vote_count ?? null };
        }
        const gedreht = artikelNachVorn(suchtitel);
        if (gedreht) {
          const r = await tmdbSearch(gedreht, null);
          await sleep(DELAY_MS);
          const ng = normalizeTitle(gedreht);
          const exakt = r.filter((x) => normalizeTitle(x.title) === ng || normalizeTitle(x.original_title || "") === ng);
          zeile.artikelNachVorn = { suchbegriff: gedreht, exakteTreffer: exakt.slice(0, 3).map((x) => ({ tmdbId: x.id, titel: x.title, jahr: (x.release_date || "").slice(0, 4) || null, stimmen: x.vote_count })) };
        }
      }
      if (/\b(serie|folge|episode|staffel|season)\b/i.test(eintrag.youtubeTitle || "")) zeile.serienwortImTitel = true;
    }

    zaehle(zeile.kategorie);
    bericht.push(zeile);
    await sleep(DELAY_MS);
  }

  await fs.writeFile(DIAGNOSE_BERICHT, JSON.stringify({ erstellt: new Date().toISOString(), anzahl: bericht.length, kategorien: zaehler, filme: bericht }, null, 1), "utf-8");

  console.log(`\nDiagnose abgeschlossen (${bericht.length} Filme) -> ${DIAGNOSE_BERICHT}`);
  for (const [k, v] of Object.entries(zaehler).sort((a, b) => b[1] - a[1])) console.log(`   ${String(v).padStart(5)}  ${k}`);
  console.log(`   ${String(bericht.filter((z) => z.serie).length).padStart(5)}  davon mit gleichnamiger Serie bei TMDB`);
  console.log(`   ${String(bericht.filter((z) => z.artikelNachVorn && z.artikelNachVorn.exakteTreffer.length).length).padStart(5)}  davon mit Treffer nach Umstellen des Artikels`);
}

function buildEntry(video, tmdbMovie, matchSource, matchConfidence, hinweis) {
  return {
    videoId: video.videoId,
    youtubeTitle: video.title,
    youtubeThumbnail: video.thumbnail,
    duration: video.duration,
    publishedAt: video.publishedAt,
    channelName: video.channelName,
    channelId: video.channelId,
    tmdbId: tmdbMovie.id,
    title: tmdbMovie.title,
    originalTitle: tmdbMovie.original_title,
    overview: tmdbMovie.overview,
    releaseDate: tmdbMovie.release_date || null,
    posterUrl: tmdbMovie.poster_path
      ? `https://image.tmdb.org/t/p/w500${tmdbMovie.poster_path}`
      : null,
    backdropUrl: tmdbMovie.backdrop_path
      ? `https://image.tmdb.org/t/p/w1280${tmdbMovie.backdrop_path}`
      : null,
    voteAverage: tmdbMovie.vote_average,
    genreIds: tmdbMovie.genre_ids || [],
    matchSource,
    matchConfidence,
    ...(hinweis ? { hinweis } : {}),
  };
}

main();
