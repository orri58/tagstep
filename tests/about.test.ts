// The developer mark byorri. in the app and the README, and the links of "Über Tagstep".
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEVELOPER, PRODUCT, SOURCE_URL } from '../shared/product.ts';
// @ts-expect-error plain JS module of the package tools
import { textHits } from '../tools/package/privacy.mjs';
import { ByorriLink } from '../web/src/components/ByorriLink.tsx';
import { AboutSection } from '../web/src/views/settings/AboutSection.tsx';

const paths = (svg: string) => [...svg.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]);

describe('Über Tagstep', () => {
  const html = renderToStaticMarkup(createElement(AboutSection, { version: '9.9.9' }));
  /** what is read aloud or seen of each link → where it leads */
  const links = Object.fromEntries(
    [...html.matchAll(/<a ([^>]*)>(.*?)<\/a>/g)].map(([, attributes = '', inner = '']) => [
      /aria-label="([^"]+)"/.exec(inner)?.[1] ?? inner.replace(/<[^>]+>/g, ''),
      /href="([^"]+)"/.exec(attributes)?.[1],
    ]),
  );

  it('names version, licence and developer', () => {
    const text = html.replace(/<[^>]+>/g, ' ');
    expect(text).toContain('Version 9.9.9 · AGPL-3.0');
    expect(DEVELOPER).toMatch(/^\p{L}+ \p{L}+$/u);
    expect(text).toContain(`Entwickelt von ${DEVELOPER}`);
    expect(text).toContain(`${PRODUCT.copyright}. Freie Software ohne jede Gewährleistung.`);
    expect(text).toContain('Kennzeichenrechte an den Namen und Logos von Tagstep und byorri. gehören nicht dazu.');
  });

  it('leads to each place once; feedback starts with the guide, not with an empty issue', () => {
    expect(links).toEqual({
      'byorri., Entwicklerwebsite': 'https://byorri.dev/',
      Quellcode: SOURCE_URL,
      Feedback: 'https://github.com/byorri/tagstep/blob/main/FEEDBACK.md',
      Kontakt: `mailto:${PRODUCT.contact}`,
      Lizenztext: '/lizenz.txt',
      'Verwendete Open-Source-Bausteine': '/lizenzen.txt',
    });
    expect(html).not.toContain('/issues');
  });
});

it('shows the same byorri. wordmark in the app and in the README', () => {
  const app = paths(renderToStaticMarkup(createElement(ByorriLink)));
  expect(app).toHaveLength(2);
  for (const scheme of ['hell', 'dunkel'])
    expect(paths(readFileSync(`docs/bilder/byorri-${scheme}.svg`, 'utf8'))).toEqual(app);
});

it('lets the contact address of the project through the privacy check, and no other', () => {
  expect(textHits(`"contact": "${PRODUCT.contact}"`)).toEqual([]);
  expect(textHits(`"contact": "x${PRODUCT.contact}"`)).not.toEqual([]);
  expect(textHits('mail an test@example.invalid')).not.toEqual([]);
});
