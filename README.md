# tubefilme.de — Dokumentation

Serverless betriebenes Archiv deutschsprachiger Filme, die auf YouTube legal in voller Länge verfügbar sind. Kein Server, keine Datenbank, kein Build-Schritt bei Vercel: Eine nächtliche GitHub Action sammelt die Daten ein, erzeugt daraus fertige HTML-Seiten und legt alles ins Repository. Vercel liefert die Dateien nur noch aus.

- **Repository:** `Sobing23/tubefilme`
- **Hosting:** Vercel, verbunden mit `main` — jeder Commit löst eine Auslieferung aus
- **Domain:** `tubefilme.de` (bei Strato, per A-Record und CNAME auf Vercel gezeigt)
- **Bestand (13.11.2026):** rund 8.600 Filme aus 68 Quellen (63 Kanäle, 5 Playlist-Anbieter); seit 05.12.2026 80 Quellen, davon rund 7.900 abspielbar; rund 6.700 mit TMDB-Treffer

---

## Inhalt

1. [Aufbau](#aufbau)
2. [Die Pipeline Schritt für Schritt](#die-pipeline-schritt-für-schritt)
3. [Datendateien](#datendateien)
4. [Die Zuordnungslogik im Detail](#die-zuordnungslogik-im-detail)
5. [Titel aus reißerischen Videos gewinnen](#titel-aus-reißerischen-videos-gewinnen)
6. [Verfügbarkeit und Reparatur](#verfügbarkeit-und-reparatur)
7. [Seiten und Adressen](#seiten-und-adressen)
8. [Anbieter und Profile](#anbieter-und-profile)
9. [Frontend](#frontend)
10. [Review-Werkzeug](#review-werkzeug)
11. [Hosting bei Vercel](#hosting-bei-vercel)
12. [Wiederkehrende Aufgaben](#wiederkehrende-aufgaben)
13. [Fallstricke](#fallstricke)
14. [Offene Punkte](#offene-punkte)

---

## Aufbau

```
.github/workflows/
  scan.yml              nächtlich 02:00 UTC + manuell   -> normaler Durchlauf
  rematch.yml           nur manuell                     -> Neubewertung bestehender Zuordnungen
  availability.yml      nur manuell                     -> Verfügbarkeitsprüfung bei YouTube
  cleanup-posters.yml   nur manuell, einmalig           -> hat den ungenutzten Poster-Ordner entfernt

config/
  channels.json         Kanalliste + Anbieter-Profile

scripts/
  fetch-youtube.js       Videos je Kanal einsammeln (inkrementell)
  filter-movies.js       Shorts, Trailer, Serienfolgen, Interviews aussortieren
  match-tmdb.js          TMDB-Zuordnung -- das Herzstück
  verify-plausibility.js Zuordnungen in Stufen belegen, unbelegte neu suchen
  cleanup-matches.js     Sicherheitsnetz gegen doppelte tmdbIds
  remove-documentaries.js  Dokumentationen entfernen (nur Spielfilme)
  prune-excluded.js      neue Filterregeln rückwirkend auf den Bestand anwenden
  auto-verify.js         unsichere Zuordnungen gegen die Besetzung prüfen
  absorb-unmatched.js    nicht auffindbare Filme aus YouTube-Daten übernehmen
  fix-titles.js          Werbeüberschriften in Titeln durch echte Filmtitel ersetzen
  merge-duplicates.js    Mehrfacheinträge ohne TMDB zusammenführen (Titel + Laufzeit)
  fetch-cast.js          Besetzung, Regie, Drehbuch von TMDB
  fetch-fsk.js           deutsche Alterseinstufung von TMDB
  repair-unavailable.js  tote Videos ersetzen oder kennzeichnen
  build-site.js          Index, Startseite, Filmseiten, Sitemap erzeugen
  check-availability.js  Verfügbarkeit bei YouTube prüfen
  reset-for-rematch.js   fragwürdige Zuordnungen zur Neubewertung freigeben
  resolve-channel.js     @handle -> Kanal-ID
  cache-images.js        STILLGELEGT, siehe Fallstricke

data/                    sämtliche Daten als JSON (siehe unten)
film/                    eine erzeugte HTML-Seite je Film + style.css
index.html               Startseite -- ERZEUGT, nicht von Hand bearbeiten
alle.html                Trefferliste mit Suche, Filtern und Sortierung
review.html              privates Pflegewerkzeug (nicht verlinkt)
sitemap.xml, robots.txt  ERZEUGT
vercel.json              saubere Adressen und Zwischenspeicher-Regeln
```

**Benötigte Secrets** (Repository → Settings → Secrets → Actions):
`YOUTUBE_API_KEY`, `TMDB_BEARER_TOKEN`

**Nicht von Hand bearbeiten:** `index.html`, `sitemap.xml`, `robots.txt` und alles unter `film/` werden bei jedem Lauf von `build-site.js` neu geschrieben. Änderungen daran gehören in den Generator.

---

## Die Pipeline Schritt für Schritt

Reihenfolge in `scan.yml` — sie ist nicht beliebig:

| # | Schritt | Was passiert | API-Kosten |
|---|---|---|---|
| 1 | `fetch-youtube` | Neue Videos je Kanal. Über `data/state.json` inkrementell: bekannte Videos beenden die Suche vorzeitig. Neue Kanäle laufen automatisch einmal vollständig durch. | YouTube |
| 2 | `filter-movies` | Aussortiert: kürzer als 15 Minuten, Trailer/Teaser/Clip im Titel, Serienschlüsselwörter (Folge, Staffel, Serie, Miniserie, Episode, Webserie), **Doku-Wörter** (Doku, Dokumentation, Dokumentarfilm, Documentary, Reportage), **Videos mit arabischer Schrift im Titel** (seit 12.11.2026: arabische Serienfolgen von Stream Hier, Musikvideos von Amelia), **nicht deutsch synchronisierte Filme** (seit 12.11.2026, siehe [Nur deutsch synchronisiert](#nur-deutsch-synchronisiert)), **Dokus, die sich in der Beschreibung selbst so nennen** („Diese Dokumentation zeigt …“, „In diesem Dokumentarfilm …“, „unserer Tierdokumentationsreihe“ — nicht „eine Dokumentation über …“, das kommt in Spielfilmhandlungen vor) sowie **alle Videos von Kanälen mit `inPruefung`** (siehe [Anbieter und Profile](#anbieter-und-profile)). | — |
| 3 | `match-tmdb` | Zuordnung zu TMDB. Details unten. | TMDB |
| 3k | `match-tmdb --youtube-nachsuche --nur-korrekturen` | Sucht die von Hand betitelten Filme (`titel-korrekturen.json`) mit ihrem Titel und Jahr bei TMDB — die kleine, nächtliche Ausgabe der Nachsuche (siehe [Titel von Hand](#titel-von-hand-titel-korrekturenjson)). | TMDB (wenige Dutzend) |
| 3r | `fetch-runtime` | Laufzeit (Minuten) aus TMDB für Filme ohne `runtime` — beim ersten Lauf alle (~12 Minuten), danach nur neue. | TMDB |
| 3a | `verify-plausibility` | Prüft jede TMDB-Zuordnung in Stufen (Titel in beide Richtungen, Korrektur-/Originaltitel, Besetzung, Alternativtitel von TMDB); Laufzeit- oder Jahres-Widerspruch kippt eine Zuordnung. Nicht belegbare werden gesperrt und neu gesucht. Geprüfte tragen `plausibel` + `plausibelVersion`. | TMDB (nur für unbelegte) |
| 4 | `cleanup-matches` | Entfernt doppelte tmdbIds. Einträge **ohne** tmdbId sind ausgenommen. | — |
| 4a | `remove-documentaries` | Entfernt Dokus aus Bibliothek, Unmatched und Duplikaten (siehe [Nur Spielfilme](#nur-spielfilme)). | — |
| 4b | `prune-excluded` | Entfernt außerdem YouTube-Einträge ohne TMDB unter 40 Minuten aus dem Bestand. Lässt neue Filterregeln rückwirkend wirken: entfernt Einträge, deren Video laut `excluded.json` inzwischen ausgeschlossen ist, sowie die von Hand aussortierten aus `titel-korrekturen.json` (Abschnitt `entfernen`, kommen zusätzlich nach `ignored.json`). Protokoll in `aussortiert.json`. | — |
| 5 | `auto-verify` | Prüft unsichere Zuordnungen gegen die bereits gespeicherte Besetzung. | keine |
| 6 | `absorb-unmatched` | Übernimmt endgültig nicht auffindbare Filme mit YouTube-Metadaten — **nur ab 40 Minuten**. Kürzere Videos ohne TMDB-Treffer kommen nach `ignored.json` (Protokoll in `aussortiert.json`). Von TMDB bestätigte Kurzfilme (Chaplin, Keaton, DEFA-Märchen) bleiben, sie kommen über `match-tmdb`. Entscheidung 13.10.2026. | keine |
| 7 | `fix-titles` | Setzt zuerst die von Hand ermittelten Titel aus `titel-korrekturen.json` (`titelKorrigiert`), dann: ersetzt Werbeüberschriften bei übernommenen Filmen durch den echten Titel; zweite Stufe holt den Namen aus `Den Spielfilm „X“`, `Werbesatz: NAME`, schneidet Gattungs-Segmente ab und markiert Rest-Werbesätze mit `titelUnsicher`. | keine |
| 7m | `merge-duplicates` | Führt Mehrfacheinträge zusammen, an denen ein Eintrag ohne TMDB beteiligt ist: gleicher Titel und gleiche Laufzeit (siehe [Mehrfacheinträge ohne TMDB](#mehrfacheinträge-ohne-tmdb)). Die übrigen werden Ersatz-Uploads mit `ersatzFuer`, ihre Adressen kommen nach `weiterleitungen.json`. | keine |
| 8 | `fetch-cast` | Besetzung/Regie/Drehbuch nachladen. Überspringt Filme, die diese Felder schon haben. | TMDB |
| 9 | `fetch-fsk` | FSK nachladen (eigener TMDB-Endpunkt für Freigaben je Land). | TMDB |
| 10a | `check-availability` | Prüft alle Videos auf Abspielbarkeit (gelöscht, privat, nicht einbettbar, in DE gesperrt) — rund 150 Abfragen; ein Fehler bricht den Scan nicht ab. | YouTube |
| 10 | `repair-unavailable` | Tote Videos durch geprüfte Ersatz-Uploads ersetzen oder kennzeichnen. | YouTube |
| 11 | `build-site` | Index, Startseite, Filmseiten, Sitemap erzeugen. | — |
| 12 | Commit | `git add data/ film/ index.html sitemap.xml robots.txt vercel.json` | — |

**Warum diese Reihenfolge:**
- `auto-verify` braucht die Besetzung aus einem *früheren* Lauf, deshalb steht es vor `fetch-cast`.
- `absorb-unmatched` muss nach `auto-verify` laufen, damit verworfene Zuordnungen nicht sofort mit schwächeren Daten übernommen werden.
- `fix-titles` direkt nach `absorb-unmatched`, damit neu übernommene Filme gleich richtig heißen.
- `repair-unavailable` vor `build-site`, damit die Seiten bereits die reparierten Videos und Kennzeichnungen enthalten.

**Abbrechen ist ungefährlich:** Committet wird erst im letzten Schritt. Ein mittendrin gestoppter Lauf hinterlässt keinen halben Zustand.

**Gemeinsame Warteschlange:** `scan.yml`, `rematch.yml` und `availability.yml` teilen sich die Concurrency-Gruppe `tubefilme-daten` (`cancel-in-progress: false`). Startet ein Workflow, während ein anderer läuft, wartet er. Vor dem Push holt jeder Workflow mit `git pull --rebase` zwischenzeitlich eingespielten Code; kollidiert dabei eine Datendatei (etwa durch eine gleichzeitige Änderung über die Review-Seite), bricht er mit Hinweis ab, statt etwas zu überschreiben — dann einfach neu starten.

---

## Datendateien

| Datei | Inhalt |
|---|---|
| `raw/<channelId>.json` | Rohdaten aller Videos eines Kanals |
| `state.json` | letzte gesehene videoId je Kanal (Grundlage des inkrementellen Scans) |
| `candidates.json` | gefilterte Filmkandidaten inkl. voller Beschreibung — **über 20 MB** |
| `excluded.json` | aussortierte Videos mit Begründung |
| **`filme.json`** | **die Bibliothek** — alle Filme mit sämtlichen Angaben |
| `index.json` | schlanker Auszug für die Trefferliste, **erzeugt** |
| `unmatched.json` | (noch) nicht zuordenbar, mit Grund und verwendetem Suchbegriff |
| `unmatched-attempts.json` | Fehlversuche je Video (Schonfrist vor der Übernahme) |
| `duplicates.json` | derselbe Film über mehrere Kanäle; auch Quelle für Ersatz-Uploads |
| `manual-matches.json` | `{videoId: tmdbId}` — eigene Korrekturen, haben immer Vorrang |
| `rejected-matches.json` | `{videoId: [tmdbId, …]}` — als falsch erkannte Zuordnungen, bei der Suche gesperrt |
| `ignored.json` | videoIds, die nie wieder verarbeitet werden (gelöscht, nicht auffindbar, fremdsprachig) |
| `reviewed.json` | im Review-Werkzeug als gesichtet markierte Filme |
| `cover-dismissed.json` | Filme, bei denen der Platzhalter akzeptiert wurde |
| `unavailable.json` | bei YouTube nicht abspielbare Filme mit Grund, letzter Prüfung (`geprueftAm`) und erstem Befund (`totSeit`) |
| `weiterleitungen.json` | weggefallene Adressen (`von`) mit Ziel (`zielVideoId`, `zielSlug`) — Quelle der Weiterleitungen in `vercel.json`, siehe [Adressen](#adressen) |
| `repaired.json` | Protokoll aller Video-Austausche |
| `dokus-entfernt.json` | Protokoll jeder entfernten Doku und jeder als Doku fehlzugeordneten, neu gesuchten Spielfilm-Zuordnung |
| `aussortiert.json` | Protokoll der Einträge, die `prune-excluded.js` nach einer neuen Filterregel entfernt hat |
| `keine-doku.json` | videoIds von Spielfilmen, die TMDB fälschlich einer Doku zuordnet und deren Videotitel keine Gattung nennt — werden neu gesucht statt entfernt |
| `titel-korrekturen.json` | von Hand ermittelte Titel für Werbesatz-Videos (`titel`), von Hand aussortierte Videos (`entfernen`) und trotz `nurMitTmdb` freigegebene Spielfilme (`freigeben`) — siehe [Titel von Hand](#titel-von-hand-titel-korrekturenjson) |

### Felder eines Films in `filme.json`

```
videoId, youtubeTitle, youtubeThumbnail, duration (ISO 8601), publishedAt,
channelName, channelId,
tmdbId              null bei aus YouTube übernommenen Filmen
title, originalTitle, overview, releaseDate
posterUrl, backdropUrl, voteAverage, genreIds[]
cast[], director[], writer[]
fsk                 "0"|"6"|"12"|"16"|"18" oder null
slug                Adressbestandteil -- bleibt stabil, solange sich der Titel nicht
                    ändert; bei geändertem Titel bildet build-site.js ihn neu und
                    leitet die alte Adresse weiter (weiterleitungen.json)
matchSource         originaltitel+jahr | originaltitel-ohne-jahr | titel-fallback
                    | manuell | youtube
matchConfidence     hoch | mittel | niedrig | youtube
hinweis             Klartext-Erklärung bei Unsicherheit (optional)
plausibel           titel | originaltitel | besetzung | alternativtitel -- Stufe,
                    die die Zuordnung belegt hat (verify-plausibility.js)
titelKorrigiert     true, wenn der Titel aus titel-korrekturen.json stammt (fix-titles
                    fasst ihn dann nicht mehr an)
titelUnsicher       true, wenn der Titel noch ein Werbesatz ist (nur übernommene
                    Filme): nicht auf der Startseite, in /alle ganz hinten
verfuegbar          false, wenn bei YouTube nicht abspielbar (sonst fehlend)
nichtVerfuegbarGrund geloescht | gesperrt_de | nicht_einbettbar | nicht_oeffentlich
nichtVerfuegbarSeit Datum des ersten Befunds (aus unavailable.json totSeit)
```

In `duplicates.json` zusätzlich: `ersatzFuer` — Video-ID des Bibliothekseintrags, für den dieser Upload Ersatz ist (bei Einträgen ohne tmdbId; `repair-unavailable.js` zieht sie nach einem Austausch nach).

---

## Die Zuordnungslogik im Detail

Das ist der Teil, der am meisten Arbeit gekostet hat, und der Teil, an dem beim Ändern am meisten kaputtgehen kann.

### 1. Manuelle Korrekturen zuerst

`manual-matches.json` wird **vor allem anderen** angewendet — auch auf bereits (falsch) zugeordnete Filme. Ohne diesen Schritt würde die Inkrementell-Logik ein schon verarbeitetes Video nie wieder anfassen, und Korrekturen liefen ins Leere.

### 2. Suchbegriffe gewinnen

Aus Videotitel und Beschreibung wird eine **priorisierte Liste** von Suchbegriffen gebaut. In dieser Reihenfolge:

1. Echter Titel aus einem Werbetitel (`… (Ganzer Film: Galveston)`) — siehe nächstes Kapitel
2. `Originaltitel:` bzw. `Originalname Film:` aus der Beschreibung
3. Videotitel bis zur ersten Klammer oder zum ersten Strich, bereinigt um Genre-Klammern und führende Emoji
4. Varianten ohne Schauspieler-Vorspann, an Schrägstrichen geteilt, hinter Strichen (nur wenn das Anbieter-Profil es erlaubt)
5. Werbetext-bereinigte Fassungen
6. Kopfzeile aus der Beschreibung — **nur bei Kanälen, bei denen sie nachweislich der Titel ist** (siehe unten)
7. Feste Titelzeile `TITEL (JAHR)` aus den ersten acht Beschreibungszeilen — bei allen Kanälen, weil das Muster streng genug ist. Aus `Tornado (Cyclone, 1978)` werden zwei Suchbegriffe: `Tornado` und `Cyclone`
8. Als letzter Notnagel: erstes Segment vor dem ersten Strich

**Segmente hinter `|` werden vorher gefiltert:** Reine Jahreszahlen (`| 1939 |`) und Segmente, die mit dem Kanalnamen beginnen (`| HeimatfilmeTV`), sind keine Titel. Ohne diesen Filter entstanden Treffer wie der Kriegsfilm „1939" oder ein Telugu-Film für deutsche Heimatfilme. **Führende Jahreszahlen bleiben erhalten** — „1917" und „2047 – Sights of Death" sind echte Titel.

**Neue Varianten werden hinten angehängt, nie vorne.** Filme, die mit ihrem bisherigen Begriff sicher gefunden werden, brechen die Suche vorher ab und bleiben dadurch unverändert.

Das **Jahr** kommt aus diesen Quellen: Klammer nach dem Titel in der Beschreibung, Fließtext `aus dem Jahr JJJJ` (über 500 Beschreibungen nutzen das), oder im Videotitel als `(JJJJ)`, `, JJJJ` am Titelende oder `| JJJJ |`.

### 3. Gesperrte Begriffe

Rund 60 reine Genre- und Gattungswörter (`Kriegsfilm`, `Thriller`, `Western`, `Klassiker` …) sind als Suchbegriff **komplett gesperrt**. Ohne diese Sperre entstand z. B.: Videotitel `Julius Cäsar, der Tyrann von Rom | Sandalenfilm auf Deutsch | Kriegsfilm` → der echte Titel war bei TMDB nicht auffindbar → die Suche fiel durch bis `"Kriegsfilm"` → gefunden wurde „Sturmzeichen – Ein **Kriegsfilm**".

### 4. Bewertung statt Reihenfolge

**Nie** einfach `results[0]` nehmen — TMDB sortiert nach Popularität, nicht nach Passgenauigkeit. Jeder Treffer wird bewertet:

| Kriterium | Punkte |
|---|---|
| Titel exakt (normalisiert) | +100 |
| Titel teilweise | bis +55 anteilig — ohne Artikel/Füllwörter, und gedämpft, wenn der Suchbegriff nur einen Teil des TMDB-Titels abdeckt („Family" in „Boss Baby Family Business": ×√(1/4)) |
| Titel exakt **und** Jahr ±1 | zusätzlich +30 — stärkster Beleg, den eine Suche liefern kann; schlägt den Abzug für leere Datensätze |
| Jahr exakt / ±1 / ±3 | +45 / +35 / +18 |
| Jahr weit daneben | −12 bis −35 |
| ≥50 / ≥10 / ≥1 / 0 Bewertungen | +18 / +12 / +5 / **−25** |
| Genres vorhanden / fehlen | +8 / −15 |
| Beschreibung vorhanden / fehlt | +8 / −15 |
| Popularität | bis +7,5 |

Der Abzug für leere Datensätze ist wichtig: Ein kommerziell ausgewerteter Film hat bei TMDB praktisch immer Bewertungen, Genres und eine Beschreibung. Leere Einträge (Festivalmitschnitte, Namensdubletten) waren die Hauptquelle grotesker Fehltreffer. Er darf aber nicht einen exakten Treffer mit richtigem Jahr schlagen — genau so verlor „The Family" (2021, null Bewertungen) um fünf Punkte gegen „The Boss Baby: Family Business" (2021); daher der Exakt+Jahr-Bonus.

**Ein-Wort-Suchbegriff aus längerem Titel:** Wird „Hercules – Die grosse Schlacht um Hellas" erst mit dem Rest-Segment „Hercules" gefunden und der Treffer enthält die übrigen Titelwörter nicht, zählt der Treffer nur mit Jahr oder Besetzung als Beleg. Sonst gewinnt immer der bekannteste Film dieses Namens (Disney-Hercules, „Große Haie – Kleine Fische" für „Haie – Tödlich und Schnell").

**Mehrdeutiger Titel ohne Jahr:** Heißen mehrere Filme exakt so („Das Dschungelbuch" 1942/1967/1994) und das Video nennt kein Jahr, entscheidet die **Laufzeit**: Für bis zu vier exakte Kandidaten wird die TMDB-Laufzeit geholt und mit der Videolänge verglichen (±8 Minuten). Der nächstliegende gewinnt; passen mehrere oder keiner, bleibt die Konfidenz „mittel" und der Hinweis nennt die Alternativen.

### 5. Besetzungsabgleich bei Unklarheit

Liegt der beste Wert unter 140, werden die **drei besten Kandidaten** gegen die Personen aus Beschreibung *und* Videotitel geprüft und **neu sortiert**. Nur den Favoriten abzuwerten genügt nicht — sonst wird der falsche Film zwar erkannt, der richtige aber nie ausgewählt.

Beispiel: „Night Moves – mit Jesse Eisenberg" gewann zunächst die bekanntere Fassung von 1975 (128 zu 120). Nach dem Abgleich: 180 zu 88 zugunsten der richtigen von 2013.

### 6. Belegpflicht bei schwachen Treffern

Unter Wert 90 wird ein **zweiter, unabhängiger Beleg** verlangt: exakter Titel, exakt passendes Jahr oder bestätigte Besetzung. Fehlt jeder, gibt es keine Zuordnung.

**Widerspricht das Jahr um 6 Jahre oder mehr, ist ein exakter Titel kein Beleg** — es ist dann ein gleichnamiger anderer Film: „Der Filou" mit Oliver Hardy (1925) → Film von 1974, „Duell am Wind River" (1958) → „Wind River" (2017), „The Three Stooges" (1936) → Film von 2012. Nicht kleiner, weil „Ein Herz schlägt für Dich" 1944 gedreht und erst 1949 aufgeführt wurde. Bestätigte Besetzung schlägt das Jahr. Eine Besetzungs-*Abweichung* wird dagegen bewusst **nicht** als Gegenbeweis gewertet: Bei der Prüfung hätte das viele richtige Zuordnungen gekippt („Man nennt mich Halleluja", DEFA-Filme), weil TMDB oft keine oder anders geschriebene Namen hat.

Die Schwelle einfach anzuheben wäre falsch — auch richtige Treffer landen tief, wenn deutscher und Originaltitel auseinandergehen (`Winter in Wartime` → `Mein Kriegswinter`, Wert 62). Entscheidend ist nicht die Höhe, sondern ob es einen zweiten Hinweis gibt.

### 7. Sperrliste als Selbstkorrektur

Erkennt `auto-verify` eine Zuordnung als falsch, wandert die tmdbId nach `rejected-matches.json` und der Film gilt wieder als unbearbeitet. Beim nächsten Lauf wird er neu gesucht — ohne den als falsch erkannten Kandidaten.

**Schutzregel:** Stimmt der bereinigte Videotitel **exakt** mit dem Filmtitel überein (und das Jahr, falls angegeben), wird nicht verworfen, auch wenn die Besetzung abweicht. Wir speichern nur fünf Hauptdarsteller; nennt die Beschreibung Nebenrollen, sähe das fälschlich nach Widerspruch aus.

### 8. Kanalübergreifende Duplikate

Derselbe Film über mehrere Kanäle: erster Fund gewinnt, jeder weitere wandert dokumentiert nach `duplicates.json`. Dort bleibt er als Ersatz-Upload verfügbar, falls der Hauptupload später verschwindet.

### Mehrfacheinträge ohne TMDB

Über die tmdbId lassen sich nur Filme mit TMDB-Treffer zusammenführen. Am 11.11.2026 standen deshalb 317 Titel mit 768 Einträgen mehrfach in der Bibliothek — „Vincent will das Geld" elfmal (Netzkino, 3× Bulldox, 3× CiNENET, 2× COMEDYPIE, TitanumX, daredo), „World War II Inferno" siebenmal. Die Regel steht einmal in `scripts/lib/doppel.js` (`gleicherFilm`, `rangfolge`):

- **Derselbe Film**, wenn der Titel nach `normTitel()` gleich ist (Groß/klein, Akzente, ß/ss, Satzzeichen egal) **und** die Laufzeit höchstens 3 Minuten abweicht — bei gleichem Jahr höchstens 15 % („Körperfresser 2" 79/84 min, beide 2007).
- **Nie** bei widersprüchlichem Jahr („Der Glöckner von Notre Dame" 1923/1996), bei zwei verschiedenen tmdbIds, oder bei demselben Kanal mit mehr als 1 Minute Abstand („THE LITTLE CARS" sind vier verschiedene daredo-Folgen, 42–50 min).
- **Es bleibt**: der Eintrag mit TMDB-Treffer, sonst der abspielbare, sonst der mit mehr Angaben (Jahr, Besetzung, Regie, Beschreibung), sonst der mit der ältesten Adresse.

Drei Stellen nutzen die Regel: `merge-duplicates.js` (nächtlich nach `fix-titles`), `absorb-unmatched.js` (ein neuer Film ohne TMDB, der schon in der Bibliothek steht, wird gleich Ersatz-Upload) und `repair-unavailable.js` (findet Ersatz-Uploads ohne tmdbId über `ersatzFuer`, die Video-ID des bleibenden Eintrags, und zieht nach einem Austausch `ersatzFuer` und die Weiterleitungsziele auf die neue Video-ID nach). Erster Lauf am 12.11.2026: 234 Gruppen, 336 Einträge zu Ersatz-Uploads, Bibliothek 8.763 → 8.427.

### 9. Plausibilitätsprüfung aller Zuordnungen

Eine Zuordnung bleibt nur, wenn eine Stufe sie belegt: (1) TMDB-Titel oder -Originaltitel passt zu einem **Titelkandidaten** des Videos — den `|`-Feldern des Videotitels (Bindestrich-Teile bleiben zusammen), den Klammerinhalten, den ersten Beschreibungszeilen („Name: …"), Zitaten und der `Originaltitel:`-Zeile; (2) der von Hand ermittelte Korrekturtitel passt; (3) die `Originaltitel:`-Zeile passt; (4) Besetzung/Regie aus der Beschreibung passt zur gespeicherten; (5) ein **Alternativtitel bei TMDB** passt — eine Anfrage je Film, nur hier. Greift nichts, wird die tmdbId gesperrt und der Film neu gesucht.

**„Passen" heißt seit Version 2 (11.10.2026) in beide Richtungen** (`passt()`): gleiche Wortmenge, oder mindestens zwei gemeinsame Wörter, die die Hälfte des *längeren* Titels abdecken, oder der kürzere Titel (≥2 Wörter) steckt ganz im längeren, oder der Videokandidat *beginnt* den TMDB-Titel („Der Superbulle" → „Der Superbulle jagt den Paten"). Die alte Prüfung maß am kürzeren Text und gegen den ganzen Beschreibungstext — so „passte" „Hercules" zu „Hercules – Die grosse Schlacht um Hellas", „Haie" zu „Große Haie – Kleine Fische" und „The Family" zu „The Boss Baby: Family Business". Beginnt umgekehrt der **TMDB-Titel** den Videotitel („Chuka" → „Chuka – Alleingang am Fort Clendennon"), reicht das nur mit passendem Jahr oder passender Laufzeit (±10 min); sonst entscheidet die Alternativtitel-Stufe. Artikel, Jahreszahlen, Gattungs- und Werbewörter zählen nicht als Wörter; römische Zahlen werden zu Ziffern („Phantasm IV" = „Das Böse 4").

**Laufzeit bei kurzen Videos (Version 3, 13.10.2026):** Ist eines von beiden — Video oder TMDB-Eintrag — mindestens anderthalbmal so lang wie das andere und 15 Minuten länger, widerspricht die Laufzeit ebenfalls. Vorher galt die Prüfung nur ab 40 Minuten auf beiden Seiten; dadurch blieben Spielfilme stehen, die gleichnamigen Kurzfilmen zugeordnet waren („Bravetown“ → 5-Minuten-Film „Strings“, „Baby“ → 12 Minuten, „True Love“ mit Meg Ryan → 3 Minuten), und umgekehrt Ausschnitte langer Filme („Karl May“, 187 min, für ein 20-Minuten-Video).

**Widersprüche schlagen jeden Titelvergleich:** Weicht die TMDB-Laufzeit um mehr als 30 % von der Videolänge ab (Spielfilme ab 40 min, nicht bei „Teil"-Videos), oder nennt das Video ein Jahr, das 6+ Jahre vom TMDB-Jahr entfernt liegt („Stella (1996)" → Stella 1990, „Es geschah am hellichten Tag" 1958 für das Remake von 1997), zählt nur noch die Besetzung. Dafür lädt `fetch-runtime.js` vorher die Laufzeiten.

**Besetzung ohne Nachnamen-Zufall (Version 4, 21.10.2026):** Bis dahin reichte überall — Suche, Plausibilität, `auto-verify` — der Nachname allein. „Rob Freeman“ galt als Martin Freeman, und „The Dead – Das Fressen hat begonnen“ stand als „Shaun of the Dead“ in der Bibliothek. Der Abgleich steht jetzt einmal in `scripts/lib/namen.js` (dort auch `extractPeople`, vorher in `match-tmdb.js`). Eine Person gilt als genannt, wenn alle Namensteile in einem TMDB-Namen stehen (Reihenfolge egal: „Lung Ti“ = „Ti Lung“), der Name ohne Leerzeichen gleich ist („Cliff De Young“ = „Cliff DeYoung“), ein einzelnes Wort ein Namensteil ist (weloadtv schreibt „Lyonne, Natasha“) oder der Nachname passt und der Vorname mit demselben Buchstaben beginnt wie ein anderer Teil desselben Namens (hält „Scott A. Martin“, „Charles“/„Charlie Chaplin“ und Tippfehler, schließt „Rob“ gegen „Martin“ aus). Geprüft an allen 4.095 Besetzungsbestätigungen: 12 fallen weg, alle über Titel bestätigt oder Grenzfälle. Zusätzlich prüft die Besetzungsstufe nicht mehr den Hinweistext einer früheren Suche, sondern die Namen selbst — aus Beschreibung **und** Videotitel („mit Keith Carradine“), erst gegen die fünf gespeicherten Hauptdarsteller, dann gegen die volle TMDB-Besetzung (15 Namen + Regie). Der alte Hinweis zählt nur noch, wenn das Video keinen einzigen Namen nennt.

Jede Verschärfung zählt `PRUEF_VERSION` hoch; Einträge mit älterer Version werden erneut geprüft. Version 2 stellte im Probelauf 162 von 5.850 Zuordnungen in Frage (davon 73 über das Jahr) — Fehler wie Hellraiser: Inferno → Hellraiser (1987), Robin Hood (1981, Zeichentrick) → Disney 1973, Dick Tracy (1937) → 1990, aber auch Fälle, die erst die Alternativtitel-Stufe klärt.

Warum nicht einfach verwerfen: Bei der Prüfung vom 10.10. war rund ein Drittel der 76 Verdachtsfälle richtig, nur unter anderem Verleihtitel („Lanky Fellow" = „Ohne Dollar keinen Sarg"). Stufe 4 fängt genau die. Die übrigen waren echte Fehler, darunter Blockbuster aus Werbetiteln ohne Filmnamen (Mission: Impossible, Guardians of the Galaxy 3) und 21 Altlasten mit „hoch" ohne Begründung, die die Neu-Zuordnung nie zurückgesetzt hatte.

### 10. Nachsuche für übernommene Filme

Aus YouTube übernommene Filme (`matchSource: youtube`) werden im normalen Lauf nie wieder gesucht — Verbesserungen an der Logik kämen bei ihnen sonst nie an. Deshalb sucht die Neu-Zuordnung (`rematch.yml`) sie in einem eigenen Schritt erneut: `match-tmdb.js --youtube-nachsuche`.

**Bewusst strenger als die normale Suche**, weil diese Filme schon einmal gescheitert sind und ein Fehltreffer einen brauchbaren Eintrag durch einen falschen Film ersetzen würde. Übernommen wird nur bei Konfidenz „hoch" **und** einem harten Beleg:
- Besetzung/Regie bestätigt, **oder**
- exakter Titel **mit** passendem Jahr (±1).

Ein hoher Wert allein reicht nicht: Teiltitel + bekannter Film + richtiges Jahr erreichen ihn auch beim falschen Film.

| Ergebnis | Was passiert |
|---|---|
| sicherer Treffer, Film neu | Eintrag wird durch TMDB-Daten ersetzt; Verfügbarkeit bleibt erhalten; Besetzung und FSK lädt der Workflow nach; `hinweis` nennt den alten Titel |
| sicherer Treffer, Film schon in der Bibliothek | Eintrag wandert nach `duplicates.json` (bleibt Ersatz-Upload) |
| alles andere | unverändert |
| weder Jahr noch Besetzung bekannt | wird gar nicht erst gesucht — keiner der Belege wäre möglich (rund 60 % der übernommenen Filme) |

**Laufzeit als dritter Beleg (13.10.2026):** Bei der Neu-Zuordnung am 13.10. wurden 925 von 1.482 übernommenen Filmen gar nicht gesucht, weil weder Jahr noch Besetzung bekannt waren. Seitdem werden sie gesucht, wenn der Titel mindestens zwei bedeutungstragende Wörter hat, das Video mindestens 60 Minuten lang ist und der Titel kein Werbesatz ist. Übernommen wird nur bei **exaktem Titel**, eindeutigem Treffer (nicht mehrere gleichnamige Filme mit ähnlicher Laufzeit) und **TMDB-Laufzeit auf 5 Minuten wie die Videolänge**. Im Protokoll steht „über Laufzeit", im Hinweis des Eintrags „Laufzeit bestätigt (TMDB … min, Video … min)" — so lässt sich die Gruppe gezielt prüfen. Zusätzlich muss **jedes bedeutungstragende Wort des Bibliothekstitels** im TMDB-Titel oder -Originaltitel stehen: „exakt" bezieht sich in der Suche auf den Suchbegriff, und der kann gekürzt sein — so wurde am 13.10. „The Adventures of Jurassic Pet: Return to the Wild" (Fortsetzung) dem ersten Teil zugeordnet.

**Obergrenze für Neuversuche:** Hat ein Video schon drei verworfene Zuordnungen (`rejected-matches.json`), wird ein neuer Treffer nur noch mit hartem Beleg übernommen (Besetzung bestätigt oder exakter Titel mit Jahr ±1). Sonst geht es nach `unmatched.json` und wird nach der Schonfrist mit YouTube-Daten übernommen — statt jede Nacht den nächstbesten falschen Film anzuzeigen („Edgar Wallace: Der Hexer" hatte elf verworfene Zuordnungen).

Es verschwindet nie ein Film. Das Protokoll des Schritts listet jede Ersetzung einzeln (vorher → nachher). Mit `--limit N` lässt sich ein Probelauf auf N Filme begrenzen. Mit `--nur-korrekturen` beschränkt sich die Nachsuche auf Filme mit von Hand ermitteltem Titel (`titel-korrekturen.json`) — diese Variante läuft auch im nächtlichen Scan, weil sie nur wenige Dutzend Anfragen kostet.

---

## Nur Spielfilme

**Entscheidung vom 10.10.2026: tubefilme.de führt keine Dokumentationen.** Umgesetzt an zwei Stellen:

1. `filter-movies.js` lässt Videos mit Doku-Wort im Titel gar nicht erst als Kandidaten zu.
2. `remove-documentaries.js` (direkt nach `cleanup-matches`, in Scan und Neu-Zuordnung) entfernt aus Bibliothek, `unmatched.json` und `duplicates.json` alles mit Doku-Wort im Videotitel oder TMDB-Genre 99. Nur über das Genre erkannte Dokus kommen auf `ignored.json`, sonst würden sie jede Nacht neu zugeordnet. Jeder Eintrag landet in `dokus-entfernt.json`.

**Doku-Wort im Titel schlägt TMDB-Genre.** Viele YouTube-Dokus hatte TMDB einem gleichnamigen Spielfilm zugeordnet — die Madagaskar-Doku dem Animationsfilm „Madagascar", „Dinosaurier – Wie sie wirklich lebten" „Ice Age 3", „Sie – Doku" „Phantastische Tierwesen". Nach Genre allein blieben genau diese Fehltreffer stehen.

**Umgekehrt: Spielfilm, falsch einer Doku zugeordnet.** Nennt der Videotitel eine Spielfilm-Gattung (Western, Horrorfilm, Thriller, Krimi …), ist die Zuordnung falsch, nicht der Film. Dann wird die tmdbId in `rejected-matches.json` gesperrt und der Film beim nächsten Lauf neu gesucht — z. B. „Camp – Tödliche Ferien (Horrorfilm)" → Doku über ein Ferienlager, „Massaker | Cowboyfilm" → gleichnamige Doku. Spielfilme ohne Gattung im Titel (reißerische KinoWelt-Titel, „Time and Tide (2000)") stehen in `keine-doku.json`.

Erster Lauf: 237 Dokus aus der Bibliothek, 72 aus Unmatched, 60 aus den Duplikaten; 27 Spielfilme zur Neusuche freigegeben. Manuell bearbeitete Filme sind ausgenommen.

## Nur deutsch synchronisiert

**Entscheidung vom 12.11.2026: tubefilme.de führt nur Filme mit deutscher Tonspur.** Originalfassungen mit deutschen Untertiteln (OmU) und Filme ganz ohne deutsche Fassung fliegen raus. `istNichtSynchronisiert()` in `filter-movies.js` schlägt an bei

- im **Videotitel**: „Untertitel“, „OmU“/„OmdU“, „OV“, „Subtitles“, „Full Movie English“, „englische (Original)Fassung“ sowie „auf/in Englisch|Italienisch|Türkisch“, aber **nur hinter einem Film-, Fassungs- oder Sprachwort** („Ganzer Film auf Italienisch“, „Westernfilme auf ENGLISCH“, „in italienischer Sprache“);
- in der **Beschreibung**: „Originalfassung mit deutschen Untertiteln“ (All Time Classic Movies schreibt das nur dort hin, etwa bei „Falsches Geld und echte Kurven“).

Absichtlich **nicht** erkannt, weil es deutsche Verleihtitel oder Sprachlisten sind:

- „Hochzeit auf Italienisch“, „Trennung auf Italienisch“, „Lockdown auf Italienisch“, „Ein italienischer Kultfilm“: Die Sprache steht dort nicht hinter einem Filmwort.
- „Originalfassung mit Untertiteln“ ohne „deutschen“: So beginnen die internationalen Titellisten in den Beschreibungen von Grjngo, Artflix und Bigtime. Die Filme selbst sind deutsch.

Erster Lauf: 38 Filme aus der Bibliothek, vor allem von Alle Filme Auf Deutsch, Retroflix, Stream Hier und CiNENET. „Till the Clouds Roll By“ (weloadtv) war von Hand zugeordnet; die Zuordnung wurde zurückgenommen und das Video steht in `titel-korrekturen.json` unter `entfernen`.

---

## Titel aus reißerischen Videos gewinnen

Viele Kanäle nennen den Filmtitel nicht im Videotitel, sondern verpacken ihn in Werbung. Drei Muster, in dieser Reihenfolge ausgewertet:

| Muster | Beispiel | Kanäle |
|---|---|---|
| Titel in Klammern nach „Film:" | `Wow! Bester Rache-Thriller! (Ganzer Film: Galveston)` | Moviedome |
| Titel nach dem letzten Doppelpunkt | `… • HORROR FILM DEUTSCH: Das Ouija House` | Starkino |
| Titel als Kopfzeile der Beschreibung | Videotitel `KOMÖDIENFILM, den man gesehen haben sollte`, Beschreibung beginnt mit `St. Daisy` | CinemaLegenden, Unfassbare Filme |

Genutzt an drei Stellen: in der TMDB-Suche (`match-tmdb.js`, Werbetitel mit höchster Priorität), bei der Übernahme (`absorb-unmatched.js`) und nachträglich für den Bestand (`fix-titles.js`).

**Nur für Kanäle, bei denen es die Daten belegen.** Die Kopfzeile wird ausschließlich bei Kanälen genutzt, bei denen sie in mindestens 50 % von mindestens 10 Videos greift — ermittelt bei jedem Lauf aus `candidates.json`, nicht fest eingetragen. Derzeit: CinemaLegenden, KinoWucht, Kinohof, Lichtprojektor, Unfassbare Filme (dort trifft sie in 87–97 % der Videos). Bei allen anderen erwischt sie Werbung oder Überschriften. Die Regel steht gleichlautend in `match-tmdb.js`, `absorb-unmatched.js` und `fix-titles.js`.

**Die Kopfzeilen-Erkennung ist bewusst streng.** Betrachtet wird ausschließlich die **erste echte Inhaltszeile** — Wiederholungen des Videotitels und Verweiszeilen werden übersprungen, danach wird abgebrochen. Ein lockereres Vorgehen (erste passende von vier Zeilen) hätte 646 Titel geändert, darunter Zeitmarken (`00:00 Die Falle`), Strukturangaben (`Regie: …`, `Genre: …`) und Hashtag-Zeilen. Die strenge Fassung ändert 110 — dafür ausnahmslos richtige.

Ausgeschlossen werden außerdem Überschriften wie `Cast & Crew` (CiNENET) oder `IMDb: *6,8* von 10` (Moviedome). **Die Prüfung läuft auf der von Symbolen bereinigten Zeile**, sonst rutscht `🎬 Regie & Cast` durch.

**Zweite Stufe (10.10.2026):** 565 übernommene Filme trugen noch einen Werbesatz als Titel. Zusätzliche Regeln, in dieser Reihenfolge: `Den Spielfilm „X“` aus der Beschreibung (Moviedome, 488 von 606 Videos), Titel in „Anführungszeichen", Rohtitel-Schnitt nach `(JAHR)` und vor der Genre-Klammer, `Werbesatz: NAME` (Vorderteil mit Werbesignal), letztes Strich-Segment als Gattung/Label/„mit Person", Qualitätsanhängsel. Eine Teilangabe („Teil 1 von 2", „ERSTER TEIL") wird erhalten bzw. wieder angehängt — sonst hießen zwei Filme gleich. Ergebnis: 272 Titel bereinigt.

**Vorsatz vor dem Titel (21.10.2026):** Bei manchen Videos steht vor dem Film ein Star, ein Genre oder ein Werbesatz. Bis dahin galt immer der Teil vor dem ersten `|` als Titel — die Bibliothek zeigte „Roy Rogers", „MARTIAL-ARTS-HIT" oder „Historisches Liebesdrama: DIE JUNGE KATHARINA". Und die TMDB-Suche bekam den Teil hinter dem `|` samt `(1939) [Western]`, fand also nichts. Die Regel steht einmal in `scripts/lib/titel-vorsatz.js` und wird von `match-tmdb.js`, `absorb-unmatched.js` und `fix-titles.js` genutzt:

| Regel | Beispiel | Ergebnis |
|---|---|---|
| `Gattung: Titel` (≤ 5 Wörter vor dem Doppelpunkt, letztes endet auf ein Gattungswort; zuerst geprüft) | `SCI-FI-HORROR: Recreator (Cloned) (2012)` | Recreator (Cloned), 2012 |
| Jahres-Segment: vorn kein Jahr, später `Titel (JAHR)` | `Roy Rogers \| Arizona Kid (1939) [Western]` | Arizona Kid, 1939 |
| Genre-Vorsatz in Großbuchstaben, endet auf Gattungswort | `MARTIAL-ARTS-HIT \| Der Todesbiss der Gelben Schlange (…)` | Der Todesbiss der Gelben Schlange |

Ist der gefundene Teil selbst nur Genre oder Werbung (`Martial-Arts Klassiker (1978)`, `Ganzer Film auf Deutsch (1984)`), greift die Regel nicht. Klammern mit einem Wort bleiben stehen („18 und immer (noch) Jungfrau"). **Ausnahme Comfy Movies** (Profil `pipeIstOriginaltitel`): Dort steht vorn der deutsche Titel und hinter dem `|` der Originaltitel — angezeigt wird der deutsche, gesucht wird mit beiden. `fix-titles.js` ersetzt einen bestehenden Titel nur, wenn er mit dem Vorsatz beginnt; ein schon guter Titel bleibt. Geprüft an allen 21.781 Kandidaten: im Bestand genau 19 Titel geändert, alle vorher falsch.

**Länderkürzel sind kein Titel (05.12.2026):** Himmlisches Kino schreibt „Runaway Romance | US (2018) | Amish, Romance“. Die Jahres-Segment-Regel hielt „US“ für den Film, TMDB lieferte „Wir“ (Us, 2019) — 7 Fehlzuordnungen, 6 weitere Videos hingen auf der Warteliste. Ein Segment nur aus Länderkürzeln (`US`, `AE / IT`, `CA / GB / DE`) gilt jetzt als „kein Titel“; `ES` und `IT` allein bleiben Titel („Es“). Betrifft nur Himmlisches Kino.

**Grenze:** Bei manchen Kanälen — Volle Power Filme, Free Movies Deutschland, Deutsch Knallhart, Amelia, KinoWelt — nennen weder Titel noch Beschreibung je einen Filmnamen, nur Handlung. Solche Filme tragen `titelUnsicher`. Seit 25.11.2026 werden sie gar nicht mehr veröffentlicht, sondern stehen auf der Warteliste (siehe [Review-Listen klein halten](#review-listen-klein-halten)); Volle Power Filme, Deutsch Knallhart und Amelia wurden deshalb entfernt. Am 10.10. waren das 354; der Großteil wurde von Hand aufgelöst (nächster Abschnitt). Am 12.11.2026 standen 179 auf der Liste: 59 aufgelöst (Originaltitel-Feld, Titel in Anführungszeichen in der Beschreibung wie bei Free Movies Deutschland, oder eindeutige Besetzung: Babluani + Statham + Rourke = „13“, Verhoeven + Huppert = „Elle“, Ferrigno + Reb Brown = „Cage“), 5 entfernt (Serienfolgen, Formel-1-Rückblick, Zeichentrickserie). **115 bleiben markiert** — fast alle von Volle Power Filme, Deutsch Knallhart und Free Movies Deutschland, deren Beschreibungen nur Handlung und Kapitelmarken enthalten, keinen einzigen Namen. Bewusst nicht geraten. Die neuen Titel machten zugleich 22 Doppel-Uploads sichtbar, die `merge-duplicates.js` zusammenführt.

### Titel von Hand: `titel-korrekturen.json`

Wenn weder Titel noch Beschreibung den Filmnamen nennen, verrät ihn meist die Handlung samt Darstellern („Thomas Jefferson Johnson (Eddie Murphy) … in den US-Kongress“ = *Der Senator*, 1992). Diese Zuordnung ist Handarbeit und steht in `data/titel-korrekturen.json`:

```
"titel":     { "<videoId>": { "titel": "Der Senator", "jahr": 1992 }, … }
"entfernen": { "<videoId>": "Serienfolge (Die Abenteuer des Fu Manchu, 1956)", … }
"freigeben": { "<videoId>": "weloadtv-Prüfung 11.11.2026: Spielfilm, bei TMDB nicht gefunden", … }
```

- **`titel`** — gilt für aus YouTube übernommene Filme und, seit 12.11.2026, für TMDB-Filme, deren TMDB-Titel keinen lateinischen Buchstaben enthält (TMDB hat für manche asiatischen und osteuropäischen Filme keinen deutschen Titel: „小飛俠“ → „My Father Is a Hero“, „13 автобус“ → „Day of the Demons“; der TMDB-Titel bleibt in `tmdbTitel`). `fix-titles.js` setzt den Titel, löscht `titelUnsicher`, setzt `titelKorrigiert` und, falls ein Jahr angegeben ist und keins bekannt war, `releaseDate`. Die Regel-Stufen fassen diese Einträge danach nicht mehr an. `match-tmdb.js --youtube-nachsuche` übergibt Titel und Jahr als Vorgabe an die Suche (ersetzt Hauptsuchbegriff und Jahr) — mit `--nur-korrekturen` nur diese Einträge, so läuft es nächtlich. Übernommen wird wie bei jeder Nachsuche nur mit hartem Beleg (exakter Titel + Jahr ±1 oder Besetzung). **Ohne Jahr und ohne Darsteller in der Beschreibung wird gar nicht gesucht** — bewusst: „Gotti“ gibt es 1996 und 2018. `verify-plausibility.js` prüft eine so gefundene Zuordnung gegen den Korrekturtitel statt gegen den Werbesatz (Stufe `korrekturtitel`).
- **`entfernen`** — `prune-excluded.js` entfernt diese Videos aus der Bibliothek (Protokoll `aussortiert.json`, Grund „von Hand aussortiert: …“) und trägt sie in `ignored.json` ein, damit `match-tmdb.js` sie nie wieder aufnimmt. Am 10.10. waren das 39: Kurzfilm-Sammlungen (Dick & Doof, Bugs Bunny, DEFA-Trickfilme), Serienfolgen (Fu Manchu), Fernsehsketche (Heinz Erhardt), Dokus ohne Doku-Wort im Titel und zwei „Doppelprogramme“ aus zwei Filmen in einem Video.

- **`freigeben`** — für Kanäle mit `nurMitTmdb`: `absorb-unmatched.js` übernimmt genau diese Videos trotz fehlendem TMDB-Treffer mit ihren YouTube-Angaben; für alle anderen Videos des Kanals gilt die Regel weiter. Die Nachsuche versucht sie weiter bei TMDB.

**Prüfung der weloadtv-Warteschlange (11.11.2026):** 651 der 655 Unmatched stammten von weloadtv. Von Hand sortiert: 385 keine Spielfilme (Natur- und Reisedokus 144, Geschichts- und Wissensdokus 105, Musik/Biografien/Shows 40, Serien- und Filmteile 31, Kurzfilm-Sammlungen 23, Kasperle/Märchenlesungen 18, Ratgeber 15 …) → `entfernen`. 270 Spielfilme, davon 80 schon von einem anderen Kanal in der Bibliothek (gleicher Titel, Laufzeit ±4 min) → als Ersatz-Upload in `duplicates.json`, damit `repair-unavailable.js` bei einem toten Video darauf ausweichen kann. Die übrigen 190 → `freigeben`, 42 davon mit bereinigtem Titel („Das Schiessen – Jack Nicholson“ → „Das Schießen“, „The College – Buster Keaton“ → „College“). Liste mit allen Entscheidungen: Chatverlauf vom 11.11.2026.

Grundsatz beim Eintragen: Nur Titel setzen, bei denen Handlung **und** mindestens ein Name (Darsteller, Figur, Originaltitel) den Film eindeutig machen. Zweifelsfälle bleiben `titelUnsicher` — ein falscher Titel ist schlimmer als ein Werbesatz. Jahr nur, wenn es sicher ist, weil es die Nachsuche steuert. Mehrere Videos desselben Films (Night Train 4×, Russland 1941 6×) bekommen denselben Titel; sobald die Nachsuche eine tmdbId liefert, räumt `cleanup-matches` die Duplikate zusammen.

---

## Verfügbarkeit und Reparatur

Filme verschwinden bei YouTube laufend — Lizenzen laufen aus, Kanäle räumen auf. Über den gesamten Bestand lag die Ausfallquote bei rund 2,8 %, je Kanal aber zwischen 0,7 % und 26 %.

### Prüfen: `check-availability.js`

Prüft **vier** Gründe, nicht nur ob das Video existiert:

| Grund | Bedeutung |
|---|---|
| `geloescht` | Video existiert nicht mehr oder ist privat |
| `nicht_oeffentlich` | existiert, ist aber nicht freigegeben |
| `nicht_einbettbar` | läuft bei YouTube, darf aber nicht eingebettet werden — erzeugt bei uns den schwarzen Kasten |
| `gesperrt_de` | in Deutschland nicht abrufbar |

Der dritte Fall wird leicht übersehen: Jede reine Existenzprüfung hält das Video für in Ordnung.

**Läuft seit 11.10.2026 jede Nacht im Scan** (Schritt 10a, vor der Reparatur) — vorher nur auf Knopfdruck, und der letzte Lauf lag fünf Wochen zurück, sodass z. B. „Trolls World" wochenlang als schwarzer Kasten stand. Kostet rund 150 Abfragen (1 Einheit je Abfrage) und bricht den Scan bei einem Fehler nicht ab. Zusätzlich weiterhin von Hand über den Workflow „Verfügbarkeit prüfen" mit drei Eingabefeldern (Kanal, einzelnes Video, Obergrenze). **Teilprüfungen erhalten die Befunde der übrigen Filme.**

**Seit wann tot (`totSeit`, seit 12.11.2026):** `geprueftAm` ist der letzte Lauf, `totSeit` bleibt vom ersten Befund an stehen; `repair-unavailable.js` überträgt es als `nichtVerfuegbarSeit` in den Film. Vorher ging das Erkennungsdatum bei jedem Lauf verloren — einmalig aus 37 Versionen der Git-Historie von `unavailable.json` nachgetragen. Stand 12.11.2026: von 521 toten Filmen 362 seit über vier Wochen, 62 seit zwei bis vier, 61 seit ein bis zwei, 36 seit dieser Woche.

### Reparieren: `repair-unavailable.js`

- **Ersatz vorhanden** → Die Video-ID im bestehenden Eintrag wird gegen die eines funktionierenden Uploads aus `duplicates.json` getauscht. Als Ersatz zählt ein Upload mit gleicher tmdbId, mit `ersatzFuer` auf diesen Film (von `merge-duplicates.js`) oder — seit 12.11.2026 — mit gleichem Titel und gleicher Laufzeit nach `gleicherFilm()` (Laufzeit aus `candidates.json`). Vorher fand die Reparatur etwa für „Guernica“ (Dzango, gelöscht) den Netzkino-Upload nicht, weil er keine tmdbId trug; 34 tote Filme hatten so einen übersehenen Kandidaten. Grenze: Ersatz-Uploads ohne tmdbId haben kein Jahr gespeichert, die Jahresprüfung greift dort nicht. Adresse, Seite, Titel bleiben gleich — nur das Video läuft wieder. Besser als jede Weiterleitung.
- **Kein Ersatz** → Kennzeichnung `verfuegbar: false`. Der Film verschwindet aus Trefferliste und Sitemap, seine Seite bleibt mit Hinweis, ähnlichen Filmen und `noindex` bestehen.
- **Video kommt zurück** → Kennzeichnung verschwindet beim nächsten Lauf von selbst.

**Gelöscht wird nichts (Entscheidung 12.11.2026).** Tote Filme stehen weder im Raster noch in der Sitemap noch in den Vorschlägen anderer Seiten, ihre Seite trägt `noindex`. Ein Löschen brächte Besuchern nichts, nähme aber die Selbstheilung (Video kommt zurück, anderer Kanal lädt hoch), und eine Weiterleitung auf einen anderen Film wertet Google als Soft 404.

**Ersatzkandidaten werden vor dem Austausch bei YouTube geprüft.** Beim ersten Lauf waren nur 15 von 108 Kandidaten tatsächlich abspielbar — ohne Prüfung wird ein totes Video schlicht durch ein ebenso totes ersetzt.

In Deutschland gesperrte Filme werden wie tote behandelt: Das Video ist intakt, für das Publikum aber nicht abspielbar.

---

## Seiten und Adressen

### Filmseiten

Jeder Film hat eine eigene Seite unter `/film/<slug>`, erzeugt von `build-site.js`. Enthalten: Titel, Beschreibung, Besetzung, Regie, strukturierte Daten nach schema.org, Open-Graph-Angaben für soziale Netze und sechs ähnliche Filme als interne Verlinkung. Das Video lädt erst auf Klick.

### Adressen

Lesbar und ohne technische Zusätze: `/film/das-china-syndrom`. Nur bei echten Titeldopplungen (rund 90 von 5.900) gibt es eine laufende Nummer: `/film/die-welle-2`.

**Der Slug wird einmal vergeben und in `filme.json` gespeichert — danach nie wieder neu berechnet.** Sonst würde ein Video-Austausch die Adresse ändern, bestehende Verweise liefen ins Leere, und die bei Suchmaschinen aufgebaute Sichtbarkeit wäre verloren. Die Erkennung alter Adressformate vergleicht deshalb gegen den Titel, nicht gegen die (möglicherweise getauschte) Video-ID.

**Weggefallene Adressen leiten weiter (seit 12.11.2026).** Zwei Fälle hinterlassen eine Adresse ohne Seite: ein Eintrag, den `merge-duplicates.js` zusammenführt, und ein geänderter Titel (bis dahin bekam der Film eine neue Adresse und die alte lief auf 404). Beide stehen in `data/weiterleitungen.json` (`von`, `zielVideoId`, `zielSlug`). `build-site.js` löst jedes Ziel über die Video-ID auf, folgt Ketten bis zum Ende, leitet nie eine Adresse um, die ein lebender Film trägt, und schreibt die Regeln als dauerhafte Weiterleitungen (308) nach `vercel.json` — nur die eigenen `/film/…`-Einträge, Header und andere Regeln bleiben. Weggefallene Adressen werden nie neu vergeben. Vercel erlaubt 2.048 Weiterleitungen je Projekt ([Doku](https://vercel.com/docs/redirects/configuration-redirects)); darüber bricht der Seitenbau mit einer Fehlermeldung ab.

### Startseite

`index.html` wird vom Generator als **fertiges HTML** erzeugt und lädt keine Daten nach. Dreizehn waagerecht blätterbare Reihen im Stil großer Streamingdienste: Neu dazugekommen, Beste Bewertungen, zehn Genres, Klassiker vor 1980. Jede Reihe verlinkt auf die gefilterte Trefferliste.

### Sitemap

`sitemap.xml` enthält Startseite, Trefferliste und alle **verfügbaren** Filme. `robots.txt` schließt `/review` aus.

---

## Anbieter und Profile

Die Kanäle unterscheiden sich systematisch im Aufbau von Titel und Beschreibung. Dieses Wissen steht als optionales `profil` beim jeweiligen Kanal in `config/channels.json`:

```json
{ "name": "Artflix", "channelId": "UC…", "profil": { "pipeAlsTitelvariante": false } }
```

| Schalter | Bedeutung |
|---|---|
| `pipeAlsTitelvariante` | Stehen hinter `\|` alternative Filmtitel (`true`, Standard) oder nur Genre- und Werbeangaben (`false`)? |
| `pipeIstOriginaltitel` | `true`: Vorn steht der deutsche Titel, hinter `\|` der Originaltitel mit Jahr (Comfy Movies). Verhindert, dass die Vorsatz-Regel den Originaltitel anzeigt; gesucht wird trotzdem mit beiden. |
| `nurMitDeutschHinweis` | `true`: Nur Videos, deren Titel oder Beschreibung „deutsch", „German version" oder „synchron" enthält. Für gemischtsprachige Kanäle. |
| `ausschlussMuster` | Regulärer Ausdruck als Text; passende Titel werden aussortiert (z. B. Mehrteiler wie `Teil 3/4`, `1/6`). Gilt nur für diesen Kanal. |
| `mindestMinuten` | Höhere Mindestlaufzeit als die üblichen 15 Minuten. Für Kanäle, deren kurze Videos Serienfolgen ohne Serienwort im Titel sind (Nanoki: „Meine peinlichen Eltern – Ep26“, 23 Min). |
| `nurMitDeutscherBeschreibung` | `true`: nur Videos, deren Beschreibung deutsch geschrieben ist (häufige Wörter in den ersten 600 Zeichen, Deutsch vor Englisch und Portugiesisch). Für wocomoMOVIES: derselbe Film steht dort je Sprachfassung als eigenes Video, das Wort „deutsch“ fehlt meist. |
| `playlistIds` | Kein Profilschalter, sondern ein Feld neben `channelId`: Liste von Playlists, die statt aller Uploads gelesen werden (siehe [Neuen Kanal hinzufügen](#neuen-kanal-hinzufügen)). |
| `titelTrenner` | Regulärer Ausdruck für ein kanaleigenes Trennzeichen im Videotitel; `filter-movies.js` macht daraus „ \| “ und schreibt den Titel so in `candidates.json`. Im ersten Teil wird ein nacktes Jahr zu „(1959)“, ein angehängtes „HD“ entfällt, „Vatertag- Willkommen“ wird zu „Vatertag - Willkommen“. Für Kixi: „Schneewittchen und die 7 Zwerge 1959 l Fritz Genschow l ganzes Märchen auf deutsch“. |
| `nurMitTmdb` | `true`: Videos ohne TMDB-Treffer werden **nicht** aus den YouTube-Angaben übernommen, sondern bleiben in `unmatched.json`. Für gemischte Kanäle, bei denen sonst Dokus, Reise- und Ratgebervideos in die Bibliothek kämen (weloadtv: „Serengeti von A–Z“, „Motorräder – Technik, Routen, Tipps“). Einzelne geprüfte Spielfilme lassen sich über `titel-korrekturen.json` → `freigeben` trotzdem übernehmen. |
| `inPruefung` | `true`: Der Scan sammelt die Rohdaten des Kanals (`data/raw/`), aber `filter-movies.js` lässt **kein** Video in die Bibliothek (Grund in `excluded.json`: „Kanal in Prüfung"). Für neue Kanäle, deren Eigenheiten erst an echten Daten geprüft werden. Schalter entfernen → beim nächsten Lauf werden die Videos normal verarbeitet. |

Fehlt ein Profil, gelten die Standardwerte — neue Kanäle funktionieren also ohne Eintrag.

### Die 84 Quellen

| Kanal | Rechteinhaber | Profil |
|---|---|---|
| Absolute Action | keine Angabe | |
| Adrenalin | Lighthouse Home Entertainment (Impressum) | `mindestMinuten` 40, Pipe kein Titel (neu 05.12.2026, Kanalsuche) |
| All Time Classic Movies | keine Angabe | `nurMitDeutschHinweis` |
| Alle Filme Auf Deutsch | keine Angabe | |
| alleskino | alleskino (Online-Videothek für den deutschen Film) | `mindestMinuten` 40, Dokus per `ausschlussMuster` (neu 05.12.2026, Kanalsuche) |
| Artflix | Amogo Networx | ✓ |
| Bigtime | Amogo Networx | ✓ |
| Boxoffice | keine Angabe | |
| Bronco | PLAION PICTURES | |
| Bulldox | PLAION PICTURES | |
| CineCult Reloaded | keine Angabe | |
| CinemaLegenden | keine Angabe | |
| CiNENET Deutschland | UCM.ONE GmbH | ✓ |
| CiNENET Horror | CiNENET („offiziell von den Rechteinhabern lizenziert“) | `mindestMinuten` 40, Trailer/Making-of raus (neu 05.12.2026, Kanalsuche) |
| CiNENET Klassiker | UCM.ONE (laut Beschreibung lizenziert) | `pipeAlsTitelvariante: false`, `mindestMinuten: 40`, `ausschlussMuster` (Mehrteiler) |
| CiNENET HD | Great Movies / UCM.ONE (in jeder Videobeschreibung) | `mindestMinuten` 60, Trailer/Mehrteiler/Folgen raus (neu 06.12.2026, Kanalsuche Runde 2) |
| CiNENET Western | Great Movies / UCM.ONE (in jeder Videobeschreibung) | `mindestMinuten` 60, Trailer/Mehrteiler/Folgen raus (neu 06.12.2026, Kanalsuche Runde 2) |
| CiNENET Artkeim² | Kodachrome / UCM.ONE (in jeder Videobeschreibung) | `mindestMinuten` 60, englische Fassungen raus (neu 06.12.2026, Kanalsuche Runde 2) |
| ARTHAUS | ARTHAUS, Label von STUDIOCANAL (offizieller Kanal) | `mindestMinuten` 60, Originalversionen/Trailer/Interviews raus (neu 06.12.2026, Kanalsuche Runde 2) |
| CiNENET SciFi | CiNENET | `mindestMinuten` 40 (neu 05.12.2026, Kanalsuche) |
| COMEDYPIE | PLAION PICTURES | |
| Comfy Movies | keine Angabe | `pipeIstOriginaltitel` |
| CREATURE - Monsterfilme | PLAION PICTURES (in jeder Videobeschreibung) |  (neu 05.12.2026, Kanalsuche) |
| CrimeStar | PLAION PICTURES | `ausschlussMuster` (Mehrteiler) |
| daredo TV | daredo (Filmvertrieb; Kanalbeschreibung ohne Impressum) | `ausschlussMuster` ([Sport], [Dokumentation]) |
| daredo TV Action & Thriller | daredo (Filmvertrieb) | |
| DEFA Filmwelt | DEFA-Stiftung | |
| Deutsch Film Hub | keine Angabe | |
| Draco Actionfilme | PLAION PICTURES | |
| Dzango | PLAION PICTURES | |
| FABELLA | PLAION PICTURES | |
| Fantasja | PLAION PICTURES | |
| FFF Kino | Greater Fool Network | ✓ |
| Filmalarm | WDR Mediagroup | |
| Filmhof Welt | keine Angabe | |
| Free Films Action | LEONINE / Mediawan | |
| Free Films Emotion | LEONINE | |
| Free Movie Central - Deutsch | Beta Film (laut Beschreibung lizenziert) | 4 Playlists; `ausschlussMuster` (Mehrteiler) |
| Free Movies Deutschland | keine Angabe | |
| Glaubensfilme | UCM.ONE / Great Movies | `ausschlussMuster` (Mehrteiler, Doku-Serie) |
| Grjngo Westernfilme | Grjngo GmbH | |
| Hakunan | PLAION PICTURES | |
| Heimatfilme | Beta Film GmbH | |
| Heimatkino | PLAION PICTURES | |
| Highresworld Deutsch | PLAION PICTURES | |
| Himmlisches Kino | eigener Sender auf Joyn; Filme u. a. von Pure Flix, Gerth Medien | `mindestMinuten` 40, Mehrteiler/Dokus raus (neu 05.12.2026, Kanalsuche) |
| Kino Deutsch | keine Angabe | |
| Kinohof | keine Angabe | |
| KinoWelt Deutsch | keine Angabe |  |
| KinoWucht | keine Angabe | |
| Kixi - Familienfilme | Kixi Entertainment GmbH (Kanal des Rechteinhabers) | `mindestMinuten: 40`, `titelTrenner` (einzelnes „l“/„I“ statt „\|“), `pipeAlsTitelvariante: false` |
| Lichtprojektor | keine Angabe | |
| Lighthouse Film | Lighthouse Home Entertainment | `mindestMinuten` 40, Clips/Trailer raus (neu 05.12.2026, Kanalsuche) |
| Making Legends | keine Angabe; gleiches Netzwerk wie CineCult Reloaded, Comfy Movies, Absolute Action | |
| Mockbuster | PLAION PICTURES | |
| Movie360 | keine Angabe; Schwesterkanal von Alle Filme Auf Deutsch | Playlist „Movie360 auf Deutsch“; `ausschlussMuster` (Mehrteiler, Full Movie, Película, Film Englisch) |
| Moviedome | PLAION PICTURES | |
| Movies Select | PLAION PICTURES | |
| myMOVIE | Studio Hamburg (Mediathek des TV-Senders myMovie) | `mindestMinuten` 40, Zweiteiler/Dokus raus (neu 05.12.2026, Kanalsuche) |
| myMOVIE Action | OneGate (laut Betreiber der Seite), Schwesterkanal von myMOVIE | `mindestMinuten` 60, Serienfolgen („Lexx“) raus (neu 05.12.2026, Kanalsuche) |
| Nanoki | PLAION PICTURES | `mindestMinuten: 40`, `ausschlussMuster` (Schul-, Lehr- und Lernfilme, Kinder- und Trickserien, vorgelesene Bilderbücher, Mehrteiler) |
| NEORA | keine Angabe | Titel steht in Zeile 2 der Beschreibung (Kopfzeilen-Regel greift von selbst) |
| Netzkino | PLAION PICTURES | |
| Pandastorm Pictures | Pandastorm selbst | Playlist „Ganze Filme“; `pipeAlsTitelvariante: false` |
| Planet Movies | Tiberius Film | |
| Rashland | keine Angabe | `ausschlussMuster` |
| Retroflix | keine Angabe |  |
| Retrospective Deutschland | „vom jeweiligen Rechteinhaber lizenziert“ (alle Videos) | `mindestMinuten` 70, Folgen/Staffeln/Pakete raus – überwiegend TV-Serien, nur die Filme (neu 05.12.2026, Kanalsuche) |
| Screamtime | PLAION PICTURES | |
| Sony Pics at Home DE | Sony Pictures HE | |
| Starkino | PLAION PICTURES | |
| Stash auf Deutsch | keine Angabe |  |
| Stream Hier | keine Angabe | ✓ |
| STUDIOCANAL Germany | STUDIOCANAL selbst | Playlist „Ganze Filme kostenlos auf YouTube“; `ausschlussMuster` (Komplette Serie) |
| TitanumX | PLAION PICTURES | |
| TV-Klassiker | Lizenz über WDR mediagroup (laut Beschreibung) | 2 Playlists (DEFA Filme, TV-Filme); `mindestMinuten: 40`, `ausschlussMuster` (Mehrteiler) |
| Unfassbare Filme | keine Angabe | |
| Utopja | PLAION PICTURES | |
| Weihnachtskino | PLAION PICTURES | `mindestMinuten` 40 (kurze Märchen), Serienfolgen/Mehrteiler raus (neu 05.12.2026, Kanalsuche) |
| weloadtv | Bridge Capital Partners (laut Beschreibung lizenziert) | `nurMitTmdb`, `ausschlussMuster` (Hörspiel, Hörbuch, Reiseführer, Making of, Yoga, „aus der Box“, Ratgeber, Tipps, Workout, Best of) |
| Westernfilme auf Deutsch | Minerva Pictures | `mindestMinuten` 40, englische Fassungen raus (neu 05.12.2026, Kanalsuche) |
| wocomoMOVIES | NIKITA VENTURES | `nurMitDeutscherBeschreibung`, `pipeAlsTitelvariante: false`, `mindestMinuten: 40`, `ausschlussMuster` (Mehrteiler, Kurzfilm-Sammlungen) |
| Wolkesieben | PLAION PICTURES | |
| ZOMBIEWORLD | PLAION PICTURES | |

**Beobachtung:** Kanäle ohne erkennbaren Rechteinhaber machen überdurchschnittlich viel Mühe — Clickbait-Titel ohne Filmnamen und hohe Ausfallquoten (Filmhof Welt verlor jeden vierten Film). Die PLAION-Kanäle überschneiden sich stark und erzeugen viele Duplikate, liefern dafür aber die meisten Ersatz-Uploads.

**Bewusst nicht aufgenommen:**
- **XorboD** (@Xorbod, UCU8wCz7vkJVManfP3gXUZ4g), **Filme Gucken TV** (@FilmeGuckenTV, UCZV0tyYJkMUHi77lAOqkgJQ), **DUDU** (@dudu6250, UC3dI0Q_1GFzB88Jm8XS6AdA) — geprüft 12.11.2026: kein einziger Lizenzhinweis; XorboD lädt Studiofilme hoch („Under the Silver Lake“, „Blair Witch“ 2016), Filme Gucken TV „Orca, der Killerwal“ und Bud-Spencer-Filme („ohne Partnerprogramm“), DUDU ist ein Fan-Kanal. Sehr wahrscheinlich keine lizenzierten Uploads
- **DasFliegendeGehirn** (@DasFliegendeGehirn, UCVvUfrlfDEPoFNVqTKDGJFg, Playlist „Filme“ PL266boC7LzLHYJvU-Rfo-yF-o61oPAIOW) — geprüft 12.11.2026: eigene TV- und VHS-Mitschnitte von Sammlern („ZDF-Ausstrahlung … nicht offiziell erhältliche deutsche Synchro“, „ARD-Weihnachtsprogramm 1983“ mit Ansage, „Restaurierte VHS-Kopie“), kein Lizenzhinweis. Dazu ein ZDF-Vierteiler, ein Trickfilm, eine Episode einer Fernsehreihe und ein OmU-Film unter den 32 Videos
- **Wieder entfernt am 25.11.2026, weil sie den Filmnamen systematisch verschweigen und auffällig viele Videos von YouTube gelöscht wurden** (Bibliothek gesamt: 6 % gesperrt):
  - **Volle Power Filme** (UC-W2gLviKYA-G9FlERrOfsg) — 55 von 73 Filmen gelöscht (75 %), 40 ohne Filmnamen; darunter große Studiofilme („Insider“, „Nur noch 60 Sekunden“). Die Beschreibung behauptet eine Lizenz
  - **Deutsch Knallhart** (UChdsePumnXsycplDMEVY4zw) — 38 von 85 ohne Filmnamen, 20 % gelöscht; darunter „Flightplan“. Die Beschreibung behauptet eine „offizielle Lizenz“
  - **Amelia** (UCAsU4g5ehWUOH40mTbbhE5g) — 44 % gelöscht, dazu arabische Musikvideos im selben Kanal
- **Geprüft 25.11.2026, kein Lizenzhinweis in Kanal und Videos:**
  - **KinoReflexion** (UCVcwTyQIBRqZ5e_wm6Ph7cw) — Schwesterkanal von NEORA mit denselben Filmen, Werbesatz-Titel, Filmtitel in Zeile 2 der Beschreibung
  - **myActionHero** (UC-xQPJ6tqaWVYavQHZ_Vz1Q) — 15 B-Actionfilme, Kanal vom November 2026; Titel stünde als „Filmtitel: …“ in der Beschreibung
  - **MovieSpark** (UCjHTqetXAZ2Sd-9lwP9YvZw) — 36 Independent-Filme; „Name:“, Regie und Studio in der Beschreibung, dazwischen maschinell erzeugte Textbausteine
  - **ZEIT FÜR FILM** (UCq7CXecrxamZRHmVeShNPkQ) — 45 Videos mit Werbesatz-Titeln, kein Filmtitel in der Beschreibung
  - **KinoFalle** (UCUP4lmBxbQMdq6IsXjeb3IQ) — Kanal vom November 2026 mit „Nirgendwo in Afrika“ und „Red Cliff“
  - **MegaAction TV** (UChaTUNJZ30cjCdXgOA6oPlQ) — 5 lange Videos mit identischem Schlagwort-Titel, sonst Clips
- **Cult Cinema Classics** (UCycDFnpMeWzaITQSD1dWsOA, Playlist PL2gsu7VGzgdZDXz-s9EoIJuyygEsSXsxr) — geprüft 25.11.2026: fast nur englische Titel, deutsche Tonspur höchstens als Zusatzspur (11 von 153 Videos erwähnen sie), 19 mit „Subtitles“ oder „[French Audio]“, kein Lizenzhinweis
- **ickeboo** (UCFUsqVbQm_McqZfh4EBgc-g), **Thomas Heusner** (UCw0_FxLtEHKFvoOXipACqZA) — geprüft 13.11.2026: Privatkanäle mit Studiofilmen („Sabrina“ 1995, „Bobby Deerfield“) und Fernsehmitschnitten (im Titel „(TV-Aufnahme)“), kein Lizenzhinweis
- **Cowboy Filme - Western Movies** (@WesternMoviesDeutsch, UCtnSmfVH1brwwMk8JYmYPvw) — 590 von 819 Videos sind Serienfolgen (Bonanza, Daniel Boone, Big Valley), nur 3 Videos mit Rechtehinweis
- **Golden Frame KINO** (UCHvggQm37DoBWI4afvIueZg) — deutsche Filme von 1930 bis 1955 ohne Lizenzhinweis
- **ARTE Film** (Playlist PLE0BXiUk9q6g) — rechtlich sauber, aber alle Filme laufen nach wenigen Monaten ab („verfügbar bis“), und die Beschreibung sagt nicht, ob synchronisiert oder Original mit Untertiteln
- **Heftige Action** (@HeftigeAction) — zeigt laut Beschreibung nur Action-Szenen aus Filmen, keine ganzen Filme
- **Daredo TV #Doku** (@daredo-tv-doku) — Dokus
- **PLAION-Kanäle ohne Spielfilme** — TemporaTV, Dokulymp, HistoraTV, Terragonia, Fussiwelt, AgrarFilms, FarmLandTV (Dokus), Season4U und Saving Hope (Serien), Netzkino Clips (Ausschnitte); dazu die fremdsprachigen PLAION-Ableger (UK, US, FR, IT, JP, ES)
- **Babel Movies** — englischsprachiger „World Cinema"-Kanal, passt nicht zum deutschsprachigen Profil
- **Braventa Films** (UCz8hnri6mJv2ZmHJrSvGyAA) — erwies sich nach dem ersten Scan als spanischsprachig (Kanal hatte keine Beschreibung); die 107 Videos stehen in `ignored.json`. Erneut geprüft 25.11.2026: 63 von 169 Videos haben inzwischen eine deutsche Beschreibung, aber nur Werbesatz-Titel ohne Filmnamen
- **Kanalsuche 05.12.2026, abgelehnt:** **CinemaHimmel** (UCwyfsf1nsh0WC3ww1JTgwMg), **KinoInsel** (UCC-SArOviofu-2E18HcLsMA), **FrameWelt** (UCg9lmSxIyNBWKEfq2lZBkOw), **Western Klassiker Deutsch** (UCM0kzxwd7LBtJX0yc5iiE2A) — gegründet 2025/26, nur Werbesatz-Titel ohne Filmnamen, kein glaubwürdiger Lizenzhinweis, dazwischen Studiofilme (Sydney Sweeney, „Yves Saint Laurent“); **Boxoffice | Ganzer Filme auf Deutsch** (UCz96-K7zJLxrye1iKPz6E_A, nicht unser „Boxoffice“) — Studiofilme mit Adam Sandler und Jamie Foxx trotz „100 % legal“; **AUX Film Production** (UCYZyOUfuvcnLcXCtOcvLHug) — Filme von United Artists
- **Filme für Dich** (UC0Y6o6PYxKpxYL2puzvEVVg) — saubere Titel, aber nirgends ein Rechteinhaber; US-TV-Filme großer Sender (Kanalsuche 05.12.2026)
- **Bombay Nights** (PLAION, UCtHTtZzMkLYGeOTq1nWYCGA) — Hindi mit deutschen Untertiteln; die Seite listet nur deutsch synchronisierte Filme
- **Kinderfilme** (PLAION, UCmZUsl5MLqXIhuSTVP6x-EA) — hat keine eigenen Uploads, nur Playlists mit Videos anderer Kanäle; wieder entfernt

## Suchmaschinen: Titel, Beschreibungen, Favicon

Recherche am 01.12.2026: Bei „YouTube Filme kostenlos“, „kostenlose YouTube Filme“ und „ganze Filme YouTube deutsch“ stehen fast nur Listenartikel mit 7 bis 50 Filmen vorn (GIGA, Filmstarts 2018, kino.de, Moviepilot), als Katalog nur JustWatch („YouTube Free“). Ein vollständiges, täglich aktuelles Verzeichnis gibt es sonst nicht. Seitdem führen Titel, Beschreibungen und Überschriften diese Begriffe; Suchvolumen-Zahlen lagen nicht vor (später über Google Search Console prüfen).

| Seite | Titel | Hauptüberschrift |
|---|---|---|
| Startseite | „YouTube-Filme kostenlos: 8.324 ganze Filme auf Deutsch“ | „Kostenlose YouTube-Filme: ganze Filme auf Deutsch an einem Ort“ |
| `/alle` | „Alle kostenlosen YouTube-Filme auf Deutsch“ (vorher „tubefilme (Test)“, ohne Beschreibung und Überschrift) | dieselbe |
| Filmseite | „Titel (Jahr) – ganzer Film kostenlos auf YouTube“ | Filmtitel, darunter „Ganzer Film · kostenlos auf YouTube · Deutsch“ |

Beschreibung der Filmseiten (`metaBeschreibung()`): erst „Titel (Jahr) als ganzen Film kostenlos auf Deutsch ansehen – legal auf YouTube.“, dann der Anfang der Inhaltsangabe, höchstens rund 160 Zeichen.

**Favicon:** Filmstreifen mit Play-Zeichen in der Akzentfarbe (`favicon.svg`, dazu `favicon.ico`, `apple-touch-icon.png`, `icon-192/512.png`, `icon-maskable-512.png`, `site.webmanifest`). Bewusst kein weißes „t“ auf Farbe (zu nah am Tumblr-Logo) und kein weißes Dreieck auf Rot (zu nah an YouTube). Eingebunden über `ICON_KOPF` in `build-site.js` und direkt in `alle.html`.

## Video-Daten für Google

Seit 01.12.2026 trägt jede abspielbare Filmseite im `Movie`-Eintrag ein `video` (`VideoObject`, `videoDaten()` in `build-site.js`): Name, Beschreibung, Vorschaubild (YouTube `hqdefault`, dazu das Poster), Upload-Datum, Dauer, `embedUrl`, Sprache, kostenlos, anbietender Kanal. Laut Google kann eine Seite, deren Hauptinhalt ein eingebettetes YouTube-Video ist, selbst in den Video-Ergebnissen erscheinen (https://developers.google.com/search/docs/appearance/video). Dieselben Angaben stehen in `sitemap-videos.xml` (in `robots.txt` eingetragen). Filme ohne Upload-Datum bekommen keine Video-Daten, weil Google es verlangt.

Die Bewertung meldete bis dahin immer `ratingCount: 1`; jetzt die echte Stimmenzahl von TMDB, ohne Stimmen keine Bewertung.

## Für KI-Suchen

Seit 01.12.2026 (`build-site.js`):

- **`llms.txt`** im Format von llmstxt.org: was tubefilme ist, Fakten zur Herkunft der Filme, Hauptseiten und alle Kategorieseiten mit Filmzahl. Wird bei jedem Lauf neu geschrieben. Ob große KI-Suchen die Datei lesen, ist nicht belegt; sie kostet aber nichts.
- **`robots.txt`**: neben `User-agent: *` stehen die KI-Crawler (GPTBot, OAI-SearchBot, ChatGPT-User, ClaudeBot, Claude-SearchBot, Claude-User, PerplexityBot, Google-Extended, Applebot-Extended, Bingbot) ausdrücklich mit `Allow: /`. Wer KI-Training ausschließen will, setzt bei GPTBot und Google-Extended `Disallow: /`.
- **Strukturierte Daten**: Startseite mit `Organization` (Logo, Beschreibung), `WebSite` mit `dateModified` und Suchfeld, `FAQPage`; Kategorieseiten mit `dateModified`. Nachweislich hilfreich für KI-Suchen sind laut Studien vor allem saubere strukturierte Daten und klar gegliederte Texte mit Frage-Antwort-Teilen.
- **Stand-Datum** im Fuß der Startseite („Stand: 01.12.2026, täglich aktualisiert“).

## Ladezeit von /alle

`/alle` lud beim Öffnen `data/index.json` mit 3,2 MB. Seit 01.12.2026 (`build-site.js`, Abschnitt „Schlanker Index“):

- kein YouTube-Vorschaubild im Index (ergibt sich aus der Video-ID),
- Poster nur als Dateiname statt der vollen TMDB-Adresse,
- Originaltitel, Besetzung und Regie in `data/index-suche.json` (gleiche Reihenfolge). `alle.html` lädt sie erst, wenn jemand das Suchfeld antippt, tippt oder mit `?q=` kommt (`ladeSuchdaten()`); bis dahin sucht die Seite in Titel und Genre.

Ergebnis: 3,2 → 1,5 MB (übertragen 1,03 → 0,55 MB). Lighthouse am Handy mit Kompression: Leistung 76 → 85, größtes Element 6,9 → 4,5 s. Suchtreffer unverändert (geprüft mit und ohne Suchbibliothek: „Leslie Nielsen“ 5, „Robert De Niro“ 18, „Die zwölf“ 4, `?q=frank+oz` 123).

### Umbau 01.12.2026: „Genres“ statt „Alle Filme“, vorab gezeichnete Karten

- Im Menü steht **Genres** (`/genre`, Datei `genre/index.html`, `genreUebersicht()`): alle Genre-Seiten mit Filmzahl und drei Beispielpostern, darunter Jahrzehnte (`#jahrzehnte`) und Themen (`#themen`). Die Brotkrumen der Kategorieseiten zeigen dorthin. `/alle` bleibt als Ziel der Suche, der Filter und der Merkliste.
- `/alle` ohne Suche zeigt **die bestbewerteten Filme zuerst** (Sortierung „Empfohlen“ = Wert `relevanz`; mit Suche nach Treffergenauigkeit, ohne Suche gewichtete Note wie „Beste Bewertung“).
- `build-site.js` (`vorabKarten()`) schreibt die ersten 24 Karten und die Filmzahl fertig in `alle.html` (zwischen `<!--vorab-->`/`<!--/vorab-->` und `<!--anzahl-->`/`<!--/anzahl-->`). Reihenfolge und Markup sind dieselben wie im Skript; stimmen sie überein, bleiben die Karten beim ersten Zeichnen stehen und nur der Rest wird angehängt. Mit Parametern in der Adresse werden sie sofort entfernt. `alle.html` wird deshalb von den Workflows mit committet.
- Die Filmliste (`data/index.json`) wird erst nach dem Laden der Poster geholt (spätestens nach 1,5 s, sofort bei Parametern oder beim Antippen von Kopfzeile/Suche); die Suchbibliothek lädt mit `defer`.
- Merkliste-Herz: ein Klick-Handler für das ganze Raster. Vorher hatten nachgeladene Karten (ab Nr. 121) keinen, ein Tipp aufs Herz öffnete dort den Film.
- Lighthouse am Handy (Poster lokal nachgestellt, je 22 KB): Leistung 76 → 94–99, erstes Zeichnen 1,5 → 0,8 s, größtes Element 7,1–7,4 → 1,8 s, Layoutverschiebung 0.

## Kategorieseiten: Genres, Jahrzehnte, Themen

Seit 01.12.2026 gibt es fertige Seiten statt nur `/alle?genre=…` (eine Liste, die erst im Browser entsteht und unter einer Adresse mit Parameter steht – Suchmaschinen werten das kaum). `baueKategorieseiten()` in `build-site.js`:

- **`/genre/<slug>`** für 18 Genres (ab 15 Filmen), etwa `/genre/western` „Western kostenlos auf YouTube“ mit eigenem kurzem Text je Genre (`GENRE_SEITEN`).
- **`/jahrzehnt/<1980er>`** für alle Jahrzehnte ab 10 Filmen, Text mit den drei bestbewerteten Filmen.
- **`/thema/<slug>`** für Monats-Specials mit `seite` in `config/specials.json`: bisher `weihnachtsfilme` und `halloween-filme` (nur Stichwort-Treffer, ohne Horror außer an Halloween). Weitere Monate erst nach Prüfung der Trefferliste freischalten.

Jede Seite: Titel „… kostenlos auf YouTube: 593 ganze Filme auf Deutsch“, Pfad-Navigation, kurzer Text, die 60 bestbewerteten Filme (gewichtete Note) als Raster, Link auf die vollständige gefilterte Liste, „Weiter stöbern“ mit den anderen Genres bzw. Jahrzehnten; strukturierte Daten `CollectionPage` mit `ItemList` und `BreadcrumbList`. Alle Seiten stehen in `sitemap.xml`. Genre-Kacheln und Jahrzehnt-Knöpfe der Startseite sowie die Genres in der Infozeile jeder Filmseite verlinken dorthin.

## Aufbau der Startseite

Seit 01.12.2026 wechseln sich Text und Inhalte ab, statt 13 gleichförmiger Posterreihen mit je 18 Filmen (`baueStartseite()` in `build-site.js`):

1. Monats-Special (Karussell)
2. Einleitung mit der Hauptüberschrift: was tubefilme ist und was man machen kann (Suchmaschinentext; Filmzahl und ältestes Jahrzehnt werden eingesetzt)
3. Reihe „Neu dazugekommen“ (12 Filme, neueste YouTube-Uploads); „alle ansehen“ führt auf `/alle?sort=neu-aufgenommen` mit derselben Reihenfolge (Index-Feld `a`: Upload-Zeitpunkt in Minuten seit 1970; Sortieroption „Neu aufgenommen“ auch im Kopf aller Seiten)
4. „Nach Genre stöbern“: Kacheln mit Filmzahl als Links auf `/alle?genre=…`; am Handy zuerst 10, dann „Alle … Genres anzeigen“
5. „Top 10 nach Bewertung“ mit großen Platzziffern, nur Filme mit mindestens 100 Stimmen, nach gewichteter Note
6. „Filme aus jedem Jahrzehnt“: Knöpfe mit Filmzahl auf `/alle?jahrzehnt=…`
7. Reihe „Klassiker vor 1980“ (gewichtete Note)
8. Häufige Fragen (aufklappbar), zusätzlich als `FAQPage` und `WebSite` mit Suchfeld in den schema.org-Daten
9. TMDB-Hinweis (die TMDB-Nutzungsbedingungen verlangen ihn)

**Gewichtete Note:** Gespeichert war nur die TMDB-Durchschnittsnote. Die „besten“ Filme waren damit Filme mit einer einzigen 10 („Dr. Berg – Nur das Leben zählt“, „Feiertag“). `fetch-votes.js` holt im Scan die Stimmenzahl (`voteCount`, höchstens 2.500 Filme je Lauf, Auffrischung nach 60 Tagen), `gewichteteNote()` zieht die Note bei wenigen Stimmen zum Mittelwert aller Filme: `v/(v+50)·R + 50/(v+50)·C`. Dieselbe Formel nutzt die Sortierung „Beste Bewertung“ auf `/alle` (Index-Feld `n`).

Gemessen (Lighthouse, Handy, Platzhalterbilder): Leistung 97–100, SEO 100, Barrierefreiheit 99; 0,52 MB statt 0,98 MB, 11 statt 21 Bilder beim Öffnen, HTML 42 statt 80 KB.

## Ladegewicht der Startseite

Am 01.12.2026 lud die Startseite am Handy rund 10,6 MB, davon 10,2 MB Poster: 139 Stück in TMDB-Größe w500 (~70 KB), obwohl eine Kachel nur 108–132 px breit ist. Und weil die Reihen waagerecht scrollen, holte der Browser trotz `loading="lazy"` die Poster aller Reihen bis weit unter den sichtbaren Bereich.

- **Postergröße:** Kacheln auf Startseite und `/alle` laden `w185` (~11 KB) oder auf scharfen Handy-Bildschirmen `w342` (~35 KB) über `srcset` (`tmdbGroesse()` in `build-site.js`, `posterHtml()` in `alle.html`). Filme ohne Poster nutzen das YouTube-Bild `mqdefault` (320×180, 16:9 ohne Balken) statt `maxresdefault`.
- **Reihen außerhalb des Bildschirms:** `.reihe` hat `content-visibility:auto`. Der Browser zeichnet eine Reihe erst, wenn sie in die Nähe des Bildschirms kommt, und holt erst dann ihre Bilder. `contain-intrinsic-size` hält den Platz frei, damit die Bildlaufleiste nicht springt.
- **Hauptbild des Specials:** `fetchpriority="high"`, ohne `decoding="async"`.

Gemessen mit Lighthouse (Handy, Platzhalterbilder in TMDB-Größe): 10,6 MB → 1,0 MB, 148 → 21 Bilder beim Öffnen, Leistungswert 90–97 → 95–99. Beim Durchscrollen und Wischen erscheinen alle Bilder (geprüft). Die Werte für das größte Element schwanken in der Testumgebung zwischen 1,8 und 3,2 s, mit und ohne diese Änderungen gleich.

## TMDB-Nummern über Wikidata (10.12.2026)

Für Filme ohne TMDB-Zuordnung sucht `scripts/match-wikidata.js` (im Scan direkt vor match-tmdb.js) bei Wikidata nach dem Titel – deutsch, Alias, englisch, Originaltitel – und prüft die Kandidaten gegen das, was das Video hergibt: Jahr ±1 und Regie aus Titel/Beschreibung, Videolänge ±5 min. Regeln und Stufen in `scripts/lib/wikidata-abgleich.js`, gemeinsam genutzt mit dem Messlauf.

**Messlauf** (Workflow „TMDB-Wikidata-Messlauf“, `scripts/tmdb-wikidata-messlauf.js`, nur Bericht): Kontrolle an 7.307 Filmen mit bekannter Zuordnung, als hätten sie keine:

| Stufe | richtig |
|---|---|
| sicher, voller Titel, Jahr/Regie bestätigt | 99 % (2.633/2.647) |
| sicher, voller Titel, nur Laufzeit | 99 % (1.150/1.164) |
| sicher, gekürzter Titel, Jahr/Regie | 95 % |
| sicher, gekürzter Titel, nur Laufzeit | 90 % |
| mehrere Kandidaten, einer per Jahr/Regie bestätigt | 98 % |
| mehrere Kandidaten, einer nur per Laufzeit | 72 % / 53 % |
| nur Titel, nichts bestätigt | 90 % / 52 % |

Bei den 1.353 Filmen ohne Zuordnung: 112 in den übernommenen Stufen (≥ 95 %), 107 in unsichereren, 1.031 ohne jeden Titeltreffer (meist Werbesatz statt Titel). Einschränkung: Die Kontrolle läuft an Filmen, die die TMDB-Suche ohnehin fand (leichtere Fälle).

**Übernahme:** nur die Stufen ≥ 95 % (`wirdUebernommen()`). Treffer landen in `data/wikidata-matches.json` (`treffer`: videoId → TMDB-Nummer, `geprueft`: videoId → Datum). match-tmdb.js wendet sie an wie Handzuordnungen, aber mit `matchSource: "wikidata"` und nur für Einträge ohne TMDB-Nummer – verify-plausibility.js prüft sie also wie jede normale Zuordnung. Handzuordnung und Sperre (`rejected-matches.json`) haben Vorrang; ein gesperrter Treffer wird beim nächsten Lauf ohne diese Nummer neu geprüft. Steht der Film schon von einem anderen Kanal in der Bibliothek, wird der Eintrag zum Duplikat (wie bei jeder Zuordnung). Wikidata wird nur abgefragt, wenn Filme ungeprüft oder vor über 30 Tagen geprüft sind (7 Abfragen, rund 2,5 min); fällt eine Abfrage aus, ändert sich nichts.

**Erster Scan (10.12.2026) und Nachbesserung:** Wikidata lieferte abgeschnittene Antworten mit Status 200 (deutsche Titel 40.789 statt 115.758, Regie 61.669 statt 190.050). Damit entstanden 76 Treffer: 25 neu in der Bibliothek, 42 Duplikate, 8 von verify-plausibility.js verworfen (Prüfung wirkt), 1 Sonderfall. Seitdem: Mindestzeilen je Abfrage (rund 85 % des Messlaufs, `MINDEST_ZEILEN`), darunter gilt die Abfrage als ausgefallen (3 Versuche mit 20 s Pause). `wikidata-matches.json` führt zusätzlich `titel` (Bibliothekstitel vor der Zuordnung) und `bestaetigt`; Treffer ohne Bestätigung werden mit vollständigen Daten nachgeprüft, nicht haltbare kommen in `rejected-matches.json`, und match-tmdb.js nimmt die Zuordnung zurück (Eintrag bzw. über Wikidata entstandenes Duplikat entfernen, Film neu suchen). `geprueft` wurde einmalig geleert, damit alle Filme mit vollständigen Daten erneut geprüft werden.

## Angaben aus dem Video, strukturierte Daten, FSK-Messlauf (06.12.2026 abends)

**Angaben aus dem Video** (`scripts/fill-from-video.js`, `scripts/lib/video-angaben.js`, im Scan vor fetch-cast.js): Für Filme ohne TMDB-Zuordnung werden Jahr, Regie und Besetzung aus Videotitel und YouTube-Beschreibung übernommen („Regie:“, „Regisseur:“, „Darsteller:“, „Schauspieler:“, „Mit:“, „Cast:“ auch mit einer Zeile je Person, „Jahr:“, „Land/Jahr:“, „(1994)“ im Titel). Erster Lauf: 738 von 1.354 Filmen (Jahr 408, Regie 557, Besetzung 458), Personenseiten 724 → 767.
- Felder: `cast`, `director`, `videoJahr`, Marke `angabenQuelle: "youtube"`. `jahrVon()` in build-site.js fällt auf `videoJahr` zurück (Filmseite, Jahrzehnt-Filter, Index, Themenregeln).
- Streng: Ein Name braucht 2 bis 4 groß geschriebene Wörter, keine Ziffern/Links; lieber keine Angabe als eine falsche. Geprüft an 1.580 verschiedenen Namen, kein Fehlgriff in der Stichprobe.
- Bekommt ein Film später eine TMDB-Zuordnung, räumt das Skript die YouTube-Angaben ab und fetch-cast.js holt im selben Lauf die TMDB-Besetzung.
- Das Jahr im Videotitel ist bei CiNENET teils das deutsche Veröffentlichungsjahr, nicht das Produktionsjahr.

**Strukturierte Daten der Filmseiten** (Movie): zusätzlich `duration` (TMDB-Laufzeit, sonst Videolänge), `contentRating` („FSK 12“), `inLanguage: de`, `isAccessibleForFree: true`, `sameAs` (TMDB-Eintrag, macht gleichnamige Filme eindeutig), `datePublished` auch aus `videoJahr`.

**FSK-Messlauf** (Workflow „FSK-Messlauf“, `scripts/fsk-messlauf.js`, nur Bericht): 4.515 von 8.653 Filmen ohne FSK.
- **Wikidata** (FSK-Feld P1981 über TMDB-Nummer P4947, 19.313 Filme): würde 497 Lücken füllen (0: 31, 6: 64, 12: 204, 16: 150, 18: 48). Kontrolle an 1.415 Filmen mit vorhandener FSK: 86 % gleich; Abweichungen fast immer eine Stufe (Neuprüfungen, Schnittfassungen).
- **YouTube** liefert keine FSK, nur „altersbeschränkt“ bei 242 Videos; als „FSK 18“ gelesen stimmt das nur zu 59 % — unbrauchbar als FSK-Quelle. Aber: Altersbeschränkte Videos verlangen eine Anmeldung und lassen sich eingebettet meist nicht abspielen — offen, ob check-availability.js das erkennen sollte.
- Für die übrigen rund 4.000 Lücken gibt es keine frei nutzbare Quelle.

**FSK aus Wikidata** (`scripts/fetch-fsk-wikidata.js`, im Scan nach fetch-fsk.js): füllt nur Lücken, überschreibt nie eine FSK von TMDB; Marke `fskQuelle: "wikidata"`; bei mehreren Freigaben zählt die höchste. Fällt Wikidata aus oder liefert weniger als 5.000 Filme, ändert der Schritt nichts und der Scan läuft weiter. Rund jede siebte dieser Angaben dürfte eine Stufe danebenliegen (Messlauf: 86 % Übereinstimmung).

**Barrierefreiheit und Handy (06.12.2026)**, geprüft mit axe in 360 px Breite für jede Seitenart: kein seitliches Scrollen, keine Kontrastfehler. Behoben: Menüpunkte und Logo auf dem Handy mit 44 px hohen Tippflächen (vorher 17–21 px); „alle ansehen“, „Alle … Filme →“ und die Sprungmarken auf /genre mind. 24 px hoch; keine Schrift mehr unter 12 px (FSK-Schild, Jahreszahl auf Kacheln, Filterzahl); /alle hat einen `<main>`-Bereich; Bilder bei „Ähnliche Filme“ mit leerem alt, weil der Titel als Text darunter steht (vorher doppelte Ansage im Screenreader).
- Nachtest am Abend (Desktop-Breite, Filter auf dem Handy geöffnet, Tastatur): Die vier Auswahlfelder und die Suche auf /alle hatten keinen Namen für Screenreader (auf dem Handy hinter „Filter“ versteckt, daher im ersten Test nicht gesehen) → `aria-label`. Herz-Knöpfe heißen jetzt „Merken“ und melden ihren Zustand (`aria-pressed`). Tastatur: Fokusrahmen überall sichtbar, Abspielen per Enter funktioniert.

**Vorschaubild beim Teilen (06.12.2026):** `og-image.png` (1200 × 630, Logo + „Kostenlose YouTube-Filme auf Deutsch“). Startseite und /alle nutzten vorher das quadratische App-Symbol; Entdecken, Bestenlisten, Personen, Neu, Quellen, Impressum und 404 hatten gar kein Bild. `schreibeWennGeaendert()` ergänzt es auf jeder Seite ohne eigenes `og:image` (Film-, Genre-, Themen-, Kanal- und Jahrzehntseiten behalten ihr Poster). Das Logo im strukturierten Datensatz (Organization) bleibt das quadratische `icon-512.png`.

**Logo in der Kopfzeile (06.12.2026):** Filmstreifen-Symbol (aus favicon.svg, ohne dunklen Rand, inline als SVG mit `aria-hidden`, 24 px) vor dem Schriftzug, auch in alle.html. Damit Entdecken/Merkliste bei 1280 px Breite nicht in eine zweite Zeile rutschen, zeigt der Zufall-Knopf unter 1400 px nur den Würfel. Kopfhöhe von 360 bis 1920 px Breite unverändert gemessen.

**Kanalseiten (/kanal) bleiben** (Entscheidung 06.12.2026).

**Search Console vom 07.12.2026 und robots.txt:** 74 × „Alternative Seite mit richtigem kanonischen Tag“ = ausschließlich `/alle?q=…` (gewollt). 666 × „Gecrawlt – zurzeit nicht indexiert“: 259 Filmseiten, 202 `/alle?q=…`, 190 Personenseiten, 14 Themen, 1 Kanal. Die Film- und Personenseiten unterscheiden sich nicht messbar vom Rest (TMDB 82 % gegenüber 84 %, Beschreibung gleich häufig, alle verfügbar) – normale schrittweise Aufnahme einer neuen Domain, kein Fehler; „Fehlerbehebung prüfen“ ist dort sinnlos (663 × „Fehlgeschlagen“). Folge: robots.txt sperrt seitdem `/alle?` und `/alle.html?` für alle Crawler (über 41.000 Links auf Personensuchen kosteten Crawl-Zeit). `/alle` selbst bleibt erlaubt; geprüft mit protego: /alle, Film-, Personen- und Startseite erlaubt, alle /alle-Varianten mit Zusatz gesperrt.

## Rundgang vom 06.12.2026

**Fehlzuordnungen bei bekannten Filmen.** Beim Durchsehen der neuen Bestenlisten fielen Blockbuster auf, die es auf diesen Kanälen nicht geben kann: „Ballerina“ (John Wick, 2025) bei Planet Movies, „Alien“ (1979) bei CiNENET SciFi, „Tarzan“ (Disney) bei FFF Kino. Ursache jedes Mal ein gleichnamiger kleiner Film.
- **Neue Regel „Film erschien erst nach dem Upload“** (`scripts/lib/upload-datum.js`): Liegt das TMDB-Erscheinungsdatum mehr als ein Jahr nach dem YouTube-Upload, ist es ein anderer Film. match-tmdb.js überspringt solche Kandidaten; verify-plausibility.js verwirft bestehende Zuordnungen (auch schon geprüfte, nie Handzuordnungen). Ausnahme dort: Laufzeit auf 3 Minuten gleich und Abstand unter drei Jahren — dann ist eher das TMDB-Datum falsch („Fest im Sattel“). 9 Treffer am 06.12.
- **Von Hand gesperrt (30):** alle Filme mit mindestens 1.500 TMDB-Stimmen durchgesehen, deren Laufzeit mehr als 6 Minuten abweicht, dazu Stichproben. Verworfen u. a. Alien, Krieg der Welten (2005), TRON: Legacy, Ring, Jack and the Giants, Die drei Musketiere (2011), Stadt der Engel, Glory, Cargo, Pocahontas, Dornröschen, Bodyguard, Dick Tracy (1990), Easy Rider, Tarzan (1999), Alice im Wunderland (1951), Shelter (2026). Wo der echte Film aus der Beschreibung hervorging, steht er in data/titel-korrekturen.json (z. B. „Alien 2 - Sulla Terra“, „The Ring“ 1927, „Tarzan: The Epic Adventures“). „Fury S05 E13-17“ (Serienfolgen als „Herz aus Stahl“) entfernt.
- **Bewusst keine automatische Laufzeit-Regel:** Unter 1.500 Stimmen sind die meisten Abweichungen von 12 bis 20 % echte Filme in gekürzter Fassung (Heavenly Creatures, Black Mask, Der Swimmingpool). Eine Automatik würde mehr richtige als falsche Zuordnungen kappen.

**Ähnliche Filme neu** (`findeAehnliche`): Punkte für gemeinsame Besetzung/Regie, Genre-Überdeckung, gemeinsames Thema, zeitliche Nähe und gewichtete Note; je TMDB-Film ein Upload. Vorher nur „gemeinsame Genres, dann rohe TMDB-Note“ — unter „Zwölf Uhr mittags“ standen Western mit einer einzigen 10er-Stimme, jetzt andere Gary-Cooper-Western und Western der 50er.

**Filmseiten:** Brotkrumen (Startseite › Genre › Film, auch als BreadcrumbList), „Quelle: … auf YouTube, dort seit <Monat Jahr>“.

**404.html:** eigene Fehlerseite mit Suche, Einstiegen und den 12 bestbewerteten Filmen (vorher die nackte Vercel-Seite, z. B. wenn ein Film gelöscht wurde).

**Personenseiten ab 6 statt 8 Filmen** (rund 715 statt 334).

**11 neue Themen** (jetzt 27): Weihnachts-Liebesfilme, Vampirfilme, Geisterfilme, Tierhorror, Weltraumfilme, Zeitreisefilme, Endzeitfilme, Filme über den Zweiten Weltkrieg, Mafia- und Gangsterfilme, Ritter- und Wikingerfilme, Musikfilme. Verworfen nach Durchsicht: U-Boot-Filme (zu viele Fehltreffer). Neue Regelart `hauptgenre`.

**6 neue Bestenlisten** (jetzt 26): 70er, 2000er, 2010er, neue Filme ab 2020, Weihnachts-Liebesfilme, Zweiter Weltkrieg.

**Kanalsuche Runde 2** (`SUCHRUNDE=2`, Workflow-Eingabe `runde`): 25 Nischen-Suchbegriffe und 25 Verleiher-/Label-Namen als Kanalsuche, rund 5.200 Einheiten. Ergebnis 06.12.: 120 Steckbriefe, aufgenommen CiNENET HD, CiNENET Western, CiNENET Artkeim² und ARTHAUS; 22 abgelehnt (in config/abgelehnte-kanaele.json), u. a. PM Home Video und Stummfilm Kiste (private Mitschnitte), Film&Clips auf Deutsch, CinePlatz, 4K Filme Deutsch (italienische Filme, deutscher Ton nicht belegt), Watch Western, Freaky Films, Nostalgic Horror, „ARTE Film“ (neue Kanäle ohne erkennbaren Rechteinhaber).

## Neu-Seite, RSS, Bestenlisten, Fehler melden (05.12.2026)

- **/neu** und **/feed.xml** (RSS 2.0, 60 Einträge): Filme, die in den letzten 14 Tagen in die Bibliothek kamen. Grundlage ist `data/aufgenommen.json` (Video → Tag der ersten Veröffentlichung bei uns); build-site.js trägt neue Videos mit dem heutigen Tag (Berlin) ein. Erstbefüllung aus der Git-Geschichte von data/filme.json ab 20.11.2026; ältere Filme tragen ihr YouTube-Uploaddatum. Je TMDB-Film nur ein Upload. Die Startseiten-Reihe „Neu dazugekommen“ sortiert seitdem auch nach diesem Tag und verlinkt /neu.
- **Bestenlisten /liste/<slug>** und Übersicht /liste aus `config/listen.json`: Auswahl mit denselben Regeln wie die Themen, Mindeststimmen, Sortierung nach gewichteter Note, je TMDB-Film einmal, 25 Plätze. Je Eintrag Poster, Eckdaten, Regie/Besetzung (verlinkt), Note mit Stimmenzahl und die ersten Sätze der Beschreibung. Monat im Seitentitel, Stand-Datum im Text. Die Listen erneuern sich täglich — Einleitungen deshalb ohne einzelne Plätze. Prüfen: `node scripts/listen-pruefen.js [slug]`. Stand 06.12.2026: 20 Listen (Western, Horror, Weihnachtsfilme für die Familie, Kinderfilme, Filmklassiker, Komödien, Thriller, Krimis, Science-Fiction, Action, Kriegsfilme, Abenteuer, Animation, Liebesfilme, Dramen, Fantasy, 80er, 90er, Italowestern, Martial Arts). Bei Komödien, Thriller, Krimis, Action, Liebesfilmen und Dramen zählt nur das **erste** TMDB-Genre (`hauptgenre`) — sonst stand Buster Keatons „Sherlock Jr.“ oben bei Action und „Freedom Writers“ bei den Krimis. Western, Krieg, Science-Fiction, Fantasy, Animation und Abenteuer nehmen jedes Genre, weil z. B. „Im Westen nichts Neues“ und „Alien“ dort nicht an erster Stelle stehen. Italowestern und Martial Arts übernehmen die Regeln des gleichnamigen Themas (`"thema"`).
- **Fußzeile immer unten** (06.12.2026): body als Flex-Spalte mit `min-height:100vh`, Fußzeile `margin-top:auto`; in alle.html gleich. Auf kurzen Seiten wie /liste saß sie vorher mitten im Bild.
- **„Fehler melden“** auf jeder Filmseite: öffnet eine vorausgefüllte E-Mail (Film, Seite, Video). Die Adresse wird erst beim Klick per Skript zusammengesetzt, damit sie nicht als Klartext auf 8.000 Seiten steht.
- **/quellen** zeigt seit dem 05.12.2026 abends keine Kanaltabelle mehr (Wunsch: die vollständige Quellenliste nicht frei einsehbar machen); Text, Regeln und FAQ bleiben.
- Fußzeile und Startseite verlinken zusätzlich „Neu“ und „Bestenlisten“.

## Quellen- und Kanalseiten, Navigation (05.12.2026)

- **/quellen** („Welche YouTube-Kanäle sind legal?“): alle Kanäle mit Filmzahl und Rechteinhaber, unsere Aufnahmeregeln, FAQ (auch als FAQPage-Daten). Die Regeln fassen zusammen, wie unter „Bewusst nicht aufgenommen“ geprüft wird — ändert sich das Vorgehen, `quellenSeite` in build-site.js mitändern. Abgelehnte Kanäle werden dort bewusst **nicht** genannt.
- **Rechteinhaber** stehen in `config/quellen.json` (öffentlich formuliert; `null` = „keine Angabe“). Neue Kanäle dort und in der Tabelle „Die 80 Quellen“ ergänzen.
- **/kanal/<name>** für jeden Kanal ab 10 Filmen (Stand: 75): Text aus den Daten (Zahl, Zeitraum, Genres, Rechteinhaber, bestbewertete Titel), die 120 bestbewerteten Filme (bis 05.12.2026 abends 400 — zu schwer, Lighthouse-Leistung 74), Link zum YouTube-Kanal. Der Rest über **/alle?kanal=<name>**: Jeder Kanal hat eine Nummer (`k` in data/index.json, Zuordnung in data/kanaele.json).
- Filmseiten verlinken „Quelle: Netzkino“ auf die Kanalseite.
- **Navigation:** Kopf „Entdecken“ (statt „Genres“) → /genre, jetzt Übersicht mit Sprungmarken: Genres, Themen, Schauspieler & Regie, Jahrzehnte, Kanäle. Jede Fußzeile (auch alle.html, dort fest eingetragen) verlinkt Genres · Themen · Schauspieler & Regie · Quellen. Die Startseite hat den Block „Themen“ (alle), „Schauspieler mit den meisten Filmen“ (16) und den Hinweis auf /quellen.

## Themenseiten (05.12.2026)

Ganzjährige Themen unter `/thema/<slug>`, zusätzlich zu den Monats-Specials (Weihnachten, Halloween): Italowestern, Märchenfilme, DEFA-Filme, Kinderfilme ohne Altersbeschränkung (FSK 0), Martial-Arts-Filme, Stummfilme, Zombiefilme, Haifilme, Agentenfilme, Heimatfilme, Christliche Filme, Hunde- und Pferdefilme, Piratenfilme, Sandalenfilme, Dinosaurierfilme, Sherlock-Holmes-Filme (Stand: 16 Seiten, 18 bis 248 Filme).

- **Regeln** in `config/themen.json`: Ein Film gehört dazu, wenn eine Regel passt (Titel, Beschreibung, Kanal, Personen, Genres, FSK, Jahre) und kein Ausschluss greift. Zuordnung in `scripts/lib/themen.js`.
- **Vor jeder Änderung prüfen:** `node scripts/themen-pruefen.js` zeigt die Zahlen, `node scripts/themen-pruefen.js italowestern` alle Filme eines Themas mit der Regel, die gegriffen hat. Regeln über die Beschreibung sind am unsichersten (am 05.12. u. a. „Megalodon Rising“ als Agentenfilm, „El Cid“ als christlicher Film) — dort immer Genres eingrenzen.
- **Text je Thema** steht in der Datei; nur Dinge nennen, die es im Bestand gibt (am 05.12. geprüft: kein Harold Lloyd, kein Maciste).
- Unter 10 Filmen keine Seite. Alle Filme eines Themas stehen auf der Seite (bis 400), weil /alle nicht nach diesen Themen filtern kann.
- Filmseiten nennen ihre Themen („Themen: Italowestern“) mit Link; /genre#themen, Sitemap, llms.txt und IndexNow enthalten sie automatisch.

## Personenseiten (05.12.2026)

Eine Seite je Schauspieler und Regie mit mindestens 8 veröffentlichten Filmen: `/person/john-wayne`, `/person/heinz-ruehmann` (Stand: 330 Seiten), dazu die Übersicht `/person`. Gesucht wird „John Wayne Filme kostenlos“ — vorher gab es dafür nur die Suche in /alle, die Google nicht sieht.

- **Wer zählt:** die ersten 5 der Besetzung (mehr speichert match-tmdb.js nicht) und die Regie; wer beides war, zählt einmal. Platzhalter („K.A.“) und Namen ohne lateinische Buchstaben fallen weg. Grenze: `PERSON_MIN` in build-site.js.
- **Text je Seite** (`personText`): Zahl, Zeitraum, häufigste Genres, Rolle (spielt/Regie), drei bestbewertete Titel — aus den Daten, je Person verschieden. Darunter die Filme nach gewichteter Note (wie Genreseiten, `kategorieSeite`), „Oft gemeinsam mit“ verlinkt Personen mit eigener Seite und mindestens 2 gemeinsamen Filmen.
- **Verlinkung:** Namen auf den Filmseiten führen auf die Personenseite, wenn es eine gibt, sonst wie bisher zur Suche. /genre zeigt die 24 Personen mit den meisten Filmen. Sitemap, llms.txt und IndexNow enthalten /person.
- Unterschreitet jemand die Grenze (Filme verschwinden), fällt die Seite beim nächsten Lauf weg — wie leere Genreseiten.

## Ladezeit und Barrierefreiheit der Startseite (05.12.2026)

PageSpeed vorher: Handy 92 (LCP 3,3 s), Desktop 99; Barrierefreiheit 98. Umgesetzt:

- **Karussell-Bilder über Vercel Image Optimization** (`/_vercel/image`, Einstellungen in `vercel.json` unter `images`): TMDB-Szenenbild w1280 als AVIF/WebP in 640/960/1280 px, Qualität 70, 31 Tage im Cache. Nur die 4 Karussell-Bilder — Hobby-Kontingent 5.000 Umwandlungen im Monat, Bedarf etwa 4 Bilder × 3 Breiten × 2 Formate am Tag. Schlägt die Umwandlung fehl (402 bei erschöpftem Kontingent), lädt `onerror` das Original von TMDB. Breite und Qualität im Code müssen in `sizes`/`qualities` stehen, sonst Fehler 400.
- **Stylesheet auf der Startseite eingebettet** statt verlinkt (blockierte 160 ms). Alle anderen Seiten verlinken `style.css?v=<Kennung>`; die Kennung ist ein Hash des CSS, die Datei darf deshalb ein Jahr im Cache bleiben.
- **`<main>`** auf der Startseite, keine `role="group"` mehr auf den Karussell-Links, „alle ansehen“-Links mit eindeutigem Namen (`aria-label`).

## Monats-Special auf der Startseite

Seit 01.12.2026 steht oben auf der Startseite ein Karussell mit 4 Filmen zum Thema des Monats, darüber „Alle … Filme →“. Die Regeln je Monat stehen in `config/specials.json`, die Auswahl trifft `themaDesMonats()` in `build-site.js`.

- **Treffer:** Stichwörter gelten ab Wortanfang und getrennt je Feld: `woerter` im deutschen Titel, `originalWoerter` im Originaltitel, `inhaltWoerter` in der Beschreibung (nur eindeutige Begriffe). Dazu wahlweise `genres`. `ausschluss` verwirft Treffer, in allen Monaten außer Dezember z. B. Weihnachtsfilme. Getrennt wird, weil dieselbe Buchstabenfolge je Feld etwas anderes heißt: „Santa“ träfe „Höllenfahrt nach Santa Fé“, „Advent“ träfe „Adventureland“, das italienische „hai“ (du hast) einen Hai-Film.
- **Slider:** nur Filme mit Szenenbild, ab Bewertung 5,8, höchstens FSK 12 (je Monat änderbar), ohne Horror (außer Oktober). Stichwort-Treffer vor reinen Genre-Treffern. Täglich andere 4 aus den 20 besten, gemischt mit dem Datum als Startwert; der Scan baut die Seite jeden Morgen neu.
- **„Alle … Filme“:** führt auf `/alle?thema=Weihnachten`. Die Zugehörigkeit steht als Kennzeichen `x` im Index; `alle.html` zeigt dann nur diese Filme mit „Thema aufheben“.
- **Technik:** kein Slider-Baustein, kein Nachladen. Die 4 Filme stehen fertig im HTML, geblättert wird mit CSS-Scroll-Snap (am Handy per Wischen), ein kurzes Skript nur für Punkte und Pfeile, kein automatisches Weiterdrehen. Nur das erste Bild lädt sofort (`fetchpriority="high"`, w780), die anderen beim Blättern; der Platz ist über `width`/`height` und `aspect-ratio` reserviert.
- **Gemessen am 01.12.2026** (Lighthouse, Handy, mit Platzhalterbildern in TMDB-Größe, je drei Läufe): Leistungswert 87–94 statt 81–93, größtes Element nach 1,7–2,0 s (Grenze für „gut“: 2,5 s), kein Verspringen (CLS 0).
- **Anderen Monat testen:** `THEMA_DATUM=2026-10-15 node scripts/build-site.js`. Alle Monate am 05.12.2026 durchgesehen. Korrigiert: Juni ohne „On the Beach“ (Atomkriegsdrama über das Stichwort „beach“); September: „internat“ traf „international“ (daher „Mordrezepte der Barbouzes“), „high school“ in der Beschreibung traf Krimis und Thriller — beides raus.
- **Reihenfolge im Slider (seit 05.12.2026):** nach gewichteter Note (wie Top 10, m = 50), nicht nach TMDB-Durchschnitt. Vorher standen bei Western, Krimi und Valentinstag Filme mit einer einzigen 10-Stimme vorn („Herzrasen“, „Waldwinter“).

## Gemeinsamer Seitenkopf

Seit 25.11.2026 haben Startseite, Filmseiten und `/alle` denselben Kopf: Suche, Genre, FSK, Jahrzehnt, Sortierung, Zufall, dahinter „Alle Filme“ und „♥ Merkliste“. Der Verweis „Startseite“ ist entfallen, das Logo führt dorthin.

- **Startseite und Filmseiten** (`kopfbereich()` in `build-site.js`): Der Kopf ist ein Formular auf `/alle`. Eine Auswahl oder Suche führt dorthin mit genau dieser Vorgabe (`?genre=Western`, `?fsk=12`, `?jahrzehnt=1980`, `?sort=bewertung`, `?q=…`, `?zufall=1`, `?merkliste=1`). Leere Felder werden vor dem Absenden abgeschaltet, damit die Adresse kurz bleibt. Genres und Jahrzehnte werden beim Bauen aus dem Bestand ermittelt, nach derselben Regel wie in `alle.html`.
- **`/alle`** filtert weiter direkt auf der Seite; `ausAdresseUebernehmen()` liest die Vorgaben aus der Adresse, neu auch `zufall=1`.
- **Handy (seit 01.12.2026):** oben Logo, „Alle Filme“ und „♥ Merkliste“; darunter Suche, „Filter“ und 🎲. Genre, FSK, Jahre und Sortierung klappen erst nach Tippen auf „Filter“ auf (zwei Spalten). Auf `/alle` zeigt der Knopf die Zahl aktiver Filter (z. B. „Filter 2“ bei Western und Beste Bewertung). Höhe des Kopfs: 210 → 111 px. Auf Startseite und Filmseiten bleibt der Kopf am Handy nicht am oberen Rand kleben, damit er den Player nicht verdeckt.

## Personen-Links auf der Filmseite

Seit 25.11.2026 sind die Namen unter „Mit“ und „Regie“ Links auf die Suche: „Leslie Nielsen“ führt im selben Fenster auf `/alle?q=leslie+nielsen` (`personenLinks()` in `build-site.js`). Die Suche in `alle.html` vergleicht ohne Groß-/Kleinschreibung mit Besetzung und Regie und zeigt alle Filme mit dieser Person. Sonderzeichen werden kodiert („Àlex Monner“ → `%C3%A0lex+monner`).

## Review-Listen klein halten

Stand vor dem 25.11.2026: Unmatched 25, Kein Cover 84, Werbetitel 148. Die drei Reiter zeigten überwiegend Einträge, die sich von selbst erledigen oder die niemand lösen kann. Seitdem gilt: Im Review steht nur, was ein Mensch entscheiden muss.

**Werbetitel → Warteliste.** Ein Film, dessen Titel noch ein Werbesatz ist (`titelUnsicher`), wird **nicht veröffentlicht**: keine Kachel, keine Filmseite, kein Sitemap-Eintrag, keine Adresse (`build-site.js`). Er bleibt in `filme.json` und wird in drei Stufen bearbeitet:

1. **Bei jedem Scan:** `refresh-warteliste.js` holt Titel und Beschreibung frisch von YouTube (eine Abfrage je 50 Videos) und schreibt Änderungen in die Rohdatei des Kanals. `fix-titles.js` bestimmt den Titel danach neu und nimmt die Markierung weg, sobald er kein Werbesatz mehr ist. Der Film erscheint dann von selbst.
2. **Auf Zuruf im Chat:** Die Warteliste wird von Hand durchgegangen, der Film aus Handlung, Darstellern und Hashtags bestimmt und in `titel-korrekturen.json` eingetragen. Die Korrektur-Nachsuche übernimmt TMDB-Daten nur bei passender Laufzeit.
3. **Review-Reiter „Werbetitel“:** zeigt, was übrig ist; dort lässt sich der Titel von Hand eintragen.

Erster Durchgang am 25.11.2026: 148 → 27. Drei Kanäle, die den Filmnamen systematisch verschweigen, wurden entfernt (85 Einträge, siehe „Bewusst nicht aufgenommen“), 34 Titel von Hand bestimmt, 2 Dokus entfernt.

**Unmatched.** Der Reiter zeigt nur Videos, die die Schonfrist von zwei Läufen hinter sich haben (`unmatched-attempts.json`); neue Videos erledigen sich im nächsten Lauf selbst. Videos eines `nurMitTmdb`-Kanals ohne Treffer wandern nach 5 Läufen mit Datum nach `data/zurueckgestellt.json`. Anders als `ignored.json` (endgültig) ist das eine Wiedervorlage: Nach 90 Tagen nimmt `match-tmdb.js` sie aus der Liste und sucht erneut.

**Kein Cover.** `refresh-posters.js` fragt für Filme mit TMDB-Treffer ohne Poster alle Poster in allen Sprachen ab (deutsch vor englisch vor sprachlos) und trägt das beste ein. Findet sich keins, setzt es `posterGeprueft` (Datum) und fragt nach 30 Tagen erneut. Der Reiter zeigt nur Filme ohne dieses Feld; die Seite zeigt in diesen Fällen ohnehin das Videovorschaubild.

### Neue Kanäle finden: Kanalsuche

Workflow „Kanalsuche“ (`scripts/kanalsuche.js`, nur auf Knopfdruck, ändert nichts): rund 30 YouTube-Suchen nach langen deutschsprachigen Videos („ganzer Film deutsch“ je Genre) und 3 Kanalsuchen („PLAION PICTURES“ u. a.). Kanäle aus `config/channels.json` und `config/abgelehnte-kanaele.json` (die geprüften, bewusst nicht aufgenommenen aus der Liste oben) fallen heraus. Je neuem Kanal ein Steckbrief im Protokoll (`KANAL | …`): Alter, Abonnenten, Videos, Anteil über 60 Minuten in den letzten 50 Uploads, Beispieltitel, Lizenzhinweise in Kanal- und Videobeschreibung. Verbraucht rund 4.000 von 10.000 YouTube-Einheiten. Wird ein Kanal geprüft und abgelehnt, gehört er in beide Listen (README und `abgelehnte-kanaele.json`).

### Neuen Kanal hinzufügen

0. **PLAION-Kanäle finden:** YouTube-Suche nach `"PLAION PICTURES"`, Filter „Kanäle“. Alle PLAION-Kanäle nennen die Firma in der Kanalbeschreibung. Stand 20.10.2026: 17 deutschsprachige Spielfilmkanäle, davon 7 schon vorher aufgenommen.
1. `@handle` aufrufen und Kanal-ID aus der Seite ziehen (bei Weiterleitungsproblemen über den Seitenquelltext, Suche nach `channelId`)
2. In `config/channels.json` alphabetisch eintragen, mit `"profil": { "inPruefung": true }`
3. `scan.yml` starten — der neue Kanal wird einmal vollständig eingesammelt, landet aber noch nicht in der Bibliothek
4. Rohdaten in `data/raw/<channelId>.json` sichten: Sprache, Laufzeiten (Kurzvideos, Dokus, Reportagen?), Serien, Aufbau von Titel und Beschreibung
5. Profil passend setzen und `inPruefung` entfernen — beim nächsten Scan werden die Videos verarbeitet
6. Danach die Zuordnungsquote je Kanal prüfen und bei Bedarf nachschärfen

**Nur eine Playlist statt aller Uploads:** Lädt ein Kanal neben Filmen vor allem anderes hoch, kann der Eintrag zusätzlich `"playlistId": "PL…"` bekommen. `fetch-youtube.js` liest dann nur diese Playlist, und zwar bei jedem Lauf vollständig, weil eine selbst angelegte Playlist nicht nach Datum sortiert ist. Die Rohdaten werden dabei jedes Mal durch den aktuellen Inhalt der Playlist ersetzt. `channelId` bleibt Pflicht, denn Profile und Rohdatei hängen an ihr. Seit 13.11.2026 auch mehrere Playlists je Eintrag (`"playlistIds": ["PL…", "PL…"]`). Fehlt die `channelId` beim ersten Lauf, nimmt der Scan den Besitzer der Playlist; die Videos bleiben dann draußen („Kanal nicht in der Kanalliste“), und die ID wird aus dem Namen der neuen Rohdatei in die Kanalliste übernommen. So aufgenommen: STUDIOCANAL Germany, Movie360, Pandastorm Pictures, Free Movie Central - Deutsch, TV-Klassiker.

**Befund der Aufnahme vom Oktober 2026** (sechs Kanäle, an den Rohdaten geprüft):
- **All Time Classic Movies** — rund die Hälfte englisch (US-TV-Serien, Hollywood-Klassiker, russische Filme mit Untertiteln) → `nurMitDeutschHinweis`, 260 von 539 bleiben; zusätzlich `ausschlussMuster` für Interviews, TV-Shows (Glücksrad), Heimfilm-Sammlungen und Mehrteiler
- **Rashland** — Kriegsfilme und Weltkriegs-Dokus; Dokus fliegen seit 10.10. global raus (siehe [Nur Spielfilme](#nur-spielfilme)), Mehrteiler per `ausschlussMuster`
- **Retroflix** — enthält echte Kurz- und B-Filme (Laurel-Stummfilme ab 15 Min, John-Wayne-Western um 55 Min) → keine höhere Mindestlänge; `ausschlussMuster` für Interviews, Zusammenschnitte („Festival", „Champions der Klamotte", „Hommage"), Cartoon-Sammlungen, vorgelesene Bilderserien und die TV-Serie „Kleine Morde"
- **KinoWelt Deutsch** — Videotitel ohne Filmnamen, der echte Titel steht in Beschreibungszeile 2 → die Kopfzeilen-Regel schaltet sich aus den Daten automatisch ein (80 %)
- **Stash auf Deutsch** — Kurzfilme und Serien; Serien fängt „Serie"/„Folge", echter Titel steht im mittleren `|`-Segment
- **Stream Hier** — hinter `|` nur Werbetext → `pipeAlsTitelvariante: false`

**Befund der Aufnahme vom 13.11.2026** (zwölf Quellen, an den Rohdaten geprüft):
- **Viel Katalog doppelt:** Von rund 1.270 zugelassenen Videos der ersten zehn Quellen waren rund 910 Filme schon über andere Kanäle da (CrimeStar 308 von 329, Nanoki 334 von 377). Sie stehen als Ersatz-Uploads in `duplicates.json`; neu in die Bibliothek kamen rund 250.
- **Nanoki** — früher als Lernfilm-Kanal abgelehnt; die Daten zeigen rund 380 Familien-, Märchen- und Trickfilme. Kurze Videos sind Serienfolgen → `mindestMinuten: 40`.
- **wocomoMOVIES** — deutsch, englisch, portugiesisch und ungarisch gemischt; die Sprache steht nur in der Beschreibung → `nurMitDeutscherBeschreibung`. Titel mit vorangestelltem Star („John Wayne | Sie töten für Gold (The Trail Beyond)“, „Orson Welles in "Die Spur des Fremden"“) stehen mit ihrem Filmtitel in `titel-korrekturen.json`, sonst hießen 13 Filme „John Wayne“ und wären zusammengeführt worden.
- **STUDIOCANAL Germany, Pandastorm Pictures** — Star hinter dem Titel („… mit Michael Douglas“) und Hashtags mitten im Titel („#ganzerfilm“) → neue, nachrangige Suchvariante `ohneHashtagUndStar` in `match-tmdb.js`.
- **NEORA** — Videotitel sind Werbesätze, der Filmtitel steht in Zeile 2 der Beschreibung, meist englisch und ohne Jahr. Kein Lizenzhinweis; auf Wunsch aufgenommen.

**Tipp:** Bei Kanälen **ohne Kanalbeschreibung** vorher kurz in die Videotitel schauen. Braventa sah von außen unauffällig aus und war komplett spanischsprachig.

---

## Cover ohne TMDB-Poster

Fehlt ein Poster, zeigen Startseite, `/alle` und Filmseite das YouTube-Vorschaubild — im Querformat vollständig eingepasst, der Rand mit einer unscharfen Fassung desselben Bildes gefüllt. Zuerst wird `maxresdefault` geladen, bei Fehlen `hqdefault`.

**Fallstrick:** Fehlt `maxresdefault`, liefert YouTube keinen sauberen Fehler, sondern ein graues 120×90-Platzhalterbild (Status 404 mit Bildinhalt). `onerror` greift darauf nicht zuverlässig. Deshalb prüft ein `onload` zusätzlich die Breite (≤ 120 → Wechsel auf `hqdefault`). Im Browser mit nachgestelltem YouTube-Verhalten getestet.

Der Review-Reiter „Kein Cover" ist damit keine Pflichtaufgabe mehr, sondern nur noch die Liste der Filme, bei denen ein echtes Poster schöner wäre.

---

## Frontend

Bewusst funktional gehalten, das visuelle Design steht noch aus. Vanilla HTML/CSS/JS, als einzige Bibliothek **Fuse.js** für die unscharfe Suche.

### Kopfbereich

Auf allen Seiten gleich aufgebaut: Logo, Suchfeld, „Alle Filme", „♥ Merkliste".

- Auf Startseite und Filmseiten ist das Suchfeld ein gewöhnliches Formular, das per GET an `/alle?q=…` schickt — funktioniert ohne JavaScript
- Auf `/alle` filtert dasselbe Feld sofort, ohne Seitenwechsel
- Die vier Filterfelder gibt es nur auf `/alle` — auf den anderen Seiten gibt es nichts, worauf sie wirken könnten

### Trefferliste `/alle`

- Lädt `data/index.json` (rund 2 MB, komprimiert etwa 650 KB) von der eigenen Domain
- Durchsucht Titel, Originaltitel, Genres, Besetzung, Regie
- Filter: Genre, FSK, Jahrzehnt — kombinierbar mit der Suche
- Sortierung: Standard, beste Bewertung, A–Z, Z–A, neueste, älteste
- **Nachladen beim Scrollen:** zuerst 120 Kacheln, weitere Portionen sobald das Ende in Sicht kommt
- **Adressparameter** setzen Filter direkt: `?q=`, `?genre=`, `?fsk=`, `?jahrzehnt=`, `?sort=`, `?merkliste=1`
- **Rückfall ohne Fuse.js:** Ist der fremde Anbieter nicht erreichbar, greift eine einfache Textsuche, statt dass die Seite leer bleibt

### Poster

Drei Stufen: TMDB-Poster → YouTube-Vorschaubild (auf 145 % vergrößert eingepasst, freier Rand mit unscharfer Fassung desselben Bildes gefüllt; zuerst `maxresdefault`, sonst die gespeicherte Variante) → Textplatzhalter.

Badges (FSK, „?" bei niedriger Konfidenz) hängen an einem eigenen Rahmen um das Bild, nicht an der Karte — sonst überlappen sie bei zweizeiligen Titeln.

### Merkliste

Über `localStorage`, ohne Anmeldung. Schlüssel ist die **videoId** (die tmdbId fehlt bei übernommenen Filmen).

---

## Review-Werkzeug

`review.html` — privat, **nicht verlinkt**, aber technisch öffentlich erreichbar. Ohne Token kann dort niemand etwas ändern.

**Zugang:** fein granulierter GitHub-Token, beschränkt auf dieses eine Repository, Berechtigung „Contents: Read and write". Er liegt ausschließlich im `localStorage` des Browsers. **Nie in Chats, E-Mails oder Dokumente einfügen** — ein Token ohne Ablaufdatum gilt dann dauerhaft als kompromittiert und muss widerrufen werden.

| Reiter | Zweck |
|---|---|
| Unmatched | zuordnen, als nicht auffindbar markieren, löschen |
| Niedrig-Konfidenz | korrigieren, bestätigen, löschen |
| Fehlende FSK | Einstufung nachtragen |
| Kein Cover | Bild-URL eintragen oder Platzhalter akzeptieren (aus YouTube übernommene Filme sind ausgenommen) |
| Werbetitel | übernommene Filme, deren Titel noch ein Werbesatz ist: echten Titel eintragen oder löschen. Für viele Fälle auf einmal ist `data/titel-korrekturen.json` der bessere Weg (dort greift auch die Nachsuche) |
| Alle Filme | suchen, **alle Felder bearbeiten**, löschen |
| Kanäle | Übersicht alphabetisch mit Filmanzahl |

In jedem Reiter gibt es einen Direktlink zum Video.

- „Löschen" entfernt den Film aus `filme.json` **und** trägt ihn in `ignored.json` ein
- Von Hand bearbeitete Filme gelten als geprüft (`matchSource: manuell`) und werden von der Automatik nicht mehr angefasst
- **Nach jeder Änderung „Daten neu laden"** — die Seite aktualisiert sich nicht selbst

---

## Hosting bei Vercel

`vercel.json` schaltet saubere Adressen ein (`/film/xyz` statt `/film/xyz.html`) und setzt Zwischenspeicher-Regeln: HTML und JSON werden immer frisch geprüft, das gemeinsame Stylesheet einen Tag vorgehalten.

**Kein Bau-Schritt bei Vercel.** Die Seiten entstehen in der GitHub Action. Vercel liefert nur Dateien aus.

**Aufbewahrung alter Auslieferungen: eine Woche.** Das ist der Kompromiss zwischen Speicher und der Möglichkeit, bei einem Fehler auf eine funktionierende Fassung zurückzugreifen. Bei rund 50 MB je Auslieferung und ein bis drei Auslieferungen am Tag bleibt das weit unter den 10 GB des kostenlosen Tarifs.

---

## Wiederkehrende Aufgaben

**Neuen Kanal aufnehmen** → siehe [Anbieter und Profile](#neuen-kanal-hinzufügen).

**Zuordnungslogik verbessert, Bestand soll profitieren** → `rematch.yml` starten. Freigegeben wird, was Konfidenz „niedrig"/„mittel" hat oder ohne Bewertung/Genres dasteht. **Manuelle Korrekturen bleiben unangetastet.** Aus YouTube übernommene Filme werden nicht zurückgesetzt, aber in einem eigenen Schritt streng nachgesucht (siehe [Nachsuche](#9-nachsuche-für-übernommene-filme)).

**Tote Filme finden** → „Verfügbarkeit prüfen" mit leeren Feldern. Die Reparatur läuft im selben Durchgang mit. Wie lange ein Film schon tot ist, steht in `unavailable.json` (`totSeit`) und am Film (`nichtVerfuegbarSeit`).

**Weggefallene Adresse prüfen** → steht in `data/weiterleitungen.json`; die aktiven Regeln erzeugt `build-site.js` in `vercel.json`. Nie von Hand in `vercel.json` unter `/film/` eintragen — der nächste Seitenbau ersetzt diese Einträge.

**Grenze der Weiterleitungen** → Vercel erlaubt 2.048 je Projekt; `build-site.js` bricht vorher mit einer Meldung ab.

**Einzelnen Film korrigieren** → Review-Werkzeug, Reiter „Alle Filme", Bearbeiten.

**Fehlerursache verstehen** → `data/unmatched.json` enthält zu jedem Fall Suchbegriff, erwartetes Jahr, Grund und besten TMDB-Kandidaten.

**Seite lokal neu erzeugen** → `npm run site`.

---

## Fallstricke

Alles hier ist mindestens einmal schiefgegangen.

### Bei Vercel

- **Kein Eintrag namens `build` in `package.json`.** Vercel führt einen solchen Eintrag bei jeder Auslieferung automatisch aus. Das hat fünf Auslieferungen in Folge scheitern lassen. Der Generator heißt deshalb `site`. Bei einer fehlgeschlagenen Auslieferung bleibt die letzte funktionierende online — die Seite läuft weiter, bekommt aber keine Änderungen mehr.
- **Keine großen, ungenutzten Dateien im Repository.** Vercel legt bei *jeder* Auslieferung eine vollständige Kopie ab. `cache-images.js` hatte rund 4.500 Poster heruntergeladen, die von keiner Seite genutzt wurden (alle Seiten laden direkt von `image.tmdb.org`). Bei 600 MB je Auslieferung liefen so 53 GB Speicher auf, bei einem Limit von 10 GB. Das Skript ist stillgelegt, der Ordner entfernt.
- **Nach dem Einspielen neuer Frontend-Dateien** kann der Browser eine alte Fassung aus dem Zwischenspeicher zeigen. Einmalig `?v=2` an die Adresse hängen erzwingt frisches Laden.

### Bei den Workflows

- **Erzeugt `build-site.js` eine neue Datei, muss sie in die `git add`-Zeile aller Workflows.** Sonst wird sie bei jedem Lauf geschrieben und gleich wieder verworfen. Ist zweimal passiert (bei `index.html` und `img/`).
- **Bestätigungsfelder in Workflows prüfen auf exakte Schreibweise.** `Loeschen` statt `loeschen` bricht ab.
- **Der zeitgesteuerte Scan startet nicht pünktlich.** GitHub verschiebt `cron: 0 2 * * *` regelmäßig um Stunden (beobachtet: 04:50–07:40 UTC). Einmal committete er dadurch mitten in eine 29-minütige Neu-Zuordnung, deren Push dann abgelehnt wurde. Seitdem gibt es die gemeinsame Warteschlange und `git pull --rebase` vor dem Push.

### Beim Lesen aus GitHub im Browser (Review-Werkzeug)

- **Niemals `raw.githubusercontent.com` zum Lesen verwenden** — dieser Zwischenspeicher liefert nach eigenen Änderungen teils stundenlang veraltete Daten.
- **`cache: "no-store"` bei jedem lesenden `fetch`** — sonst lesen aufeinanderfolgende Aktionen denselben veralteten Versionsstand und erzeugen `409`-Konflikte, die auch automatisches Wiederholen nicht auflöst.
- **Dateien über 1 MB** liefert die Contents-API nicht direkt; `ghGetFile()` weicht automatisch auf die Blob-API aus.
- **Keine riesigen Dateien laden, wenn nur Kleinigkeiten gebraucht werden.** Die Review-Seite lud einst `candidates.json` (über 20 MB) nur für Vorschaubild und Kanalname von zwei Einträgen — und blieb dadurch leer.
- **Schreibvorgänge müssen nacheinander laufen** (`withLock`).
- **Laufvariablen in Vorlagen prüfen.** Ein `m.videoId` in einer Schleife über `u` riss alle Listen der Seite mit — die Zähler standen, weil sie vorher gesetzt werden, aber jede Liste war leer. Fiel erst mit echten Daten auf, weil der Test mit einer leeren Liste lief.

### Beim Ändern der Skripte

- **Nie Daten in die Beschreibung „hineinschummeln“, um einen Suchpfad auszulösen.** Erster Versuch der Korrektur-Nachsuche (10.10.) stellte `(2019)\nOriginaltitel: …` vor die Beschreibung. Bei Kopfzeilen-Kanälen (CinemaLegenden, KinoWelt, Unfassbare Filme …) wurde `(2019)` damit zur Kopfzeile und zum Suchbegriff „2019“ — und TMDB lieferte einen koreanischen Film, dessen Titel nach Normalisierung (nicht-lateinische Zeichen fallen weg) ebenfalls nur „2019“ lautete: „exakter Treffer“, Jahr passt, Konfidenz hoch. Drei Filme (Cadia ×2, Death Rink) landeten als Duplikat dieses Films und mussten von Hand zurückgeholt werden. Seitdem: Vorgaben gehen als Parameter an `findBestMatch`, Suchbegriffe ohne Buchstaben werden verworfen, und ein exakter Titeltreffer zählt nur, wenn der Suchbegriff Buchstaben enthält. Dieselbe Ursache steckte hinter älteren Netzkino-Fehlzuordnungen auf koreanische und chinesische Titel, die die Plausibilitätsprüfung inzwischen aussortiert.

- **`cleanup-matches.js` muss Filme ohne tmdbId überspringen.** Sonst gelten alle übernommenen Filme als Duplikate derselben `null`-ID.
- **Ein Kanal aus `channels.json` entfernt — seine Rohdaten bleiben.** `data/raw/<Kanal-ID>.json` liegt danach weiter da. Bis 21.10.2026 galten solche Videos als freigegeben; nach dem Entfernen von Bombay Nights kamen so 85 Filme in die Bibliothek. Seitdem schließt `filter-movies.js` sie aus („Kanal nicht (mehr) in der Kanalliste“), und `prune-excluded.js` entfernt sie rückwirkend.
- **Die Neu-Zuordnung braucht eine zweite Plausibilitätsprüfung nach der Suche.** Die erste läuft vor `match-tmdb` und verwirft Fehltreffer, die zweite prüft, was die Suche danach neu findet. Ohne sie kamen am 21.10.2026 22 gerade verworfene Fehltreffer mit der nächsten gleichnamigen TMDB-ID zurück („Hawaii – Reiseführer“, „Prince of Persia“ → Corpse Bride). Aus demselben Grund läuft `filter-movies` jetzt auch in `rematch.yml`, damit neue Kanalregeln sofort greifen.
- **`reset-for-rematch.js` muss übernommene Filme ausnehmen.** Sie haben nie eine TMDB-Bewertung und würden bei jeder Neuzuordnung aus der Bibliothek fallen — einmal waren es 805 Filme auf einen Schlag.
- **Nicht an Kommata trennen**, wenn Titel zerlegt werden — „Der Spion, der niemals stirbt" wird sonst zu „Der Spion".
- **Nicht am einfachen Bindestrich trennen**, wenn Titel verglichen werden — „El Dorado – Stadt aus Gold" ist ein anderer Film als „El Dorado".
- **Beim Gedankenstrich kein Leerzeichen davor verlangen** — `Killer– ganzer Film` wurde sonst nicht zerlegt. Beim einfachen Bindestrich dagegen schon, sonst zerfällt „Salyut-7".
- **Klammerzusätze vor dem Trennen entfernen** (`Mit: Odessa Young (The Professor, Shirley)`).
- **`ß` zu `ss` auflösen, bevor Sonderzeichen entfernt werden.** Sonst wird „muß" zu „mu".
- **Emoji am Titelanfang entfernen**, bevor gesucht wird.
- **Symbole entfernen, bevor gegen Ausschlusslisten geprüft wird.**
- **Teilstring-Vergleiche sind zu locker.** „Duell am Wind River" enthält „Wind River".
- **Ersatz-Uploads vor dem Einsetzen prüfen.** `duplicates.json` wird nie auf Verfügbarkeit geprüft.
- **Slugs nie aus veränderlichen Werten ableiten.** Einmal vergeben, dauerhaft gespeichert. Nur ein geänderter Titel führt zu einer neuen Adresse; die alte Seite wird dann entfernt (keine Weiterleitung).
- **Reine Jahreszahlen sind keine Titelvarianten** — aber nur hinter einem Strich. Am Titelanfang („1917") sind sie Teil des Titels. Die erste Fassung der Bereinigung schnitt beides ab; aufgefallen erst im Vergleich alt gegen neu.
- **„Originaltitel:" steht nicht immer in einer eigenen Zeile.** Kino Deutsch, Alle Filme Auf Deutsch, Deutsch Film Hub u. a. schreiben im Fließtext: `Der Swimmingpool (Originaltitel: La Piscine, 1969), das ikonische …`. Ohne Bereinigung wurde der Rest des Satzes zum Suchbegriff (bis über 1.200 Zeichen, TMDB lehnt über 500 mit Fehler 400 ab). Jetzt wird bei `, JAHR)` bzw. einer ungeöffneten `)` abgeschnitten; zusätzlich werden Suchbegriffe über 150 Zeichen nie gesendet.
- **Klammern vor dem Trennen an `|` bereinigen und klammerbewusst trennen.** Sonst entstehen halbe Klammern wie `World War II Inferno (KRIEGSFILM`.
- **Interviews mit Darstellern sehen für die Prüfung wie der Film aus.** „Fünf Freunde | Interview mit Marcus Harris“ (42 min) stand als Spielfilm „Fünf Freunde“ da — die Besetzung passte ja. `filter-movies.js` sortiert seit 21.10.2026 Interviews aus (`istInterview`): nur in Titelteilen **nach** dem ersten, damit „Interview mit einem Vampir“, „The Interview“ und „An Interview with God“ nie getroffen werden; „Interview mit …“ zählt nur mit Personennamen danach (nicht „… – Interview mit dem Tod“). An allen 29.599 Videotiteln geprüft: genau zwei Treffer über der Mindestlänge, beide Interviews.
- **Neue Filterregeln wirken nicht von selbst rückwirkend.** `match-tmdb.js` fasst verarbeitete Videos nie wieder an; ohne `prune-excluded.js` bleibt alles in der Bibliothek, was vor der Regel aufgenommen wurde. Und nach zwei Läufen übernimmt `absorb-unmatched.js` alles Unauffindbare — Regeln für neue Kanäle also **vor** dem zweiten Scan setzen. Am 10.10. landeten so 32 Interviews, TV-Shows und Serienfolgen in der Bibliothek.
- **Gleichlautende Logik in mehreren Skripten nach dem Kopieren durchzählen.** Beim Übertragen der Kopfzeilen-Regel ging sie in einer Datei verloren; aufgefallen ist es nur, weil die Zahl der betroffenen Kanäle nachgeprüft wurde.

### Beim Beurteilen von Ergebnissen

- **Sechs gemeldete Fehlzuordnungen (11.10.) hatten zwei Ursachen, nicht sechs.** Ein-Wort-Rest eines längeren Titels (Hercules, Haie), Teilmengen-Titel mit Füllwort-Treffern (The Family → Boss Baby, Trolls World → Trolls World Tour), dazu gleichnamige Verfilmungen ohne Jahr (Das Dschungelbuch) und Jahreswiderspruch (Rache ist süß 1934 → 1952). Jede Regel dagegen wurde gegen den ganzen Bestand im Probelauf (`--nur-pruefen`) geprüft, bevor sie live ging — die erste Fassung der Zweiwege-Prüfung hätte korrekte Einträge wie „Die Olsenbande – Komödie" gekippt, weil die Stoppwortliste Umlaute vor der Normalisierung enthielt („komödie" statt „komodie").

- **Zahlen allein reichen nicht.** Mehrfach sahen Läufe statistisch gut aus, und erst eine Stichprobe förderte echte Fehler zutage.
- **Eine Heuristik, die viele Änderungen macht, ist verdächtig.** Die erste Fassung der Titelbereinigung hätte 646 Titel geändert, darunter Müll; die richtige ändert 110.
- **Tests mit echten Daten, nicht nur mit Musterdaten.** Mehrere Fehler traten erst mit realen Datensätzen auf.
- **Fehlende Titelüberschneidung ist kein Fehlerindiz.** Fremdsprachige Originaltitel gehen naturgemäß nicht mit deutschen Verleihtiteln zusammen — das ist korrekt.
- **„auf Italienisch“ heißt nicht Originalton.** Eine einfache Sprachregel hätte deutsche Verleihtitel wie „Hochzeit auf Italienisch“ gelöscht. Deshalb zählt die Sprache erst hinter einem Filmwort, und jede Änderung an `istNichtSynchronisiert()` wird vorher an allen Rohdaten geprüft (12.11.2026: 167 Treffer, davon 38 in der Bibliothek).
- **Nur fünf Hauptdarsteller sind gespeichert.** Deshalb nie verwerfen, wenn Titel und Jahr exakt stimmen.

### Zur FSK

Für einen Teil des Bestands liefert TMDB keine deutsche Einstufung. Eine Ableitung aus Freigaben anderer Länder wäre falsch: Die FSK ist eine rechtliche Kennzeichnung, eine geschätzte Angabe wäre schlechter als gar keine.

---

## „Gut zu wissen“ auf Filmseiten, 120 kurze Filme geprüft (23.12.2026)

- **Block „Gut zu wissen“** (`scripts/lib/film-fakten.js`, eingebunden über `faktenBlock()` in `build-site.js`): Fassung (Kanal, Datum, Videolänge gegen Originallaufzeit), Einordnung (nur Stufen 10/25/50/100, damit sich Seiten nicht täglich ändern), Drehbuch, weitere Filme derselben Personen. Ersetzt die Zeile „Quelle“; nicht verfügbare Filme behalten sie. Zweck: Angaben, die nur tubefilme hat, statt umformulierter TMDB-Texte. **Nach vier bis sechs Wochen Indexierung in der Search Console vergleichen** (Ausgangswert: 886 indexiert, 746 nicht).
- **Regel „kürzere Fassung“:** Ist das Video unter 90 % der Originallänge, erscheint der Hinweis nur, wenn der Videotext Regie oder Besetzung nennt (`istBestaetigt`). Sonst ist oft die Zuordnung falsch.
- **Prüfung der 120 unbestätigten Filme:** 41 falsche Zuordnungen durch die richtige ersetzt (`manual-matches.json`), 13 ohne eindeutigen TMDB-Treffer auf Videoangaben umgestellt, 2 aussortiert (Moses Teil 3, Arche-Noah-Kinderdoku). Alle falschen Nummern stehen in `rejected-matches.json`. Beispiele: „American Sniper“ war „US Seal Team“, „Fright Night“ war „Dementia 13“.
  - Offen, weil Titel und Beschreibung sich widersprechen: „Shaolin - Eine Faust die tötet“ und „Shang Li - Der Tod hat tausend Namen“ (Handlung passt zu „Das Schwert des gelben Tigers“).
- **match-tmdb.js:** Eine Handzuordnung behält jetzt die Adresse (sonst 404) und übernimmt die alte Beschreibung nicht mehr, wenn sie zu einer falschen TMDB-Nummer gehörte.

## Retrospective Deutschland neu gefiltert, Werbetitel aufgelöst (21.12.2026)

- **Retrospective Deutschland** (Free Films, `UCLuaTDCBgOSUIkKdG57zv4w`) stand schon in der Kanalliste, ließ aber Zusammenschnitte und Reality-Formate durch („Silver Girls“, „Heidi, Sissi & König Ludwig II.“, „2x Lilly Schönauer“) und sperrte gleichzeitig die einzelnen Lilly-Schönauer-Fernsehfilme aus, weil der Kanal sie „Folge 1“ bis „Folge 12“ nennt. Neu im Kanalprofil:
  - `hoechstMinuten: 150` (neue Regel in `filter-movies.js`): Zusammenschnitte sind drei bis vier Stunden lang.
  - `folgeIstFilm` (neue Regel): Passt der Titel, gilt „Folge“ nicht als Serienhinweis. Hier: „Lilly Schönauer … | Folge N“.
  - Ausschlussmuster erweitert (Doppelfolge, „Folge 8 & 9“, 2x/x2, Kompilation, Dreierpack, Silver Girls, Berlin Alexanderplatz, Sissis kleine Schwester); das bloße Wort „Folge“ ist dort nicht mehr drin.
  - Viele „Ganzer Film“-Uploads des Kanals sind bereits über andere Kanäle auf der Seite (Artflix u. a.) und stehen in `duplicates.json` – nichts verloren.
- **Werbetitel** (Review-Tab, `titelUnsicher`, nicht veröffentlicht): 56 Filme mit Werbesatz statt Titel. Die Kanalbeschreibungen nennen fast immer Figurennamen und Handlung („Wiley Roth findet einen Finger“, „Taylor Reynolds, Zellengenossin Megan“). Über diese Namen ließ sich der Film per Websuche eindeutig finden und bei TMDB prüfen (Laufzeit, Handlung). 77 Zuordnungen in `data/manual-matches.json`, davon 25 Lilly-Schönauer-Uploads (bei TMDB als „Lilly Schönauer - <Titel>“). Nebenbei korrigiert: „Hast du jemals Angst gehabt?“ war bei einem Kanal fälschlich „Zwei Brüder“ (2004) zugeordnet.
  - Nicht eindeutig und deshalb offen gelassen: die sieben Filmhof-Welt-Videos (Beschreibungen ohne Namen), „Er kam nur für kurze Zeit auf die Insel“ (CinemaLegenden), „Kann Liebe alles retten?“ (wohl ein Teil von „Der Wunschbaum“), „310 Tage“, „Zerbrochene Liebe“, „Liebe überwindet den eigenen Tod“, „Die TÄUSCHUNG“, „Sie konnte entkommen…“, „Die Rache des Ringo“, „Der Mann ohne Gnade (1968)“, Aschenputtel/Rumpelstilzchen (Weihnachtskino), „1932 – Die oder keine“ (Doku), „Wenn die Hochzeit platzt“, zwei Tessa/Dirigent-Uploads von Lilly Schönauer (Laufzeit passt nicht zu „Liebe hat Flügel“).
  - Die YouTube-KI-Zusammenfassung ist über die YouTube-API nicht abrufbar; die Kanalbeschreibung reicht aber meist.

## Design nach 60/30/10, Unterzeile, Filmfinder (18.12.2026)

- **Farben (60/30/10):** 60 % Hintergrund #121212, 30 % Struktur (Kacheln #1e1e1e, Text), 10 % Akzent #e5533c – der Akzent nur noch für Handlungen und das Logo. Der Abspielknopf war ein Nachbau des YouTube-Knopfs in YouTube-Rot (#f00) und konkurrierte mit dem Akzent und dem roten Knopf im NordVPN-Banner; jetzt ein Kreis im Akzent mit weißem Dreieck (größer, Schatten). Die Etiketten „FREI“ und Monat (Special) sind grau statt im Akzent. Bewusst nicht übernommen: NordVPN-Farben für die ganze Seite (Werbung soll erkennbar Werbung bleiben, eigene Marke bleibt).
- **Unterzeile (Spiegeltest):** Unter der Startseiten-Überschrift drei Punkte – Filmzahl, „kostenlos, ohne Anmeldung“, „legal, direkt von den Rechteinhabern“. Stand vorher nur im Fließtext und in den Fragen.
- **Filmfinder „Was schauen wir heute?“** (Startseite nach den Genres): Stimmung (Spannung, Lachen, Gefühl, Gänsehaut, Abenteuer → Genre-Gruppen), Zeit (unter 90 / 90–120 Min / egal), Runde (allein / mit Kindern = FSK ≤ 6, kein Horror). `filmfinderDaten()` schreibt `/filmfinder.json` (30 Kombinationen à 24 Filme, rund 80 KB), geladen erst beim ersten Klick; je Klick 3 zufällige, möglichst andere als zuvor. Auswahl: bekannteste Filme (Stimmenzahl) mit gewichteter Note ≥ 6,2 – nach Note allein kamen bei „Lachen“ fast nur Stummfilme. „Gänsehaut“ + „mit Kindern“ hat keine Treffer und zeigt einen Hinweis.

## Laufzeit-Nachtrag für geplante Videos (18.12.2026)

„In den Straßen der Bronx“ (Free Films Action) fehlte: Das Video stand als geplante Veröffentlichung schon in der Uploads-Liste, YouTube lieferte noch keine Laufzeit, filter-movies.js sortierte es als „zu kurz (0 Min)“ aus – und der inkrementelle Scan sah es nie wieder. Seitdem fragt `dauernNachtragen()` in fetch-youtube.js bei jedem Scan die Laufzeit aller Videos in `data/raw/` ohne Laufzeit (oder `P0D`, Premiere) erneut ab; am 18.12.2026 betraf das 24 Videos (1 Kontingent-Einheit je 50). Nachgetragene Filme nimmt filter-movies.js im selben Lauf auf.

## Startseite aufgeräumt (17.12.2026)

„Nach Genre stöbern“ zeigt 6 Genres und „alle ansehen“ (→ /genre; ohne Zahl, „alle 18“ las sich wie eine Altersangabe) statt 10 plus Aufklappknopf. Die vier Abschnitte Jahrzehnte, Bestenlisten, Themen und „Schauspieler mit den meisten Filmen“ (zusammen rund 90 Links) sind ersetzt durch einen Block „Mehr entdecken“ mit vier Kacheln (Jahrzehnte → /genre#jahrzehnte, Bestenlisten → /liste, Themen → /genre#themen, Schauspieler & Regie → /person). Die Einzel-Links stehen weiter auf /genre, /liste und /person.

## Werbung: NordVPN-Partnerbanner (17.12.2026)

Ein als „Anzeige“ gekennzeichnetes Banner vor dem Fuß jeder Seite (auf Filmseiten unter „Ähnliche Filme“, weit weg vom Player). Nicht auf Impressum, Datenschutz, 404 und /alle.

- **Konfiguration:** `config/werbung.json` – `aktiv` (false nimmt alle Banner beim nächsten Scan weg), Tracking-Link (`url_id=4` = deutsche NordVPN-Startseite, `aff_sub=tubefilme`; `aff_sub2` setzt build-site.js je Seitenart: start, film, genre, thema, person, kanal, liste, jahrzehnt, neu, quellen), Kampagnen mit Google-Drive-Nummern je Format und optional `von`/`bis` (die erste passende gilt, sonst die erste ohne Datum).
- **Banner tauschen / Aktionen:** Je Kampagne zwei Motive als Drive-Nummer: `handy` (unter 760 px, beliebiges Format) und `desktop` (ab 760 px, meist 728x90). Kampagnen mit `von`/`bis` (einschließlich) wechseln automatisch; die Kampagne ohne Datum ist der Rückfall. Seit 17.12.2026 abends: „December Holiday Deal“ (78 % Ersparnis + 3 Extra-Monate; Handy 1200x628, Desktop 728x90) vom 10.12.2026 bis 05.01.2027, danach „Generic DE v2“ ohne Aktion, bis die Banner der Januar-Kampagne (6. Januar – 31. März, Ordner am 17.12.2026 noch leer) eingetragen sind. Die Aktionsmotive liegen bei NordVPN unter Promo material → Banners → <Kampagne> → de. `scripts/fetch-werbung.js` lädt fehlende Motive aller Kampagnen (auch künftiger), prüft sie, verkleinert sie mit sharp (Handy auf 720 px, für 360 px Anzeige) und speichert WebP unter `werbung/<nummer>.webp`; Maße in `werbung/banner.json`. sharp wird nur installiert, wenn etwas zu laden ist.
- **Warum kein Ad-Tag (JavaScript/iFrame) von NordVPN:** Die Ad-Gruppen im Partnerkonto waren am 17.12.2026 leer (Global 728x90) oder enthielten nur „inaktive Angebotsdateien“; dem Angebot NordVPN sind im Partnersystem keine Werbemittel zugeordnet. Ein Ad-Tag lädt außerdem ein Skript/iFrame von go.nordvpn.com bei jedem Seitenaufruf (Einwilligung nötig, PageSpeed). Das eigene Bild lädt nichts Fremdes; Daten gehen erst beim Klick an NordVPN.
- **Technik:** `<picture>` – Handy 300x250, ab 760 px 728x90, nur das passende Format wird geladen, `loading="lazy"`, feste Maße (kein Springen). `rel="sponsored nofollow noopener"`. Datenschutzerklärung Abschnitt 6 enthält einen Absatz zu Partnerlinks, solange Werbung aktiv ist.
- **Weitere Plätze (seit 17.12.2026 abends):** `werbeBlock(art)` zusätzlich mitten auf der Startseite (nach „Top 10“, `start-mitte`) und auf /genre (nach den Genre-Karten, `genre-mitte`); Textlink im Fuß vor Impressum/Datenschutz (`textlink` in der Konfiguration, `aff_sub2=<seitenart>-text`).
- **Verfügbare Größen bei NordVPN** (Drive: Banners → Generic → de → v2): 160x600, 300x50, 300x250, 300x600, 320x50, 728x90, 970x90, 970x250, 1200x628, 1200x1200, 1500x300. Genutzt werden 300x250 und 728x90; Hochformate passen nicht, weil die Seiten keine Seitenleiste haben.
- **Drei Stufen (seit 18.12.2026):** unter 760 px `handy` (1200x628 → 720 px Datei, 360 px Anzeige), 760–1199 px `desktop` (728x90), ab 1200 px `breit` (1500x300, Anzeige 1000x200) – auf großen Bildschirmen wirkte der 728x90 klein. `<picture>` lädt nur das passende Motiv. Nicht genutzt: 1200x1200/800x600 (zu hoch), 320x50/300x50/468x60/234x60 (Rabatt kaum lesbar), 160x600/120x600 (keine Seitenleiste).
- **NordVPN-Regeln (Partnerkonto):** keine Pop-ups/-unders, keine Anreize für Klicks, keine Google-Anzeigen auf „NordVPN“, „NordVPN“ nicht im Domainnamen, nichts auf Seiten mit illegalem Filesharing. Nicht als „Filme im Ausland entsperren“ bewerben.

## Offene Punkte

(Stand 10.12.2026: erledigt und gestrichen sind „Fury“-Serienzusammenschnitte – kein Video mit `SxxEyy` mehr im Bestand – und „Jugend-Zeit“ – nicht mehr im Bestand.)

- **Visuelles Design** der öffentlichen Seite
- **Rückmeldefunktion für Besucher** (falscher Film, Video nicht abspielbar, weitere Gründe noch zu definieren) — bräuchte den ersten serverseitigen Code im Projekt, etwa eine Vercel-Function
- **Restfälle mit Werbeüberschrift** (27 am 25.11.2026, vor allem Free Movies Deutschland und Filmhof Welt; nicht veröffentlicht, Warteliste) — Beschreibungen ohne jeden Namen; lösbar nur über das Video selbst (Vorspann/Abspann) oder Rückfrage beim Kanal
- **Filme ohne TMDB-Treffer** (1.686 am 12.11.2026, 1.353 am 10.12.2026) — gezielt bekannte Titel heraussuchen und über `manual-matches.json` zuordnen (am 12.11.2026 für 16 weloadtv-Filme gemacht; offen u. a. „1984“ (1956), „She“, „Tarzan bei den Affen“, deren Fassungen sich über die Laufzeit nicht eindeutig zuordnen ließen)
- **Aufteilung von `filme.json`** — mit 16,6 MB (10.12.2026) wird das Speichern im Review-Werkzeug zunehmend träge
- **Kanäle mit hoher Fluktuation** über mehrere Prüfläufe beobachten und entscheiden, ob sie sich lohnen

## Impressum und Datenschutz

Seit 01.12.2026 erzeugt `build-site.js` `impressum.html` und `datenschutz.html` (`impressumSeite()`, `datenschutzSeite()`, Angaben in `BETREIBER`). Verlinkt unten rechts in jeder Fußzeile (`FUSS_RECHT`; in `alle.html` fest eingetragen). Beide mit `noindex`, nicht in der Sitemap.

Dazu passend:
- YouTube-Player über `youtube-nocookie.com`, weiterhin erst auf Klick.
- Suchbibliothek Fuse.js 7.0.0 liegt unter `js/fuse.min.js` statt bei cdnjs (keine Verbindung zu Cloudflare).
- Bleibt extern: Poster von image.tmdb.org und YouTube-Vorschaubilder von i.ytimg.com (in der Datenschutzerklärung genannt). Ändert sich etwas an den Diensten (z. B. Statistik), muss `datenschutzSeite()` mit angepasst werden.

## IndexNow

Seit 01.12.2026 melden Scan, Neu-Zuordnung und Verfügbarkeitsprüfung nach jedem Commit die geänderten Seiten an IndexNow (Bing, Yandex, Seznam, Naver; Google nimmt nicht teil). `scripts/indexnow.js` liest die Seiten aus dem Commit (neu, geändert, gelöscht unter `film/`, `genre/`, `jahrzehnt/`, `thema/`, dazu `/` und `/alle`), wartet im Workflow 120 s auf die Vercel-Auslieferung und meldet höchstens 10.000 Adressen. Fehler brechen den Workflow nicht ab.

- Schlüsseldatei: `347e79cc767bc24145f6e4b283849af7.txt` im Hauptverzeichnis (Inhalt = Schlüssel). Schlüssel und Datei nur gemeinsam ändern.
- Trockenlauf: `node scripts/indexnow.js --trocken <commit>` zeigt die Liste, ohne zu senden.
- Kontrolle: Bing Webmaster Tools → IndexNow.

## Filme ohne TMDB-Daten: Diagnose und Handprüfung (03.12.2026)

- `node scripts/match-tmdb.js --diagnose` (Workflow „Diagnose Filme ohne TMDB“, nur auf Knopfdruck) prüft alle aus YouTube übernommenen Filme erneut und schreibt `diagnose-ohne-tmdb.json` als Artefakt: Ablehnungsgrund, bester Kandidat samt Laufzeit, gleichnamige Serie, Artikel nachgestellt. Ändert keine Daten.
- Ergebnis für 1.529 Filme: 613 ohne jeden TMDB-Treffer, 825 mit abgelehntem Kandidaten (überwiegend zu Recht), 62 Treffer ohne Beleg, 29 zuordenbar.
- 142 Kandidaten (exakter Titel + Laufzeit auf 5 min, fast gleicher Titel + Laufzeit auf 3 min, „zuordenbar“) wurden von Hand gegen die Videobeschreibung geprüft: 119 bestätigt → `data/manual-matches.json` (49 davon stehen schon von einem anderen Kanal in der Bibliothek und werden Duplikate), 17 eindeutig falsch → `data/rejected-matches.json`, 6 offen gelassen.
- Dabei behoben: Von Hand zugeordnete Filme hatten nie Genres (Einzelabfrage liefert `genres`, gelesen wurde `genre_ids`) – wird einmalig nachgetragen (`genresGeprueft`). Bereits als Duplikat abgelegte Handzuordnungen werden nicht mehr bei jedem Lauf neu abgefragt. Fehlt bei TMDB die deutsche Beschreibung, bleibt die bisherige stehen.

## Kopfzeilen-Kanäle: Suche mit dem Titel aus der Beschreibung (04.12.2026)

Bei Kanälen, deren Videotitel ein Werbesatz ist und der Film in der ersten Beschreibungszeile steht (CinemaLegenden, KinoWelt Deutsch, Lichtprojektor, NEORA, KinoWucht, Kinohof, Unfassbare Filme, ZOMBIEWORLD; ermittelt in `scripts/lib/kopfzeile.js`, gemeinsam mit `fix-titles.js`), sucht `match-tmdb.js` zuerst mit dieser Kopfzeile, in bereinigten Varianten (`kopfzeilenVarianten`: „(DE)“/Verleih in Klammern weg, Alternativtitel in Klammern zusätzlich, „Man Inside, The“ → „The Man Inside“, Teil vor „ - “ zusätzlich).

Ohne passendes Jahr und ohne bestätigte Besetzung wird ein Treffer über die Kopfzeile nur angenommen, wenn
- der Titel aus mindestens zwei bedeutungstragenden Wörtern besteht (Ein-Wort-Titel wie „Rosie“ oder „Rain“ trafen bei der Handprüfung auch falsche Filme),
- er bei TMDB exakt und vollständig vorkommt,
- genau ein solcher Film eine Laufzeit auf 5 Minuten wie das Video hat,
- und das Video kein abweichendes Jahr nennt.
Konfidenz dann „mittel“, Hinweis „Titel aus der Beschreibung, belegt durch Laufzeit“.

Bereits übernommene Filme dieser Kanäle prüft die tägliche Nachsuche einmalig (`kopfzeileGeprueft`). Gegenprobe vor dem Einschalten (Diagnose mit `--nur-kopfzeilen --mit-handzuordnungen --ohne-sperrliste`): von Hand bestätigte Filme ohne Abweichung gefunden, eine bekannte Fehlzuordnung mit Jahreswiderspruch angenommen → Jahresregel ergänzt.

## Beschreibungen bereinigen (04.12.2026)

`scripts/fix-beschreibungen.js` (Scan und Neu-Zuordnung, nach `fix-titles.js`) ersetzt unbrauchbare Beschreibungen durch den Inhaltstext aus der YouTube-Beschreibung (`scripts/lib/beschreibung.js`).

- Unbrauchbar: leer, unter 80 Zeichen, Kanalspruch („Dein Ansehen ist die beste Unterstützung …“, „spielfilme im internet kostenlos …“, „Willkommen auf dem … Kanal“) oder wortgleich bei mindestens 3 verschiedenen Filmen eines Kanals (Mehrteiler zählen als ein Titel). Links allein machen einen Text nicht zu Müll (TMDB-Texte enden oft mit „Quelle: moviepilot …“).
- Zeilen mit Link werden vorher an ` | ` geteilt (seit 05.12.2026): CiNENET schreibt Abo-Aufruf mit Link und Inhalt in eine Zeile — vorher fiel der Inhalt mit weg, rund 90 CiNENET-Filme hatten keine oder eine schlechte Beschreibung. Sätze in Sie-Form („Was denken Sie …?“, „Hat Ihnen der Film gefallen?“) fallen wie die Du-Aufrufe weg.
- Herausschneiden: Kanalbausteine (Zeile bei ≥ 3 Videos des Kanals gleich), Links, Hashtags, „Mit:“-/„Regie:“-Zeilen, Aufzählungen, Titelzeilen; in Zeilen Sätze mit Abo-/Like-Aufrufen, „Ganzer Film“, „kostenlos“ sowie Aufhänger (Emoji, GROSSBUCHSTABEN-Wörter, kurze Sätze mit „du/dich/euch“). Mindestens 120 Zeichen deutscher Fließtext, höchstens etwa 600 (Schnitt am Satzende).
- Ersetzte Texte: `overviewQuelle: "youtube"`. Ohne Ersatz wird Werbemüll geleert, kurze sachliche Texte bleiben.
- Erster Lauf: 778 ersetzt, 5 Werbemüll geleert, 93 ohne Ersatz. Probe: keine brauchbare Beschreibung (auch keine TMDB-Beschreibung) verändert, kein anderes Feld verändert, zweiter Lauf ohne Änderung.
- Probe: `node scripts/fix-beschreibungen.js --beispiele 25` zeigt Vorher/Nachher, ändert nichts.

## IMDb-Messlauf und zweite Handprüfung (04.12.2026)

Workflow „IMDb-Messlauf“ (`scripts/imdb-messlauf.js`, nur auf Knopfdruck, ändert nichts): schlägt alle Filme ohne TMDB-Daten in den IMDb-Datensätzen nach (Originaltitel + deutsche/österreichische/schweizerische Titelfassungen, nur Spiel- und TV-Filme). Treffer nur bei exaktem Titel und genau einem IMDb-Film mit Laufzeit auf 5 Minuten (Jahr auf 1 Jahr, falls bekannt); dann TMDB über `/find/{imdb_id}`.

Ergebnis für 1.391 Filme: 871 nicht bei IMDb, 264 Laufzeit/Jahr passt nicht, 31 mehrdeutig, 10 ohne TMDB-Eintrag, 215 eindeutig mit TMDB-Eintrag (103 neu, 112 schon in der Bibliothek). Alle 215 von Hand gegen die Videobeschreibung geprüft: 192 bestätigt → `data/manual-matches.json`, 11 falsch → `data/rejected-matches.json` (z. B. „Sappho“ ≠ Stummfilm 1921, „Elvis“ mit Jonathan Rhys Meyers ≠ Carpenter-Film 1979, „Shadowman“ = „Nuits rouges“), 7 offen, 5 ausgelassen, weil die automatische Plausibilitätsprüfung den TMDB-Film für dieses Video früher gesperrt hat.

IMDb dient nur als Suchhilfe (Datensätze nur für private/nicht-kommerzielle Nutzung); gespeichert und angezeigt werden ausschließlich TMDB-Daten. Nicht in den täglichen Scan eingebaut.

Nachtrag 04.12.2026: Von den 12 offenen bzw. ausgelassenen Fällen 8 von Hand bestätigt (darunter 6, die automatische Regeln früher gesperrt hatten: zwei Mockumentarys als „falsche Doku-Zuordnung“, deutsche Verleihtitel ohne Titelübereinstimmung; Handzuordnungen sind von diesen Prüfungen ausgenommen), 2 gesperrt („Hinterhalt“, „Deception“ – Beschreibung passt zu „Ruby Cairo“), 2 bleiben offen („Safe“, „Biker kennen keine Gnade“ – Beschreibung passt zu „Roadside Prophets“, Laufzeit zu „The Born Losers“). Drei Handzuordnungen auf nicht mehr abrufbare TMDB-Einträge (76495, 9126, 25427) entfernt.

## 406 schwach belegte Zuordnungen geprüft, neue Seitentitel (23.12.2026)

**Zuordnungen.** Alle 406 Filme, bei denen weder Regie/Besetzung noch Titel, Jahr und Laufzeit
zusammen passten, wurden mit dem Videotext verglichen. Dazu kamen die 552 Filme mit passendem
Titel und passender Laufzeit, soweit Jahr oder Inhalt dagegen sprachen. Ergebnis:

- 97 Videos dem richtigen Film zugeordnet (`data/manual-matches.json`, drei davon über
  `merge-duplicates.js`). 53 davon gab es schon von einem anderen Kanal: Die alte Adresse leitet
  dorthin weiter (`data/weiterleitungen.json`).
- 14 Videos stehen nicht bei TMDB oder waren nicht sicher zu finden: Angaben aus dem Video.
- 4 zweite Fassungen, 1 italienisches Video und 4 Kurzvideos unter 40 Minuten entfernt.
- Offen: „Shaolin - Eine Faust die tötet“ und „Shang Li - Der Tod hat tausend Namen“ (Titel und
  Videotext beschreiben verschiedene Filme).

Lehre: Titel + Laufzeit allein ist kein sicherer Beleg, und auch ein Name im Videotitel kann
täuschen („Jet Li - Kung Fu Cult Master“ war „Jet Li is The Hero“).

**Titel und Beschreibung für Google** (`seitenTitel`, `metaBeschreibung` in build-site.js):
„Casino (1995) – ganzer Film auf Deutsch kostenlos“, höchstens 65 Zeichen, sonst stufenweise
kürzer. Die Beschreibung nennt Besetzung, Sprache, Länge und Regie statt eines Standardsatzes.
Zeichentrick ohne Besetzung (bei TMDB stehen die Originalstimmen). Stummfilme ohne „auf Deutsch“,
englische Videos mit „auf Englisch“.
