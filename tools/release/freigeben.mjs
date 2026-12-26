// Release approval on the publisher's PC (ADR 0009). Checks what CI built, then signs the channel manifest and SHA256SUMS.
//   node tools/release/freigeben.mjs <Version> --ordner <Release-Ordner> --schluessel <Schlüsseldatei>
//        --sandbox <ergebnis.txt> [--vorher <Ordner der letzten Freigabe>] [--sequenz N --migration ja|nein]
//        [--vergleich <inhalt.json eines lokalen Builds>] [--docker sha256:<digest>] [--tage 180]
//        [--herausgeber <Name im Windows-Zertifikat>]   (only for packages with a Windows code signature)
// The release folder holds what tools/package/build.mjs (locally or in CI) wrote: the setup, release-info.json,
// inhalt.json, SHA256SUMS. Nothing is uploaded here, that is tools/release/veroeffentlichen.mjs.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { channelOf, compareContents, compareVersions, parseSums, verifyDetached, verifyManifest } from '../../server/release.ts';
import { askHidden, changelogSection, decryptKey, readJson, run, sha256File, signDetached, sumsFor } from './lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** The Starter is built with csc on each machine and is not byte-identical; everything else must be. */
export const NOT_REPRODUCIBLE = ['LernPilot.exe'];
export const OPEN = 'OFFEN';
/** How long an approval may be offered. Long enough that a quiet half year does not end updates, and never open-ended. */
export const MAX_DAYS = 180;

const fail = (text) => {
  throw new Error(text);
};

/**
 * Windows signatures the install test found on the setup and the installed programs. Without a publisher none may be
 * signed: a package signed with a test certificate must never become a release.
 */
export function checkWindowsSignatures(log, files, publisher) {
  const found = new Map([...log.matchAll(/ SIGNATUR (.+?) \| (\w+) \| (.+?) \| (\S+)\s*$/gm)].map(([, file, ...rest]) => [file, rest]));
  for (const file of files) {
    const [status, by, time] = found.get(file) ?? fail(`Der Sandbox-Test nennt keine Windows-Signatur zu ${file}.`);
    if (!publisher && status !== 'NotSigned') fail(`${file} trägt eine Windows-Signatur (${by}), aber --herausgeber fehlt.`);
    if (publisher && (status !== 'Valid' || by !== publisher || time !== 'Zeitstempel'))
      fail(`${file}: Windows-Signatur ${status}, Herausgeber ${by}, ${time}. Nötig ist eine gültige von ${publisher} mit Zeitstempel.`);
  }
}

/**
 * Checks the build and writes manifest-<channel>.json(.sig), SHA256SUMS(.sig) into dir. Throws on the first problem;
 * then nothing signed is written.
 */
