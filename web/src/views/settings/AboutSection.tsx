import { useState } from 'react';
import { APP_NAME, DEVELOPER, PRODUCT, RELEASES_URL, SOURCE_URL } from '../../../../shared/product.ts';
import { ByorriLink } from '../../components/ByorriLink.tsx';
import { GithubMark, Icon } from '../../components/Icon.tsx';
import { ReportDialog } from '../ReportDialog.tsx';
import { SettingsSection } from './Setting.tsx';

/** Version, developer and the ways out of the app. The last lines are the legal notices the AGPL asks for. */
export function AboutSection({ version }: { version: string }) {
  const [report, setReport] = useState(false);
  return (
    <SettingsSection id="einst-info" title={`Über ${APP_NAME}`}>
      <div className="lp-about">
        <p>Version {version} · AGPL-3.0</p>
        <p className="lp-about__by">Entwickelt von {DEVELOPER}</p>
        <ByorriLink />
        <ul className="lp-about__links">
          {SOURCE_URL && (
            <li>
              <a href={SOURCE_URL} target="_blank" rel="noreferrer">
                <GithubMark size={18} />
                Quellcode
              </a>
            </li>
          )}
          {RELEASES_URL && (
            <li>
              <a href={`${RELEASES_URL}/blob/main/FEEDBACK.md`} target="_blank" rel="noreferrer">
                <Icon name="feedback" size={18} />
                Feedback
              </a>
            </li>
          )}
          <li>
            <button type="button" onClick={() => setReport(true)}>
              <Icon name="report" size={18} />
              Fehlerbericht
            </button>
          </li>
          <li>
            <a href={`mailto:${PRODUCT.contact}`} title={PRODUCT.contact}>
              <Icon name="mail" size={18} />
              Kontakt
            </a>
          </li>
        </ul>
        <p className="lp-help">
          {PRODUCT.copyright}. Freie Software ohne jede Gewährleistung. Du darfst sie unter den Bedingungen der Lizenz
          nutzen, ändern und weitergeben. Kennzeichenrechte an den Namen und Logos von Tagstep und byorri. gehören nicht
          dazu.
        </p>
        <p className="lp-help">
          <a href="/lizenz.txt" target="_blank" rel="noreferrer">
            Lizenztext
          </a>
          {' · '}
          <a href="/lizenzen.txt" target="_blank" rel="noreferrer">
            Verwendete Open-Source-Bausteine
          </a>
        </p>
      </div>
      {report && <ReportDialog onClose={() => setReport(false)} />}
    </SettingsSection>
  );
}
