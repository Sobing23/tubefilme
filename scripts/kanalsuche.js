// Kanalsuche (seit 05.12.2026): neue YouTube-Kanäle mit ganzen Filmen finden.
//
//   node scripts/kanalsuche.js
//
// Läuft nur über den Workflow "Kanalsuche" (Knopfdruck). Sucht mit rund 30
// Suchbegriffen nach langen deutschsprachigen Videos, sammelt alle Kanäle,
// die weder in config/channels.json noch in config/abgelehnte-kanaele.json
// stehen, und schreibt zu jedem einen Steckbrief: Beschreibung, Alter,
// Abonnenten, Anteil langer Videos, Beispieltitel, Lizenzhinweise.
//
// Ändert KEINE Daten. Ergebnis: kanalsuche.json (Artefakt) und je Kanal ein
// Block "KANAL | ..." im Protokoll.
//
// Kontingent: search.list kostet 100 Einheiten (von 10.000 am Tag), alles
// andere 1. Bei ~35 Suchen und ~100 Kandidaten rund 4.000 Einheiten.

import fs from "fs";

const KEY = process.env.YOUTUBE_API_KEY;
const API = "https://www.googleapis.com/youtube/v3";
const MAX_KANDIDATEN = Number(process.env.MAX_KANDIDATEN || 120);

const SUCHEN = [
  "ganzer film deutsch",
  "spielfilm deutsch ganzer film",
  "kompletter film deutsch",
  "film in voller länge deutsch",
  "ganzer film auf deutsch kostenlos",
  "spielfilm in voller länge",
  "actionfilm ganzer film deutsch",
  "thriller ganzer film deutsch",
  "krimi ganzer film deutsch",
  "komödie ganzer film deutsch",
  "drama ganzer film deutsch",
  "liebesfilm ganzer film deutsch",
  "horrorfilm ganzer film deutsch",
  "science fiction film deutsch ganzer film",
  "western ganzer film deutsch",
  "kriegsfilm ganzer film deutsch",
  "abenteuerfilm ganzer film deutsch",
  "familienfilm ganzer film deutsch",
  "kinderfilm ganzer film deutsch",
  "animationsfilm ganzer film deutsch",
  "weihnachtsfilm ganzer film deutsch",
  "historienfilm ganzer film deutsch",
  "martial arts film deutsch ganzer film",
  "fantasy film ganzer film deutsch",
  "tierfilm spielfilm ganzer film deutsch",
  "klassiker ganzer film deutsch",
  "heimatfilm ganzer film",
  "fernsehfilm ganzer film deutsch",
  "biopic ganzer film deutsch",
  "katastrophenfilm ganzer film deutsch",
];
// Kanalsuche (Rechteinhaber nennen sich in der Kanalbeschreibung)
const KANAL_SUCHEN = ["PLAION PICTURES", "Spielfilme kostenlos lizenziert", "ganze Filme deutsch Kanal"];

// Runde 2 (seit 06.12.2026, SUCHRUNDE=2): andere Begriffe, weil Runde 1 immer
// dieselben Kanäle findet -- Nischen, Jahrzehnte, und die Namen deutscher
// Verleiher und Labels als Kanalsuche.
const SUCHEN_2 = [
  "ganzer film deutsch 2026",
  "neuer film in voller länge deutsch",
  "spielfilm deutsch hd komplett",
  "klassiker der filmgeschichte deutsch ganzer film",
  "film noir deutsch ganzer film",
  "stummfilm deutsch ganzer film",
  "defa film ganzer film",
  "deutscher film 50er jahre ganzer film",
  "70er jahre film deutsch ganzer film",
  "80er jahre actionfilm deutsch ganzer film",
  "eastern ganzer film deutsch",
  "italowestern ganzer film deutsch",
  "monsterfilm ganzer film deutsch",
  "endzeitfilm ganzer film deutsch",
  "psychothriller ganzer film deutsch",
  "romantische komödie ganzer film deutsch",
  "musikfilm ganzer film deutsch",
  "sportfilm ganzer film deutsch",
  "abenteuerfilm für kinder ganzer film deutsch",
  "märchenfilm ganzer film deutsch",
  "anime film deutsch ganzer film",
  "arthouse film deutsch ganzer film",
  "independent film deutsch ganzer film",
  "wahre begebenheit film deutsch ganzer film",
  "tv film deutsch ganzer film zdf ard klassiker",
];
const KANAL_SUCHEN_2 = [
  "Tiberius Film",
  "Busch Media Group",
  "Lighthouse Home Entertainment",
  "Great Movies",
  "SchröderMedia",
  "KSM Film",
  "Pidax Film",
  "Filmjuwelen",
  "Splendid Film",
  "Ascot Elite",
  "EuroVideo",
  "Eurovideo Medien",
  "capelight pictures",
  "Koch Films",
  "MFA+ FilmDistribution",
  "Meteor Film",
  "White Pearl Movies",
  "justbridge entertainment",
  "Indeed Film",
  "UCM.ONE",
  "Alive AG Film",
  "Beta Film",
  "Constantin Film ganze Filme",
  "Filmverleih offizieller Kanal ganze Filme",
  "kostenlose Filme offiziell lizenziert deutsch",
];
const RUNDE = process.env.SUCHRUNDE === "2" ? 2 : 1;

