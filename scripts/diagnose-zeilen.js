// Gibt den Diagnose-Bericht zeilenweise im Workflow-Protokoll aus (eine
// Zeile je Film). Hilfsskript für den Workflow "Diagnose", ändert nichts.
import fs from "fs";

const b = JSON.parse(fs.readFileSync("diagnose-ohne-tmdb.json", "utf-8"));
for (const z of b.filme) {
  const k = z.kandidat || {};
  const vergleich = z.bisherTmdbId ? (k.tmdbId === z.bisherTmdbId ? "GLEICH" : "ANDERS") : "-";
  console.log(
    ["ZEILE", z.kategorie, vergleich, z.kanal, z.titel, z.kopfzeile || "", k.tmdbId || "", k.titel || "", k.jahr || "", k.laufzeit || "", z.minuten, z.grund || ""].join(" | ")
  );
}
