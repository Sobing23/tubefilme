// "Gut zu wissen" auf den Filmseiten (seit 23.12.2026): Angaben, die nur tubefilme hat, statt
// umformulierter Inhaltsangaben. Alles wird aus data/filme.json berechnet.
//   Fassung    -- Videolänge gegen die Originallaufzeit bei TMDB
//   Einordnung -- Platz unter den bestbewerteten Filmen (Genre oder Jahrzehnt)
//   Weitere    -- andere Filme derselben Personen im Archiv
// Deutlich kürzere Videos (unter 90 %) sind entweder andere Fassungen ODER
// falsch zugeordnet ("American Sniper" war "US Sniper", gefunden 23.12.2026).
// Der Satz dazu erscheint nur, wenn der Videotext Regie oder Besetzung nennt
// (istBestaetigt); der Rest gehört auf die Prüfliste.
// Plätze stehen nur in Stufen (10/25/50/100), damit sich nicht täglich
// tausende Seiten ändern.
export function videoMinuten(iso) {
  const x = String(iso || "").match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  return x ? (+x[1] || 0) * 60 + (+x[2] || 0) + (+x[3] || 0) / 60 : 0;
}

const datum = (iso) => new Date(iso).toLocaleDateString("de-DE", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Berlin" });
const minuten = (n) => `${n} ${n === 1 ? "Minute" : "Minuten"}`;
const dativ = (plural) => (/[ns]$/.test(plural) ? plural : `${plural}n`);
const PLATZHALTER = /^(k\.?\s?a\.?|n\/?a|unbekannt|unknown|various|diverse)$/i;
const STUFEN = [10, 25, 50, 100];

// Nennt Titel oder Beschreibung des Videos jemanden aus Regie/Besetzung?
export function istBestaetigt(m, videoText) {
  const t = String(videoText || "").toLowerCase();
  return [...(m.director || []), ...(m.cast || [])].some((n) => n && n.includes(" ") && t.includes(n.toLowerCase()));
}

// Einmal je Lauf: Ranglisten und Personen. note = gewichteteNote aus
// build-site.js, genres = { id: Mehrzahl }, z. B. { 27: "Horrorfilme" }
export function faktenVorbereiten(filme, { note, genres }) {
  const offen = filme.filter((m) => m.verfuegbar !== false && !m.titelUnsicher && m.slug);
  const gesehen = new Set();
  const einmal = offen.filter((m) => !m.tmdbId || (!gesehen.has(m.tmdbId) && gesehen.add(m.tmdbId)));
  const listen = new Map();
  const dazu = (key, name, m) => { if (!listen.has(key)) listen.set(key, { name, filme: [] }); listen.get(key).filme.push(m); };
  for (const m of einmal) {
    if (!((m.voteCount || 0) >= 50)) continue;
    for (const id of m.genreIds || []) if (genres[id]) dazu(`g${id}`, dativ(genres[id]), m);
    const jahr = parseInt(m.releaseDate, 10);
    if (jahr) { const j = Math.floor(jahr / 10) * 10; dazu(`j${j}`, `Filmen der ${j}er`, m); }
  }
  const platz = new Map();
  for (const l of listen.values()) {
    if (l.filme.length < 40) continue;
    l.filme.sort((a, b) => note(b) - note(a));
    l.filme.slice(0, 100).forEach((m, i) => {
      // Nur nennen, wenn der Platz im oberen Viertel der Liste liegt
      const stufe = STUFEN.find((s) => i < s);
      if (stufe > l.filme.length / 4) return;
      const alt = platz.get(m.tmdbId || m.videoId);
      if (!alt || stufe < alt.stufe) platz.set(m.tmdbId || m.videoId, { stufe, name: l.name });
    });
  }
  const personen = new Map();
  for (const m of einmal) for (const n of new Set([...(m.cast || []), ...(m.director || [])])) {
    if (!n || PLATZHALTER.test(n)) continue;
    if (!personen.has(n)) personen.set(n, []);
    personen.get(n).push(m);
  }
  for (const l of personen.values()) l.sort((a, b) => note(b) - note(a));
  return { platz, personen };
}

// Liefert [{ label, teile }]; teile sind Texte, { film } oder { kanal } für Links.
export function filmFakten(m, ctx, { bestaetigt = false } = {}) {
  const aus = [];
  const video = Math.round(videoMinuten(m.duration));
  const seit = m.publishedAt ? ` und ist dort seit dem ${datum(m.publishedAt)} online` : "";
  const fassung = [];
  if (video && m.runtime && m.tmdbId) {
    const diff = m.runtime - video;
    const anteil = video / m.runtime;
    if (diff === 0) fassung.push(`Mit ${minuten(video)} ist das Video genauso lang wie das Original.`);
    else if (Math.abs(diff) <= 2) fassung.push(`Mit ${minuten(video)} ist das Video praktisch so lang wie das Original (${m.runtime} Minuten).`);
    else if (diff < 0) fassung.push(`Das Video dauert ${minuten(video)}, für das Original sind ${m.runtime} Minuten angegeben. Die ${minuten(-diff)} mehr können von einer längeren Fassung oder von Vor- und Abspann des Kanals kommen.`);
    else if (anteil >= 0.94) fassung.push(`Das Video dauert ${minuten(video)}, das Original ${m.runtime}. Das passt zu einer TV-Fassung, die rund vier Prozent schneller läuft: Gekürzt ist der Film deshalb wahrscheinlich nicht.`);
    else if (anteil >= 0.9) fassung.push(`Das Video dauert ${minuten(video)}, das Original ${m.runtime}. Ein Teil davon kann an einer schneller laufenden TV-Fassung liegen, kleinere Kürzungen sind aber möglich.`);
    else if (bestaetigt) fassung.push(`Das Video dauert ${minuten(video)}, das Original ${m.runtime}. Hier läuft also vermutlich eine kürzere Fassung.`);
    else fassung.push(`Das Video dauert ${minuten(video)}.`);
  } else if (video) fassung.push(`Das Video dauert ${minuten(video)}.`);
  aus.push({ label: "Fassung", teile: ["Der Film läuft beim YouTube-Kanal ", { kanal: m.channelName }, `${seit}. ${fassung.join(" ")}`.trimEnd()] });

  const p = ctx.platz.get(m.tmdbId || m.videoId);
  if (p) aus.push({ label: "Einordnung", teile: [`Gehört zu den ${p.stufe} bestbewerteten ${p.name} auf tubefilme.`] });

  const drehbuch = (m.writer || []).filter((n) => !PLATZHALTER.test(n)).slice(0, 3);
  const regie = m.director || [];
  if (drehbuch.length) aus.push({
    label: "Drehbuch",
    teile: [drehbuch.length === 1 && regie.length === 1 && drehbuch[0] === regie[0] ? `${drehbuch[0]}, wie auch die Regie` : drehbuch.join(", ")],
  });

  // Höchstens zwei Personen: Regie zuerst, dann die mit den meisten Filmen
  const eigene = (n) => (ctx.personen.get(n) || []).filter((x) => x.videoId !== m.videoId && x.title !== m.title && (!m.tmdbId || x.tmdbId !== m.tmdbId));
  const kandidaten = [...new Set([...regie, ...(m.cast || [])])]
    .map((n) => ({ n, filme: eigene(n), regie: regie.includes(n) }))
    .filter((k) => k.filme.length)
    .sort((a, b) => b.regie - a.regie || b.filme.length - a.filme.length)
    .slice(0, 2);
  const genannt = new Set();
  const teile = [];
  for (const k of kandidaten) {
    const zwei = k.filme.filter((x) => !genannt.has(x.slug)).slice(0, 2);
    if (!zwei.length) continue;
    zwei.forEach((x) => genannt.add(x.slug));
    if (teile.length) teile.push(" ");
    teile.push(`${k.n} (${k.filme.length} ${k.filme.length === 1 ? "weiterer Film" : "weitere Filme"}): `, { film: zwei[0] });
    if (zwei[1]) teile.push(" und ", { film: zwei[1] });
    if (!/\.$/.test((zwei[1] || zwei[0]).title)) teile.push(".");
  }
  if (teile.length) aus.push({ label: "Auch auf tubefilme", teile });
  return aus;
}
