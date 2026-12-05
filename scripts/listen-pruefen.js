// Zeigt die Bestenlisten aus config/listen.json, wie build-site.js sie baut
// (gleiche Auswahl, gleiche gewichtete Note) -- ändert nichts.
//
//   node scripts/listen-pruefen.js              -> alle Listen
//   node scripts/listen-pruefen.js beste-western
import fs from "fs";
import { listenAuswaehlen } from "./lib/listen.js";

const filme = JSON.parse(fs.readFileSync("data/filme.json", "utf-8"));
const config = JSON.parse(fs.readFileSync("config/listen.json", "utf-8"));
const themen = JSON.parse(fs.readFileSync("config/themen.json", "utf-8"));
const nur = process.argv[2];
for (const l of listenAuswaehlen(filme, config, themen)) {
  if (nur && l.slug !== nur) continue;
  console.log(`\n== ${l.slug}: ${l.filme.length} von ${l.kandidaten} passenden Filmen`);
  l.filme.forEach((m, i) => console.log(`${String(i + 1).padStart(3)}. ${m.title} (${String(m.releaseDate || "").slice(0, 4)}) ${m.voteAverage} / ${m.voteCount} St. -- FSK ${m.fsk ?? "?"} -- ${m.channelName}`));
}
