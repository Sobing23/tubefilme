// Jahr, Regie und Besetzung aus Videotitel und YouTube-Beschreibung
// (seit 06.12.2026). Genutzt von scripts/fill-from-video.js.
//
// Rund 1.300 Filme haben keine TMDB-Daten -- TMDB (und IMDb) kennen sie
// nicht. Die Kanäle nennen die Angaben aber oft selbst:
//   "Regie: Jürgen Goslar" / "Regisseur: ..." / "🎬 Regie: ..."
//   "Darsteller: A, B, C" / "Schauspieler: ..." / "Mit: A; B" / "Cast: ..."
//   "Cast:" gefolgt von einer Zeile je Person ("Iris Berben als Anna")
//   "Jahr: 1988" / "Land/Jahr: USA/1994" / "Titel (1994)" im Videotitel
//
// Bewusst streng: lieber keine Angabe als eine falsche. Ein Name muss aus
// 2 bis 4 groß geschriebenen Wörtern bestehen (Partikel wie "von", "de",
// "van" erlaubt); Zeilen mit Ziffern, Links oder Satzzeichen fallen weg.

const REGIE = /^(regie|regisseure?|regisseurin|director|directed by)$/i;
const BESETZUNG = /^(darsteller|hauptdarsteller|darstellerinnen|schauspieler|mit|cast|stars|starring|besetzung|in den hauptrollen|hauptrollen)$/i;
const JAHR = /^(jahr|produktionsjahr|erscheinungsjahr|land\/jahr|land \/ jahr|jahr\/land)$/i;
const PARTIKEL = new Set(["von", "van", "de", "del", "della", "di", "da", "der", "den", "la", "le", "du", "dos", "das", "bin", "al", "el", "y", "e", "zu", "jr.", "sr.", "jr", "sr", "ii", "iii"]);
const KEIN_NAME = /\b(film|filme|folge|staffel|kanal|youtube|abonnier|uvm|u\.a|und andere|and others|regie|drehbuch|musik|kamera|produktion|deutsch|german|english)\b/i;

// Deko am Zeilenanfang weg: Emojis, Aufzählungszeichen, Pfeile
const saeubern = (z) => (z || "").replace(/^[^\p{L}\p{N}]+/u, "").trim();

export function istName(s) {
  const t = (s || "").trim();
  if (t.length < 5 || t.length > 40) return false;
  if (/[\d:;!?@#/\\|"„“”()[\]{}<>=+*_]/.test(t) || /https?|www\./i.test(t)) return false;
  if (KEIN_NAME.test(t)) return false;
  const w = t.split(/\s+/);
  if (w.length < 2 || w.length > 4) return false;
  let gross = 0;
  for (const x of w) {
    if (PARTIKEL.has(x.toLowerCase())) continue;
    // Großbuchstabe am Anfang, danach Buchstaben, Punkt, Bindestrich, Apostroph
    if (!/^\p{Lu}[\p{L}.'’-]*$/u.test(x)) return false;
    gross++;
  }
  // Nicht alles in Versalien ("GANZER FILM")
  if (t === t.toUpperCase() && t.length > 8) return false;
  return gross >= 2;
}

// "Iris Berben als Anna", "Iris Berben – Anna", "Iris Berben (Anna)" -> Name
function nameAusEintrag(e) {
  return (e || "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\s+(als|as)\s+.*$/i, "")
    .replace(/\s+[–—-]\s+.*$/, "")
    .replace(/\s*[:：].*$/, "")
    .replace(/\s+/g, " ")
    .replace(/[.,]+$/, "")
    .trim();
}

function namenAusWert(wert) {
  return (wert || "")
    .replace(/\([^)]*\)/g, " ")
    .split(/[;,•·|]|\s+&\s+|\s+und\s+|\s+and\s+/i)
    .map(nameAusEintrag)
    .filter(istName);
}

const JETZT = new Date().getFullYear();
const jahrOk = (j) => j >= 1895 && j <= JETZT;

export function angabenAusVideo(titel, beschreibung) {
  const regie = [];
  const besetzung = [];
  let jahr = null;

  // Jahr im Videotitel: "(1994)" oder "| 1994 |"
  const jt = (titel || "").match(/\((?:[^)]*?\b)?((?:18|19|20)\d\d)\)/) || (titel || "").match(/\|\s*((?:19|20)\d\d)\s*(?:\||$)/);
  if (jt && jahrOk(+jt[1])) jahr = +jt[1];

  const zeilen = (beschreibung || "").split(/\r?\n/);
  for (let i = 0; i < zeilen.length; i++) {
    const z = saeubern(zeilen[i]);
    const x = z.match(/^([\p{L} /&]{2,22}?)\s*[:：]\s*(.*)$/u);
    if (!x) continue;
    const marke = x[1].trim();
    let wert = x[2].trim();
    const ziel = REGIE.test(marke) ? regie : BESETZUNG.test(marke) ? besetzung : null;
    if (JAHR.test(marke)) {
      const j = wert.match(/\b((?:18|19|20)\d\d)\b/);
      if (j && jahrOk(+j[1]) && !jahr) jahr = +j[1];
      continue;
    }
    if (!ziel) continue;
    if (wert) {
      for (const n of namenAusWert(wert)) if (!ziel.includes(n)) ziel.push(n);
    } else {
      // Leere Marke ("Cast:"): eine Person je Folgezeile, bis zur Leerzeile
      // oder nächsten Marke
      for (let k = i + 1; k < zeilen.length && k <= i + 12; k++) {
        const f = saeubern(zeilen[k]);
        if (!f) break;
        if (/^[\p{L} /&]{2,22}\s*[:：]\s*\S/u.test(f) && !istName(nameAusEintrag(f))) break;
        const n = nameAusEintrag(f);
        if (istName(n) && !ziel.includes(n)) ziel.push(n);
        else if (!istName(n)) break;
      }
    }
  }
  // Wer als Regie genannt ist, steht nicht auch in der Besetzung, wenn die
  // Besetzung aus derselben Sammelzeile kam -- nur exakte Dopplung entfernen
  return { jahr, regie: regie.slice(0, 3), besetzung: besetzung.filter((n) => !regie.includes(n) || besetzung.length <= 2).slice(0, 5) };
}
