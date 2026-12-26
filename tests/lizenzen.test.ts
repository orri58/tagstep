import { readFileSync } from 'node:fs';
import { createHighlighterCore } from '@shikijs/core';
import { createJavaScriptRegexEngine } from '@shikijs/engine-javascript';
import { expect, it } from 'vitest';
import { PRODUCT } from '../shared/product.ts';
import { noticesText, ownLicence, packageOf, runtimePackages, TRADEMARK_TERM } from '../tools/licenses.ts';
import { shikiNotices } from '../tools/shiki-notices.ts';
import glsl from '../web/src/editor/glsl.ts';

it('names the licence of every package in LIZENZHINWEISE.md, so a new one gets looked at', () => {
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as {
    packages: Record<string, { license?: string }>;
  };
  const licences = new Set(
    Object.entries(lock.packages).flatMap(([path, p]) => (path ? [p.license ?? `fehlt: ${path}`] : [])),
  );
  const table = readFileSync('LIZENZHINWEISE.md', 'utf8').matchAll(/^\| (.+?) \|/gm);
  const named = new Set([...table].flatMap(([, cell = '']) => cell.split(', ')));
  expect([...licences].filter((l) => !named.has(l))).toEqual([]);
});

it('states the term on names and logos in the packages as in LIZENZHINWEISE.md, before the unchanged AGPL', () => {
  const agpl = readFileSync('LICENSE', 'utf8');
  const shipped = ownLicence(PRODUCT.name, PRODUCT.copyright, agpl);
  const said = readFileSync('LIZENZHINWEISE.md', 'utf8').replace(/^> ?/gm, '').replace(/\s+/g, ' ');
  for (const term of Object.values(TRADEMARK_TERM)) {
    expect(shipped).toContain(term);
    expect(said).toContain(term.replace(/\s+/g, ' '));
  }
  expect(shipped).toContain('nach Abschnitt 7(e) der Lizenz');
  expect(shipped.endsWith(agpl)).toBe(true);
});

it('names every version of a runtime package, also where one lies inside another', () => {
  const folders = runtimePackages('.');
  const text = noticesText('.', folders, 'Tagstep', '1.0.0');
  const versions = folders.map((f) => {
    const meta = JSON.parse(readFileSync(`node_modules/${f}/package.json`, 'utf8')) as {
      name: string;
      version: string;
    };
    return `${meta.name} ${meta.version}`;
  });
  expect(versions.filter((v) => !text.includes(`\n${v}\nLizenz: `))).toEqual([]);
  expect(packageOf('C:\\x\\node_modules\\a\\node_modules\\@b\\c\\d.js')).toBe('a/node_modules/@b/c');
  expect(packageOf('/x/node_modules/a/d.js')).toBe('a');
  expect(packageOf('/x/web/src/main.tsx')).toBeNull();
});

const grammar = (name: string) => `C:\\x\\node_modules\\@shikijs\\langs-precompiled\\dist\\${name}.mjs`;

it('carries the authors’ notices for syntax grammars, colour themes and code bundled into Prettier', () => {
  const shipped = ['cpp', 'haskell', 'html', 'sass', 'yaml'].map(grammar);
  const theme = '/x/node_modules/@shikijs/themes/dist/github-dark.mjs';
  const text = noticesText('.', ['prettier'], 'Tagstep', '1.0.0', [...shipped, theme]);
  expect(text).toContain('Licenses of bundled dependencies'); // THIRD-PARTY-NOTICES.md of Prettier
  expect(text).toMatch(/Syntaxhervorhebung: cpp, html\nLizenz: MIT\n[\s\S]+?Microsoft Corporation/); // one licence, named once
  expect(text).toMatch(/Syntaxhervorhebung: haskell\nLizenz: BSD-3-Clause\n[\s\S]+?Justus Adam/);
  expect(text).toMatch(/Syntaxhervorhebung: sass\nLizenz: MIT\n[\s\S]+?Leonard Grosoli[\s\S]+?GitHub Inc\./);
  expect(text).toMatch(/Syntaxhervorhebung: yaml\n[\s\S]+?Permission to copy, use, modify, sell and distribute/);
  expect(text).toMatch(/Farbschemata für Code: github-dark\nLizenz: MIT\n[\s\S]+?Primer/);
});

it('stops the build for a grammar without a licence or with one nobody looked at', () => {
  expect(() => shikiNotices('.', [grammar('glsl')])).toThrow(/glsl .* keine Lizenzangabe/);
  expect(() => shikiNotices('.', [grammar('actionscript-3')])).toThrow(/Apache-2\.0, bitte prüfen/);
});

it('highlights GLSL with our stand-in for the grammar without a licence', async () => {
  const highlighter = await createHighlighterCore({
    langs: [glsl],
    themes: [import('@shikijs/themes/github-light')],
    engine: createJavaScriptRegexEngine(),
  });
  const [line = []] = highlighter.codeToTokensBase('return 1.0; // Farbe', { lang: 'glsl', theme: 'github-light' });
  const colour = (part: string) => line.find((t) => t.content.includes(part))?.color;
  expect(new Set([colour('return'), colour(';'), colour('// Farbe')]).size).toBe(3);
});
