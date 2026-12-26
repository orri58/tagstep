// Builds the Windows setup (ADR 0007, names ADR 0013): node tools/package/build.mjs [--out <folder>]
//
// Only committed files go in (git archive HEAD), so nothing personal from the working copy can slip in, and the tree
// must be clean, because dist/ is built from it. Before the setup is compiled, the staging folder is scanned for
// personal data; one hit stops the build.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCHEMA_VERSION } from '../../server/db.ts';
import { windowsVault } from '../../server/windowsVault.ts';
import { SOURCE_URL } from '../../shared/product.ts';
import { mplArchive } from '../licenses.ts';
import { contentList, sumsFor } from '../release/lib.mjs';
import { buildMplSources } from './mpl-quellen.mjs';
import { scan, withoutNotice } from './privacy.mjs';
import { fileVersion, setupScript } from './setup-script.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const OUT = resolve(arg('--out') ?? join(ROOT, 'release'));
const product = JSON.parse(readFileSync(join(ROOT, 'product.json'), 'utf8'));
const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const NODE_LICENSE = join(ROOT, 'tools', 'package', `node-${process.version}-LICENSE.txt`);
const ICON = join(ROOT, 'tools', 'package', 'launcher', 'tagstep.ico');
const CSC = join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const ISCC = process.env.ISCC ?? join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Inno Setup 6', 'ISCC.exe');
// Prepared Authenticode signing (ADR 0009), unused while there is no certificate:
// LERNPILOT_SIGNTOOL is a command with $f for the file, e.g. signtool sign /fd sha256 /tr <tsa> /td sha256 /sha1 <thumb> $f
const SIGNTOOL = process.env.LERNPILOT_SIGNTOOL;

const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', ...opts });
const step = (text) => console.log(`\n== ${text}`);
const die = (text) => {
  console.error(`\nABBRUCH: ${text}`);
  process.exit(1);
};

for (const [file, what] of [
  [NODE_LICENSE, `Lizenztext für Node ${process.version} (von github.com/nodejs/node, Tag ${process.version})`],
  [CSC, 'C#-Compiler des .NET Framework 4'],
  [ISCC, 'Inno Setup 6 (oder ISCC=<Pfad>)'],
])
  if (!existsSync(file)) die(`fehlt: ${what}: ${file}`);
// untracked files count too: web/public goes into dist as it is (ignored folders like release/ do not show here)
const dirty = run('git', ['status', '--porcelain']).trim();
if (dirty) die(`nicht eingecheckte oder neue Dateien:\n${dirty}`);
// ignored files would also reach the bundle (Vite reads web/ from disk)
const ignored = run('git', ['ls-files', '-o', '-i', '--exclude-standard', 'web', 'shared']).trim();
if (ignored) die(`ignorierte Dateien in web/ oder shared/:\n${ignored}`);
const commit = run('git', ['rev-parse', 'HEAD']).trim();
const revision = commit.slice(0, 7);

const STAGE = join(OUT, `staging-${version}`);
const APP = join(STAGE, 'app');
step(`${product.name} ${version} (${revision}) nach ${STAGE}`);
rmSync(STAGE, { recursive: true, force: true });
mkdirSync(APP, { recursive: true });

step('Quelltext aus git (HEAD)');
const files = run('git', ['ls-tree', '-r', '--name-only', 'HEAD', '--', 'server', 'shared', 'scripts/restore.ts', 'package.json', 'package-lock.json', 'product.json'])
  .split('\n')
  .filter(Boolean);
for (const f of files) {
  mkdirSync(dirname(join(APP, f)), { recursive: true });
  writeFileSync(join(APP, f), execFileSync('git', ['show', `HEAD:${f}`], { cwd: ROOT, maxBuffer: 64 << 20 }));
}
console.log(`${files.length} Dateien`);

step('Eigener Quelltext: keine E-Mail-Adressen oder privaten Adressen');
const sourceHits = scanSources();
if (sourceHits.length) die(`im Quelltext:\n${sourceHits.join('\n')}`);
console.log('keine Treffer');

step('Oberfläche neu bauen');
run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], { shell: true, stdio: 'inherit' });
cpSync(join(ROOT, 'dist'), join(APP, 'dist'), { recursive: true });

step('Laufzeitpakete (npm ci --omit=dev)');
execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
  cwd: APP,
  stdio: 'inherit',
  shell: true,
});

