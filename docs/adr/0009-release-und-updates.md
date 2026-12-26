# ADR 0009: Release- und Update-Infrastruktur

- Status: **angenommen** (17.12.2026, umgesetzt ab 0.7.0-beta.1); Zugang und Ablauf in der App sind in ADR 0011 genauer festgelegt
- Ergänzt: ADR 0007 (Windows), ADR 0008 (Docker)
- Geändert durch: ADR 0016 (Releases im Quellcode-Repository, kein Zugang nötig; ersetzt die Punkte 1 und 8 in diesem Teil)

## Kontext

Nutzer sollen neue Versionen einfach erhalten, für Windows und Docker, zuerst in einer geschlossenen Beta, später öffentlich. Rahmen:

- lokal bzw. selbst gehostet
- keine zentralen Nutzerdaten
- keine Ferninstallation
- keine eingebauten Zugangsdaten
- kein Overengineering, 0 € bis zur Codesignatur

Vorhanden und getestet:

- Installer-Update über die feste `AppId`, fail-closed beim Beenden
- Sicherung vor Versionswechsel und Migration
- Migration in einer Transaktion
- Wiederherstellen
- Paket-Build aus Git mit Datenschutzprüfung
- Multi-Arch-Image ohne Emulation

## Entscheidung

1. **GitHub** ist Quellcode-Ablage (privat), CI (Actions) und Verteilung. Windows-Setups liegen als Release-Assets, Docker-Images in GHCR. Es gibt zwei Repositories in einer kostenlosen Organisation:
   - ein Quellcode-Repository
   - ein Release-Repository nur mit Paketen (Beta-Team liest, später öffentlich)
2. **Ein Release-Lauf pro Tag** baut aus einem Commit nach bestandenen Tests das Windows-Setup und das Multi-Arch-Image. Er legt nur einen *Entwurf* an. CI hat keine Signier-Secrets.
3. **Freigabe offline beim Herausgeber.** Ein Skript prüft die Prüfsummen und lässt den Sandbox-Installationstest laufen. Danach signiert es das Kanal-Manifest mit Ed25519 (Passphrase-geschützt, Notfall-Schlüssel offline) und veröffentlicht. Erst damit erreicht eine Version Nutzer.
4. **Die App prüft im Server.** Geprüft werden:
   - die Signatur gegen die hinterlegten öffentlichen Schlüssel
   - `appId` und Kanal
   - kein Downgrade
   - eine monotone Sequenz
   - das Ablaufdatum
   - Größe und SHA-256 des Pakets

   Die Abfrage ist ein anonymes `GET` höchstens einmal am Tag, mit Einwilligung und abschaltbar.
5. **Windows installiert mit dem bestehenden Setup.** Das geschieht nach Zustimmung, sofort oder beim Beenden, nach einer geprüften Sicherung und nur ohne offene Entwürfe. Neu im Setup ist nur `/NEUSTART`. Ergebnis und Fehler meldet die App beim nächsten Start. Die letzten zwei Setups bleiben für den Rückweg.
6. **Docker nutzt nur Docker-Mittel:**
   - versionierte, unveränderliche Tags und Kanal-Tags
   - Compose oder Portainer
   - die bestehende Sicherung beim Versionswechsel und `restore.ts` für den Rückweg
   - in der App nur ein Hinweis mit den Befehlen, kein Socket und kein Selbst-Update
7. **Kanäle:** Development (nur CI-Artefakt, nie als Update angeboten), Beta, Stable. Je Kanal gibt es ein signiertes Manifest. Beta-Nutzer sehen Beta und Stable.
8. **Beta-Zugang** läuft über das GitHub-Team. Benachrichtigung über GitHub, Installation des Setups wie heute. Optional trägt jeder Tester einen eigenen, fein granularen Lese-Token ein, dann lädt die App selbst. Docker-Tester nutzen `docker login`. Entzug durch Entfernen aus dem Team.
9. **Codesignatur (Authenticode)** ist vorbereitet, aber zurückgestellt (laufende Kosten). Mit eingeschaltetem Smart App Control lässt sich die Windows-Beta deshalb nicht installieren (Fehler 4551). Das steht offen in der Anleitung, Ausweg ist die Docker-Variante. Der Build kann später ohne Umbau signieren (`LERNPILOT_SIGNTOOL`). Echtheit und Unversehrtheit der Pakete sichert bis dahin die eigene Ed25519-Signatur über Manifest und `SHA256SUMS`.
   - Signiert werden Starter, Deinstaller und Setup, in dieser Reihenfolge und vor den Prüfsummen. `node.exe` behält die Signatur der OpenJS Foundation.
   - Der Installationstest in der Windows-Sandbox schreibt auf, wer die drei Programme signiert hat. `freigeben.mjs` nimmt signierte Pakete nur mit `--herausgeber <Name>` an, gültig und mit Zeitstempel, und lehnt sie sonst ab. So wird aus einem Testpaket nie eine Freigabe.
   - Die App selbst prüft den Windows-Herausgeber nicht. Sie vertraut nur der Ed25519-Signatur, deshalb bleibt ein Wechsel des Zertifikats ohne Folgen für installierte Versionen.
   - `run.mjs --signatur` probt den Ablauf mit einem Wegwerf-Zertifikat, das nur in der Sandbox entsteht und mit ihr verschwindet.
