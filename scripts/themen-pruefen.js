// Zeigt je Thema aus config/themen.json, welche Filme dazugehören -- zum
// Prüfen neuer oder geänderter Regeln, ändert nichts.
//
//   node scripts/themen-pruefen.js            -> Zahlen je Thema
//   node scripts/themen-pruefen.js haifilme   -> alle Filme eines Themas
import fs from "fs";
import { themenZuordnen } from "./lib/themen.js";

const filme = JSON.parse(fs.readFileSync("data/filme.json", "utf-8")).filter((m) => m.verfuegbar !== false && !m.titelUnsicher && m.slug);
const config = JSON.parse(fs.readFileSync("config/themen.json", "utf-8"));
const nur = process.argv[2];
for (const { thema, filme: t } of themenZuordnen(filme, config)) {
  if (nur && thema.slug !== nur) continue;
  const jeRegel = t.reduce((a, x) => ((a[x.regel] = (a[x.regel] || 0) + 1), a), {});
  console.log(`${thema.slug.padEnd(24)} ${String(t.length).padStart(4)}  je Regel ${JSON.stringify(jeRegel)}${t.length < 10 ? "  (unter 10 -> keine Seite)" : ""}`);
  if (nur) for (const { m, regel } of t) console.log(`   [${regel}] ${m.title} (${String(m.releaseDate || "").slice(0, 4)}) -- ${m.channelName}`);
}
