// Puts a signed release folder on GitHub (ADR 0009). Signing (freigeben.mjs) and publishing are separate, so that the same
// signed files can go to the closed beta first and to the public repository later.
//   node tools/release/veroeffentlichen.mjs <Version> --ordner <Release-Ordner> [--ziel <owner/repo>] [--text <Datei.md>]
//     uploads everything as a draft that only the publisher sees; --text: goes above the signed notes on the release page
//   node tools/release/veroeffentlichen.mjs <Version> --ordner <Release-Ordner> [--ziel <owner/repo>] --freischalten
//     compares the draft with the folder and asks. After the yes it checks everything again, downloads the draft and checks
//     those files too, and only then makes it visible. This cannot be taken back.
// Without --ziel: release.releaseRepository in product.json. Any other target has to be a private repository.
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSums } from '../../server/release.ts';
import { ask, readJson, run, sha256File } from './lib.mjs';
import { checkRelease } from './pruefen.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const fail = (text) => {
  throw new Error(text);
};
const gh = (args) => run('gh', args);
const api = (o, ...args) => JSON.parse(o.gh(['api', ...args]));
const attempt = (fn) => {
  try {
    return fn();
  } catch {
    return undefined;
  }
};

/** The files of a release: everything the signed list names, the list itself and the signatures. Nothing else in the folder. */
export function releaseFiles(dir) {
  const listed = [...parseSums(readFileSync(join(dir, 'SHA256SUMS'), 'utf8')).keys()];
  const manifest = listed.find((f) => /^manifest-(beta|stable)\.json$/.test(f));
  return [...listed, `${manifest}.sig`, 'SHA256SUMS', 'SHA256SUMS.sig'].map((name) => ({
    name,
    size: statSync(join(dir, name)).size,
    digest: `sha256:${sha256File(join(dir, name))}`,
  }));
}

/** What differs between the folder and the files GitHub holds; empty: exactly the same. */
export function differences(files, assets) {
  const there = new Map(assets.map((a) => [a.name, a]));
  const out = files.flatMap(({ name, size, digest }) => {
    const a = there.get(name);
    if (!a) return [`${name} fehlt`];
    if (a.state !== 'uploaded') return [`${name} ist nicht vollständig hochgeladen`];
    return a.size === size && a.digest === digest ? [] : [`${name} hat einen anderen Inhalt`];
  });
  for (const name of there.keys()) if (!files.some((f) => f.name === name)) out.push(`${name} gehört nicht dazu`);
  return out;
}

function compare(files, release, otherwise) {
  const diff = differences(files, release.assets);
  if (diff.length) fail(`${otherwise}:\n  ${diff.join('\n  ')}`);
}

/** The draft of this version, if there is one; throws when the version is already public. */
function findDraft(o) {
  // drafts are only in the list, not under their tag
  const existing = api(o, `repos/${o.repo}/releases?per_page=100`).filter((r) => r.tag_name === `v${o.version}`);
  if (existing.some((r) => !r.draft)) fail(`${o.version} ist in ${o.repo} schon veröffentlicht.`);
  if (existing.length > 1) fail(`In ${o.repo} liegen mehrere Entwürfe zu ${o.version}. Bitte bis auf einen löschen.`);
  return existing[0];
}

/** The commit an annotated or a plain tag leads to. The shorter commits/tags/<name> answered 422 for an existing annotated tag. */
function taggedCommit(o) {
  const { object } = api(o, `repos/${o.repo}/git/ref/tags/v${o.version}`);
  return object.type === 'tag' ? api(o, `repos/${o.repo}/git/tags/${object.sha}`).object.sha : object.sha;
}

/** Everything that has to be right before a file leaves this PC. o: { version, dir, product, repo, gh, now? } */
function prepare(o) {
  const { releaseRepository, sourceRepository } = o.product.release;
  const manifest = checkRelease(o.dir, o.product, o.now);
  if (manifest.version !== o.version) fail(`Der Ordner enthält ${manifest.version}, nicht ${o.version}.`);
  const target = api(o, `repos/${o.repo}`);
  // a renamed account leaves a redirect behind, and its old name is free for anyone
  if (target.full_name !== o.repo) fail(`${o.repo} führt zu ${target.full_name}. Bitte den heutigen Namen angeben.`);
  if (o.repo !== releaseRepository && target.private !== true) fail(`${o.repo} ist öffentlich, aber nicht der Update-Kanal in product.json.`);
  // published files must stay as they were signed and checked; GitHub answers 404 when the setting is off
  if (attempt(() => api(o, `repos/${o.repo}/immutable-releases`))?.enabled !== true)
    fail(`${o.repo}: „Unveränderliche Releases“ ist nicht eingeschaltet oder ließ sich nicht prüfen (Settings, General, Releases).`);
  const fromSource = o.repo === sourceRepository;
  if (fromSource) {
    // without the tag GitHub would create one on whatever main is at that moment
    const tagged = attempt(() => taggedCommit(o));
    if (!tagged) fail(`Das Tag v${o.version} fehlt in ${o.repo}. Erst hochladen: git push origin v${o.version}`);
    if (tagged !== manifest.commit)
      fail(`Das Tag v${o.version} in ${o.repo} zeigt auf ${tagged.slice(0, 12)}, gebaut wurde ${manifest.commit.slice(0, 12)}.`);
  }
  return { manifest, fromSource, files: releaseFiles(o.dir) };
}