10. **Produktidentität:** `updateSource`, `updateKeys` und `image` kommen in `product.json`. Die Organisation und die Repositories werden erst nach der Namensentscheidung angelegt.

## Verworfene Wege

| Weg | Grund |
|---|---|
| Signieren in CI mit Secret | Kompromittierte CI oder ein kompromittiertes Konto könnte gültige Updates erzeugen. Die Freigabe wäre nicht erzwungen. |
| Eigener Update-Server oder Download-Dienst mit Zugangsschlüsseln | zusätzliche Infrastruktur, Erreichbarkeit, Wartung |
| Eingebauter oder vom Herausgeber ausgegebener Token | Zugangsdaten in der App bzw. Weitergabe eigener Zugangsdaten |
| Electron/Squirrel oder anderes Update-Framework | Wechsel der Laufzeit (ADR 0007). Das Setup kann Updates schon. |
| Watchtower bzw. Selbst-Update im Container | unbeaufsichtigt, braucht den Docker-Socket, Projekt archiviert |
| Microsoft Store / MSIX | MSIX virtualisiert AppData, Datenordner und Starter müssten umgebaut werden. Später als zusätzlicher Weg prüfbar. |
| GitHub Environments mit Pflicht-Prüfern, Artifact Attestations | in privaten Repositories im Free-Plan nicht verfügbar. Die Offline-Signatur ersetzt beides. |

## Folgen

- Kein Paket erreicht Nutzer ohne Tests, Sandbox-Gate und die Signatur des Herausgebers.
- Die App bekommt einen ausgehenden Netzzugriff, den ersten überhaupt. Er ist auf GitHub-Hosts, Größe und Zeit begrenzt und abschaltbar.
- Das Release wird aufwendiger. Ein Skript ersetzt dafür das heutige Bauen von Hand.
- Die Schlüsselverwahrung liegt beim Herausgeber. Ohne Schlüssel gibt es keine Updates mehr. Notfall-Schlüssel und Rotation sind vorgesehen.

## Nachtrag 26.12.2026: Signieren und Veröffentlichen getrennt, 180 Tage

- `tools/release/freigeben.mjs` prüft und signiert nur noch. `tools/release/veroeffentlichen.mjs` legt aus dem signierten Ordner einen
  Entwurf bei GitHub an und schaltet ihn in einem zweiten Aufruf nach Rückfrage frei. So kann dieselbe Freigabe zuerst in der
  geschlossenen Beta und danach unverändert öffentlich erscheinen, ohne den Schlüssel ein zweites Mal zu benutzen.
- Vor dem Hochladen müssen Signatur und Prüfsummen des Ordners stimmen und unveränderliche Releases eingeschaltet sein. Liegt der
  Quellcode im selben Repository, muss dort das Tag auf den gebauten Commit zeigen. Ohne Tag legte GitHub es sonst selbst auf dem
  neuesten Stand von `main` an.
- Vor dem Freischalten vergleicht das Werkzeug Namen, Größe und SHA-256 aller Dateien bei GitHub mit dem Ordner und fragt dann. Nach
  dem Ja prüft es alles noch einmal von vorn (Signaturen, Prüfsummen, Ablauf, Tag, Entwurf), lädt den Entwurf von GitHub herunter und
  prüft auch diese Dateien. Zwischen Frage und Antwort können Stunden liegen, und ein veröffentlichtes Release lässt sich nicht mehr
  ändern, nur durch eine höhere Version ersetzen.
- Eine Freigabe gilt 180 statt 90 Tage, mehr nimmt das Werkzeug nicht an. Das Ablaufdatum begrenzt nur, wie lange jemand den Stand
  einfrieren und neuere Versionen verschweigen könnte. Alle übrigen Prüfungen hängen nicht davon ab: Signatur, Kanal, Freigabenummer,
  Schutz vor älteren Versionen, Größe und Prüfsumme.
