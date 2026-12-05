// Inhaltstext aus YouTube-Beschreibungen (seit 04.12.2026).
//
// Viele Filme hatten als Beschreibung einen Kanalspruch ("Dein Ansehen ist
// die beste Unterstützung ...", 80 Filme) oder gar nichts, weil TMDB keine
// deutsche Beschreibung hat (rund 600 Filme). Der eigentliche Inhaltstext
// steht fast immer in der YouTube-Beschreibung -- nur eingeklemmt zwischen
// Abo-Aufrufen, Links und Werbesätzen. Diese Datei schneidet ihn heraus.
//
// Genutzt von scripts/fix-beschreibungen.js.

const ws = (s) => (s || "").replace(/\s+/g, " ").trim();

// Zeilen, die als Ganzes wegfallen
const ZEILE_WEG = [
  /https?:\/\/|www\./i,
  /^#|\s#\w/, // Hashtags
  /^(mit|regie|drehbuch|darsteller|besetzung|cast|starring|originaltitel|original title|genre|fsk|laufzeit|produktion|land|jahr|kamera|musik)\s*[:：]/i,
  /^(inhalt|inhaltsangabe|handlung|story|synopsis|beschreibung)\s*[:：]?\s*$/i,
  /^[•\-–—*✔✅★☆▶►➤👉🔹🔸]/u, // Aufzählungen (Werbepunkte, Kapitel)
  /^\d{1,2}:\d{2}/, // Kapitelmarken
  /©|℗|alle rechte|all rights|lizenz|copyright/i,
];

// Sätze, die innerhalb einer Zeile wegfallen (Aufrufe an die Zuschauer)
const SATZ_WEG = [
  /abonnier|abo\b|kanal\b|channel|newsletter/i,
  /\blike\b|liken|daumen|kommentar|teile(n)? (das|dieses) video|glocke/i,
  /ganze[rn]? \S*film|full movie|kostenlos|gratis|in voller länge|auf deutsch\b|in hd\b|\bhd\b/i,
  /schau (dir )?(jetzt )?(den|diesen) film|jetzt ansehen|viel spaß|gute unterhaltung|danke(,| für| dass)/i,
  /dein ansehen|unterstützung/i,
  // Sie-Form der Aufrufe (CiNENET): "Was denken Sie ...?", "Hat Ihnen der Film gefallen?"
  /was denken sie|hat ihnen|gefällt ihnen|schreiben sie (uns|es)|der sie bis zum ende|hauptdarsteller\s*:/i,
  /^(genres?|stichworte|tags|kategorie)\s*:/i,
  /amazon|prime video|netflix|instagram|facebook|tiktok|twitter/i,
];

// Direkte Anrede in einem kurzen Satz = Aufhänger ("Du wirst NIEMANDEM mehr
// trauen!", "Dieser Thriller lässt dich nicht los"). Ohne "ihr": das ist
// meist "ihr Leben", "ihr Mann" (sie), keine Anrede.
const ANREDE = /\b(du|dich|dir|dein|deine|deinen|deinem|deiner|euch|euer|eure)\b/i;
const EMOJI = /\p{Extended_Pictographic}/u;
const DEUTSCH = /\b(der|die|das|und|ein|eine|einen|ist|sich|mit|nicht|sie|er|als|auf|für|von|wird|zu|in|den|dem|des)\b/gi;

