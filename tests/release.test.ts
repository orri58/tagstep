// Signed release manifests (ADR 0009): version order, channels, signature and every rejection reason.
import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  type Channel,
  channelOf,
  compareContents,
  compareVersions,
  keyId,
  type Manifest,
  parseSums,
  type ReleaseKey,
  verifyManifest,
} from '../server/release.ts';
// @ts-expect-error plain JS module of the release tools
import { changelogSection, decryptKey, encryptKey, newKeyPair, signDetached } from '../tools/release/lib.mjs';

const NOW = new Date('2026-12-17T12:00:00Z');
const FAST = { N: 2 ** 10, r: 8, p: 1, maxmem: 32 * 1024 * 1024 }; // test-only scrypt cost

function pair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x as string, 'base64url').toString('base64');
  return { privateKey, key: { id: keyId(raw), role: 'release', publicKey: raw } as ReleaseKey };
}

function manifest(over: Partial<Manifest> = {}): Manifest {
  return {
    format: 1,
    appId: 'APP',
    channel: 'beta',
    sequence: 3,
    version: '0.7.0-beta.2',
    commit: 'a'.repeat(40),
    schema: 9,
    migration: false,
    released: '2026-12-17T10:00:00Z',
    expires: '2027-03-17T10:00:00Z',
    notes: '- Neu',
    windows: { file: 'LernPilot-Setup-0.7.0-beta.2.exe', size: 1234, sha256: 'b'.repeat(64) },
    ...over,
  };
}

const opts = (keys: ReleaseKey[], channel: Channel = 'beta', lastSequence?: number) => ({
  keys,
  appId: 'APP',
  channel,
  lastSequence,
  now: NOW,
});

function signed(m: Manifest, privateKey = pair().privateKey, id = 'x') {
  const bytes = Buffer.from(`${JSON.stringify(m, null, 2)}\n`);
  return { bytes, sig: JSON.stringify({ keyId: id, signature: sign(null, bytes, privateKey).toString('base64') }) };
}

describe('versions', () => {
  it('orders per SemVer, a release above its pre-releases', () => {
    const sorted = ['0.7.0', '0.7.0-beta.10', '0.6.0', '0.7.0-beta.2', '0.7.0-alpha', '1.0.0'].sort(compareVersions);
    expect(sorted).toEqual(['0.6.0', '0.7.0-alpha', '0.7.0-beta.2', '0.7.0-beta.10', '0.7.0', '1.0.0']);
    expect(compareVersions('0.7.0+build.5', '0.7.0')).toBe(0);
  });
  it('rejects malformed versions', () => {
    for (const v of ['0.7', '07.0.0', '0.7.0-', 'v0.7.0']) expect(() => compareVersions(v, '0.7.0')).toThrow();
  });
  it('maps versions to channels; dev builds belong to none', () => {
    expect(channelOf('0.7.0')).toBe('stable');
    expect(channelOf('0.7.0-beta.3')).toBe('beta');
    expect(channelOf('0.7.0-beta.0')).toBeNull();
    expect(channelOf('0.7.0-dev.20261217')).toBeNull();
    expect(channelOf('0.7.0-beta.3.1')).toBeNull();
  });
});

