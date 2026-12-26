<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/bilder/readme-kopf-dunkel.svg">
    <img src="docs/bilder/readme-kopf-hell.svg" alt="Tagstep, digitales Lerntagebuch. Jeder Lerntag ein Schritt nach vorne." width="100%">
  </picture>
</h1>

Tagstep ist ein digitales Lerntagebuch für Umschulung und Ausbildung in der Informatik. Jeder Unterrichtstag ist eine Seite mit
Text, Screenshots und Code. Themen, offene Fragen, Merksätze und die Suche entstehen aus denselben Seiten, nichts wird
doppelt eingetragen. Alles liegt auf dem eigenen Rechner.

*Tagstep is a self-hosted learning journal for vocational IT training: one page per day with notes, screenshots, code
and a sandboxed playground for HTML, CSS and JavaScript. Data stays on your own machine, no external account required. The
user interface and the documentation are in German.*

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/bilder/tagesansicht-dunkel.png"><img src="docs/bilder/tagesansicht-hell.png" alt="Tagesansicht mit Notizen, Code und Randleiste"></picture>

## Stand

Tagstep ist eine Beta. Bedienung und Funktionen können sich noch ändern. Fertige Pakete für Windows und Docker werden
derzeit in einer geschlossenen Beta erprobt und sind noch nicht öffentlich verfügbar. Aus dem Quellcode lässt sich
Tagstep schon betreiben und ausprobieren.

Bis Version 0.7.0-beta.3 hieß die App LernPilot. Einige technische Namen erinnern noch daran, zum Beispiel
`LERNPILOT_HOME`. Warum sie bleiben, steht in [ADR 0013](docs/adr/0013-umbenennung-tagstep.md).

## Funktionen

- **Mitschreiben:** Text, Listen, Tabellen, Spalten, Screenshots mit Strg+V, Code aus VS Code mit Sprache und Hervorhebung.
- **Bilder erklären:** Pfeile, Rahmen und Beschriftungen direkt im Screenshot, das Original bleibt unverändert.
- **Markieren:** Fragen (offen oder geklärt), Merksätze, Tipps, Fehler und Erklärungen mit Quelle. Themen mit `#name`.
- **Ausprobieren:** HTML, CSS und JavaScript aus der Mitschrift in einer Live-Vorschau oder in der Spielwiese mit Editor
  und Konsole, abgeschottet von den eigenen Daten.
- **Wiederfinden:** Suche mit Strg+K über Text, Code und Bildbeschreibungen, auch nach Wortteilen.
- **Wiederholen:** Fragen und Merksätze als Lernkarten, gefiltert nach Thema und Zeitraum.
- **Ohne Verbindung arbeiten:** Änderungen liegen sofort im Browser und werden später gesendet. Ändern zwei Geräte
  denselben Tag, bleiben beide Fassungen erhalten.
- **Sichern und mitnehmen:** stündliche Sicherung bei Änderungen, auch auf USB oder NAS. Export als PDF über den Druck, als
  Markdown mit Bildern oder als vollständige Sicherungsdatei. Fehlt eine Sicherung, steht das neben dem Speicherstand.
- **Fehler melden:** ein Fehlerbericht, dessen ganzen Text du vorher siehst und selbst weitergibst. Tagstep sendet nichts.

| Live-Vorschau neben dem Code | Spielwiese | Markierungen im Bild |
| --- | --- | --- |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/bilder/live-vorschau-dunkel.png"><img src="docs/bilder/live-vorschau-hell.png" alt="Codeblock mit HTML, CSS und JavaScript, daneben die laufende Vorschau"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/bilder/spielwiese-dunkel.png"><img src="docs/bilder/spielwiese-hell.png" alt="Spielwiese mit Editor, Vorschau und Konsole"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/bilder/bildmarkierungen-dunkel.png"><img src="docs/bilder/bildmarkierungen-hell.png" alt="Screenshot mit Pfeil, Rahmen und Beschriftung"></picture> |

Die Bilder zeigen ausgedachte Beispieldaten.

## Installieren

| Umgebung | Anleitung |
| --- | --- |
| Windows-PC, ohne weitere Werkzeuge | [INSTALLATION-WINDOWS.md](INSTALLATION-WINDOWS.md) (Paket, derzeit geschlossene Beta) |
| Server, NAS oder Raspberry Pi mit Docker | [INSTALLATION-DOCKER.md](INSTALLATION-DOCKER.md) (Paket, derzeit geschlossene Beta) |
| Windows-PC, aus dem Quellcode | [INSTALLATION.md](INSTALLATION.md) |

Updates, Sicherung und Wiederherstellung beschreibt [UPDATE-UND-SICHERUNG.md](UPDATE-UND-SICHERUNG.md), bekannte Grenzen
stehen in [EINSCHRAENKUNGEN.md](EINSCHRAENKUNGEN.md), Änderungen je Version in [CHANGELOG.md](CHANGELOG.md).

## Datenschutz

Tagstep läuft ohne Cloud. **Für den Betrieb ist kein externes Benutzerkonto nötig**, nur ein selbst gewähltes Passwort
für die eigene Installation. Eine Anmeldung bei GitHub ist freiwillig: Sie wird nur für Updates aus der geschlossenen Beta
verwendet, deren Pakete nicht öffentlich liegen. Ohne sie funktioniert alles außer dem Suchen und Laden solcher Updates.

