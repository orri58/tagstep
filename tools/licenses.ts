// Licence texts of everything Tagstep passes on (ADR 0007, 0008), written into dist by the Vite build, so every package
// format carries them: lizenz.txt for Tagstep itself, lizenzen.txt for the bundled and the server's runtime packages.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { shikiNotices } from './shiki-notices.ts';

type Pkg = {
  name: string;
  version: string;
  license: string;
  repository?: string;
  /** the exact package archive in the npm registry, from the lockfile */
  resolved?: string;
  /** the package's folder in its repository (monorepos) */
  directory?: string;
  text: string | null;
};

/** The additional term under section 7(e) of the AGPL. LIZENZHINWEISE.md has the same wording and explains it. */
export const TRADEMARK_TERM = {
  de: `Diese Lizenz gewährt keine Rechte an Marken und anderen Kennzeichen. Das betrifft die Namen „Tagstep“ und
„byorri.“, die Bildmarke und das App-Icon von Tagstep sowie das byorri.-Logo. Die Grafikdateien selbst stehen wie der
Quellcode unter der AGPL-3.0-only.`,
  en: `This license grants no rights under trademark law for use of the names “Tagstep” and “byorri.”, the Tagstep
symbol and app icon, or the byorri. logo. The image files themselves are licensed under AGPL-3.0-only, like the source
code.`,
};

/** Tagstep's own licence: the notice, the additional term and the unchanged text of the AGPL. */
export const ownLicence = (appName: string, copyright: string, agpl: string) =>
  `${appName}
${copyright}

${appName} ist freie Software unter der GNU Affero General Public License, Version 3 (AGPL-3.0-only), ohne jede
Gewährleistung. Der vollständige Text steht unten.

Zusätzliche Bestimmung nach Abschnitt 7(e) der Lizenz:
${TRADEMARK_TERM.de}

Additional term under section 7(e) of the license:
${TRADEMARK_TERM.en}

${'='.repeat(78)}

${agpl}`;

/** The MIT licence, for a package that names MIT but ships no licence file (its copyright notice goes with it). */
const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

/** Archive with the source of the MPL-2.0 packages, next to the setup and the images; named as before the rename. */
export const mplArchive = (version: string) => `lernpilot-${version}-mpl-quellen.tar`;

/**
 * Folder of the innermost package in node_modules: 'C:/x/node_modules/a/node_modules/@b/c/d.js' → 'a/node_modules/@b/c'.
 * The folder and not the name, because a package can be there in two versions.
 */
export function packageOf(id: string): string | null {
  return /\/node_modules\/((?:.*\/node_modules\/)?(?:@[^/]+\/)?[^/]+)/.exec(id.replaceAll('\\', '/'))?.[1] ?? null;
}

/** Packages the server needs at runtime as folders in node_modules, from the lockfile (entries not marked dev). */
export function runtimePackages(root: string): string[] {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as {
    packages: Record<string, { dev?: boolean }>;
  };
  return Object.entries(lock.packages)
    .filter(([path, p]) => path.startsWith('node_modules/') && !p.dev)
    .map(([path]) => path.slice('node_modules/'.length));
}

function read(root: string, folder: string, lock: Record<string, { resolved?: string }>): Pkg {
  const dir = join(root, 'node_modules', folder);
  const meta = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
    name: string;
    version: string;
    license?: string | { type: string };
    repository?: string | { url: string; directory?: string };
    author?: string | { name: string };
  };
  // every licence and notice file: a notice can carry notices of code the package itself took over
  const taken = /^(notice|third-party)/i;
  const files = readdirSync(dir)
    .filter((f) => /^(licen[cs]e|copying|notice|third-party-(licen[cs]es|notices))(\.|$|-)/i.test(f))
    .sort((a, b) => Number(taken.test(a)) - Number(taken.test(b)) || a.localeCompare(b));
  const repository = typeof meta.repository === 'string' ? meta.repository : meta.repository?.url;
  const license = typeof meta.license === 'string' ? meta.license : (meta.license?.type ?? 'unbekannt');
  const author = typeof meta.author === 'string' ? meta.author : meta.author?.name;
  const text = files.length
    ? files.map((f) => readFileSync(join(dir, f), 'utf8').trim()).join(`\n\n${'-'.repeat(40)}\n\n`)
    : license === 'MIT' && author
      ? `MIT License\n\nCopyright (c) ${author}\n\n${MIT}`
      : null;
  const directory = typeof meta.repository === 'string' ? undefined : meta.repository?.directory;
  const resolved = lock[`node_modules/${folder}`]?.resolved;
  return { name: meta.name, version: meta.version, license, repository, directory, resolved, text };
}

/** Where the source of one MPL package in exactly this version lies: its repository at the release tag, and the npm archive. */
function mplSource(p: Pkg): string[] {
  const repo = /^(?:git\+)?https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(p.repository ?? '')?.[1];
  if (!repo || !p.resolved) throw new Error(`lizenzen.txt: ${p.name} (MPL) ohne GitHub-Repository oder npm-Archiv`);
  return [
    `Quellcode dieser Version: https://github.com/${repo}/tree/v${p.version}${p.directory ? `/${p.directory}` : ''}`,
    `npm-Archiv dieser Version: ${p.resolved}`,
  ];
}

export function noticesText(
  root: string,
  folders: Iterable<string>,
  appName: string,
  version: string,
  moduleIds: Iterable<string> = [],
): string {
  const lock = (JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as { packages: Record<string, { resolved?: string }> })
    .packages;
  const found = [...new Set(folders)]
    .filter((f) => existsSync(join(root, 'node_modules', f, 'package.json')))
    .map((f) => read(root, f, lock));
  const pkgs = [...new Map(found.map((p) => [`${p.name} ${p.version}`, p])).entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, p]) => p);
  const missing = pkgs.filter((p) => !p.text).map((p) => `${p.name} (${p.license})`);
  if (missing.length) console.warn(`lizenzen.txt: ohne Lizenztext im Paket: ${missing.join(', ')}`);
  const head = [
    `${appName}: Hinweise zu Software Dritter`,
    '',
    `${appName} enthält die folgenden Pakete. Ihre Lizenzen gelten für diese Pakete. ${appName} selbst steht`,
    'unter der AGPL-3.0-only (lizenz.txt).',
    'Pakete unter der Mozilla Public License 2.0 (MPL-2.0) sind unverändert enthalten (gebündelt und verkleinert).',
    `Ihren Quellcode in genau dieser Version enthält die Datei ${mplArchive(version)}, die zusammen mit`,
    `${appName} veröffentlicht wird; außerdem liegt er unter der bei jedem Paket genannten Adresse.`,
    '',
    `Pakete: ${pkgs.length}`,
  ];
  const body = pkgs.map((p) =>
    [
      '='.repeat(78),
      `${p.name} ${p.version}`,
      `Lizenz: ${p.license}`,
      ...(p.repository ? [`Quelle: ${p.repository.replace(/^git\+/, '')}`] : []),
      ...(p.license.includes('MPL') ? mplSource(p) : []),
      '',
      p.text ?? `(Das Paket enthält keinen eigenen Lizenztext; es steht unter ${p.license}.)`,
    ].join('\n'),
  );
  const shiki = shikiNotices(root, moduleIds).map((s) => `${'='.repeat(78)}\n${s}`);
  return `${[...head, '', ...body, ...shiki].join('\n')}\n`;
}