describe('verifyManifest', () => {
  const { privateKey, key } = pair();
  const ok = () => signed(manifest(), privateKey, key.id);

  it('accepts a correctly signed manifest', () => {
    const { bytes, sig } = ok();
    expect(verifyManifest(bytes, sig, opts([key], 'beta', 2)).version).toBe('0.7.0-beta.2');
  });

  it('rejects one changed byte', () => {
    const { bytes, sig } = ok();
    const changed = Buffer.from(bytes.toString().replace('"size": 1234', '"size": 1235'));
    expect(() => verifyManifest(changed, sig, opts([key]))).toThrow(/Signatur ungültig/);
  });

  it('rejects a signature by another key under a known id', () => {
    const { bytes, sig } = signed(manifest(), pair().privateKey, key.id);
    expect(() => verifyManifest(bytes, sig, opts([key]))).toThrow(/Signatur ungültig/);
  });

  it('rejects unknown keys and keys whose id does not match', () => {
    const { bytes, sig } = ok();
    expect(() => verifyManifest(bytes, sig, opts([]))).toThrow(/Unbekannter/);
    expect(() => verifyManifest(bytes, sig, opts([{ ...key, publicKey: pair().key.publicKey }]))).toThrow(
      /passt nicht/,
    );
  });

  it('accepts the emergency key next to the release key', () => {
    const notfall = pair();
    const { bytes, sig } = signed(manifest(), notfall.privateKey, notfall.key.id);
    expect(verifyManifest(bytes, sig, opts([key, { ...notfall.key, role: 'notfall' }])).sequence).toBe(3);
  });

  const reject = (over: Partial<Manifest>, why: RegExp, channel: Channel = 'beta', last?: number) => {
    const { bytes, sig } = signed(manifest(over), privateKey, key.id);
    expect(() => verifyManifest(bytes, sig, opts([key], channel, last))).toThrow(why);
  };
  it('rejects wrong product, channel and version/channel mismatch', () => {
    reject({ appId: 'OTHER' }, /anderen Produkt/);
    reject({}, /Kanal beta statt stable/, 'stable');
    reject({ version: '0.7.0' }, /passt nicht zum Kanal/);
    reject({ version: '0.7.0-dev.1' }, /passt nicht zum Kanal/);
  });
  it('rejects stale, expired and future manifests', () => {
    reject({ sequence: 2 }, /veraltet/, 'beta', 2);
    reject({ released: '2026-09-01T00:00:00Z', expires: '2026-12-01T00:00:00Z' }, /abgelaufen/);
    reject({ released: '2027-01-01T00:00:00Z', expires: '2027-02-01T00:00:00Z' }, /Zukunft/);
  });
  it('rejects broken package data', () => {
    reject({ windows: { file: '..\\evil.exe', size: 1, sha256: 'b'.repeat(64) } }, /Windows-Paket/);
    reject({ windows: { file: 'a.exe', size: 1, sha256: 'B'.repeat(64) } }, /Windows-Paket/);
    reject({ docker: { image: 'ghcr.io/x/y', tag: '0.7.0-beta.1', digest: `sha256:${'c'.repeat(64)}` } }, /Docker/);
    reject({ commit: 'abc' }, /Commit/);
  });
  it('rejects garbage signature files', () => {
    const { bytes } = ok();
    expect(() => verifyManifest(bytes, 'nope', opts([key]))).toThrow(/kein gültiges JSON/);
    expect(() => verifyManifest(bytes, '{}', opts([key]))).toThrow(/unvollständig/);
  });
});

describe('key files', () => {
  it('round-trips with the passphrase and signs verifiably', () => {
    const { privateKey, publicKey, id } = newKeyPair();
    const file = encryptKey(privateKey, 'richtig-lange-passphrase', 'release', FAST);
    expect(file.keyId).toBe(id);
    expect(JSON.stringify(file)).not.toContain(
      privateKey.export({ format: 'pem', type: 'pkcs8' }).toString().slice(30, 60),
    );
    const back = decryptKey(file, 'richtig-lange-passphrase');
    const bytes = Buffer.from(`${JSON.stringify(manifest(), null, 2)}\n`);
    const sig = signDetached(bytes, back, id);
    expect(verifyManifest(bytes, sig, opts([{ id, role: 'release', publicKey }])).version).toBe('0.7.0-beta.2');
  });
  it('fails on a wrong passphrase, a changed byte or a swapped role', () => {
    const file = encryptKey(newKeyPair().privateKey, 'richtig-lange-passphrase', 'release', FAST);
    expect(() => decryptKey(file, 'falsch-lange-passphrase!')).toThrow(/Passphrase falsch/);
    const data = Buffer.from(file.data, 'base64');
    data[5] ^= 1;
    expect(() => decryptKey({ ...file, data: data.toString('base64') }, 'richtig-lange-passphrase')).toThrow(
      /Passphrase falsch/,
    );
    expect(() => decryptKey({ ...file, role: 'notfall' }, 'richtig-lange-passphrase')).toThrow(/Passphrase falsch/);
  });
  it('refuses short passphrases', () => {
    expect(() => encryptKey(newKeyPair().privateKey, 'kurz', 'release', FAST)).toThrow(/zu kurz/);
  });
});