const LIZENZ = /lizenz|lizenziert|licen[cs]e|rechteinhaber|rights holder|offiziell(er)? kanal|official channel|vertrieb|verleih|distribut|©|℗|gmbh|ltd\.?|inc\.?|pictures|entertainment|home entertainment/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let einheiten = 0;

async function api(pfad, params, kosten = 1) {
  const qs = new URLSearchParams({ ...params, key: KEY });
  for (let versuch = 0; versuch < 3; versuch++) {
    const res = await fetch(`${API}/${pfad}?${qs}`);
    if (res.ok) {
      einheiten += kosten;
      return res.json();
    }
    const text = await res.text();
    if (res.status === 403 && /quota/i.test(text)) throw new Error("YouTube-Kontingent erschöpft");
    await sleep(1000 * (versuch + 1));
    if (versuch === 2) throw new Error(`YouTube ${pfad}: HTTP ${res.status} ${text.slice(0, 200)}`);
  }
}

function minuten(dauer) {
  const x = (dauer || "").match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  return x ? (+x[1] || 0) * 60 + (+x[2] || 0) + (+x[3] || 0) / 60 : 0;
}

async function main() {
  if (!KEY) throw new Error("YOUTUBE_API_KEY fehlt");
  const bekannt = new Set(JSON.parse(fs.readFileSync("config/channels.json", "utf-8")).channels.map((c) => c.channelId));
  const abgelehnt = new Set(JSON.parse(fs.readFileSync("config/abgelehnte-kanaele.json", "utf-8")).kanaele.map((c) => c.channelId));

  // 1. Suchen: Kanal -> Treffer (Anzahl, Suchbegriffe, Beispieltitel)
  const treffer = new Map();
  const merke = (channelId, name, suche, titel) => {
    if (bekannt.has(channelId) || abgelehnt.has(channelId)) return;
    if (!treffer.has(channelId)) treffer.set(channelId, { channelId, name, anzahl: 0, suchen: new Set(), titel: [] });
    const t = treffer.get(channelId);
    t.anzahl++;
    t.suchen.add(suche);
    if (titel && t.titel.length < 5) t.titel.push(titel);
  };
  let bekannteTreffer = 0;
  for (const q of RUNDE === 2 ? SUCHEN_2 : SUCHEN) {
    const j = await api("search", { part: "snippet", q, type: "video", videoDuration: "long", relevanceLanguage: "de", regionCode: "DE", maxResults: "50" }, 100);
    for (const it of j.items || []) {
      if (bekannt.has(it.snippet.channelId)) bekannteTreffer++;
      merke(it.snippet.channelId, it.snippet.channelTitle, q, it.snippet.title);
    }
  }
  for (const q of RUNDE === 2 ? KANAL_SUCHEN_2 : KANAL_SUCHEN) {
    const j = await api("search", { part: "snippet", q, type: "channel", relevanceLanguage: "de", regionCode: "DE", maxResults: "50" }, 100);
    for (const it of j.items || []) merke(it.snippet.channelId, it.snippet.channelTitle, `Kanal: ${q}`, null);
  }
  console.log(`Kanalsuche Runde ${RUNDE}: ${RUNDE === 2 ? SUCHEN_2.length + KANAL_SUCHEN_2.length : SUCHEN.length + KANAL_SUCHEN.length} Suchen, ${bekannteTreffer} Treffer bei bekannten Kanälen, ${treffer.size} neue Kanäle.`);

  // 2. Steckbriefe (die meistgetroffenen zuerst)
  const kandidaten = [...treffer.values()].sort((a, b) => b.anzahl - a.anzahl).slice(0, MAX_KANDIDATEN);
  const steckbriefe = [];
  for (let i = 0; i < kandidaten.length; i += 50) {
    const teil = kandidaten.slice(i, i + 50);
    const j = await api("channels", { part: "snippet,statistics,contentDetails,brandingSettings", id: teil.map((k) => k.channelId).join(",") });
    for (const c of j.items || []) {
      const k = teil.find((x) => x.channelId === c.id);
      steckbriefe.push({
        ...k,
        suchen: [...k.suchen],
        name: c.snippet.title,
        handle: c.snippet.customUrl || null,
        land: c.snippet.country || null,
        gegruendet: (c.snippet.publishedAt || "").slice(0, 10),
        abonnenten: c.statistics.hiddenSubscriberCount ? null : Number(c.statistics.subscriberCount),
        videos: Number(c.statistics.videoCount),
        beschreibung: (c.snippet.description || "").replace(/\s+/g, " ").slice(0, 500),
        uploads: c.contentDetails.relatedPlaylists.uploads,
      });
    }
  }

  // 3. Je Kanal die letzten 50 Uploads: Laufzeiten, Titel, Lizenzhinweise
  for (const s of steckbriefe) {
    try {
      const pl = await api("playlistItems", { part: "snippet,contentDetails", playlistId: s.uploads, maxResults: "50" });
      const ids = (pl.items || []).map((x) => x.contentDetails.videoId);
      const vd = ids.length ? await api("videos", { part: "contentDetails,snippet", id: ids.join(",") }) : { items: [] };
      const lang = vd.items.filter((v) => minuten(v.contentDetails.duration) >= 60);
      s.stichprobe = vd.items.length;
      s.ueber60 = lang.length;
      s.beispiele = lang.slice(0, 10).map((v) => `${v.snippet.title.slice(0, 90)} (${Math.round(minuten(v.contentDetails.duration))} min)`);
      s.lizenzImKanal = LIZENZ.test(s.beschreibung);
      s.lizenzInVideos = vd.items.filter((v) => LIZENZ.test(v.snippet.description || "")).length;
      const beispielLizenz = vd.items.map((v) => (v.snippet.description || "").split("\n").find((l) => LIZENZ.test(l))).find(Boolean);
      s.lizenzZeile = beispielLizenz ? beispielLizenz.trim().slice(0, 200) : null;
      s.sprache = vd.items.map((v) => v.snippet.defaultAudioLanguage || v.snippet.defaultLanguage).filter(Boolean).reduce((a, l) => ((a[l] = (a[l] || 0) + 1), a), {});
    } catch (e) {
      s.fehler = e.message;
    }
  }

  steckbriefe.sort((a, b) => (b.ueber60 || 0) - (a.ueber60 || 0) || b.anzahl - a.anzahl);
  fs.writeFileSync("kanalsuche.json", JSON.stringify({ erstellt: new Date().toISOString(), einheiten, kanaele: steckbriefe }, null, 1));
  console.log(`Steckbriefe: ${steckbriefe.length}, davon mit mind. 10 Videos über 60 min: ${steckbriefe.filter((s) => s.ueber60 >= 10).length}. Verbrauchte Einheiten: ${einheiten}.`);
  for (const s of steckbriefe) {
    console.log(
      [
        "KANAL",
        s.name,
        s.channelId,
        s.handle || "",
        `seit ${s.gegruendet}`,
        `${s.abonnenten ?? "?"} Abos`,
        `${s.videos} Videos`,
        `lang ${s.ueber60 ?? "?"}/${s.stichprobe ?? "?"}`,
        `Suchtreffer ${s.anzahl}`,
        `Lizenz Kanal:${s.lizenzImKanal ? "ja" : "nein"} Videos:${s.lizenzInVideos ?? "?"}`,
        `Sprache ${JSON.stringify(s.sprache || {})}`,
      ].join(" | ")
    );
    console.log(`  BESCHREIBUNG: ${s.beschreibung || "-"}`);
    if (s.lizenzZeile) console.log(`  LIZENZZEILE: ${s.lizenzZeile}`);
    for (const b of s.beispiele || []) console.log(`  FILM: ${b}`);
    if (s.fehler) console.log(`  FEHLER: ${s.fehler}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