Tagstep sendet keine Einträge, Bilder oder Nutzungsdaten.
Verbindungen ins Internet gibt es nur in zwei Fällen:

- **GitHub**, wenn eine Suche nach Updates ausgelöst oder erlaubt wurde. Solange im Quellcode kein Release-Repository
  eingetragen ist, ist diese Suche abgeschaltet.
- **Bilder fremder Webseiten**, wenn sie mit kopiertem Text in einen Eintrag gelangt sind. Der Browser lädt sie beim
  Öffnen des Tages von ihrer ursprünglichen Adresse.

Welche Adressen das sind und was dabei übertragen wird, steht unter
[Verbindungen nach außen](docs/ARCHITEKTUR.md#verbindungen-nach-außen). Einträge und Sicherungen sind nicht
verschlüsselt, den Schutz der Dateien übernehmen Benutzerkonto und Laufwerksverschlüsselung.

## Technik

| Bereich | Eingesetzt |
| --- | --- |
| Oberfläche | React 19, TypeScript, Vite, BlockNote als Editor, CodeMirror 6 in der Spielwiese |
| Server | Node.js 24, Fastify 5, TypeScript ohne Build-Schritt |
| Daten | SQLite (`node:sqlite`), Bilder als Dateien, im Browser IndexedDB und Service Worker für die Arbeit ohne Verbindung |
| Tests | Vitest, Playwright mit Microsoft Edge, axe-core für Barrierefreiheit, Biome für Lint und Format |
| Auslieferung | Windows-Setup mit Inno Setup, Docker-Images für AMD64 und ARM64, signierte Updates (Ed25519), GitHub Actions |

Wie die Teile zusammenspielen, beschreibt die [Architekturübersicht](docs/ARCHITEKTUR.md).

## Entwickeln

Nötig sind [Node.js 24](https://nodejs.org) oder neuer und Git. Eine Entwicklungskopie braucht immer einen eigenen
Datenordner und einen eigenen Port, damit sie nie echte Notizen öffnet:

```powershell
npm ci
$env:LERNPILOT_HOME = "$PWD\data-dev"
$env:LERNPILOT_PORT = "8441"
npm run beispieldaten    # ausgedachter Beispieltag, freiwillig
npm run build
npm start                # http://localhost:8441, beim ersten Mal ein Passwort festlegen
```

Zum Entwickeln mit Neuladen laufen `npm run dev:server` und in einem zweiten Fenster `npm run dev:web` (Port 5180), beide
mit denselben Variablen.

| Befehl | Zweck |
| --- | --- |
| `npm run check` | Typprüfung, Lint und Format (Biome) und Tests (Vitest), vor jedem Commit |
| `npm run format` | Format und Importe korrigieren |
| `npm run build` | Oberfläche nach `dist/` bauen |
| `npm run e2e` | Alltagsabläufe im Browser, braucht Microsoft Edge |
| `npm run e2e:updates` | Update-Ablauf im Browser mit nachgebildetem GitHub |
| `npm run e2e:layout -- <Adresse> <Ordner> --assert` | Layout und Barrierefreiheit in acht Fenstergrößen, hell und dunkel |
| `npm run restore -- "<Sicherungsordner>"` | Sicherung zurückspielen, Tagstep vorher beenden |

- [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md): Aufbau, Datenhaltung, Sicherheit und Entscheidungen
- [CODE_GUIDELINES.md](CODE_GUIDELINES.md): Regeln für Code, Gestaltung und Tests

## Fehler und Sicherheitslücken melden

Fehler und Wünsche als Issue, Hinweise dazu in [FEEDBACK.md](FEEDBACK.md). Sicherheitslücken bitte vertraulich, wie in
der [Sicherheitsrichtlinie](SECURITY.md) beschrieben.

Wenn du hier einen Pull Request öffnen möchtest, sprich die Änderung bitte zuerst in einem Issue ab. Diese Bitte betrifft nur
Beiträge zu diesem Repository, nicht deine Rechte aus der Lizenz.

## Über das Projekt

Konzept, Anforderungen und gestalterische Entscheidungen stammen von Orhan Eren.
Bei der technischen Umsetzung, den Tests und der Dokumentation kommt umfangreiche KI-Unterstützung zum Einsatz.

<a href="https://byorri.dev/"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/bilder/byorri-dunkel.svg"><img src="docs/bilder/byorri-hell.svg" alt="byorri., Entwicklerwebsite" height="20"></picture></a>

## Lizenz

Copyright © 2026 Orhan Eren. Tagstep ist freie Software unter der [GNU Affero General Public License, Version 3](LICENSE)
(`AGPL-3.0-only`), ohne jede Gewährleistung. Du darfst Tagstep nutzen, ändern und weitergeben. Wer eine geänderte Fassung
weitergibt oder über ein Netzwerk anbietet, stellt auch deren Quellcode unter dieser Lizenz bereit.

Das gilt auch für die eigenen Grafiken in diesem Repository. Kennzeichenrechte an den Namen und Logos von Tagstep und byorri.
gewährt die Lizenz nicht. Geänderte Fassungen sollen nicht wie offizielle wirken und einen eigenen Namen tragen, siehe
[Namen, Bildmarke und Logos](LIZENZHINWEISE.md#namen-bildmarke-und-logos).

Verwendete Software anderer und ihre Lizenzen stehen in den [Lizenzhinweisen](LIZENZHINWEISE.md).
