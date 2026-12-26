import { useEffect, useRef, useState } from 'react';
import { APP_NAME, RELEASES_URL } from '../../../shared/product.ts';
import { api } from '../api.ts';
import { Icon } from '../components/Icon.tsx';
import { copyText } from '../lib/clipboard.ts';
import { localToday } from '../lib/dates.ts';
import { displayErrors } from '../lib/displayErrors.ts';
import { saveFile } from '../lib/download.ts';
import {
  type BrowserFacts,
  browserName,
  PARTS,
  type Part,
  reportErrors,
  reportText,
  type ServerFacts,
} from '../lib/report.ts';
import { drafts } from '../local.ts';
import { openDays } from '../sync.ts';

const FAILED = 'Kopieren hat nicht geklappt. Speichere den Text als Datei.';
/** a browser store that does not answer must not hold the report back */
const COUNT_MAX_MS = 3000;
const ALL = { programm: true, browser: true, umfang: true, sicherung: true, fehler: true };

/** Everything the bug report holds, before it goes anywhere: copied or saved is exactly the text shown. */
export function ReportDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [now] = useState(Date.now);
  const [server, setServer] = useState<ServerFacts | null | undefined>(undefined);
  const [browser, setBrowser] = useState<BrowserFacts>(() => ({
    name: browserName(navigator.userAgent),
    width: window.innerWidth,
    height: window.innerHeight,
    dark: document.documentElement.dataset.theme === 'dark',
    https: location.protocol === 'https:',
    unsent: null,
    errors: displayErrors(),
  }));
  const [counted, setCounted] = useState(false);
  const [happened, setHappened] = useState('');
  const [parts, setParts] = useState<Record<Part, boolean>>(ALL);
  const [done, setDone] = useState('');

  useEffect(() => {
    ref.current?.showModal();
    // the report is needed most when something is broken: whatever cannot be read is named as missing
    api<ServerFacts>('/api/report').then(setServer, () => setServer(null));
    const slow = setTimeout(() => setCounted(true), COUNT_MAX_MS);
    drafts
      .all()
      .then(
        (all) => {
          const waiting = [...all.filter((d) => d.dirty), ...[...openDays].filter((d) => d.atRisk)];
          setBrowser((b) => ({ ...b, unsent: new Set(waiting.map((d) => d.date)).size }));
        },
        () => {},
      )
      .then(() => setCounted(true));
    return () => clearTimeout(slow);
  }, []);

  // ready only when both answers are in: a report copied a moment earlier would lack the unsent changes
  const loading = server === undefined || !counted;
  const text = reportText({ happened, parts, server: server ?? null, browser, now });
  const copy = () => copyText(text).then((ok) => setDone(ok ? 'Kopiert.' : FAILED));
  const save = () => {
    const file = `tagstep-fehlerbericht-${localToday()}.txt`;
    saveFile(file, text);
    setDone(`Gespeichert: ${file}`);
  };

  return (
    <dialog
      ref={ref}
      className="lp-dialog lp-dialog--wide lp-report"
      onClose={onClose}
      aria-labelledby="lp-report-title"
    >
      <div className="lp-dialog__head">
        <h2 id="lp-report-title">Fehlerbericht</h2>
        <button
          type="button"
          className="lp-iconbtn"
          onClick={() => ref.current?.close()}
          aria-label="Fehlerbericht schließen"
          autoFocus
        >
          <Icon name="close" />
        </button>
      </div>
      <p className="lp-help">
        {APP_NAME} sendet nichts. Du siehst hier alles und entscheidest, ob und an wen du den Text weitergibst.
      </p>
      <div className="lp-report__body">
        <div className="lp-report__form">
          <label className="lp-report__happened">
            <span>Was ist passiert?</span>
            <textarea
              name="passiert"
              rows={4}
              value={happened}
              onChange={(e) => {
                setHappened(e.target.value);
                setDone('');
              }}
              aria-describedby="lp-report-hint"
            />
          </label>
          <p className="lp-help" id="lp-report-hint">
            Freiwillig. Steht wörtlich im Bericht, bitte nichts Privates eintragen.
          </p>
          <fieldset>
            <legend>Im Bericht enthalten</legend>
            {(Object.keys(PARTS) as Part[]).map((p) => (
              <label key={p}>
                <input
                  type="checkbox"
                  name={p}
                  checked={parts[p]}
                  onChange={() => {
                    setParts({ ...parts, [p]: !parts[p] });
                    setDone('');
                  }}
                />
                <span>
                  {PARTS[p][0]}
                  {p === 'fehler' && !loading && ` (${reportErrors(server, browser).length})`}
                  <small>{PARTS[p][1]}</small>
                </span>
              </label>
            ))}
          </fieldset>
          <details>
            <summary>Was nie darin steht</summary>
            <p className="lp-help">
              Mitschriften, Titel, Themen und Suchbegriffe, Bilder und Screenshots, Passwörter, Codes und Zugangsdaten,
              Ordnerpfade, Namen von Rechnern und Benutzern, IP-Adressen.
            </p>
          </details>
        </div>
        <div className="lp-report__text">
          <span id="lp-report-exact">Genau dieser Text wird kopiert oder gespeichert</span>
          {/* biome-ignore lint/a11y/noNoninteractiveTabindex: scrolls, so the keyboard must reach it */}
          <section aria-labelledby="lp-report-exact" tabIndex={0} aria-busy={loading}>
            <pre>{loading ? 'Wird zusammengestellt …' : text}</pre>
          </section>
        </div>
      </div>
      <div className="lp-dialog__actions">
        <p className="lp-dialog__working" role="status">
          {done && (
            <>
              <Icon name={done === FAILED ? 'warn' : 'check'} size={18} /> {done}{' '}
              {RELEASES_URL && (
                <a href={`${RELEASES_URL}/blob/main/FEEDBACK.md`} target="_blank" rel="noreferrer">
                  Zum Meldeweg
                </a>
              )}
            </>
          )}
        </p>
        <button type="button" className="lp-btn" onClick={save} disabled={loading}>
          <Icon name="download" size={18} />
          Als Textdatei speichern
        </button>
        <button type="button" className="lp-btn lp-btn--primary" onClick={copy} disabled={loading}>
          <Icon name="copy" size={18} />
          Text kopieren
        </button>
      </div>
    </dialog>
  );
}