describe('sums, contents, changelog', () => {
  it('parses sha256sum output and rejects paths and duplicates', () => {
    const h = 'd'.repeat(64);
    expect(parseSums(`${h}  a.exe\n${h} *b.json\n`).get('b.json')).toBe(h);
    expect(() => parseSums(`${h}  ../a.exe`)).toThrow();
    expect(() => parseSums(`${h}  a.exe\n${h}  a.exe`)).toThrow(/Doppelt/);
    expect(() => parseSums('zz  a.exe')).toThrow();
  });
  it('lists content differences, ignoring named files', () => {
    const a = [
      { path: 'app/x.js', size: 1, sha256: '1' },
      { path: 'LernPilot.exe', size: 1, sha256: '2' },
      { path: 'app/only-a.js', size: 1, sha256: '3' },
    ];
    const b = [
      { path: 'app/x.js', size: 1, sha256: '9' },
      { path: 'LernPilot.exe', size: 1, sha256: '8' },
      { path: 'app/only-b.js', size: 1, sha256: '3' },
    ];
    expect(compareContents(a, b, ['LernPilot.exe'])).toEqual([
      'nur in A: app/only-a.js',
      'nur in B: app/only-b.js',
      'verschieden: app/x.js',
    ]);
  });
  it('cuts one version out of the changelog', () => {
    const text = '# Änderungen\n\n## [0.7.0-beta.2] – 2026-12-17\n\n- Neu\n- Besser\n\n## [0.7.0-beta.1]\n\n- Alt\n';
    expect(changelogSection(text, '0.7.0-beta.2')).toBe('- Neu\n- Besser');
    expect(changelogSection(text, '0.9.0')).toBe('');
  });
});

// ---- approval and check of a whole release folder (tools/release/freigeben.mjs, pruefen.mjs) ----
import { mkdtempSync, readFileSync as readFile, writeFileSync as write } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
// @ts-expect-error plain JS module of the release tools
import { prepareRelease } from '../tools/release/freigeben.mjs';
// @ts-expect-error plain JS module of the release tools
import { sha256File, sumsFor } from '../tools/release/lib.mjs';
// @ts-expect-error plain JS module of the release tools
import { checkRelease } from '../tools/release/pruefen.mjs';
// @ts-expect-error plain JS module of the release tools
import { publishDraft, uploadDraft } from '../tools/release/veroeffentlichen.mjs';