step(`Node ${process.version} und Lizenzen`);
mkdirSync(join(STAGE, 'runtime'));
copyFileSync(process.execPath, join(STAGE, 'runtime', 'node.exe'));
mkdirSync(join(STAGE, 'LIZENZEN'));
copyFileSync(NODE_LICENSE, join(STAGE, 'LIZENZEN', 'Node.js.txt'));
copyFileSync(join(APP, 'dist', 'lizenzen.txt'), join(STAGE, 'LIZENZEN', 'Software-Dritter.txt'));
// setup and uninstaller are Inno Setup programs; its licence asks to keep its notices with them
copyFileSync(join(dirname(ISCC), 'license.txt'), join(STAGE, 'LIZENZEN', 'Inno Setup.txt'));
writeFileSync(
  join(STAGE, 'LIZENZEN', `${product.name}.txt`),
  [
    `${product.name} ${version}`,
    product.copyright,
    '',
    `${product.name} ist freie Software unter der GNU Affero General Public License, Version 3 (${product.license}), ohne jede`,
    `Gewährleistung. Der vollständige Text steht unten. ${SOURCE_URL ? `Quellcode: ${SOURCE_URL}` : 'Das öffentliche Repository mit dem Quellcode folgt.'}`,
    '',
    'Nicht unter dieser Lizenz stehen Node.js (Node.js.txt) und die in Software-Dritter.txt genannten Pakete. Setup und',
    'Deinstallation nutzen Inno Setup (Inno Setup.txt).',
    '',
    '='.repeat(78),
    '',
    readFileSync(join(ROOT, 'LICENSE'), 'utf8'),
  ]
    .join('\n')
    .replaceAll('\n', '\r\n'),
);
writeFileSync(join(STAGE, 'product.json'), JSON.stringify({ ...product, version, revision }, null, 2));

step(`Starter (${product.exeName}.exe)`);
const gen = join(OUT, 'ProductInfo.cs');
const cs = (s) => JSON.stringify(s);
// product, version and publisher stand in every program of ours: Windows shows them, a code signature is checked against them
const attributes = {
  Title: product.name,
  Product: product.name,
  Company: product.publisher,
  Copyright: product.copyright,
  Version: fileVersion(version),
  FileVersion: fileVersion(version),
  InformationalVersion: version,
};
writeFileSync(
  gen,
  `\uFEFF// generated from product.json\n${Object.entries(attributes)
    .map(([name, value]) => `[assembly: System.Reflection.Assembly${name}(${cs(value)})]\n`)
    .join('')}static class ProductInfo {\n  public const string Name = ${cs(product.name)};\n  public const string Version = ${cs(version)};\n  public const string AppId = ${cs(product.appId)};\n  public const string DataFolder = ${cs(product.dataFolder)};\n}\n`,
);
run(CSC, [
  '-nologo',
  '-target:winexe',
  '-optimize+',
  `-out:${join(STAGE, `${product.exeName}.exe`)}`,
  `-win32icon:${ICON}`,
  '-r:System.Windows.Forms.dll',
  '-r:System.Drawing.dll',
  '-r:System.Management.dll',
  '-r:System.Security.dll',
  join(ROOT, 'tools', 'package', 'launcher', 'Starter.cs'),
  gen,
]);
rmSync(gen);
// the server keeps the GitHub sign-in through the starter (DPAPI)
const vault = windowsVault(join(STAGE, `${product.exeName}.exe`));
if (vault.unprotect(vault.protect('Prüfung')) !== 'Prüfung') die('Starter: Datenschutz (DPAPI) liefert nicht denselben Text.');
if (SIGNTOOL) signFile(join(STAGE, `${product.exeName}.exe`));
// the shortcuts take their icon from this file: Windows remembers the icon of a program by its path, so after an update they
// would keep showing the one from before the rename (ADR 0013)
copyFileSync(ICON, join(STAGE, 'tagstep.ico'));

step('Prüfung auf persönliche Daten');
const hits = scan(STAGE);
if (hits.length) die(`persönliche Daten im Paket:\n${hits.slice(0, 40).join('\n')}`);
console.log('keine Treffer');