/** Uploads the folder as a draft and compares what arrived. */
export function uploadDraft(o) {
  const { manifest, fromSource, files } = prepare(o);
  const old = findDraft(o);
  if (old) fail(`In ${o.repo} liegt schon ein Entwurf zu ${o.version}: ${old.html_url}`);
  o.gh([
    ...['release', 'create', `v${o.version}`, '--repo', o.repo, '--draft', '--title', `${o.product.name} ${o.version}`],
    ...['--notes', o.text ? `${o.text.trim()}\n\n${manifest.notes}` : manifest.notes],
    ...(fromSource ? ['--verify-tag'] : []),
    ...(manifest.channel === 'beta' ? ['--prerelease'] : []),
    ...files.map((f) => join(o.dir, f.name)),
  ]);
  const draft = findDraft(o) ?? fail('Der Entwurf ist bei GitHub nicht zu finden.');
  compare(files, draft, 'Der Entwurf stimmt nicht mit dem Ordner überein. Bitte bei GitHub löschen und neu hochladen');
  return { files, url: draft.html_url };
}

/** The draft, when everything about it and the folder is right at this moment. */
function readyDraft(o) {
  const { manifest, files } = prepare(o);
  const draft = findDraft(o) ?? fail(`In ${o.repo} liegt kein Entwurf zu ${o.version}. Erst ohne --freischalten hochladen.`);
  if (draft.prerelease !== (manifest.channel === 'beta')) fail('Die Angabe „Pre-release“ im Entwurf passt nicht zum Kanal.');
  compare(files, draft, 'Der Entwurf stimmt nicht mit dem Ordner überein, nichts veröffentlicht');
  return { manifest, files, draft };
}

/** Downloads the draft and checks what arrives: signatures, sums, and that it is what lies in the folder. */
function checkDownload(o, files) {
  const dir = mkdtempSync(join(tmpdir(), 'tagstep-entwurf-'));
  try {
    o.gh(['release', 'download', `v${o.version}`, '--repo', o.repo, '--dir', dir]);
    checkRelease(dir, o.product, o.now);
    if (!same(releaseFiles(dir), files)) fail('andere Dateien als im Ordner');
  } catch (e) {
    fail(`Die von GitHub geladenen Dateien sind nicht in Ordnung, nichts veröffentlicht: ${e.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Checks the draft, waits for confirm(), checks again from scratch and makes it visible; then returns its address. */
export async function publishDraft(o) {
  const asked = readyDraft(o);
  if (!(await o.confirm({ manifest: asked.manifest, files: asked.files, url: asked.draft.html_url }))) return undefined;
  // the question may have waited for hours: what goes out is checked now, and is what the yes was given for
  const { files, draft } = readyDraft(o);
  if (draft.id !== asked.draft.id || !same(files, asked.files)) fail('Ordner oder Entwurf haben sich seit der Frage geändert, nichts veröffentlicht.');
  checkDownload(o, files);
  const done = api(o, '-X', 'PATCH', `repos/${o.repo}/releases/${draft.id}`, '-F', 'draft=false');
  compare(files, done, 'Veröffentlicht, aber GitHub nennt jetzt andere Dateien. Bitte sofort prüfen');
  return done.html_url;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  try {
    const version = args[0];
    if (!version || version.startsWith('--') || !opt('--ordner')) fail('Version und --ordner angeben (siehe Kopf der Datei).');
    const product = readJson(join(ROOT, 'product.json'));
    const repo = opt('--ziel') ?? product.release.releaseRepository;
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) fail(`Kein Ziel: ${repo}. In product.json steht release.releaseRepository, sonst --ziel angeben.`);
    const o = { version, dir: resolve(opt('--ordner')), product, repo, gh };
    if (args.includes('--freischalten')) {
      const confirm = async ({ manifest, files, url }) => {
        console.log(`Entwurf ${url}\nstimmt mit dem Ordner überein (${files.length} Dateien, Freigabe ${manifest.sequence}, gültig bis ${manifest.expires.slice(0, 10)}).`);
        return (await ask(`${product.name} ${version} jetzt in ${repo} veröffentlichen? Das lässt sich nicht zurücknehmen. (ja/nein) `)) === 'ja';
      };
      const url = await publishDraft({ ...o, confirm });
      console.log(url ? `Nach dem Ja noch einmal geprüft, auch die von GitHub geladenen Dateien.\nVeröffentlicht: ${url}` : 'Nicht veröffentlicht. Der Entwurf bleibt liegen.');
    } else {
      const text = opt('--text') ? readFileSync(opt('--text'), 'utf8') : undefined;
      const { files, url } = uploadDraft({ ...o, text });
      console.log(`Entwurf angelegt und verglichen (${files.length} Dateien): ${url}\nNoch nicht sichtbar. Veröffentlichen: derselbe Aufruf mit --freischalten.`);
    }
  } catch (e) {
    console.error(`\nABBRUCH: ${e.message}`);
    process.exit(1);
  }
}