function saetze(zeile) {
  // Satzgrenze: . ! ? … gefolgt von Leerzeichen und Großbuchstabe/Anführungszeichen
  return zeile.split(/(?<=[.!?…])\s+(?=[A-ZÄÖÜ„"»0-9])/u).map(ws).filter(Boolean);
}

function istAufhaenger(satz) {
  if (EMOJI.test(satz)) return true;
  // Großbuchstaben-Wörter ("NIEMANDEM", "UNGLAUBLICHEN GESCHICHTE"); ab 5
  // Buchstaben, damit Kürzel wie FBI, NASA, CIA nicht zählen
  const gross = (satz.match(/\b[A-ZÄÖÜ]{5,}\b/g) || []).length;
  if (gross >= 1 && satz.length < 140) return true;
  if (ANREDE.test(satz) && satz.length < 110) return true;
  return false;
}

// Normalisiert für Vergleiche mit dem Filmtitel
const norm = (s) =>
  (s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// Zählt, wie oft jede Zeile bei den Videos eines Kanals vorkommt. Zeilen, die
// bei mindestens 3 Videos gleich sind, sind Kanalbausteine.
export function kanalZeilenZaehlen(videos) {
  const zahl = new Map();
  for (const v of videos) {
    const gesehen = new Set();
    for (const l of (v.description || "").split(/\n+/).map(ws).filter(Boolean)) {
      const k = `${v.channelName}|${l}`;
      if (gesehen.has(k)) continue;
      gesehen.add(k);
      zahl.set(k, (zahl.get(k) || 0) + 1);
    }
  }
  return zahl;
}

const MIN_ZEICHEN = 120;
const MAX_ZEICHEN = 600;

// Liefert den Inhaltstext oder "" (nichts Brauchbares gefunden)
export function inhaltAusBeschreibung(video, filmTitel, kanalZeilen) {
  const titelN = norm(filmTitel);
  const behalten = [];
  // " | " trennt bei CiNENET Abo-Aufruf und Inhalt in EINER Zeile
  // ("Kanal abonnieren ...: https://... | „A Rebel Born“ zeichnet ...").
  // Ohne Teilung fiel die ganze Zeile samt Inhaltstext wegen des Links weg
  // -- 60 CiNENET-Filme blieben so ohne Beschreibung. Geteilt wird nur, wenn
  // die Zeile einen Link enthält: Bei anderen Kanälen steht vor dem "|" oft
  // ein Werbesatz, der sonst als Inhalt durchrutschen würde.
  const zeilen = (video.description || "")
    .split(/\n+/)
    .flatMap((z) => (/https?:\/\/|www\./i.test(z) ? z.split(/\s+\|\s+/) : [z]));
  for (const roh of zeilen) {
    // Emojis am Zeilenanfang sind Deko ("🛑 Als Shanice erfährt ...") -- weg,
    // bevor geprüft wird; sonst fiele der ganze erste Satz als "Aufhänger" weg
    const zeile = ws(roh).replace(/^[\s~\p{Extended_Pictographic}\uFE0F\u200D]+/u, "");
    if (!zeile) continue;
    if ((kanalZeilen.get(`${video.channelName}|${zeile}`) || 0) >= 3) continue;
    if (ZEILE_WEG.some((r) => r.test(zeile))) continue;
    // Zeile ist nur der Titel (ggf. mit Jahr/Zusatz)
    const zn = norm(zeile);
    if (titelN && zn.length <= titelN.length + 12 && zn.includes(titelN)) continue;
    if (norm(video.title) === zn) continue;
    for (const s of saetze(zeile)) {
      if (SATZ_WEG.some((r) => r.test(s))) continue;
      if (istAufhaenger(s)) continue;
      if (s.length < 25) continue;
      // "~ Originaltitel: Mustang Sally Sie sind jung ..." -> Vorspann weg
      const ohneVorspann = s.replace(/^[~\s]*(?:[Oo]riginaltitel|ORIGINALTITEL)\s*:\s*[^.!?]*?\s(?=[A-ZÄÖÜ][a-zäöüß]*\s+[a-zäöüß])/u, "");
      behalten.push(ohneVorspann.replace(/^[\s~\p{Extended_Pictographic}\uFE0F|:–-]+/u, ""));
    }
  }
  let text = ws(behalten.join(" ").replace(/\*+/g, "")); // Markdown-Sternchen
  if (text.length < MIN_ZEICHEN) return "";
  if ((text.match(DEUTSCH) || []).length < 5) return ""; // kein deutscher Fließtext
  if (text.length > MAX_ZEICHEN) {
    const schnitt = text.slice(0, MAX_ZEICHEN);
    const ende = Math.max(schnitt.lastIndexOf(". "), schnitt.lastIndexOf("! "), schnitt.lastIndexOf("? "));
    text = ende > MIN_ZEICHEN ? schnitt.slice(0, ende + 1) : schnitt.replace(/\s+\S*$/, "") + " …";
  }
  return text;
}

// Ist die vorhandene Beschreibung Werbemüll? (Kanalspruch, Links, Abo-Aufruf)
const MUELL = [
  /dein ansehen ist die beste unterstützung/i,
  /spielfilme (im internet|kostenlos|online)/i,
  /auf \S+ kannst du ganze filme/i,
  /willkommen auf (dem|unserem) .{0,30}(youtube-)?kanal/i,
  /^(deutscher )?spielfilm\.?$/i,
  /prime video channel/i,
  /alle filme auf deutsch bietet/i,
];
export function istMuell(text) {
  const t = text || "";
  if (MUELL.some((r) => r.test(t))) return true;
  // Links und Abo-Aufrufe allein machen einen Text nicht zu Müll -- echte
  // TMDB-Texte enden oft mit "(Quelle: https://www.moviepilot.de/...)".
  // Müll nur, wenn ohne Links und Abo-Sätze kaum etwas übrig bleibt.
  if (/abonnier|https?:\/\/|www\./i.test(t)) {
    const rest = t
      .replace(/\(?\s*quelle:?\s*\S+\s*\)?/gi, "")
      .replace(/https?:\/\/\S+|www\.\S+/gi, "")
      .split(/(?<=[.!?])\s+/)
      .filter((satz) => !/abonnier/i.test(satz))
      .join(" ")
      .trim();
    return rest.length < 80;
  }
  return false;
}