step('Setup (Inno Setup)');
const iss = join(OUT, 'setup.iss');
writeFileSync(iss, `\uFEFF${setupScript({ product, version, stage: STAGE, assets: join(ROOT, 'tools', 'package'), signed: Boolean(SIGNTOOL) })}`);
run(ISCC, ['/Q', `/O${OUT}`, ...(SIGNTOOL ? [`/Slpsign=${SIGNTOOL}`] : []), iss], { stdio: 'inherit' });
rmSync(iss);
const setupName = `${product.name}-Setup-${version}.exe`;
const setup = join(OUT, setupName);
const sum = createHash('sha256').update(readFileSync(setup)).digest('hex');
writeFileSync(`${setup}.sha256`, `${sum}  ${setupName}\n`);

step('Quellcode der MPL-Pakete');
const mplName = mplArchive(version);
const mpl = await buildMplSources({
  root: ROOT,
  version,
  notices: readFileSync(join(APP, 'dist', 'lizenzen.txt'), 'utf8'),
  archive: join(OUT, mplName),
  cache: join(dirname(OUT), 'quellen-cache'), // next to the release folder, as for the Docker base
});
console.log(mpl.map((p) => `${p.name} ${p.version}`).join('\n'));

step('Release-Dateien (ADR 0009)');
// inhalt.json: what was packed, to compare a CI build with a local one; release-info.json: what freigeben checks
writeFileSync(join(OUT, 'inhalt.json'), `${JSON.stringify(contentList(STAGE), null, 1)}\n`);
writeFileSync(
  join(OUT, 'release-info.json'),
  `${JSON.stringify({ version, appId: product.appId, commit, schema: SCHEMA_VERSION, setup: setupName, setupSize: statSync(setup).size, node: process.version }, null, 2)}\n`,
);
writeFileSync(join(OUT, 'SHA256SUMS'), sumsFor(OUT, [setupName, 'release-info.json', 'inhalt.json', mplName]));

step('Signaturen der Programmdateien');
const signatures = authenticode([setup, join(STAGE, `${product.exeName}.exe`), join(STAGE, 'runtime', 'node.exe')]);
for (const s of signatures) console.log(`${s.Status.padEnd(10)} ${s.Subject || '-'}  ${relative(OUT, s.Path)}`);
const node = signatures[2];
if (node.Status !== 'Valid' || !/OpenJS Foundation/.test(node.Subject)) die('node.exe ist nicht gültig von der OpenJS Foundation signiert.');
// without a timestamp a signature ends with the certificate; the uninstaller is checked after an installation (sandbox test)
if (SIGNTOOL && signatures.slice(0, 2).some((s) => s.Status !== 'Valid' || !s.Timestamp))
  die('Signieren war eingeschaltet, aber nicht alle eigenen Programme sind gültig und mit Zeitstempel signiert.');
if (!SIGNTOOL) console.log('Hinweis: Setup und Starter sind unsigniert (Codesignierung zurückgestellt). Smart App Control blockiert sie.');
console.log(`\nfertig: ${setup}\nSHA-256 ${sum}\n${(statSync(setup).size / 1048576).toFixed(1)} MB`);

/** Signs one file with LERNPILOT_SIGNTOOL ($f = quoted file name, as in Inno's SignTool). */
function signFile(file) {
  execFileSync(SIGNTOOL.replaceAll('$f', `"${file}"`), { shell: true, stdio: 'inherit' });
}

/** Authenticode status of files, read through Windows' own Get-AuthenticodeSignature. */
function authenticode(paths) {
  const list = paths.map((p) => `'${p.replace(/'/g, "''")}'`).join(',');
  const ps = `@(${list}) | ForEach-Object { $s = Get-AuthenticodeSignature -LiteralPath $_; [pscustomobject]@{ Path = $_; Status = [string]$s.Status; Subject = [string]$s.SignerCertificate.Subject; Timestamp = [bool]$s.TimeStamperCertificate } } | ConvertTo-Json -Compress`;
  const out = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]);
  return [JSON.parse(out)].flat();
}

/** The app's own files that end up in dist/assets bundled with third-party code, checked before bundling. */
function scanSources() {
  const own = [/[\w.+-]+@[\w-]+\.[a-z]{2,}/i, /\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/, /\b192\.168\.\d{1,3}\.\d{1,3}\b/];
  const hits = [];
  for (const f of run('git', ['ls-files', 'web', 'shared', 'server', 'product.json']).split('\n').filter(Boolean)) {
    if (/\.(png|ico|webp|jpe?g|woff2?)$/i.test(f)) continue;
    const text = withoutNotice(readFileSync(join(ROOT, f), 'utf8'));
    for (const re of own) if (re.test(text)) hits.push(`${f}: ${text.match(re)?.[0]}`);
  }
  return hits;
}
