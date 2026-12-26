# ADR 0013: Aus LernPilot wird Tagstep

- Status: Name und Lizenz entschieden (24.12.2026), umgesetzt in 0.7.0-beta.4
- Baut auf [ADR 0007](0007-windows-beta.md) auf: Der sichtbare Name kommt aus `product.json`, technische Kennungen ändern sich nie.

## Kontext

Die App hieß bis 0.7.0-beta.3 LernPilot. Es gibt Installationen unter Windows, in Docker und aus dem Quellcode, dazu
installierte Web-Apps auf Laptops und Handys. Sie sollen den neuen Namen über ein normales Update bekommen: ohne
Neuinstallation, ohne Verlust und mit einem Rückweg.

## Entscheidung

**Was Menschen sehen, heißt Tagstep. Woran Programme ihre Daten und Updates erkennen, bleibt.**

### Umbenannt

| Stelle | Neu |
| --- | --- |
| App, Fenstertitel, Name und Beschreibung der Web-App, Meldungen, Symbol im Infobereich | Tagstep |
| App-Icon, Favicon, Symbol des Windows-Programms | Bildmarke von Tagstep |
| Windows: Setup-Dialoge, Eintrag unter *Installierte Apps*, Verknüpfungen, Anzeige im Task-Manager | Tagstep, Herausgeber „byorri.“ |
| Name der Setup-Datei | `Tagstep-Setup-<Version>.exe` |
| Heruntergeladene Dateien | `tagstep-sicherung-…zip`, `tagstep-export-…zip`, darin `daten/tagstep.json` |
| Titel des Docker-Images, npm-Paketname, aktuelle Anleitungen | Tagstep |

### Bleibt, mit Grund

| Kennung | Grund |
| --- | --- |
| App-ID `8221321B-…` | Windows erkennt daran die vorhandene Installation, laufende Programme und Updates daran das Produkt. |
| Programmordner `%LOCALAPPDATA%\Programs\LernPilot`, `LernPilot.exe` | Ein Update ersetzt das Programm an Ort und Stelle. Angeheftete Symbole und der Rückweg zu beta.3 zeigen auf diese Datei. |
| Datenordner `LernPilotApp` (Windows-App), `LernPilot` (aus dem Quellcode), `lernpilot.db` | Ein neuer Name fände die Einträge nicht. |
| Sicherungen `lernpilot-<Zeit>.sqlite`, Kopfzeile `LernPilot-Sicherung`, Format `lernpilot-sicherung` | Neue und alte Versionen müssen dieselben Sicherungen lesen, auch nach einem Rückweg. |
| `LERNPILOT_*`, `.lernpilot-production`, `x-lernpilot-control`, Name der Sperre `lernpilot-…` | Vorhandene Einstellungen gelten weiter. Die Sperre verhindert, dass alte und neue Version zugleich dieselbe Datenbank öffnen. |
| Cookie `lp_session`, `localStorage` `lp-…`, IndexedDB `lernpilot`, Caches `lp-…`, Manifest-`id` | Anmeldung, Darstellung und noch nicht gesendete Entwürfe bleiben auf jedem Gerät erhalten. |
| Docker: Image `lernpilot`, Dienst, Container und Volume `lernpilot-data` | `docker-compose.yml` vorhandener Installationen verweist darauf. Ein anderes Volume wäre leer. |
| Release-Dateien `lernpilot-<Version>-….tar` | beta.3 nennt diese Dateinamen in der App, wenn es auf neue Docker-Versionen hinweist. |
| Update-Kanal, öffentliche Schlüssel, Signaturformat | beta.3 nimmt nur Updates an, die dazu passen. |
| `start-lernpilot.cmd`, `install-lernpilot.cmd`, Autostart `LernPilot-Server.lnk`, CSS-Präfix `lp-` | Der Autostart vorhandener Installationen zeigt auf diese Dateien. Das Präfix ist unsichtbar. |
| Frühere Abschnitte im Änderungsprotokoll, ADR 0001 bis 0011 | Sie beschreiben, was damals galt. |

`tests/name.test.ts` hält beides fest: Jedes übrige Vorkommen des alten Namens muss zu dieser Liste passen.

## Übergang

- **Windows:** ein gewöhnliches Update in der App oder von Hand. Das Setup entfernt die alten Verknüpfungen und legt die
  gewählten unter dem neuen Namen an, mit einer eigenen Symboldatei (`tagstep.ico`): Windows merkt sich das Symbol eines
  Programms unter dessen Pfad und zeigte sonst weiter das alte. Datenformat und Schema bleiben gleich, eine Migration gibt es nicht.
- **Docker:** wie bisher `docker load` und `docker compose up -d`, ohne Änderung an `docker-compose.yml` oder `.env`.
- **Web-App auf Laptop und Handy:** Adresse und Speicher bleiben. Edge und Chrome übernehmen Name und Symbol nach und nach
  selbst, iOS nur nach erneutem Hinzufügen zum Home-Bildschirm.

**Rückweg:** Weil das Schema gleich bleibt, startet 0.7.0-beta.3 mit denselben Daten: in der App mit einem Klick, wenn deren
Setup dort geladen wurde, sonst mit dem alten Setup von Hand. Danach gibt es die Verknüpfungen unter beiden Namen; beide öffnen dasselbe Programm, das nächste Update räumt auf.

## Lizenz

Tagstep steht unter der GNU Affero General Public License, Version 3 (AGPL-3.0-only). Ob die Lizenzen der verwendeten Pakete
dazu passen, steht in den [Lizenzhinweisen](../../LIZENZHINWEISE.md). Die App zeigt Urheberrecht, Lizenztext und, sobald in
`product.json` ein `sourceRepository` eingetragen ist, den Link zum Quellcode (Abschnitt 13 der Lizenz).

Seit 0.7.0-beta.7 stehen auch die eigenen Grafiken ausdrücklich unter der AGPL-3.0-only, das byorri.-Logo nur in den hier
verwendeten Fassungen. Kennzeichenrechte an Namen und Logos nimmt eine zusätzliche Bestimmung nach Abschnitt 7(e) aus. Eine
Pflicht, Logos beizubehalten, gibt es bewusst nicht, sie widerspräche dem Vorbehalt. Der Wortlaut steht in `tools/licenses.ts` und
in den Lizenzhinweisen, ein Test hält beide gleich.

## Verworfen

| Weg | Grund |
| --- | --- |
| Alles umbenennen, auch Datenordner, Variablen und Docker-Volume | Braucht eine Migration je Umgebung und nimmt den einfachen Rückweg, ohne Nutzen für die Anwender. |
| Neue App-ID, also ein neues Programm neben dem alten | Zwei Installationen mit getrennten Daten, Einträge müssten von Hand umziehen. |
| Neue Namen für Release-Dateien in Docker | Die Befehle, die beta.3 anzeigt, liefen ins Leere. |
