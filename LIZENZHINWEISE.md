# Lizenzhinweise

## Tagstep

Copyright © 2026 Orhan Eren

Tagstep ist freie Software: Du darfst sie unter den Bedingungen der GNU Affero General Public License, **ausschließlich
Version 3** (`AGPL-3.0-only`), nutzen, ändern und weitergeben. Sie wird ohne jede Gewährleistung bereitgestellt, auch ohne
die stillschweigende Gewährleistung der Marktgängigkeit oder der Eignung für einen bestimmten Zweck. Den vollständigen Text
enthält [LICENSE](LICENSE), im Programm steht er unter *Einstellungen → Über Tagstep*.

Kurz gesagt, ohne den Lizenztext zu ersetzen: Wer Tagstep weitergibt oder eine geänderte Fassung anderen über ein Netzwerk
zur Verfügung stellt, muss ihnen auch den Quellcode dieser Fassung unter derselben Lizenz anbieten. Wer Tagstep nur für sich
betreibt, muss nichts veröffentlichen.

Für Namen und Logos gilt außerdem eine [zusätzliche Bestimmung](#namen-bildmarke-und-logos) nach Abschnitt 7(e) der Lizenz.

## Software anderer

Tagstep baut auf freien Paketen auf. Sie liegen nicht in diesem Repository: `npm ci` lädt sie in genau den Versionen aus
[package-lock.json](package-lock.json). Jedes Paket behält seine eigene Lizenz.

| Lizenz | Wofür | Passt zur AGPL-3.0, weil |
| --- | --- | --- |
| MIT | die meisten Pakete, darunter React, Fastify, CodeMirror, Vite und Vitest | freizügig, verlangt nur den Lizenzhinweis |
| ISC, BSD-3-Clause, BlueOak-1.0.0 | kleinere Hilfspakete, zum Teil im Server | freizügig, verlangt nur den Lizenzhinweis |
| MPL-2.0 | BlockNote (Editor), dazu als Werkzeuge axe-core und Lightning CSS | Abschnitt 3.3 der MPL nennt die AGPL-3.0 als zulässige zweite Lizenz; den Ausschluss nach Exhibit B trägt keines der Pakete |
| OFL-1.1 | die Schriften Atkinson Hyperlegible Next und Atkinson Hyperlegible Mono | Schriftdateien dürfen mit Software jeder Lizenz ausgeliefert werden und bleiben selbst unter der OFL |
| Apache-2.0 | nur Werkzeuge: TypeScript, Playwright und zwei Hilfspakete, dazu einzelne Teile im Formatierer Prettier | mit Version 3 verträglich; die Werkzeuge werden nicht mit ausgeliefert |
| MIT OR Apache-2.0 | nur Werkzeug: Biome | wird nicht mit ausgeliefert |
| 0BSD, (MIT OR CC0-1.0) | je ein kleines Hilfspaket | freizügig, ohne oder nur mit Lizenzhinweis |

„Werkzeuge“ laufen nur beim Entwickeln, Testen und Bauen. Sie sind in den fertigen Paketen nicht enthalten. Die Einschätzung
der Verträglichkeit folgt den Lizenztexten und den Angaben der Herausgeber. Sie ist keine Rechtsberatung.

**Vollständige Texte:** `npm run build` schreibt Namen, Versionen und Lizenztexte aller Pakete, die Tagstep weitergibt,
nach `dist/lizenzen.txt`. Im Programm steht die Datei unter *Einstellungen → Über Tagstep*.

**Farben im Code:** Die Regeln für die Syntaxhervorhebung und die Farbschemata stammen aus vielen Projekten. Shiki fasst sie
zusammen, nennt deren Urheber in seinen Paketen aber nicht. `dist/lizenzen.txt` führt sie deshalb einzeln auf, die Texte kommen
aus `tm-grammars` und `tm-themes`. Der Build bricht ab, wenn eine Regel keine Lizenzangabe hat oder unter einer noch nicht
geprüften Lizenz steht. Die Regel für GLSL hatte keine, Tagstep verwendet dafür eine eigene auf Grundlage der Regeln für C.

**Prettier** enthält Teile weiterer Projekte unter MIT, ISC, BSD-2-Clause, BSD-3-Clause, BlueOak-1.0.0 und Apache-2.0. Ihre
Hinweise stehen vollständig in `dist/lizenzen.txt`.

**BlockNote (MPL-2.0)** wird unverändert verwendet und bleibt unter der MPL. Zu jeder Veröffentlichung gehört ein Archiv mit
dem Quellcode genau dieser Version, zusätzlich nennt `dist/lizenzen.txt` die Adressen.

**Fertige Pakete** enthalten außerdem Node.js ([Lizenztext](tools/package/node-v24.24.0-LICENSE.txt)). Das Windows-Setup ist mit
Inno Setup erstellt, dessen Lizenz beiliegt. Die Docker-Images bauen auf Alpine Linux auf, dessen Teile unter eigenen
Lizenzen stehen, unter anderem GPL-2.0 und LGPL-2.1. Das sind eigenständige Programme neben Tagstep; ihre Lizenztexte und
Quellen liegen jeder Veröffentlichung bei.

## Namen, Bildmarke und Logos

Zwei Dinge sind zu trennen: das Urheberrecht an den Bilddateien und die Kennzeichenrechte an den Namen und Zeichen.

**Urheberrecht:** Die eigenen Grafiken in Tagstep stehen wie der Quellcode unter der AGPL-3.0-only:

- Bildmarke und App-Icon: `web/public/` und `tools/package/launcher/tagstep.ico`
- Bilder im Windows-Setup: `tools/package/setup-bilder/`
- Kopf der README und Bildschirmfotos: `docs/bilder/`. Die Fotos zeigen ausgedachte Beispieldaten (`e2e/bilder.mjs`).
- byorri.-Logo, nur in den Fassungen in diesem Repository: `web/src/components/ByorriLink.tsx`, `docs/bilder/byorri-hell.svg`,
  `docs/bilder/byorri-dunkel.svg` und in den Bildern des Windows-Setups

Andere Fassungen des byorri.-Logos, das übrige Markenmaterial, die Website byorri.dev und andere Projekte gehören nicht dazu.

**Kennzeichenrechte:** Für Tagstep gilt diese zusätzliche Bestimmung nach Abschnitt 7(e) der AGPL-3.0:

> Diese Lizenz gewährt keine Rechte an Marken und anderen Kennzeichen. Das betrifft die Namen „Tagstep“ und „byorri.“, die
> Bildmarke und das App-Icon von Tagstep sowie das byorri.-Logo. Die Grafikdateien selbst stehen wie der Quellcode unter der
> AGPL-3.0-only.
>
> *Additional term under section 7(e) of the license:* This license grants no rights under trademark law for use of the names
> “Tagstep” and “byorri.”, the Tagstep symbol and app icon, or the byorri. logo. The image files themselves are licensed under
> AGPL-3.0-only, like the source code.

Zur Erläuterung, ohne weitere Lizenzbedingungen:

- Du darfst die Bilddateien nach der AGPL-3.0 kopieren, ändern und weitergeben. Du musst sie nicht beibehalten.
- Eine geänderte Fassung oder ein eigenes Produkt soll nicht den Eindruck erwecken, eine offizielle Version von Tagstep oder ein
  Produkt von byorri. zu sein. Verwende dafür einen eigenen Namen und ein eigenes Zeichen. Die Grenzen setzt das Kennzeichen- und
  Wettbewerbsrecht. Geänderte Fassungen als geändert zu kennzeichnen, verlangt bereits Abschnitt 5 der Lizenz.
- Wahrheitsgemäße Angaben wie „basiert auf Tagstep“ sind möglich, ebenso die Weitergabe unveränderter Kopien unter dem Namen
  Tagstep.

Eine Eintragung als Marke wird damit nicht behauptet. Früher veröffentlichte Fassungen behalten die Bedingungen, unter denen sie
erschienen sind.

## Schriften und Zeichen anderer

Fremde Grafiken, Schriften und Zeichen behalten ihre eigenen Bedingungen. Der Schriftzug „Tagstep“ ist aus Atkinson Hyperlegible
Next gesetzt, die Schrift selbst bleibt unter der OFL-1.1.

Das GitHub-Zeichen am Link „Quellcode“ ist eine Marke der GitHub, Inc. Es steht dort unverändert und nur als Verweis auf das
Repository.