describe('release folder', () => {
  const COMMIT = 'c'.repeat(40);
  const setupName = 'LernPilot-Setup-0.7.0-beta.2.exe';
  const k = newKeyPair();
  const keyFile = encryptKey(k.privateKey, 'richtig-lange-passphrase', 'release', FAST);
  const product = {
    appId: 'APP',
    release: { image: 'OFFEN', keys: [{ id: k.id, role: 'release', publicKey: k.publicKey }] },
  };
  const changelog = '## [0.7.0-beta.2]\n\n- Neu\n';
  /** What the install test in the sandbox writes about the Windows signatures. */
  const signatures = (setup: string, found = 'NotSigned | - | -') =>
    [setup, 'LernPilot.exe', 'unins000.exe'].map((f) => `10:01:00 SIGNATUR ${f} | ${found}\n`).join('');

  function folder(version = '0.7.0-beta.2', schema = 9) {
    const dir = mkdtempSync(join(tmpdir(), 'lp-release-'));
    const setup = `LernPilot-Setup-${version}.exe`;
    write(join(dir, setup), `setup ${version}`);
    write(
      join(dir, 'release-info.json'),
      JSON.stringify({ version, appId: 'APP', commit: COMMIT, schema, setup, setupSize: `setup ${version}`.length }),
    );
    write(join(dir, 'inhalt.json'), JSON.stringify([{ path: 'app/a.js', size: 1, sha256: '1' }]));
    write(join(dir, `lernpilot-${version}-arm64.tar`), 'image');
    write(join(dir, `lernpilot-${version}-docker-quellen.tar`), 'quellen');
    write(join(dir, `lernpilot-${version}-mpl-quellen.tar`), 'mpl');
    write(
      join(dir, 'SHA256SUMS'),
      sumsFor(dir, [
        setup,
        'release-info.json',
        'inhalt.json',
        `lernpilot-${version}-arm64.tar`,
        `lernpilot-${version}-docker-quellen.tar`,
        `lernpilot-${version}-mpl-quellen.tar`,
      ]),
    );
    write(
      join(dir, 'ergebnis.txt'),
      `10:00:00 PAKET ${setup} SHA256 ${sha256File(join(dir, setup))}\n${signatures(setup)}10:05:00 FERTIG, Fehler: 0\n`,
    );
    return dir;
  }
  const base = (dir: string, over = {}) => ({
    version: '0.7.0-beta.2',
    dir,
    product,
    keyFile,
    privateKey: k.privateKey,
    tagCommit: COMMIT,
    sandboxLog: join(dir, 'ergebnis.txt'),
    changelog,
    sequence: 1,
    migration: false,
    now: NOW,
    ...over,
  });

  it('approves, and the check accepts exactly what was approved', () => {
    const dir = folder();
    const { manifest: m } = prepareRelease(base(dir));
    expect(m.windows.file).toBe(setupName);
    expect(m.notes).toBe('- Neu');
    expect(checkRelease(dir, product, NOW).sequence).toBe(1);
    expect(readFile(join(dir, 'SHA256SUMS'), 'utf8')).toContain('lernpilot-0.7.0-beta.2-arm64.tar');
    write(join(dir, 'lernpilot-0.7.0-beta.2-arm64.tar'), 'anderes image');
    expect(() => checkRelease(dir, product, NOW)).toThrow(/arm64.tar: Prüfsumme falsch/);
  });

  it('takes Windows signatures only from the named publisher, with a timestamp and on all three programs', () => {
    const attempt = (lines: string, publisher?: string) => {
      const dir = folder();
      const file = join(dir, 'ergebnis.txt');
      write(file, readFile(file, 'utf8').replace(signatures(setupName), lines));
      return () => prepareRelease(base(dir, { publisher }));
    };
    const valid = signatures(setupName, 'Valid | Muster GmbH | Zeitstempel');
    const uninstaller = 'unins000.exe | Valid | Muster GmbH | Zeitstempel';
    expect(attempt(valid, 'Muster GmbH')).not.toThrow();
    expect(attempt(valid)).toThrow(/trägt eine Windows-Signatur \(Muster GmbH\)/);
    expect(attempt(signatures(setupName, 'UnknownError | Testzertifikat | -'))).toThrow(/Testzertifikat/);
    expect(attempt(signatures(setupName), 'Muster GmbH')).toThrow(/NotSigned/);
    expect(attempt(valid, 'Andere GmbH')).toThrow(/Herausgeber Muster GmbH/);
    expect(attempt(valid.replace(uninstaller, 'unins000.exe | Valid | Muster GmbH | -'), 'Muster GmbH')).toThrow(
      /unins000/,
    );
    expect(attempt(valid.replace(/.*unins000.*\n/, ''), 'Muster GmbH')).toThrow(/keine Windows-Signatur zu unins000/);
  });

  it('refuses before signing when something does not fit', () => {
    const cases: [object, RegExp, ((d: string) => void)?][] = [
      [{ tagCommit: 'd'.repeat(40) }, /Tag/],
      [{ changelog: '## [0.6.0]\n- x' }, /CHANGELOG/],
      [
        {},
        /Sandbox-Ergebnis gehört nicht/,
        (d) => write(join(d, 'ergebnis.txt'), 'PAKET x SHA256 y\nFERTIG, Fehler: 0'),
      ],
      [
        {},
        /nicht fehlerfrei/,
        (d) =>
          write(
            join(d, 'ergebnis.txt'),
            `${readFile(join(d, 'ergebnis.txt'), 'utf8').replace('Fehler: 0', 'Fehler: 2')}`,
          ),
      ],
      [{}, /Prüfsumme stimmt nicht/, (d) => write(join(d, 'inhalt.json'), '[]')],
      [{}, /arm64.tar: Prüfsumme stimmt nicht/, (d) => write(join(d, 'lernpilot-0.7.0-beta.2-arm64.tar'), 'x')],
      [
        {},
        /Docker-Abbild ohne lernpilot-0.7.0-beta.2-docker-quellen.tar/,
        (d) =>
          write(
            join(d, 'SHA256SUMS'),
            sumsFor(d, [
              setupName,
              'release-info.json',
              'inhalt.json',
              'lernpilot-0.7.0-beta.2-arm64.tar',
              'lernpilot-0.7.0-beta.2-mpl-quellen.tar',
            ]),
          ),
      ],
      [
        {},
        /lernpilot-0.7.0-beta.2-mpl-quellen.tar fehlt/,
        (d) =>
          write(
            join(d, 'SHA256SUMS'),
            sumsFor(d, [
              setupName,
              'release-info.json',
              'inhalt.json',
              'lernpilot-0.7.0-beta.2-arm64.tar',
              'lernpilot-0.7.0-beta.2-docker-quellen.tar',
            ]),
          ),
      ],
      [{ compareWith: [{ path: 'app/a.js', size: 1, sha256: '2' }] }, /verschieden: app\/a.js/],
      [{ keyFile: { ...keyFile, keyId: 'ffffffffffffffff' } }, /nicht in product.json/],
      [{ sequence: undefined }, /--sequenz/],
      [{ dockerDigest: `sha256:${'e'.repeat(64)}` }, /release.image ist noch OFFEN/],
      [{ version: '0.7.0-dev.1' }, /keinem Kanal/],
    ];
    for (const [over, why, prep] of cases) {
      const dir = folder();
      prep?.(dir);
      expect(() => prepareRelease(base(dir, over)), String(why)).toThrow(why);
      expect(() => readFile(join(dir, 'manifest-beta.json')), String(why)).toThrow();
    }
  });

  it('continues from the previous release: next sequence, migration from the schema, newer version only', () => {
    const first = folder('0.7.0-beta.2', 9);
    prepareRelease(base(first));
    const previous = {
      bytes: readFile(join(first, 'manifest-beta.json')),
      sig: readFile(join(first, 'manifest-beta.json.sig'), 'utf8'),
    };
    const next = folder('0.7.0-beta.3', 10);
    const { manifest: m } = prepareRelease(
      base(next, {
        version: '0.7.0-beta.3',
        previous,
        sequence: undefined,
        migration: undefined,
        changelog: '## [0.7.0-beta.3]\n- b',
      }),
    );
    expect([m.sequence, m.migration]).toEqual([2, true]);
    const older = folder('0.7.0-beta.1', 9);
    expect(() =>
      prepareRelease(base(older, { version: '0.7.0-beta.1', previous, changelog: '## [0.7.0-beta.1]\n- a' })),
    ).toThrow(/nicht neuer/);
  });

  it('is valid for 180 days, and never longer', () => {
    const days = (over = {}) => {
      const m = prepareRelease(base(folder(), over)).manifest;
      return (Date.parse(m.expires) - Date.parse(m.released)) / 86_400_000;
    };
    expect([days(), days({ days: 30 })]).toEqual([180, 30]);
    for (const n of [0, 181, 1.5, Number.NaN]) expect(() => days({ days: n }), String(n)).toThrow(/1 bis 180/);
  });

  describe('publishing', () => {
    type Asset = { name: string; size: number; digest: string; state: string };
    type Release = {
      id: number;
      tag_name: string;
      draft: boolean;
      prerelease: boolean;
      html_url: string;
      assets: Asset[];
    };
    const VERSION = '0.7.0-beta.2';
    const TAG_OBJECT = 'e'.repeat(40);
    const channel = {
      ...product,
      name: 'Tagstep',
      release: { ...product.release, sourceRepository: 'beispiel/quelle', releaseRepository: 'beispiel/quelle' },
    };

    /** GitHub as `gh` shows it: one repository, its tag and its releases. */
    class Hub {
      info = { full_name: 'beispiel/quelle', private: false };
      immutable = true;
      tag: string | undefined = COMMIT;
      annotated = true;
      releases: Release[] = [];
      /** what a download delivers, by name */
      stored = new Map<string, Buffer>();
      calls: string[] = [];
      gh = (args: string[]): string => {
        this.calls.push(args.join(' '));
        if (args[0] === 'release') return args[1] === 'download' ? this.download(args) : this.create(args);
        const path = args.find((a) => a.startsWith('repos/')) ?? '';
        if (args.includes('PATCH')) {
          const r = this.releases.find((x) => path.endsWith(`/releases/${x.id}`)) as Release;
          r.draft = false;
          return JSON.stringify(r);
        }
        if (path.endsWith('/immutable-releases')) return this.answer(this.immutable && { enabled: true });
        if (path.includes('/git/ref/tags/'))
          return this.answer(
            this.tag && {
              object: this.annotated ? { type: 'tag', sha: TAG_OBJECT } : { type: 'commit', sha: this.tag },
            },
          );
        if (path.endsWith(`/git/tags/${TAG_OBJECT}`)) return this.answer({ object: { type: 'commit', sha: this.tag } });
        if (path.includes('/releases?')) return JSON.stringify(this.releases);
        return JSON.stringify(this.info);
      };
      private answer(value: unknown): string {
        if (!value) throw new Error('gh: Not Found (HTTP 404)');
        return JSON.stringify(value);
      }
      private download(args: string[]): string {
        const dir = args[args.indexOf('--dir') + 1] as string;
        for (const [name, bytes] of this.stored) write(join(dir, name), bytes);
        return '';
      }
      private create(args: string[]): string {
        const assets = args
          .filter((a) => a.startsWith(tmpdir()))
          .map((file) => ({
            name: basename(file),
            size: readFile(file).length,
            digest: `sha256:${sha256File(file)}`,
            state: 'uploaded',
          }));
        for (const file of args.filter((a) => a.startsWith(tmpdir()))) this.stored.set(basename(file), readFile(file));
        const id = this.releases.length + 1;
        const prerelease = args.includes('--prerelease');
        this.releases.push({
          id,
          tag_name: args[2],
          draft: args.includes('--draft'),
          prerelease,
          html_url: `u/${id}`,
          assets,
        });
        return '';
      }
    }
    const signedFolder = () => {
      const dir = folder();
      prepareRelease(base(dir));
      return dir;
    };
    const order = (hub: Hub, dir: string, over = {}) => ({
      ...{ version: VERSION, dir, product: channel, repo: 'beispiel/quelle', gh: hub.gh, now: NOW },
      confirm: async () => true,
      ...over,
    });

    it('uploads a draft from the existing tag, then publishes it as a step of its own', async () => {
      const hub = new Hub();
      const dir = signedFolder();
      const { files } = uploadDraft(order(hub, dir, { text: 'Erste Zeile' }));
      const create = hub.calls.find((c) => c.startsWith('release create')) ?? '';
      for (const flag of ['--draft', '--verify-tag', '--prerelease', 'Erste Zeile\n\n- Neu'])
        expect(create).toContain(flag);
      // the sandbox log in the same folder stays on this PC
      expect(hub.releases[0]?.assets.map((a) => a.name)).toEqual(files.map((f: Asset) => f.name));
      expect(files.map((f: Asset) => f.name)).not.toContain('ergebnis.txt');
      expect(files.map((f: Asset) => f.name)).toEqual(
        expect.arrayContaining(['manifest-beta.json.sig', 'SHA256SUMS.sig']),
      );
      expect(hub.releases[0]?.draft).toBe(true);

      expect(await publishDraft(order(hub, dir, { confirm: async () => false }))).toBeUndefined();
      expect(hub.releases[0]?.draft).toBe(true);
      expect(await publishDraft(order(hub, dir))).toBe('u/1');
      expect(hub.releases[0]?.draft).toBe(false);
      await expect(publishDraft(order(hub, dir))).rejects.toThrow(/schon veröffentlicht/);
      expect(() => uploadDraft(order(hub, dir))).toThrow(/schon veröffentlicht/);
    });

    it('puts the same signed files into a private repository first, which has no source and no tag', () => {
      const hub = new Hub();
      hub.info = { full_name: 'beispiel/geschlossen', private: true };
      hub.tag = undefined;
      const dir = signedFolder();
      uploadDraft(order(hub, dir, { repo: 'beispiel/geschlossen' }));
      expect(hub.calls.join()).not.toContain('--verify-tag');
      // the same with a plain tag instead of an annotated one
      const open = new Hub();
      open.annotated = false;
      uploadDraft(order(open, dir));
      expect(open.releases[0]?.assets).toEqual(hub.releases[0]?.assets);
    });

    it('uploads nothing when repository, tag or folder do not fit', () => {
      const renamed = { full_name: 'fremd/quelle', private: false };
      const other = { full_name: 'beispiel/anderes', private: false };
      const cases: [RegExp, Partial<Hub>, object?, string?][] = [
        [/Tag .* fehlt/, { tag: undefined }],
        [/zeigt auf dddddddddddd, gebaut wurde cccccccccccc/, { tag: 'd'.repeat(40) }],
        [/Unveränderliche Releases/, { immutable: false }],
        [/führt zu fremd\/quelle/, { info: renamed }],
        [/ist öffentlich, aber nicht der Update-Kanal/, { info: other }, { repo: 'beispiel/anderes' }],
        [/nicht 0.7.0-beta.3/, {}, { version: '0.7.0-beta.3' }],
        [/abgelaufen/, {}, { now: new Date('2027-07-01T00:00:00Z') }],
        [/Prüfsumme falsch/, {}, {}, 'inhalt.json'],
      ];
      for (const [why, state, over, changedFile] of cases) {
        const hub = Object.assign(new Hub(), state);
        const dir = signedFolder();
        if (changedFile) write(join(dir, changedFile), 'verändert');
        expect(() => uploadDraft(order(hub, dir, over)), String(why)).toThrow(why);
        expect(hub.releases, String(why)).toEqual([]);
      }
    });

    it('publishes no draft that differs from the signed folder', async () => {
      const first = (r: Release, over: Partial<Asset>) => Object.assign(r.assets[0] as Asset, over);
      const cases: [RegExp, (r: Release) => unknown][] = [
        [/SHA256SUMS.sig fehlt/, (r) => r.assets.pop()],
        [/Setup-.* anderen Inhalt/, (r) => first(r, { digest: `sha256:${'0'.repeat(64)}` })],
        [/nicht vollständig hochgeladen/, (r) => first(r, { state: 'starter' })],
        [
          /fremd.exe gehört nicht dazu/,
          (r) => r.assets.push({ name: 'fremd.exe', size: 1, digest: '', state: 'uploaded' }),
        ],
        [/Pre-release/, (r) => Object.assign(r, { prerelease: false })],
      ];
      for (const [why, change] of cases) {
        const hub = new Hub();
        const dir = signedFolder();
        uploadDraft(order(hub, dir));
        change(hub.releases[0] as Release);
        await expect(publishDraft(order(hub, dir)), String(why)).rejects.toThrow(why);
        expect(hub.releases[0]?.draft, String(why)).toBe(true);
      }
    });

    it('checks again after the yes, and the files GitHub hands out too', async () => {
      const later = new Date('2027-07-01T00:00:00Z');
      type Order = ReturnType<typeof order>;
      const cases: [RegExp, (hub: Hub, dir: string, o: Order) => unknown][] = [
        [/Prüfsumme falsch/, (_, dir) => write(join(dir, 'inhalt.json'), 'verändert')],
        [/anderen Inhalt/, (hub) => Object.assign(hub.releases[0]?.assets[0] as Asset, { size: 1 })],
        [/abgelaufen/, (_hub, _dir, o) => Object.assign(o, { now: later })],
        [/zeigt auf dddddddddddd/, (hub) => Object.assign(hub, { tag: 'd'.repeat(40) })],
        [/seit der Frage geändert/, (hub) => Object.assign(hub.releases[0] as Release, { id: 7 })],
        [/geladenen Dateien .* Prüfsumme falsch/, (hub) => hub.stored.set(setupName, Buffer.from('fremd'))],
        [/geladenen Dateien/, (hub) => hub.stored.delete('SHA256SUMS.sig')],
      ];
      for (const [why, change] of cases) {
        const hub = new Hub();
        const dir = signedFolder();
        uploadDraft(order(hub, dir));
        const o = order(hub, dir);
        o.confirm = async () => {
          change(hub, dir, o);
          return true;
        };
        await expect(publishDraft(o), String(why)).rejects.toThrow(why);
        expect(hub.releases[0]?.draft, String(why)).toBe(true);
      }
    });
  });
});
