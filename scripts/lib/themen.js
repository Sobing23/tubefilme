// Themenseiten (seit 05.12.2026): ordnet Filme den Themen aus
// config/themen.json zu. Genutzt von build-site.js und themen-pruefen.js.
//
// Ein Film gehört zu einem Thema, wenn mindestens EINE Regel passt und der
// Ausschluss nicht greift. In einer Regel müssen alle genannten Bedingungen
// passen (siehe _hinweis in config/themen.json).

const jahr = (m) => parseInt(String(m.releaseDate || "").slice(0, 4), 10) || m.videoJahr || 0;
const fskWert = (m) => String(m.fsk ?? "").replace(/\D/g, "");

function regelPasst(r, m, re) {
  if (r.titel && !re.titel.test(`${m.title || ""} ${m.originalTitle || ""}`)) return false;
  if (r.inhalt && !re.inhalt.test(m.overview || "")) return false;
  if (r.kanal && !r.kanal.includes(m.channelName)) return false;
  if (r.personen && ![...(m.cast || []), ...(m.director || [])].some((n) => re.personen.test(n))) return false;
  if (r.genres && !(m.genreIds || []).some((g) => r.genres.includes(g))) return false;
  if (r.ohneGenres && (m.genreIds || []).some((g) => r.ohneGenres.includes(g))) return false;
  // hauptgenre: das erste TMDB-Genre (bei TMDB das prägende) muss passen --
  // für Bestenlisten, sonst steht z. B. Buster Keatons "Sherlock Jr." oben
  // bei den Actionfilmen
  if (r.hauptgenre && !r.hauptgenre.includes((m.genreIds || [])[0])) return false;
  if (r.fsk && !r.fsk.includes(fskWert(m))) return false;
  if (r.jahrVon || r.jahrBis) {
    const j = jahr(m);
    if (!j || (r.jahrVon && j < r.jahrVon) || (r.jahrBis && j > r.jahrBis)) return false;
  }
  return true;
}

// Liefert [{ thema, filme: [{ m, regel }] }] in der Reihenfolge der Datei.
// regel = Index der ersten passenden Regel (für die Prüfung).
export function themenZuordnen(filme, config) {
  return (config.themen || []).map((t) => {
    const regeln = t.regeln.map((r) => ({
      r,
      re: {
        titel: r.titel ? new RegExp(r.titel, "iu") : null,
        inhalt: r.inhalt ? new RegExp(r.inhalt, "iu") : null,
        personen: r.personen ? new RegExp(r.personen, "iu") : null,
      },
    }));
    const aus = t.ausschluss ? new RegExp(t.ausschluss, "iu") : null;
    const treffer = [];
    for (const m of filme) {
      if (aus && aus.test(`${m.title || ""} ${m.originalTitle || ""}`)) continue;
      const i = regeln.findIndex(({ r, re }) => regelPasst(r, m, re));
      if (i >= 0) treffer.push({ m, regel: i });
    }
    return { thema: t, filme: treffer };
  });
}
