// Übernimmt Jahr, Regie und Besetzung aus Videotitel und YouTube-Beschreibung
// für Filme OHNE TMDB-Daten (seit 06.12.2026). Läuft im Scan vor
// fetch-cast.js.
//
//   node scripts/fill-from-video.js            -> ändert data/filme.json
//   node scripts/fill-from-video.js --trocken  -> zählt nur
//
// Hintergrund: Rund 1.350 Filme kennt TMDB nicht. Bei 698 davon nennt der
// Kanal selbst Jahr, Regie oder Besetzung (lib/video-angaben.js). Vorher
// standen diese Filme ohne jede Angabe da und fehlten auf Personenseiten, in
// den Jahrzehnt-Filtern und bei "Ähnliche Filme".
//
// Gesetzt werden cast, director (Listen), videoJahr (Zahl) und die Marke
// angabenQuelle: "youtube". Bekommt der Film später doch eine TMDB-Zuordnung,
// räumt dieses Skript die YouTube-Angaben wieder ab -- fetch-cast.js holt
// dann im selben Lauf die TMDB-Besetzung. TMDB-Angaben werden nie
// überschrieben.

import fs from "fs";
import { angabenAusVideo } from "./lib/video-angaben.js";

const TROCKEN = process.argv.includes("--trocken");
const filme = JSON.parse(fs.readFileSync("data/filme.json", "utf-8"));
const videos = new Map(JSON.parse(fs.readFileSync("data/candidates.json", "utf-8")).map((v) => [v.videoId, v]));

const z = { abgeraeumt: 0, gefuellt: 0, jahr: 0, regie: 0, besetzung: 0, unveraendert: 0 };
let geaendert = false;
for (const m of filme) {
  if (m.tmdbId) {
    if (m.angabenQuelle === "youtube") {
      // inzwischen bei TMDB gefunden: Platz machen für die TMDB-Angaben
      delete m.cast;
      delete m.director;
      delete m.videoJahr;
      delete m.angabenQuelle;
      z.abgeraeumt++;
      geaendert = true;
    }
    continue;
  }
  const v = videos.get(m.videoId);
  if (!v) continue;
  const a = angabenAusVideo(m.youtubeTitle || v.title, v.description);
  if (!a.jahr && !a.regie.length && !a.besetzung.length) continue;
  // Nennt das Video eine Angabe, gilt sie -- auch wenn im Feld schon etwas
  // steht: Bei einem Film ohne TMDB-Zuordnung kann das nur ein Rest einer
  // verworfenen (falschen) Zuordnung sein. Nennt es keine, bleibt das Feld.
  const vorher = JSON.stringify([m.cast, m.director, m.videoJahr, m.angabenQuelle]);
  if (a.besetzung.length) m.cast = a.besetzung;
  if (a.regie.length) m.director = a.regie;
  if (a.jahr) m.videoJahr = a.jahr;
  m.angabenQuelle = "youtube";
  if (JSON.stringify([m.cast, m.director, m.videoJahr, m.angabenQuelle]) === vorher) {
    z.unveraendert++;
    continue;
  }
  z.gefuellt++;
  if (a.jahr) z.jahr++;
  if (a.regie.length) z.regie++;
  if (a.besetzung.length) z.besetzung++;
  geaendert = true;
}
console.log(
  `Angaben aus dem Video: ${z.gefuellt} Filme neu/aktualisiert (Jahr ${z.jahr}, Regie ${z.regie}, Besetzung ${z.besetzung}), ${z.unveraendert} unverändert, ${z.abgeraeumt} abgeräumt (jetzt TMDB).`
);
if (!TROCKEN && geaendert) fs.writeFileSync("data/filme.json", JSON.stringify(filme, null, 2), "utf-8");
