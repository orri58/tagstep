# ADR 0016: Updates aus dem öffentlichen Repository, ohne Anmeldung

Stand 26.12.2026. Führt ADR 0011, Punkt 5 aus und ersetzt dort Punkt 3 (Anmeldung bei GitHub).

## Problem
Bis 0.7.0-beta.6 liest die App ihre Updates aus einem Repository, das nur eingeladene Konten sehen. Wer nicht eingeladen ist, bekommt
weder eine Suche noch einen Download. Ein Wechsel nur der Adresse reicht nicht:

- Eine abgelaufene oder entzogene Anmeldung bricht die Suche ab, auch wenn das neue Repository gar keine verlangt.
- Ohne Anmeldung erlaubt GitHub 60 Abfragen je Stunde und Internetanschluss. Ist die Grenze erreicht, riet die App bisher zur Anmeldung.
- Eine abgelaufene Freigabe erschien als „nicht vertrauenswürdig“. Bei einer Version, die jeder laden kann, erschreckt das ohne Grund.

## Entscheidung
1. **Quelle ist `byorri/tagstep`**, dasselbe Repository wie der Quellcode, eingetragen in `product.json` (`release.releaseRepository`).
   Ein zweites öffentliches Repository nur für Pakete brächte eine weitere Adresse und keinen Schutz: Echt ist eine Version durch die
   Signatur, nicht durch ihren Ort.
2. **Keine Anmeldung.** Ohne `githubAppClientId` bietet die App keine an. Eine gespeicherte Anmeldung (`updates/github-anmeldung.json`)
   löscht der erste Start, weil sie nichts mehr nützt und trotzdem ein Zugang ist. Lässt sie sich gerade nicht löschen, startet die App
   trotzdem und versucht es beim nächsten Mal wieder.
3. **Die höchste Version zählt,** nicht die erste in der Liste, denn GitHub sagt deren Reihenfolge nicht zu. Das Tag muss zur Version im
   signierten Manifest passen, sonst wird nichts angeboten.
4. **Eigene Meldungen** für die Abfragegrenze und für eine abgelaufene Freigabe. Abgelaufenes wird weiter weder geladen noch
   installiert.
5. **Unverändert** bleiben die Prüfungen aus ADR 0009 und 0011 (Signatur, App-Kennung, Kanal, Freigabenummer, kein Downgrade, `minFrom`,
   Ablauf, Größe, SHA-256), die Schlüssel, die App-ID und der Datenordner.

## Übergang
Eine Installation kennt nur die Adresse, mit der sie gebaut wurde. Die erste Version mit der neuen Adresse muss deshalb noch dort
erscheinen, wo die alten Installationen suchen. Ab dieser Version fragt die App nur noch `byorri/tagstep`.

- Dieselben signierten Dateien dürfen an beiden Orten liegen. Freigabenummer und Prüfsummen sind gleich, für die App ist es dieselbe
  Freigabe.
- Ein Repository ohne passendes Release ist kein Fehler, die App meldet dann keine neue Version.
- Wer auf eine Version mit Anmeldung zurückgeht, verbindet GitHub dort neu.
- Geprüft wird der Übergang zweimal in Windows Sandbox: mit Testpaketen samt Fehlerfällen (`run.mjs --update`) und vor der Weitergabe mit
  den vorgesehenen Paketen selbst (`run.mjs --kanalwechsel`, `test-kanalwechsel.ps1`). Das geht erst nach dem Signieren, weil die
  veröffentlichte beta.6 nur echte Freigaben annimmt.

## Folgen
- Der Code der Anmeldung (`server/githubLogin.ts`, `server/windowsVault.ts`, `--schuetzen` im Starter) ist ohne Client-ID ohne Wirkung.
  Er wird erst entfernt, wenn der Übergang abgeschlossen ist, damit diese Version so wenig wie möglich ändert.
- Eine fehlerhafte Version wird nicht gelöscht, sondern durch eine höhere ersetzt. Die App nimmt nie eine Freigabe mit kleinerer Nummer
  an, als sie schon kennt.
- Läuft die neueste Freigabe ab, ohne dass eine neue folgt, bietet die App nichts mehr an. Installierte Versionen laufen weiter.
