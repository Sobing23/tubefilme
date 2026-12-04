// Titel aus der ersten Beschreibungszeile (seit 04.12.2026 gemeinsam genutzt).
//
// Bisher nur in fix-titles.js. Jetzt auch in match-tmdb.js: Bei Kanälen, deren
// Videotitel ein Werbesatz ist, sucht die TMDB-Zuordnung gleich mit dem echten
// Titel aus der Beschreibung statt mit dem Werbesatz. Unverändert übernommen.

// Manche Kanäle betiteln ihre Videos rein reißerisch ("KOMÖDIENFILM, den man
// mindestens einmal im Leben gesehen haben sollte") und nennen den echten
// Film nur als kurze Zeile am Anfang der Beschreibung ("St. Daisy").
//
// Bewusst streng: Betrachtet wird ausschließlich die ERSTE echte Inhaltszeile
// (Wiederholungen des Videotitels und Verweiszeilen werden übersprungen).
// Passt diese nicht ins Titelmuster, wird abgebrochen statt weiterzusuchen.
// Ein lockereres Vorgehen zog Strukturangaben aus tieferen Zeilen mit herein --
// Zeitmarken ("00:00 Die Falle"), Angaben wie "Regie: ..." oder "Genre: ..."
// und Hashtag-Zeilen landeten dann als Filmtitel in der Bibliothek.
const KEIN_TITEL =
  /^(cast\s*&\s*crew|besetzung|darsteller|regie|inhalt|die handlung|handlung|imdb|fsk|filmname|originaltitel|originalname|trailer|highlights|kapitel|timestamps|danke|abonn|viel spa|folge uns|mehr filme|jetzt ansehen|hinweis|genre|lizenz|quelle|warum)/i;

const NUR_GATTUNG = new Set([
  "action", "thriller", "horror", "drama", "western", "komödie", "komoedie",
  "krimi", "film", "deutsch", "abenteuer", "fantasy", "mystery", "romantik",
  "klassiker", "spielfilm", "dokumentation",
]);

function kopfzeileAusBeschreibung(desc, videoTitel) {
  const zeilen = (desc || "").split(/\n+/).map((z) => z.trim()).filter(Boolean);
  const vt = String(videoTitel || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 25);

  for (const zeile of zeilen.slice(0, 3)) {
    const vergleich = zeile.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (vt && vergleich.startsWith(vt)) continue; // wiederholter Videotitel
    if (/https?:\/\//.test(zeile)) continue; // Verweiszeile

    // Ab hier gilt: Das ist die erste echte Inhaltszeile. Passt sie nicht,
    // gibt es in dieser Beschreibung keinen brauchbaren Titel.
    if (/#/.test(zeile)) return null;
    if (/^\d{1,2}:\d{2}/.test(zeile)) return null; // Zeitmarke
    if (zeile.length < 2 || zeile.length > 60) return null;
    if (/[.:]$/.test(zeile)) return null;
    if (/:\s/.test(zeile)) return null; // Strukturzeile wie "Regie: X"
    if (/^[A-ZÄÖÜ]{4,}$/.test(zeile)) return null; // Einzelwort in Großbuchstaben
    if (zeile.split(/\s+/).length > 8) return null;
    if (/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]$/u.test(zeile)) return null;

    // Erst Symbole und Anführungszeichen entfernen, DANN gegen die
    // Ausschlussliste prüfen. Sonst rutschen Zeilen wie "🎬 Regie & Cast"
    // durch, weil das führende Zeichen den Wortanfang verdeckt.
    const sauber = zeile
      .replace(/^[^\p{L}\p{N}(]+/u, "")
      .replace(/[„“"»«]+/g, "")
      .trim();
    if (sauber.length < 2) return null;
    if (KEIN_TITEL.test(sauber)) return null;
    if (NUR_GATTUNG.has(sauber.toLowerCase())) return null;
    return sauber;
  }
  return null;
}

// Kanäle, bei denen die erste Beschreibungszeile verlässlich der Filmtitel ist.
//
// Aus den Daten ermittelt statt als Liste gepflegt: Bei Kanälen, die ihre
// Videos reißerisch betiteln (CinemaLegenden, Kinohof, Lichtprojektor, ...)
// trifft die Kopfzeile in 87-97 % der Videos -- dort IST sie der Titel. Bei
// allen anderen trifft sie in 0-6 % und erwischt dann Werbung ("Stromkosten
// senken & Tarife vergleichen" bei Dzango), Firmennamen ("UCM.ONE") oder
// Werbezeilen ("Alles wie früher -- fast!" statt "Fast wie in alten Zeiten").
// Neue Kanäle werden so automatisch richtig eingeordnet.
const KOPFZEILE_MINDESTANTEIL = 0.5;
const KOPFZEILE_MINDESTVIDEOS = 10;

function ermittleKopfzeilenKanaele(candidates) {
  const gesamt = new Map();
  const treffer = new Map();
  for (const c of candidates) {
    gesamt.set(c.channelName, (gesamt.get(c.channelName) || 0) + 1);
    if (kopfzeileAusBeschreibung(c.description, c.title)) {
      treffer.set(c.channelName, (treffer.get(c.channelName) || 0) + 1);
    }
  }
  const ergebnis = new Set();
  for (const [kanal, n] of gesamt) {
    if (n >= KOPFZEILE_MINDESTVIDEOS && (treffer.get(kanal) || 0) / n >= KOPFZEILE_MINDESTANTEIL) {
      ergebnis.add(kanal);
    }
  }
  return ergebnis;
}

export { kopfzeileAusBeschreibung, ermittleKopfzeilenKanaele };