export function prepareRelease(o) {
  const { version, dir, product, privateKey, keyFile, now = new Date() } = o;
  const channel = channelOf(version) ?? fail(`${version} gehört zu keinem Kanal (nur x.y.z oder x.y.z-beta.N).`);
  const keys = product.release.keys;
  if (!keys.some((k) => k.id === keyFile.keyId && k.publicKey === keyFile.publicKey))
    fail(`Schlüssel ${keyFile.keyId} ist nicht in product.json eingetragen; die App könnte die Signatur nicht prüfen.`);

  const info = readJson(join(dir, 'release-info.json'));
  if (info.version !== version) fail(`release-info.json nennt ${info.version}, nicht ${version}.`);
  if (info.appId !== product.appId) fail('release-info.json gehört zu einem anderen Produkt.');
  if (!/^[0-9a-f]{40}$/.test(info.commit)) fail('release-info.json ohne vollständigen Commit.');
  if (o.tagCommit !== info.commit) fail(`Der Build stammt von ${info.commit.slice(0, 12)}, das Tag v${version} zeigt auf ${String(o.tagCommit).slice(0, 12)}.`);

  const setup = info.setup;
  const sums = parseSums(readFileSync(join(dir, 'SHA256SUMS'), 'utf8'));
  for (const f of [setup, 'release-info.json', 'inhalt.json']) if (!sums.has(f)) fail(`${f} fehlt in SHA256SUMS.`);
  // everything the build listed (setup, Docker archives, compose file) is checked and stays in the signed list
  for (const [f, sum] of sums) if (sha256File(join(dir, f)) !== sum) fail(`${f}: Prüfsumme stimmt nicht mit SHA256SUMS überein.`);
  // the Alpine base holds GPL and LGPL packages: no image without their sources in the same release (ADR 0008)
  const sources = `lernpilot-${version}-docker-quellen.tar`;
  if ([...sums.keys()].some((f) => /-(amd64|arm64)\.tar$/.test(f)) && !sums.has(sources))
    fail(`Docker-Abbild ohne ${sources} (Quellcode der GPL-Pakete, tools/package/docker.mjs).`);
  // setup and images bundle MPL-2.0 packages: their source goes with every release (tools/package/build.mjs)
  const mpl = `lernpilot-${version}-mpl-quellen.tar`;
  if (!sums.has(mpl)) fail(`${mpl} fehlt (Quellcode der MPL-Pakete, tools/package/build.mjs).`);
  const setupSha = sums.get(setup);

  const log = readFileSync(o.sandboxLog, 'utf8');
  if (!log.includes(`PAKET ${setup} SHA256 ${setupSha}`))
    fail('Das Sandbox-Ergebnis gehört nicht zu genau diesem Setup (Prüfsumme fehlt oder weicht ab).');
  if (!/FERTIG, Fehler: 0\s*$/.test(log.trim())) fail('Der Sandbox-Test ist nicht fehlerfrei durchgelaufen.');
  checkWindowsSignatures(log, [setup, 'LernPilot.exe', 'unins000.exe'], o.publisher);

  if (o.compareWith) {
    const diff = compareContents(readJson(join(dir, 'inhalt.json')), o.compareWith, NOT_REPRODUCIBLE);
    if (diff.length) fail(`Inhalt weicht vom lokalen Build ab:\n${diff.slice(0, 20).join('\n')}`);
  }

  const notes = changelogSection(o.changelog, version);
  if (!notes) fail(`CHANGELOG.md hat keinen Abschnitt „## [${version}]“.`);

  let sequence = o.sequence;
  let migration = o.migration;
  let lastSequence;
  if (o.previous) {
    const prev = verifyManifest(o.previous.bytes, o.previous.sig, { keys, appId: product.appId, channel, now: new Date(o.previous.checkedAt ?? now) });
    if (compareVersions(version, prev.version) <= 0) fail(`${version} ist nicht neuer als die letzte Freigabe ${prev.version}.`);
    lastSequence = prev.sequence;
    sequence = prev.sequence + 1;
    migration = info.schema !== prev.schema;
  }
  if (!Number.isInteger(sequence) || sequence < 1) fail('Ohne --vorher sind --sequenz und --migration Pflicht (erste Freigabe im Kanal).');
  if (typeof migration !== 'boolean') fail('--migration ja oder nein angeben.');

  let docker;
  if (o.dockerDigest) {
    if (product.release.image === OPEN) fail('product.json release.image ist noch OFFEN.');
    if (!/^sha256:[0-9a-f]{64}$/.test(o.dockerDigest)) fail('--docker erwartet sha256:<64 Hexzeichen>.');
    docker = { image: product.release.image, tag: version, digest: o.dockerDigest };
  }

  const days = o.days ?? MAX_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) fail(`--tage: eine ganze Zahl von 1 bis ${MAX_DAYS}.`);
  const released = new Date(now);
  const manifest = {
    format: 1,
    appId: product.appId,
    channel,
    sequence,
    version,
    commit: info.commit,
    schema: info.schema,
    migration,
    released: released.toISOString(),
    expires: new Date(released.getTime() + days * 86_400_000).toISOString(),
    ...(o.minFrom ? { minFrom: o.minFrom } : {}),
    notes,
    windows: { file: setup, size: info.setupSize, sha256: setupSha },
    ...(docker ? { docker } : {}),
  };
  const name = `manifest-${channel}.json`;
  const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  const sig = signDetached(bytes, privateKey, keyFile.keyId);
  // check the result exactly as the app will, before anything is written
  verifyManifest(bytes, sig, { keys, appId: product.appId, channel, lastSequence, now: released });
  writeFileSync(join(dir, name), bytes);
  writeFileSync(join(dir, `${name}.sig`), sig);
  const listed = [...sums.keys()];
  const sumsText = sumsFor(dir, [...listed, name]);
  const sumsSig = signDetached(Buffer.from(sumsText), privateKey, keyFile.keyId);
  verifyDetached(Buffer.from(sumsText), sumsSig, keys);
  writeFileSync(join(dir, 'SHA256SUMS'), sumsText);
  writeFileSync(join(dir, 'SHA256SUMS.sig'), sumsSig);
  return { manifest, files: [...listed, name, `${name}.sig`, 'SHA256SUMS', 'SHA256SUMS.sig'] };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (n) => {
    const i = args.indexOf(n);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const version = args[0];
  const need = (n) => opt(n) ?? (console.error(`ABBRUCH: ${n} fehlt (siehe Kopf der Datei).`), process.exit(1));
  try {
    if (!version || version.startsWith('--')) fail('Version als erstes Argument angeben.');
    if (args.includes('--hochladen')) fail('Hochladen ist ein eigener Schritt: tools/release/veroeffentlichen.mjs.');
    const dir = resolve(need('--ordner'));
    const product = readJson(join(ROOT, 'product.json'));
    const keyFile = readJson(need('--schluessel'));
    const tagCommit = run('git', ['rev-parse', `v${version}^{commit}`], { cwd: ROOT }).trim();
    const prevDir = opt('--vorher');
    const previous = prevDir
      ? (() => {
          const ch = channelOf(version);
          const f = join(resolve(prevDir), `manifest-${ch}.json`);
          if (!existsSync(f)) fail(`${f} fehlt.`);
          const prevBytes = readFileSync(f);
          // the previous manifest may have expired since; its signature and data still count
          return { bytes: prevBytes, sig: readFileSync(`${f}.sig`, 'utf8'), checkedAt: JSON.parse(prevBytes.toString()).released };
        })()
      : undefined;
    const m = opt('--migration');
    if (m && !['ja', 'nein'].includes(m)) fail('--migration ja oder nein.');
    const privateKey = decryptKey(keyFile, await askHidden(`Passphrase für ${keyFile.role}-Schlüssel ${keyFile.keyId}: `));
    const result = prepareRelease({
      version,
      dir,
      product,
      privateKey,
      keyFile,
      tagCommit,
      sandboxLog: need('--sandbox'),
      compareWith: opt('--vergleich') ? readJson(opt('--vergleich')) : undefined,
      changelog: readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8'),
      previous,
      sequence: opt('--sequenz') ? Number(opt('--sequenz')) : undefined,
      migration: m ? m === 'ja' : undefined,
      dockerDigest: opt('--docker'),
      publisher: opt('--herausgeber'),
      days: opt('--tage') ? Number(opt('--tage')) : undefined,
    });
    const { manifest } = result;
    console.log(`\nFreigabe vorbereitet: ${manifest.version} (Kanal ${manifest.channel}, Freigabe ${manifest.sequence}, gültig bis ${manifest.expires.slice(0, 10)})`);
    console.log(`Dateien in ${dir}:\n  ${result.files.join('\n  ')}`);
    console.log('\nNichts hochgeladen. Prüfen: tools/release/pruefen.mjs, hochladen: tools/release/veroeffentlichen.mjs.');
  } catch (e) {
    console.error(`\nABBRUCH: ${e.message}`);
    process.exit(1);
  }
}
