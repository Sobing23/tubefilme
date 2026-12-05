// Bestenlisten (seit 05.12.2026): Auswahl für /liste/<slug> aus
// config/listen.json. Genutzt von build-site.js und listen-pruefen.js.
import { themenZuordnen } from "./themen.js";

// Gewichtete Note wie in build-site.js (gewichteteNote, m = 50): Mittel aus
// TMDB-Note und Gesamtschnitt, je nach Zahl der Stimmen.
const M = 50;
export function gewichtet(filme) {
  let summe = 0;
  let stimmen = 0;
  for (const m of filme) if (m.voteCount > 0 && m.voteAverage) (summe += m.voteAverage * m.voteCount), (stimmen += m.voteCount);
  const mittel = stimmen ? summe / stimmen : 6;
  return (m) => {
    const v = m.voteCount || 0;
    return (v / (v + M)) * (m.voteAverage || 0) + (M / (v + M)) * mittel;
  };
}

// Liefert [{ ...liste, filme: [...], kandidaten: Zahl }]
export function listenAuswaehlen(alleFilme, config) {
  const filme = alleFilme.filter((m) => m.verfuegbar !== false && !m.titelUnsicher && m.slug);
  const note = gewichtet(filme);
  const listen = config.listen || [];
  return themenZuordnen(filme, { themen: listen }).map(({ thema: l, filme: t }) => {
    const kandidaten = t.map((x) => x.m);
    // Ein Film kann über mehrere Uploads doppelt da sein -- je TMDB-Film nur einmal
    const gesehen = new Set();
    const auswahl = kandidaten
      .filter((m) => (m.voteCount || 0) >= (l.minStimmen || 0))
      .sort((a, b) => note(b) - note(a))
      .filter((m) => {
        const k = m.tmdbId || m.videoId;
        if (gesehen.has(k)) return false;
        gesehen.add(k);
        return true;
      })
      .slice(0, l.anzahl || 25);
    return { ...l, filme: auswahl, kandidaten: kandidaten.length };
  });
}
