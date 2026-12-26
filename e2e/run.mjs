// End-to-end check of the real app in a real browser (Microsoft Edge via playwright-core).
// Starts its own server with a fresh data folder (synthetic test day, e2e/seed.ts), runs the scenarios from the brief,
// writes screenshots to test-results/ and prints PASS/FAIL per scenario. Usage: npm run e2e
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { chromium, devices, webkit } from 'playwright-core';
import { nextLessonDay } from '../shared/calendar.ts';
import { DOC_FORMAT } from '../shared/document.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// two browsers side by side: node node_modules/vite/bin/vite.js build, then E2E_BUILT=1 and for the second one also
// E2E_CHANNEL=chrome E2E_PORT=8446 E2E_OUT=chrome
const OUT = join(ROOT, 'test-results', process.env.E2E_OUT ?? '');
mkdirSync(OUT, { recursive: true });
const PORT = Number(process.env.E2E_PORT ?? 8436);
const BASE = `http://localhost:${PORT}`;
const TEST_PASSWORD = 'e2e-test-passwort'; // test-only password for the throwaway e2e data folder
const HOME = mkdtempSync(join(tmpdir(), 'lernpilot-e2e-'));
const TODAY = (() => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
})();
const env = { ...process.env, LERNPILOT_HOME: HOME, LERNPILOT_PORT: String(PORT) };

const AXE = readFileSync(join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8');
const results = [];
let currentStep = '';
async function step(name, fn) {
  // E2E_ONLY=<regex>: only these steps (and the setup), for working on one area; the full run is the check
  if (process.env.E2E_ONLY && !/^Einrichtung/.test(name) && !new RegExp(process.env.E2E_ONLY).test(name)) return;
  currentStep = name;
  const t0 = Date.now();
  try {
    const note = await fn();
    results.push({ name, ok: true, ms: Date.now() - t0, note: note ?? '' });
    console.log(`PASS  ${name}${note ? '  (' + note + ')' : ''}`);
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t0, note: String(e?.message ?? e).split('\n')[0] });
    console.log(`FAIL  ${name}: ${String(e?.message ?? e).split('\n')[0]}`);
    if (process.env.E2E_STACK) console.log(String(e?.message ?? '').slice(0, 2500));
    console.log(
      String(e?.stack ?? '')
        .split('\n')
        .filter((l) => l.includes('run.mjs'))
        .join('\n'),
    );
  }
}
const assert = (c, msg) => {
  if (!c) throw new Error(msg);
};

// ---------- server ----------
// the server serves dist/: test what the code says now, not an older build
if (!process.env.E2E_BUILT) {
  const built = spawnSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--logLevel', 'error'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  if (built.status !== 0) throw new Error('Build fehlgeschlagen:\n' + built.stderr);
}
const imp = spawnSync(process.execPath, ['e2e/seed.ts'], { cwd: ROOT, env, encoding: 'utf8' });
console.log(imp.stdout.trim() || imp.stderr.trim());
const server = spawn(process.execPath, ['server/main.ts'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d));
server.stderr.on('data', (d) => (serverLog += d));
for (let i = 0; i < 50; i++) {
  try {
    if ((await fetch(BASE + '/api/health')).ok) break;
  } catch {}
  await new Promise((r) => setTimeout(r, 200));
}

// E2E_CHANNEL=chrome: the same run in Chrome
const browserOpts = { channel: process.env.E2E_CHANNEL ?? 'msedge', headless: true };
const userDir = mkdtempSync(join(tmpdir(), 'lernpilot-e2e-browser-'));
const tempDirs = [HOME, userDir];
let ctx = await chromium.launchPersistentContext(userDir, {
  ...browserOpts,
  viewport: { width: 1440, height: 900 },
  permissions: ['clipboard-read', 'clipboard-write'],
});
let page = ctx.pages()[0] ?? (await ctx.newPage());
const consoleErrors = [];
const consoleWarnings = new Set();
const browserIssues = new Set();
// console errors and uncaught exceptions of the page, and errors of the service worker: Playwright does not
// report an unhandled rejection inside the worker, the DevTools protocol does (Chromium only)
const watch = (p) => {
  p.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push({ step: currentStep, text: m.text() });
    if (m.type() === 'warning') consoleWarnings.add(m.text().slice(0, 160));
  });
  p.on('pageerror', (e) => consoleErrors.push({ step: currentStep, text: 'Seite: ' + e.message }));
  return p
    .context()
    .newCDPSession(p)
    .then((cdp) => {
      cdp.on('ServiceWorker.workerErrorReported', (e) =>
        consoleErrors.push({ step: currentStep, text: 'SW: ' + e.errorMessage.errorMessage }),
      );
      cdp.on('Audits.issueAdded', async ({ issue }) => {
        const d = issue.details.genericIssueDetails ?? issue.details.lazyLoadImageIssueDetails ?? {};
        const id = d.violatingNodeId ?? d.nodeId;
        const node =
          id &&
          (await cdp.send('DOM.describeNode', { backendNodeId: id }).catch((e) => ({ node: { nodeName: e.message } })));
        const what = node ? `${node.node.nodeName} ${(node.node.attributes ?? []).join(' ').slice(0, 160)}` : '';
        browserIssues.add(`${d.errorType ?? issue.code} | ${what} | ${currentStep}`);
      });
      return Promise.all([cdp.send('ServiceWorker.enable'), cdp.send('Audits.enable')]);
    });
};
await watch(page);

const editor = (p = page) => p.locator('.lp-editor .bn-editor');
const waitSaved = (p = page, timeout = 8000) =>
  p.waitForFunction(
    () => /^Gespeichert/.test(document.querySelector('.lp-status .lp-stable > :last-child')?.textContent ?? ''),
    null,
    {
      timeout,
    },
  );
const serverDay = (date, p = page) => p.evaluate(async (d) => (await fetch('/api/days/' + d)).json(), date);
const docText = (doc) => JSON.stringify(doc);
// asks the server directly (not through the page, whose service worker may answer from its cache)
const serverFileStatus = async (url) => {
  const cookie = (await ctx.cookies(BASE)).map((c) => `${c.name}=${c.value}`).join('; ');
  return (await fetch(BASE + url, { headers: { cookie } })).status;
};
const shot = (name, p = page) => p.screenshot({ path: join(OUT, name + '.png'), fullPage: false });
const pngBytes = (p, color, w = 320, h = 200) =>
  p.evaluate(
    async ({ color, w, h }) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d');
      g.fillStyle = color;
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#fff';
      g.font = '28px sans-serif';
      g.fillText(color, 20, 50);
      const b = await new Promise((r) => c.toBlob(r, 'image/png'));
      return [...new Uint8Array(await b.arrayBuffer())];
    },
    { color, w, h },
  );

// ---------- scenarios ----------
await step('Einrichtung: Passwort direkt am Server-PC festlegen', async () => {
  await page.goto(BASE);
  const maker = page.getByRole('link', { name: 'byorri., Entwicklerwebsite' });
  assert((await maker.getAttribute('href')) === 'https://byorri.dev/', 'Entwicklermarke führt woanders hin');
  await page.getByLabel('Neues Passwort (mindestens 8 Zeichen)').fill(TEST_PASSWORD);
  await page.getByLabel('Passwort wiederholen').fill(TEST_PASSWORD);
  await page.getByRole('button', { name: 'Passwort festlegen' }).click();
  await page.locator('.lp-dayhead h1').waitFor();
});

await step('Heute ist Einstieg, Testtag 14.12. vollständig mit 5 Bildern', async () => {
  await page.goto(BASE + '/#/tag/2026-12-14');
  await page.locator('[data-content-type="image"] img').nth(4).waitFor({ timeout: 10000 });
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[data-content-type="image"] img')].every((i) => i.complete && i.naturalWidth > 0),
  );
  const text = await editor().innerText();
  for (const s of [
    'Mit Flexbox stehen Beschriftung und Feld nebeneinander.',
    'Die Pfeiltaste nach oben holt den letzten Befehl zurück.',
    'filter liefert ein neues Array',
    'npm create vite@latest pflanzenliste',
    'genauso viele Elemente',
  ])
    assert(text.includes(s), 'fehlt: ' + s);
  assert((await page.locator('.lp-callout[data-kind="korrektur"]').count()) === 2, 'Korrekturhinweise != 2');
  assert((await page.locator('.lp-callout[data-kind="erklaerung"]').count()) === 1, 'Erklärung fehlt');
  await shot('01-tag-desktop');
  return `Startseite: ${new URL(page.url()).hash || '#/'} am ${TODAY}`;
});

await step('Barrierefreiheit (axe, Tagesansicht)', async () => {
  await page.evaluate(AXE); // evaluate is not subject to the page's CSP
  const r = await page.evaluate(async () => {
    const res = await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] });
    return res.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      n: v.nodes.length,
      sample: v.nodes[0]?.target?.join(' '),
    }));
  });
  writeFileSync(join(OUT, 'axe-tag.json'), JSON.stringify(r, null, 2));
  const bad = r.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  assert(bad.length === 0, 'axe: ' + bad.map((v) => `${v.id}(${v.n}) ${v.sample}`).join('; '));
  return r.length ? `${r.length} kleinere Hinweise, siehe test-results/axe-tag.json` : 'keine Verstöße';
});

await step('Barrierefreiheit im Code: Kommentare lesbar, Sprachauswahl benannt (hell und dunkel)', async () => {
  const block = (id, language, text) => ({
    id,
    type: 'codeBlock',
    props: { language },
    content: [{ type: 'text', text, styles: {} }],
    children: [],
  });
  const doc = [
    block('ax-css', 'css', '/* Spezifität */\n#box1 { background-color: teal; } /* ID gewinnt */'),
    block('ax-js', 'javascript', '// Kommentar\nconst a = [1, 2].map((x) => x * 2);'),
    block('ax-html', 'html', '<!-- Kommentar -->\n<ul><li>A</li></ul>'),
  ];
  const day = '2026-12-02'; // a day no other step writes to
  const put = await page.evaluate(
    async ([d, doc, format]) =>
      (
        await fetch('/api/days/' + d, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ format, baseRevision: 0, doc }),
        })
      ).status,
    [day, doc, DOC_FORMAT],
  );
  assert(put === 200, 'Codetag nicht gespeichert: ' + put);
  const found = [];
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(`${BASE}/#/tag/${day}`);
    await page.locator('[data-content-type="codeBlock"] .shiki').first().waitFor();
    await page.evaluate(AXE);
    const bad = await page.evaluate(async () => {
      const res = await window.axe.run('.lp-editor', { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] });
      return res.violations
        .filter((v) => v.impact === 'serious' || v.impact === 'critical')
        .map((v) => `${v.id}(${v.nodes.length})`);
    });
    if (bad.length) found.push(`${scheme}: ${bad.join(', ')}`);
  }
  await page.emulateMedia({ colorScheme: null });
  assert(found.length === 0, 'axe im Code: ' + found.join('; '));
});

await step(
  'Ältere App überschreibt nichts: Speichern abgewiesen, alter Entwurf wird Kopie, Markierung bleibt',
  async () => {
    const day = '2026-12-03';
    const marks = JSON.stringify({
      aspect: 0.5,
      shapes: [
        {
          type: 'rect',
          color: '#d6362a',
          width: 0.004,
          pts: [
            [0.1, 0.1],
            [0.5, 0.5],
          ],
        },
      ],
    });
    const para = (id, text) => ({
      id,
      type: 'paragraph',
      props: {},
      content: [{ type: 'text', text, styles: {} }],
      children: [],
    });
    const image = (annotations) => ({
      id: 'old-img',
      type: 'image',
      props: { url: '/icon-192.png', annotations },
      children: [],
    });
    const send = (body) =>
      page.evaluate(
        async ([d, body]) => {
          const r = await fetch('/api/days/' + d, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          return { status: r.status, error: (await r.json()).error };
        },
        [day, body],
      );
    const first = await send({
      format: DOC_FORMAT,
      baseRevision: 0,
      doc: [para('old-a', 'Stand mit Markierung'), image(marks)],
    });
    assert(first.status === 200, 'Ausgangstag nicht gespeichert: ' + first.status);
    // what a tab still running 0.3.1 sends: no format, the image without its markings
    const old = await send({ baseRevision: 1, doc: [para('old-a', 'alte App'), image('')] });
    assert(old.status === 426 && /neu laden/.test(old.error), `alte App: ${old.status} ${old.error}`);
    // a draft that 0.3.1 left on this device (no format field) must not become the day either
    await page.evaluate(
      (draft) =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open('lernpilot', 1);
          req.onsuccess = () => {
            const tx = req.result.transaction('drafts', 'readwrite');
            tx.objectStore('drafts').put(draft);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error);
          };
          req.onerror = () => reject(req.error);
        }),
      {
        date: day,
        baseRevision: 1,
        doc: [para('old-a', 'Entwurf der alten App')],
        meta: {},
        dirty: true,
        changedAt: Date.now(),
      },
    );
    await page.goto(BASE + '/#/tag/' + day);
    await page.locator('.lp-banner', { hasText: 'Kopie' }).waitFor({ timeout: 10000 });
    const now = await serverDay(day);
    assert(now.revision === 1, 'Tag wurde überschrieben, Revision ' + now.revision);
    assert(now.doc[1].props.annotations === marks, 'Markierung verloren');
    const revs = await page.evaluate(async (d) => (await fetch(`/api/days/${d}/revisions`)).json(), day);
    const copy = revs.find((r) => r.kind === 'konflikt');
    assert(copy, 'alter Entwurf nicht als Kopie abgelegt');
    const c = await page.evaluate(async (id) => (await fetch('/api/revisions/' + id)).json(), copy.id);
    assert(docText(c.doc).includes('Entwurf der alten App'), 'Kopie enthält den alten Entwurf nicht');
    return '426 für die alte App, Entwurf als Kopie, Markierung und Revision unverändert';
  },
);

const D2 = '2026-12-15';
await step('Schnelles Mitschreiben, automatisch gespeichert, nach Neuladen da', async () => {
  await page.goto(BASE + '/#/tag/' + D2);
  await editor().click();
  await page.keyboard.type('Grid Layout #css-grid', { delay: 5 });
  await page.keyboard.press('Enter');
  await page.keyboard.type('grid-template-columns: repeat(3, 1fr) teilt in drei Spalten.', { delay: 5 });
  await page.keyboard.press('Enter');
  await page.keyboard.type('gap gilt für Zeilen und Spalten.', { delay: 5 });
  const t0 = Date.now();
  await waitSaved();
  const ms = Date.now() - t0;
  await page.reload();
  await editor().waitFor();
  const text = await editor().innerText();
  assert(text.includes('teilt in drei Spalten') && text.includes('gap gilt'), 'Text nach Neuladen fehlt');
  const lines = await page.locator('.lp-editor [data-content-type="paragraph"]').allInnerTexts();
  assert(
    lines.some((l) => l.trim() === 'Grid Layout #css-grid'),
    'Enter nach #thema hat keine neue Zeile begonnen: ' + JSON.stringify(lines),
  );
  return `gespeichert ${ms} ms nach letztem Tastendruck`;
});

await step('Mehrere Screenshots nacheinander per Strg+V', async () => {
  await editor().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  for (const color of ['#0a6b73', '#9a2a1e']) {
    const bytes = await pngBytes(page, color);
    await page.evaluate(async (b) => {
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': new Blob([new Uint8Array(b)], { type: 'image/png' }) }),
      ]);
    }, bytes);
    await page.keyboard.press('Control+V');
    await page.waitForTimeout(400);
  }
  await page.waitForFunction(() => document.querySelectorAll('[data-content-type="image"] img').length >= 2, null, {
    timeout: 8000,
  });
  await waitSaved();
  const day = await serverDay(D2);
  const urls = [...docText(day.doc).matchAll(/\/files\/[a-f0-9]{64}\.png/g)].map((m) => m[0]);
  assert(new Set(urls).size === 2, 'auf dem Server nicht 2 Bilder: ' + urls.length);
  for (const u of urls) assert((await serverFileStatus(u)) === 200, 'Bild fehlt auf Server ' + u);
  // as large as on the screen it was taken on (320 px at 100 % scaling), not stretched to the whole line
  const widths = docText(day.doc).match(/"previewWidth":\d+/g) ?? [];
  assert(widths.filter((w) => w === '"previewWidth":320').length === 2, 'Screenshot-Breite: ' + widths.join(', '));
  await shot('02-screenshots-eingefuegt');

  // "Breite" steps through screen size, half and whole line
  const last = page.locator('[data-content-type="image"] img').last();
  await last.hover();
  await page.locator('.lp-blockactions').getByRole('button', { name: 'Breite', exact: true }).click();
  await page.waitForTimeout(300);
  const line = await last.evaluate((i) => i.closest('.bn-block-content').clientWidth);
  const box = await last.boundingBox();
  assert(Math.abs(box.width - line / 2) < 3, `Breite nach einem Klick: ${box.width} von ${line}`);

  // a file the app does not take: named in a notice, no empty picture is left behind
  const images = await page.locator('[data-content-type="image"]').count();
  // the cursor in a paragraph: right after a paste BlockNote warns when a file from outside is dropped
  await page.locator('.lp-editor [data-content-type="paragraph"]').last().click();
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array([66, 77, 0, 0])], 'alt.bmp', { type: 'image/bmp' }));
    const at = [...document.querySelectorAll('.lp-editor [data-content-type="paragraph"]')].at(-1);
    const r = at.getBoundingClientRect();
    at.dispatchEvent(
      new DragEvent('drop', {
        dataTransfer: dt,
        clientX: r.left + 4,
        clientY: r.top + 4,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await page.getByRole('alert').filter({ hasText: 'Bild nicht eingefügt' }).waitFor({ timeout: 4000 });
  await page.waitForTimeout(300);
  assert((await page.locator('[data-content-type="image"]').count()) === images, 'leerer Bildblock blieb stehen');
  await page.getByRole('button', { name: 'Hinweis schließen' }).click();
});

await step(
  'Bild markieren: zeichnen, beschriften, rückgängig, verschieben, groß mit Original, nach Neuladen da',
  async () => {
    const img = page.locator('[data-content-type="image"] img').first();
    await img.hover();
    await page.getByRole('button', { name: 'Markieren' }).click();
    const dlg = page.getByRole('dialog', { name: 'Bild markieren' });
    const area = dlg.getByRole('application', { name: 'Zeichenfläche' });
    await area.waitFor();
    const box = await area.boundingBox();
    const at = (fx, fy) => [box.x + box.width * fx, box.y + box.height * fy];
    const drag = async ([x1, y1], [x2, y2]) => {
      await page.mouse.move(x1, y1);
      await page.mouse.down();
      await page.mouse.move((x1 + x2) / 2, (y1 + y2) / 2, { steps: 4 });
      await page.mouse.move(x2, y2, { steps: 4 });
      await page.mouse.up();
    };
    await drag(at(0.1, 0.2), at(0.5, 0.6)); // rectangle is the default tool
    await dlg.getByRole('button', { name: 'Pfeil' }).click();
    await drag(at(0.9, 0.1), at(0.6, 0.3));
    await page.keyboard.press('Control+z'); // takes back the arrow only
    await dlg.getByRole('button', { name: 'Text', exact: true }).click();
    await page.mouse.click(...at(0.55, 0.7));
    await dlg.getByLabel('Text für die Markierung').fill('Hier klicken');
    await page.keyboard.press('Enter');
    const count = () => area.locator('[data-i]:not([stroke-opacity])').count();
    assert((await count()) === 2, 'Formen nach Zeichnen und Rückgängig: ' + (await count()));
    // select the rectangle by its edge and move it
    await dlg.getByRole('button', { name: 'Auswählen' }).click();
    await drag(at(0.1, 0.4), at(0.2, 0.5));
    assert((await area.locator('[data-h]').count()) === 2, 'Auswahl ohne Anfasser');
    // without a mouse: pick the next shape by button, move it with the arrow keys
    await dlg.getByRole('button', { name: 'Nächste Markierung' }).click();
    const said = await dlg.getByRole('status').textContent();
    assert(said.includes('Text 2 von 2 ausgewählt'), 'Tastaturauswahl nicht angesagt: ' + said);
    for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowDown');
    await dlg.getByRole('button', { name: 'Fertig' }).click();
    await dlg.waitFor({ state: 'detached' });
    await page.locator('.bn-visual-media-wrapper .lp-marks').first().waitFor();
    await waitSaved();
    const doc = (await serverDay(D2)).doc;
    const saved = JSON.parse(doc.find((b) => b.type === 'image').props.annotations);
    assert(saved.shapes.length === 2 && saved.aspect > 0, 'gespeichert: ' + JSON.stringify(saved));
    const r = saved.shapes.find((s) => s.type === 'rect');
    assert(Math.abs(r.pts[0][0] - 0.2) < 0.03 && Math.abs(r.pts[0][1] - 0.3) < 0.03, 'nicht verschoben: ' + r.pts);
    const t = saved.shapes.find((s) => s.type === 'text');
    assert(t.text === 'Hier klicken', 'Text fehlt');
    assert(t.pts[0][1] > 0.72, 'Text nicht per Tastatur verschoben: ' + t.pts);

    await img.hover();
    await page.getByRole('button', { name: 'Groß anzeigen' }).click();
    const big = page.getByRole('dialog', { name: 'Bild' });
    const overlay = big.locator('.lp-marks');
    assert(await overlay.isVisible(), 'Markierungen in der Großansicht fehlen');
    await big.getByRole('button', { name: 'Original' }).click();
    assert(await overlay.isHidden(), 'Original zeigt noch Markierungen');
    await shot('02b-bild-markiert-original');
    await big.getByRole('button', { name: 'Schließen' }).click();

    await page.reload();
    await page.locator('.bn-visual-media-wrapper .lp-marks').first().waitFor();
    const found = await page.evaluate(async () => (await (await fetch('/api/search?q=klicken')).json()).total);
    assert(found === 1, 'Beschriftung nicht auffindbar: ' + found);
    await shot('02c-bild-markiert');
  },
);

await step('Code aus VS Code einfügen (mit Sprache), Hervorhebung und Kopieren', async () => {
  const code = '.box {\n  display: flex;\n  flex-direction: row-reverse;\n}';
  await editor().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.evaluate((code) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', code);
    dt.setData(
      'vscode-editor-data',
      JSON.stringify({ version: 1, isFromEmptySelection: false, multicursorText: null, mode: 'css' }),
    );
    document
      .querySelector('.lp-editor .bn-editor')
      .dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, code);
  const cb = page.locator('[data-content-type="codeBlock"]').last();
  await cb.waitFor();
  await page.waitForTimeout(800);
  const colored = await cb.evaluate(
    (el) => new Set([...el.querySelectorAll('code span')].map((s) => getComputedStyle(s).color)).size,
  );
  assert(colored >= 3, 'keine Syntaxhervorhebung (' + colored + ' Farben)');
  await cb.click();
  await page.getByRole('button', { name: 'Code kopieren' }).click();
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  assert(clip.replaceAll('\r\n', '\n') === code, 'Zwischenablage stimmt nicht: ' + JSON.stringify(clip)); // Windows stores line ends as CRLF
  await waitSaved();
  const lang = JSON.parse(docText((await serverDay(D2)).doc)).find((b) => b.type === 'codeBlock')?.props?.language;
  assert(lang === 'css', 'Sprache nicht css: ' + lang);
  await shot('03-code');
  return `${colored} Farben im Code`;
});

await step('Sprachauswahl: nur HTML, CSS, JavaScript; Python aus VS Code bleibt Python; Standardsprache', async () => {
  const options = (cb) => cb.locator('select option').allInnerTexts();
  const first = page.locator('[data-content-type="codeBlock"]').last();
  const shown = await options(first);
  assert(JSON.stringify(shown) === JSON.stringify(['CSS', 'HTML', 'JavaScript', 'Klartext']), 'Auswahl: ' + shown);

  const blocks = page.locator('[data-content-type="codeBlock"]');
  const before = await blocks.count();
  await editor().click();
  await page.keyboard.press('Control+End');
  // the cursor ends in the CSS block of the step before; Shift+Enter leaves a code block
  await page.keyboard.press('Shift+Enter');
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData('text/plain', 'print("hallo")');
    dt.setData('vscode-editor-data', JSON.stringify({ version: 1, mode: 'python' }));
    document
      .querySelector('.lp-editor .bn-editor')
      .dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction((n) => document.querySelectorAll('[data-content-type="codeBlock"]').length > n, before);
  const py = blocks.last();
  assert((await py.locator('select').inputValue()) === 'python', 'Python-Block zeigt nicht Python');
  await waitSaved();
  const langs = JSON.parse(docText((await serverDay(D2)).doc))
    .filter((b) => b.type === 'codeBlock')
    .map((b) => b.props.language);
  assert(langs.includes('python'), 'Sprache nicht gespeichert: ' + langs);

  await page.goto(BASE + '/#/einstellungen');
  await page.getByLabel('Sprache für neue Codeblöcke').selectOption('html');
  await page.getByText('Gespeichert. Gilt für neu geöffnete Tage.').waitFor();
  await page.goto(BASE + '/#/tag/' + D2);
  await editor().waitFor();
  assert(
    (await page.locator('[data-content-type="codeBlock"] select').last().inputValue()) === 'python',
    'nach Neuladen nicht Python',
  );
  await editor().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.getByRole('toolbar', { name: 'Einfügen' }).getByRole('button', { name: 'Code', exact: true }).click();
  await page.keyboard.type('<p>neu</p>');
  await waitSaved();
  const last = JSON.parse(docText((await serverDay(D2)).doc))
    .filter((b) => b.type === 'codeBlock')
    .at(-1);
  assert(last.props.language === 'html', 'neuer Block nicht HTML: ' + last.props.language);
  // back to the default for the later steps
  await page.evaluate(() =>
    fetch('/api/preferences', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ codeLanguages: { enabled: ['html', 'css', 'javascript'], preferred: 'css' } }),
    }),
  );
  return 'Python behalten, neuer Block HTML';
});

await step('Frage und Merksatz über die Werkzeugleiste, Frage in Liste als geklärt markieren', async () => {
  await editor().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.getByRole('toolbar', { name: 'Einfügen' }).getByRole('button', { name: 'Frage' }).click();
  await page.keyboard.type('Wann nehme ich Grid statt Flexbox?');
  await page.keyboard.press('Enter');
  await page.getByRole('toolbar', { name: 'Einfügen' }).getByRole('button', { name: 'Merksatz' }).click();
  await page.keyboard.type('Flexbox eindimensional, Grid zweidimensional.');
  await waitSaved();
  assert(
    (await page.locator('.lp-callout[data-kind="frage"]').count()) === 1 &&
      (await page.locator('.lp-callout[data-kind="merksatz"]').count()) === 1,
    'Markierungen fehlen',
  );
  await page.goto(BASE + '/#/fragen/offen');
  const item = page.locator('.lp-marker', { hasText: 'Wann nehme ich Grid statt Flexbox?' });
  await item.waitFor();
  // the reload of the open list after the click answers late, after the switch to the other tab
  await page.route('**/api/markers?kind=frage&status=offen', async (r) => {
    await new Promise((res) => setTimeout(res, 800));
    await r.continue().catch(() => {}); // already let through when the route was removed meanwhile
  });
  let shownAfterLateAnswer;
  try {
    await item.getByRole('button', { name: 'Als geklärt markieren' }).click();
    await page.goto(BASE + '/#/fragen/geklaert');
    await page.locator('.lp-marker', { hasText: 'Wann nehme ich Grid statt Flexbox?' }).waitFor({ timeout: 5000 });
    await page.waitForTimeout(1200);
    shownAfterLateAnswer = await page.locator('.lp-marker', { hasText: 'Wann nehme ich Grid statt Flexbox?' }).count();
  } finally {
    await page.unroute('**/api/markers?kind=frage&status=offen');
  }
  assert(
    shownAfterLateAnswer === 1,
    'Liste „Geklärte Fragen“ von einer späten Antwort für „Offene Fragen“ überschrieben',
  );
  await shot('04-fragen');
});

await step('Wiedervorlage: neue Frage zum nächsten Unterrichtstag, fällig heute, Hinweis, verschieben', async () => {
  await page.goto(`${BASE}/#/tag/${TODAY}`);
  await editor().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.getByRole('toolbar', { name: 'Einfügen' }).getByRole('button', { name: 'Frage' }).click();
  await page.keyboard.type('Was genau macht minmax()?');
  const due = page
    .locator('.lp-callout[data-kind="frage"]', { hasText: 'minmax' })
    .locator('input[name="wiedervorlage"]');
  const proposed = await due.inputValue();
  assert(proposed === nextLessonDay(TODAY), `vorgeschlagen ${proposed}, erwartet ${nextLessonDay(TODAY)}`);
  // a day of class that was missed: the question stays due
  await due.fill(TODAY);
  await waitSaved();
  await page.reload();
  const hint = page.getByRole('link', { name: /1 Frage zum Nachfragen/ });
  await hint.waitFor();
  await hint.click();
  const item = page.locator('.lp-marker', { hasText: 'Was genau macht minmax()?' });
  await item.waitFor();
  assert((await page.locator('.lp-marker').count()) === 1, 'geklärte oder spätere Fragen in „Zum Nachfragen“');
  assert((await item.textContent()).includes('Heute nachfragen'), 'Fälligkeit fehlt');
  await shot('04b-nachfragen');
  await item.getByRole('button', { name: 'Auf nächsten Unterrichtstag' }).click();
  await page.getByText('Heute ist keine Frage zum Nachfragen fällig.').waitFor();
  await page.goto(`${BASE}/#/tag/${TODAY}`);
  await editor().waitFor();
  const after = await page
    .locator('.lp-callout[data-kind="frage"]', { hasText: 'minmax' })
    .locator('input[name="wiedervorlage"]')
    .inputValue();
  assert(after === nextLessonDay(TODAY), `im Text steht ${after}`);
  assert(
    (await page.getByRole('link', { name: /zum Nachfragen/ }).count()) === 0,
    'Hinweis bleibt nach dem Verschieben',
  );
  return `vorgeschlagen und verschoben auf ${after}`;
});

await step('Frage zu einer früheren Stelle: „Frage dazu“, Text bleibt, Antwort notieren, Sprung, Karte', async () => {
  await page.goto(`${BASE}/#/tag/2026-12-14`);
  await editor().waitFor();
  const para = page.locator(
    '.bn-editor > .bn-block-group > .bn-block-outer:has(> .bn-block > [data-content-type="paragraph"])',
    {
      hasText: /\S{12}/,
    },
  );
  const source = para.first();
  const sourceId = await source.getAttribute('data-id');
  const sourceText = await source.textContent();
  // BlockNote moves its side menu to the block first; a click in that moment is lost (a hand is never that fast)
  const menu = page.getByRole('menuitem', { name: 'Frage dazu' });
  for (let tries = 0; tries < 3 && !(await menu.isVisible()); tries++) {
    // as a hand does it: into the text, then to the block; BlockNote shows its menu on a mouse move over the editor
    await source.locator('[data-content-type]').first().click();
    await page.mouse.move(5, 5);
    await source.hover();
    await page.waitForTimeout(300);
    await page.locator('.bn-side-menu [draggable="true"]').click({ timeout: 2000 });
    await menu.waitFor({ timeout: 1000 }).catch(() => {});
  }
  if (!(await menu.isVisible())) {
    await shot('debug-frage-dazu');
    throw new Error(`Blockmenü an ${sourceId} öffnet nicht`);
  }
  await menu.click();
  await page.keyboard.type('Warum steht das hier so?');
  const q = page.locator('.lp-callout[data-kind="frage"]', { hasText: 'Warum steht das hier so?' });
  const due = await q.locator('input[name="wiedervorlage"]').inputValue();
  assert(due === nextLessonDay(TODAY), `Wiedervorlage ${due}, erwartet ${nextLessonDay(TODAY)}`);
  await q.getByRole('button', { name: 'Antwort notieren' }).click();
  await page.keyboard.type('Weil es die Ausgangslage beschreibt.');
  await waitSaved();
  const again = await q.getByRole('button', { name: 'Antwort notieren' }).count();
  assert(again === 0, 'Antwort notieren steht noch da, obwohl die Antwort schon da ist');
  // the block may sit inside another one (a list item, an answer): look in every level
  const siblings = (list) => {
    if (list.some((b) => b.id === sourceId)) return list;
    for (const b of list) {
      const found = b.children?.length && siblings(b.children);
      if (found) return found;
    }
    return null;
  };
  const level = siblings((await serverDay('2026-12-14')).doc) ?? [];
  const at = level.findIndex((b) => b.id === sourceId);
  const question = level[at + 1];
  assert(
    question?.type === 'callout' && question.props.kind === 'frage',
    'Frage nicht direkt unter der Stelle: ' + JSON.stringify(question?.type ?? level.map((b) => b.type)),
  );
  assert(JSON.stringify(level[at].content).length > 2, 'Quelltext verändert');
  assert(
    (await page.locator(`[data-id="${sourceId}"]`).first().textContent()).startsWith(sourceText.slice(0, 20)),
    'Quelltext verändert',
  );
  assert(docText(question.children).includes('Weil es die Ausgangslage'), 'Antwort nicht in der Frage');
  const cards = await page.evaluate(async () => (await fetch('/api/review?art=frage')).json());
  assert(
    cards.some((c) => c.id === question.id),
    'beantwortete Frage ist keine Karte',
  );
  // from the list straight back to the place
  await page.goto(`${BASE}/#/fragen/offen`);
  await page.locator('.lp-marker', { hasText: 'Warum steht das hier so?' }).getByRole('link').click();
  await page.waitForURL(new RegExp(`block=${question.id}`));
  await page.locator(`[data-id="${question.id}"]`).first().waitFor();
  assert(question.props.about === sourceId, `Bezug ${question.props.about}, erwartet ${sourceId}`);

  // the link survives rearranging: move the question above its block (Strg+Umschalt+Pfeil hoch)
  const ref = page.locator(`[data-id="${question.id}"] .lp-callout__about`).first();
  assert((await ref.count()) === 0, 'Hinweis „zu:“ obwohl die Frage direkt darunter steht');
  await page.locator(`[data-id="${question.id}"] .lp-callout__body`).first().click();
  await page.keyboard.press('Control+Shift+ArrowUp');
  await ref.waitFor({ timeout: 5000 });
  const refText = await ref.textContent();
  assert(refText.startsWith('zu: ') && sourceText.includes(refText.slice(4, 24)), 'Hinweis: ' + refText);
  await waitSaved();
  const moved = siblings((await serverDay('2026-12-14')).doc) ?? [];
  const qAt = moved.findIndex((b) => b.id === question.id);
  assert(moved[qAt + 1]?.id === sourceId, 'Frage nicht über die Stelle verschoben');
  assert(moved[qAt].props.about === sourceId, 'Bezug nach dem Verschieben verloren');
  await ref.click();
  await page.locator(`[data-id="${sourceId}"].lp-flash`).first().waitFor({ timeout: 3000 });
  await shot('15b-frage-bezug');
  await page.goto(`${BASE}/#/fragen/offen`);
  const listed = await page
    .locator('.lp-marker', { hasText: 'Warum steht das hier so?' })
    .locator('.lp-marker__about')
    .textContent();
  assert(sourceText.includes(listed.replace(/^zu: /, '').slice(0, 20)), 'Liste zeigt den Bezug nicht: ' + listed);
  return `Frage unter Block ${sourceId}, fällig ${due}, nach dem Verschieben „${refText}“`;
});

await step('Bezug übersteht Ausschneiden und Einfügen von Frage und Block', async () => {
  await page.goto(`${BASE}/#/tag/2026-12-14`);
  await editor().waitFor();
  const find = (list, ok) => {
    for (const b of list) {
      if (ok(b)) return b;
      const inner = b.children?.length && find(b.children, ok);
      if (inner) return inner;
    }
    return null;
  };
  const before = (await serverDay('2026-12-14')).doc;
  const question = find(before, (b) => b.type === 'callout' && docText([b]).includes('Warum steht das hier so?'));
  const source = find(before, (b) => b.id === question.props.about);
  // the question stands above its block now (previous step): select from its title to the end of the block
  await page.locator(`[data-id="${question.id}"] .lp-callout__body`).first().click();
  await page.keyboard.press('Home'); // start of the question's line
  const sourceText = await page.locator(`[data-id="${source.id}"] .bn-inline-content`).first().textContent();
  // line by line down to the block, as a hand does with Shift+Down, then to its end
  const picked = () => page.evaluate(() => getSelection()?.toString() ?? '');
  for (let i = 0; i < 20 && !(await picked()).includes(sourceText.slice(0, 20)); i++)
    await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+End');
  const sel = await picked();
  assert(
    sel.includes('Warum steht das hier so?') && sel.includes(sourceText.slice(-12)),
    'Auswahl: ' + sel.slice(0, 120),
  );
  await page.keyboard.press('Control+x');
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+v');
  await waitSaved();
  const after = (await serverDay('2026-12-14')).doc;
  const q2 = find(after, (b) => b.type === 'callout' && docText([b]).includes('Warum steht das hier so?'));
  const s2 = q2 && find(after, (b) => b.id === q2.props.about);
  assert(q2, 'Frage nach dem Einfügen nicht gefunden');
  assert(!find(after, (b) => b.id === source.id), 'Block wurde nicht ausgeschnitten (Kennung noch da)');
  assert(
    s2 && JSON.stringify(s2.content) === JSON.stringify(source.content),
    `Bezug zeigt auf ${q2.props.about}, nicht auf den eingefügten Block`,
  );
  return `Bezug ${source.id} → ${s2.id}`;
});

await step(
  'Gleich aussehender Text von anderswo übernimmt keinen Bezug, die eigene Kopie schon, auch ohne HTTPS',
  async () => {
    // like a browser that opens the app by plain http in the home network; the reload below brings it back
    await page.evaluate(
      () => void Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true }),
    );
    const find = (list, ok) => {
      for (const b of list) {
        if (ok(b)) return b;
        const inner = b.children?.length && find(b.children, ok);
        if (inner) return inner;
      }
      return null;
    };
    const isQuestion = (b) => b.type === 'callout' && docText([b]).includes('Warum steht das hier so?');
    const before = (await serverDay('2026-12-14')).doc;
    const question = find(before, isQuestion);
    const source = find(before, (b) => b.id === question.props.about);
    // the same selection as before, cut through the editor's own handlers into a clipboard the test can read
    await page.locator(`[data-id="${question.id}"] .lp-callout__body`).first().click();
    await page.keyboard.press('Home');
    const sourceText = await page.locator(`[data-id="${source.id}"] .bn-inline-content`).first().textContent();
    const picked = () => page.evaluate(() => getSelection()?.toString() ?? '');
    for (let i = 0; i < 20 && !(await picked()).includes(sourceText.slice(0, 20)); i++)
      await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Shift+End');
    const types = await page.evaluate(() => {
      const dt = new DataTransfer();
      document
        .querySelector('.ProseMirror')
        .dispatchEvent(new ClipboardEvent('cut', { clipboardData: dt, bubbles: true, cancelable: true }));
      window.lpClip = Object.fromEntries(dt.types.map((t) => [t, dt.getData(t)]));
      return dt.types;
    });
    assert(
      types.includes('application/x-lernpilot-copy') && types.includes('blocknote/html'),
      'Zwischenablage: ' + types.join(),
    );
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    const paste = (own) =>
      page.evaluate((own) => {
        const dt = new DataTransfer();
        for (const [t, v] of Object.entries(window.lpClip)) {
          if (own) dt.setData(t, v);
          // the same text without where it came from: no mark of this copy, no block ids
          else if (t !== 'application/x-lernpilot-copy') dt.setData(t, v.replace(/\sdata-id="[^"]*"/g, ''));
        }
        document
          .querySelector('.ProseMirror')
          .dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      }, own);
    // the same content, but not from this editor's copy (another app, another tab)
    assert(
      await page.evaluate((id) => window.lpClip['blocknote/html'].includes(`data-id="${id}"`), source.id),
      'Zwischenablage trägt die Kennungen nicht als data-id',
    );
    await paste(false);
    await waitSaved();
    const foreign = (await serverDay('2026-12-14')).doc;
    assert(!find(foreign, (b) => b.id === source.id), 'Block wurde nicht ausgeschnitten');
    assert(
      find(foreign, isQuestion)?.props.about === source.id,
      'Bezug folgte fremdem Text: ' + find(foreign, isQuestion)?.props.about,
    );
    await page.keyboard.press('Control+z');
    await waitSaved();
    assert(!find((await serverDay('2026-12-14')).doc, isQuestion), 'Rückgängig hat das fremde Einfügen nicht entfernt');
    await paste(true);
    await waitSaved();
    const own = (await serverDay('2026-12-14')).doc;
    const all = (list) => list.flatMap((b) => [b, ...all(b.children ?? [])]);
    const linked = all(own).filter((b) => b.type === 'callout' && b.props.about === source.id);
    assert(
      !linked.length,
      `${linked.length} Fragen zeigen nach dem eigenen Einfügen noch auf den ausgeschnittenen Block`,
    );
    const target = all(own).find((b) => all(own).some((q) => isQuestion(q) && q.props.about === b.id));
    assert(
      target && JSON.stringify(target.content) === JSON.stringify(source.content),
      'eigene Kopie: Bezug nicht übernommen',
    );
    await page.reload();
    await editor().waitFor();
    return `fremd: Bezug bleibt ${source.id}; eigene Kopie: → ${target.id}`;
  },
);

await step('Wiedervorlage überspringt einen als Urlaub markierten Tag', async () => {
  const off = nextLessonDay(TODAY);
  // only the status changes; whatever another step wrote on that day stays
  const setStatus = async (status) => {
    const day = await serverDay(off);
    return page.evaluate(
      async ([d, day, status, format]) =>
        (
          await fetch('/api/days/' + d, {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ format, baseRevision: day.revision, doc: day.doc, meta: { ...day.meta, status } }),
          })
        ).json(),
      [off, day, status, DOC_FORMAT],
    );
  };
  const before = (await serverDay(off)).meta?.status;
  await setStatus('urlaub');
  try {
    await page.goto(BASE + '/#/tag/2026-11-30');
    await page.reload(); // the list of days off is fetched when the app starts
    await editor().click();
    await page.getByRole('toolbar', { name: 'Einfügen' }).getByRole('button', { name: 'Frage' }).click();
    await page.keyboard.type('Nach dem Urlaub fragen');
    const q = page.locator('.lp-callout[data-kind="frage"]', { hasText: 'Nach dem Urlaub fragen' });
    const due = await q.locator('input[name="wiedervorlage"]').inputValue();
    const expected = nextLessonDay(TODAY, new Set([off]));
    assert(due === expected, `Wiedervorlage ${due}, erwartet ${expected} (Urlaub am ${off})`);
    await waitSaved();
    return `Urlaub ${off}, vorgeschlagen ${due}`;
  } finally {
    await setStatus(before ?? 'unterricht');
  }
});

await step('Code formatieren nur auf Knopfdruck, Strg+Z zurück, fehlerhafter Code unverändert', async () => {
  const paste = (code) =>
    page.evaluate((code) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', code);
      dt.setData('vscode-editor-data', JSON.stringify({ version: 1, isFromEmptySelection: false, mode: 'css' }));
      document
        .querySelector('.lp-editor .bn-editor')
        .dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, code);
  const codeOf = async (date) =>
    JSON.parse(docText((await serverDay(date)).doc))
      .filter((b) => b.type === 'codeBlock')
      .map((b) => b.content.map((c) => c.text).join(''));
  const formatIn = async (date, code, note) => {
    // empty days of their own: in an older day Strg+Ende may land inside a code block
    await page.goto(BASE + '/#/tag/' + date);
    await editor().click();
    await paste(code);
    // the editor joins changes less than 500 ms apart into one undo step; people are slower than that
    await page.waitForTimeout(700);
    await page.locator('[data-content-type="codeBlock"]').first().click();
    await page.getByRole('button', { name: 'Formatieren' }).click();
    await page.getByRole('status').filter({ hasText: note }).waitFor();
    await waitSaved();
    return (await codeOf(date))[0];
  };
  const formatted = await formatIn('2026-12-11', '.a{color:red;\nmargin:0}', 'Formatiert');
  await page.keyboard.press('Control+z');
  await waitSaved();
  const undone = (await codeOf('2026-12-11'))[0];
  const broken = await formatIn('2026-12-10', '.b{\ncolor:red', 'nichts wurde geändert');
  // typing just before the click (Prettier already loaded): Strg+Z takes back the formatting only
  await page.goto(BASE + '/#/tag/2026-12-08');
  await editor().click();
  await paste('.c{color:red;\nmargin:0}');
  await page.waitForTimeout(700);
  await page.locator('[data-content-type="codeBlock"]').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' .d{margin:0}');
  await page.getByRole('button', { name: 'Formatieren' }).click();
  await page.getByRole('status').filter({ hasText: 'Formatiert' }).waitFor();
  await page.keyboard.press('Control+z');
  await waitSaved();
  const typedThenUndone = (await codeOf('2026-12-08'))[0]; // End goes to the end of the first line
  assert(
    typedThenUndone === '.c{color:red; .d{margin:0}\nmargin:0}',
    'Strg+Z nahm mehr als das Formatieren: ' + JSON.stringify(typedThenUndone),
  );
  assert(formatted === '.a {\n  color: red;\n  margin: 0;\n}', 'formatiert: ' + JSON.stringify(formatted));
  assert(undone === '.a{color:red;\nmargin:0}', 'Strg+Z: ' + JSON.stringify(undone));
  assert(broken === '.b{\ncolor:red', 'fehlerhafter Code verändert: ' + JSON.stringify(broken));
});

await step(
  'Codeblock: Emmet mit Tab (HTML, CSS-Kurzform), Einrückung mit Enter, Strg+Z nimmt die Erweiterung zurück',
  async () => {
    const D = '2026-12-04';
    const codeOf = async () =>
      JSON.parse(docText((await serverDay(D)).doc))
        .filter((b) => b.type === 'codeBlock')
        .map((b) => b.content.map((c) => c.text).join(''));
    const newBlock = async (language) => {
      await page.getByRole('toolbar', { name: 'Einfügen' }).getByRole('button', { name: 'Code', exact: true }).click();
      const block = page.locator('[data-content-type="codeBlock"]').last();
      await block.locator('select').selectOption(language);
      await block.locator('pre').click();
    };
    await page.goto(BASE + '/#/tag/' + D);
    await editor().click();
    await newBlock('css');
    await page.keyboard.type('.karte display: flex');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.keyboard.type('gap: 1rem;');
    await page.keyboard.press('Shift+Enter'); // leaves the code block
    await newBlock('html');
    // no pause: the expansion is its own undo step, apart from the typing right before and right after it
    await page.keyboard.type('ul>li*2');
    await page.keyboard.press('Tab');
    await page.keyboard.type('A');
    await waitSaved();
    const [css, html] = await codeOf();
    assert(css === '.karte {\n  display: flex;\n  gap: 1rem;\n}', 'CSS: ' + JSON.stringify(css));
    assert(html === '<ul>\n  <li>A</li>\n  <li></li>\n</ul>', 'HTML: ' + JSON.stringify(html));
    // the cursor stays in an indented line, where Enter would indent; on the language picker Enter is the picker's
    const htmlBlock = page.locator('[data-content-type="codeBlock"]').nth(1);
    await htmlBlock.locator('select').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    await waitSaved();
    const afterPicker = (await codeOf())[1];
    assert(afterPicker === html, 'Enter in der Sprachauswahl änderte den Code: ' + JSON.stringify(afterPicker));
    await htmlBlock.locator('pre').click();
    await page.keyboard.press('Control+z');
    await waitSaved();
    const typingUndone = (await codeOf())[1];
    assert(
      typingUndone === '<ul>\n  <li></li>\n  <li></li>\n</ul>',
      'Strg+Z (Tippen): ' + JSON.stringify(typingUndone),
    );
    await page.keyboard.press('Control+z');
    await waitSaved();
    const undone = (await codeOf())[1];
    assert(undone === 'ul>li*2', 'Strg+Z: ' + JSON.stringify(undone));
    await page.keyboard.press('Shift+Enter');
    await newBlock('javascript');
    await page.keyboard.type('x');
    await page.keyboard.press('Tab');
    await page.keyboard.type('y');
    await waitSaved();
    const js = (await codeOf())[2];
    assert(js === 'x  y', 'Tab in JavaScript: ' + JSON.stringify(js));
  },
);

await step('Einfügen von Klartext deutet nichts um: kein Markdown, keine Überschrift, keine Liste', async () => {
  const DP = '2026-12-07';
  await page.goto(BASE + '/#/tag/' + DP);
  await editor().click();
  await page.evaluate((t) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', t);
    document
      .querySelector('.lp-editor .bn-editor')
      .dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, '## Titel\n1. Januar\n**fett** und `code` https://developer.mozilla.org/de/');
  await waitSaved();
  const doc = (await serverDay(DP)).doc;
  const types = [];
  const walk = (bs) => {
    for (const b of bs) {
      types.push(b.type);
      walk(b.children ?? []);
    }
  };
  walk(doc);
  const text = docText(doc);
  assert(!types.includes('heading') && !types.includes('numberedListItem'), 'umgedeutet: ' + types.join(','));
  assert(
    text.includes('## Titel') && text.includes('1. Januar') && text.includes('**fett** und `code`'),
    'Text verändert: ' + text,
  );
  assert(text.includes('"href":"https://developer.mozilla.org/de/"'), 'eingefügte Adresse wurde kein Link: ' + text);
});

await step(
  'Wiederholen: Frage mit eingerückter Antwort wird Karte, Unsicher kommt wieder, Mitschrift bleibt unverändert',
  async () => {
    const DR = '2026-12-09';
    await page.goto(BASE + '/#/tag/' + DR);
    await editor().click();
    await page.getByRole('toolbar', { name: 'Einfügen' }).getByRole('button', { name: 'Frage' }).click();
    await page.keyboard.type('Was ist ein Fragment in einer URL?');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Der Teil nach dem #.');
    await waitSaved();
    const revision = (await serverDay(DR)).revision;
    await page.goto(BASE + '/#/wiederholen');
    await page.getByRole('radiogroup', { name: 'Karten' }).getByText('Fragen', { exact: true }).click();
    await page.getByLabel('Von').fill(DR);
    await page.getByLabel('Bis').fill(DR);
    await page.getByText('1 Karte: 1 neu').waitFor();
    await page.getByRole('button', { name: 'Runde starten' }).click();
    await page.getByRole('heading', { name: 'Was ist ein Fragment in einer URL?' }).waitFor();
    const hiddenBefore = await page.getByText('Der Teil nach dem #.').count();
    await page.keyboard.press(' ');
    await page.getByText('Der Teil nach dem #.').waitFor();
    await shot('25-wiederholen');
    await page.keyboard.press('2'); // unsicher: the card comes back once in this round
    await page.getByText('Karte 2 von 2').waitFor();
    await page.getByRole('button', { name: 'Antwort zeigen' }).click();
    await page.getByRole('button', { name: /^Gewusst/ }).click();
    await page.getByText('Runde fertig: 1 gewusst, 1 unsicher, 0 nicht gewusst.').waitFor();
    const rating = await page.evaluate(
      async (d) => (await (await fetch(`/api/review?art=frage&von=${d}&bis=${d}`)).json())[0].rating,
      DR,
    );
    const after = (await serverDay(DR)).revision;
    assert(hiddenBefore === 0, 'Antwort schon vor dem Aufdecken sichtbar');
    assert(rating === 'gewusst', 'Bewertung nicht gespeichert: ' + rating);
    assert(after === revision, `Mitschrift verändert: Revision ${revision} → ${after}`);
  },
);

await step('Werkzeugleiste: ausgeblendete Namen erscheinen bei Maus und Tastatur', async () => {
  await page.goto(BASE + '/#/tag/2026-12-14');
  await editor().waitFor();
  const bar = page.getByRole('toolbar', { name: 'Einfügen' });
  const label = (name) => bar.getByRole('button', { name }).locator('.lp-tool__label');
  const shown = async (name) => (await label(name).evaluate((e) => getComputedStyle(e).display)) !== 'none';
  await page.mouse.move(0, 0);
  // at this window size the editor card is narrower than 60rem, so the structural tools show icons only
  assert(!(await shown('Code')), 'Name „Code“ sollte ausgeblendet sein');
  assert(await shown('Frage'), 'Markierungsarten behalten ihren Namen');
  await bar.getByRole('button', { name: 'Code' }).hover();
  assert(await shown('Code'), 'kein Tooltip bei Hover');
  await page.mouse.move(0, 0);
  await bar.getByRole('button', { name: 'Bild' }).focus();
  await page.keyboard.press('Tab');
  const focused = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
  assert(focused === 'Code', 'Tab führt nicht zum nächsten Werkzeug: ' + focused);
  assert(await shown('Code'), 'kein Tooltip bei Tastaturfokus');
  await page.keyboard.press('Shift+Tab');
});

await step('Fokusmodus: nur der Text, Schreiben wird weiter gespeichert, Strg+Umschalt+F beendet', async () => {
  await page.goto(BASE + '/#/tag/2026-12-14');
  await editor().waitFor();
  const nav = page.getByRole('navigation', { name: 'Hauptnavigation' });
  const rail = page.getByRole('complementary', { name: 'Gliederung des Tages' });
  assert(
    (await nav.isVisible()) && (await rail.isVisible()),
    'Seitenleiste und Gliederung sollten zu Beginn sichtbar sein',
  );
  await page.getByRole('button', { name: 'Fokus' }).click();
  assert(
    !(await nav.isVisible()) && !(await rail.isVisible()),
    'Fokusmodus blendet Seitenleiste oder Gliederung nicht aus',
  );
  assert((await page.getByRole('button', { name: 'Fokus beenden' }).getAttribute('aria-pressed')) === 'true');
  await editor().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Im Fokusmodus notiert');
  await waitSaved();
  assert(
    JSON.stringify((await serverDay('2026-12-14')).doc).includes('Im Fokusmodus notiert'),
    'Text nicht gespeichert',
  );
  await page.keyboard.press('Control+Shift+F');
  await nav.waitFor({ state: 'visible', timeout: 3000 });
  assert(await rail.isVisible(), 'Gliederung kommt nach dem Fokusmodus nicht zurück');
});

await step('Unstrukturierter Text und #Thema sind auffindbar', async () => {
  const tags = await page.evaluate(async () => (await fetch('/api/tags')).json());
  assert(
    tags.some((t) => t.tag === 'css-grid'),
    'Thema css-grid fehlt',
  );
  const r = await page.evaluate(async () =>
    (await fetch('/api/search?q=' + encodeURIComponent('drei Spalten'))).json(),
  );
  assert(r.total >= 1, 'Volltext findet unstrukturierten Text nicht');
});

await step('Tageswechsel über Pfeil, Woche in der Seitenleiste', async () => {
  await page.goto(BASE + '/#/tag/' + D2);
  await editor().waitFor();
  await page.getByRole('link', { name: 'Nächster Unterrichtstag' }).click();
  await page.waitForURL(/2026-12-16/);
  await page.waitForFunction(
    () => document.querySelector('.lp-dayhead h1')?.textContent?.includes('16. Dezember'),
    null,
    { timeout: 5000 },
  );
  const side = await page.locator('.lp-week').innerText();
  assert(
    side.includes('KW 51') && side.includes('Grid Layout'),
    'Wochenleiste zeigt Inhalte nicht: ' + side.slice(0, 120),
  );
});

await step('Wiederfinden: Strg+K, Wortteil „mular“, springt zur Stelle', async () => {
  await page.keyboard.press('Control+k');
  await page.locator('.lp-palette__input').fill('mular');
  await page.locator('.lp-palette__hit').first().waitFor();
  await shot('05-suche-strg-k');
  await page.locator('.lp-palette__hit').first().click();
  await page.waitForURL(/2026-12-14\?block=/);
  const id = decodeURIComponent(page.url().split('block=')[1]);
  await page.locator(`[data-id="${id}"]`).first().waitFor();
  await page.waitForTimeout(500);
  const inView = await page
    .locator(`[data-id="${id}"]`)
    .first()
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight;
    });
  assert(inView, 'Treffer nicht sichtbar');
  await page.goto(BASE + '/#/suche?q=kiste');
  await page.locator('.lp-hit').first().waitFor();
  assert((await page.locator('.lp-hit').first().innerText()).includes('Bild'), 'Bildbeschreibung nicht gefunden');
  await shot('06-suche-seite');
});

await step('Verbindungsabbruch: weiterschreiben, Bild einfügen, neu laden offline, später nachreichen', async () => {
  const D3 = '2026-12-17';
  await page.goto(BASE + '/#/tag/' + D3);
  await editor().waitFor();
  await page.waitForTimeout(500);
  await ctx.setOffline(true);
  await editor().click();
  await page.keyboard.type('Offline geschrieben im Zug', { delay: 5 });
  await page.waitForFunction(
    () => /Offline|Ungesendet/.test(document.querySelector('.lp-status .lp-stable > :last-child')?.textContent ?? ''),
    null,
    { timeout: 8000 },
  );
  const bytes = await pngBytes(page, '#4b3fa0');
  await page.evaluate(async (b) => {
    await navigator.clipboard.write([
      new ClipboardItem({ 'image/png': new Blob([new Uint8Array(b)], { type: 'image/png' }) }),
    ]);
  }, bytes);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+V');
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('[data-content-type="image"] img')].some((i) => i.complete && i.naturalWidth > 0),
    null,
    { timeout: 8000 },
  );
  await page.waitForTimeout(600);
  await shot('07-offline');
  await page.reload();
  await editor().waitFor({ timeout: 10000 });
  assert((await editor().innerText()).includes('Offline geschrieben im Zug'), 'Offline-Text nach Neuladen weg');
  await ctx.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await waitSaved(page, 20000);
  const day = await serverDay(D3);
  assert(docText(day.doc).includes('Offline geschrieben im Zug'), 'Text nicht beim Server');
  const url = docText(day.doc).match(/\/files\/[a-f0-9]{64}\.png/)?.[0];
  assert(url, 'Bild nicht im Dokument');
  let st = 0;
  for (let i = 0; i < 20 && st !== 200; i++) {
    st = await serverFileStatus(url);
    if (st !== 200) await page.waitForTimeout(500);
  }
  assert(st === 200, 'Bild nicht beim Server nachgereicht (' + st + ')');
});

await step('Browser-Neustart mit ungesendeter Änderung (offline geschlossen)', async () => {
  const D4 = '2026-12-18';
  await page.goto(BASE + '/#/tag/' + D4);
  await editor().waitFor();
  await ctx.setOffline(true);
  await editor().click();
  await page.keyboard.type('Vor dem Absturz getippt', { delay: 5 });
  await page.waitForTimeout(700);
  await ctx.close();
  ctx = await chromium.launchPersistentContext(userDir, {
    ...browserOpts,
    viewport: { width: 1440, height: 900 },
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  page = ctx.pages()[0] ?? (await ctx.newPage());
  await watch(page);
  await page.goto(BASE + '/#/tag/' + D4);
  await editor().waitFor({ timeout: 10000 });
  await waitSaved(page, 15000);
  assert((await editor().innerText()).includes('Vor dem Absturz getippt'), 'Text nach Neustart weg');
  assert(docText((await serverDay(D4)).doc).includes('Vor dem Absturz getippt'), 'nicht beim Server');
  return 'weiterhin angemeldet, Entwurf aus dem Browser-Speicher gesendet';
});

await step('Tageswechsel direkt nach dem Tippen und zweites Fenster: keine überflüssige Konfliktkopie', async () => {
  const go = (p, day) => p.evaluate((d) => (location.hash = '#/tag/' + d), day);
  const type = async (p, text) => {
    await editor(p).click();
    await p.keyboard.type(text);
  };
  const check = async (day, text) => {
    const revs = await page.evaluate(async (d) => (await fetch(`/api/days/${d}/revisions`)).json(), day);
    assert(!revs.some((r) => r.kind === 'konflikt'), `${day}: überflüssige Konfliktkopie`);
    assert(docText((await serverDay(day)).doc).includes(text), `${day}: der neueste Text fehlt`);
  };
  const days = ['2026-09-14', '2026-09-15', '2026-09-16', '2026-09-17'];
  for (const [i, day] of days.entries()) {
    await page.goto(BASE + '/#/tag/' + day);
    await editor().waitFor();
    await type(page, 'schnell weiter');
    await page.waitForTimeout(150 + i * 250); // before the save is due, and while it is under way
    await go(page, '2026-09-18');
    if (i % 2) await go(page, day); // and straight back
    await page.waitForTimeout(1500);
    await check(day, 'schnell weiter');
  }

  // a second window on another day sends what waits in the background, but not what is being written here
  const day = '2026-09-10';
  const other = await page.context().newPage();
  await watch(other);
  await other.goto(BASE + '/#/tag/2026-09-11');
  await editor(other).waitFor();
  await page.goto(BASE + '/#/tag/' + day);
  await editor().waitFor();
  await editor().click();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.type(`Satz ${i}. `);
    await page.waitForTimeout(300);
    await other.evaluate(() => window.dispatchEvent(new Event('online')));
  }
  await page.waitForTimeout(300);
  await waitSaved();
  await other.close();
  assert((await editor().innerText()).includes('Satz 5'), 'der geschriebene Text wurde ersetzt');
  await check(day, 'Satz 0. Satz 1. Satz 2. Satz 3. Satz 4. Satz 5.');
});

await step('Zwei Geräte gleichzeitig: nichts wird überschrieben', async () => {
  const D5 = '2026-12-21';
  const b = await chromium.launch(browserOpts);
  const ctx2 = await b.newContext({ viewport: { width: 1200, height: 900 } });
  const p2 = await ctx2.newPage();
  await watch(p2);
  await p2.goto(BASE);
  await p2.getByLabel('Passwort').fill(TEST_PASSWORD);
  await p2.getByRole('button', { name: 'Anmelden' }).click();
  await page.goto(BASE + '/#/tag/' + D5);
  await p2.goto(BASE + '/#/tag/' + D5);
  await editor().waitFor();
  await editor(p2).waitFor();
  await editor().click();
  await page.keyboard.type('Stand vom Laptop');
  await waitSaved();
  await editor(p2).click();
  await p2.keyboard.type('Stand vom iPhone');
  await p2.locator('.lp-banner', { hasText: 'anderen Gerät' }).waitFor({ timeout: 10000 });
  await shot('08-konflikt', p2);
  const revs = await page.evaluate(async (d) => (await fetch(`/api/days/${d}/revisions`)).json(), D5);
  const copy = revs.find((r) => r.kind === 'konflikt');
  assert(copy, 'keine Konfliktkopie');
  const c = await page.evaluate(async (id) => (await fetch('/api/revisions/' + id)).json(), copy.id);
  assert(docText(c.doc).includes('Stand vom iPhone'), 'Konfliktkopie enthält iPhone-Text nicht');
  assert(docText((await serverDay(D5)).doc).includes('Stand vom Laptop'), 'Laptop-Stand überschrieben');
  await b.close();
});

await step('Konflikt, während die Kopie zum Server scheitert: Text bleibt, Kopie folgt später', async () => {
  const D6 = '2026-12-22';
  const b = await chromium.launch(browserOpts);
  const ctx2 = await b.newContext({ viewport: { width: 1200, height: 900 } });
  const p2 = await ctx2.newPage();
  await watch(p2);
  await p2.goto(BASE);
  await p2.getByLabel('Passwort').fill(TEST_PASSWORD);
  await p2.getByRole('button', { name: 'Anmelden' }).click();
  await page.goto(BASE + '/#/tag/' + D6);
  await p2.goto(BASE + '/#/tag/' + D6);
  await editor().waitFor();
  await editor(p2).waitFor();
  await p2.route('**/conflict-copy', (r) => r.abort());
  await editor().click();
  await page.keyboard.type('Laptop zuerst');
  await waitSaved();
  await editor(p2).click();
  await p2.keyboard.type('Zweitgeraet ohne Kopie');
  await p2.locator('.lp-status[data-status="fehler"]').waitFor({ timeout: 10000 });
  assert((await editor(p2).innerText()).includes('Zweitgeraet ohne Kopie'), 'Text nach gescheiterter Kopie ersetzt');
  await p2.unroute('**/conflict-copy');
  await p2.locator('.lp-banner', { hasText: 'anderen Gerät' }).waitFor({ timeout: 20000 });
  const revs = await page.evaluate(async (d) => (await fetch(`/api/days/${d}/revisions`)).json(), D6);
  const copy = revs.find((r) => r.kind === 'konflikt');
  assert(copy, 'keine Konfliktkopie nach erneutem Versuch');
  const c = await page.evaluate(async (id) => (await fetch('/api/revisions/' + id)).json(), copy.id);
  assert(docText(c.doc).includes('Zweitgeraet ohne Kopie'), 'Kopie enthält Text nicht');
  assert(docText((await serverDay(D6)).doc).includes('Laptop zuerst'), 'Laptop-Stand überschrieben');
  await b.close();
  return 'Status „Fehler“, Text blieb stehen, Kopie nach Freigabe angelegt';
});

await step(
  'Spalten: anlegen, neben einen Block ziehen, Breite per Tastatur und Maus, Blockmenü, /-Menü, Strg+Z, auflösen, schmal, Druck, Suche',
  async () => {
    const D = '2026-12-11';
    const P = (id, text) => ({
      id,
      type: 'paragraph',
      props: {},
      content: [{ type: 'text', text, styles: {} }],
      children: [],
    });
    const put = await page.evaluate(
      // a day of the test week: replaced by the blocks this step needs
      async ([d, doc, format]) => {
        const { revision } = await (await fetch('/api/days/' + d)).json();
        return (
          await fetch('/api/days/' + d, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ format, baseRevision: revision ?? 0, doc }),
          })
        ).status;
      },
      [
        D,
        [P('ca', 'Code links'), P('cb', 'Ergebnis'), P('cc', 'Merksatz daneben'), P('cd', 'Noch ein Absatz')],
        DOC_FORMAT,
      ],
    );
    assert(put === 200, 'Tag nicht angelegt: ' + put);
    await page.goto(`${BASE}/#/tag/${D}`);
    await editor().waitFor();
    // [a | b] for columns, ids of the test blocks, "neu" for a block the editor made
    const shape = (bs) =>
      bs
        .map((b) =>
          b.type === 'columnList'
            ? `[${b.children.map((c) => shape(c.children)).join(' | ')}]`
            : b.id.startsWith('c') && b.id.length === 2
              ? b.id
              : 'neu',
        )
        .join(' ');
    const now = async () => {
      await page.waitForTimeout(400);
      await waitSaved();
      return shape((await serverDay(D)).doc);
    };
    const menu = async (id, item) => {
      await page.mouse.move(5, 5);
      await page.locator(`[data-id="${id}"] [data-content-type]`).first().hover();
      await page.waitForTimeout(250);
      await page.locator('.bn-side-menu [draggable="true"]').click();
      await page.getByRole('menuitem', { name: item }).click();
    };

    // 1. from the toolbar: this block left, the cursor in the empty right column
    await page.locator('[data-id="ca"] [data-content-type="paragraph"]').click();
    await page.getByRole('button', { name: 'Spalten' }).click();
    await page.keyboard.type('Rechts getippt');
    assert((await now()) === '[ca | neu] cb cc cd', 'Werkzeugleiste: ' + (await now()));

    // 2. drag a block onto the right edge of another: a vertical line shows where, then they stand side by side
    await page.mouse.move(5, 5);
    const source = page.locator('[data-id="cc"] [data-content-type="paragraph"]');
    await source.hover();
    await page.waitForTimeout(250);
    const grip = await page.locator('.bn-side-menu [draggable="true"]').boundingBox();
    const target = await page.locator('[data-id="cd"] [data-content-type="paragraph"]').boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    // a hand moves a few pixels first: the browser starts dragging only then
    for (let i = 1; i <= 4; i++) await page.mouse.move(grip.x + grip.width / 2 + i * 2, grip.y + grip.height / 2 + i);
    const [tx, ty] = [target.x + target.width - 12, target.y + target.height / 2];
    for (let i = 1; i <= 12; i++)
      await page.mouse.move(grip.x + ((tx - grip.x) * i) / 12, grip.y + ((ty - grip.y) * i) / 12);
    const line = await page.locator('.prosemirror-dropcursor-vertical').count();
    await page.mouse.up();
    assert(line === 1, 'keine senkrechte Linie beim Ziehen');
    assert((await now()) === '[ca | neu] cb [cd | cc]', 'Ziehen: ' + (await now()));

    // 3. width by keyboard on the handle between the columns
    const handle = page.locator('.lp-column__handle').first();
    await handle.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(400);
    await waitSaved();
    const widths = (await serverDay(D)).doc[0].children.map((c) => c.props.width);
    assert(widths[0] === 1.2 && widths[1] === 0.8, 'Breiten: ' + widths.join(' / '));
    assert((await handle.getAttribute('aria-valuenow')) === '60', 'aria-valuenow');

    // ... and by mouse: one drag through several places is one step for Strg+Z
    const hb = await handle.boundingBox();
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    for (const dx of [-30, -60, -90]) await page.mouse.move(hb.x + hb.width / 2 + dx, hb.y + hb.height / 2);
    await page.mouse.up();
    await page.waitForTimeout(400);
    await waitSaved();
    const dragged = (await serverDay(D)).doc[0].children.map((c) => c.props.width);
    assert(dragged[0] < 1.2, 'Ziehen am Trenner: ' + dragged.join(' / '));
    await page.locator('[data-id="cb"] [data-content-type="paragraph"]').click();
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(400);
    await waitSaved();
    const back = (await serverDay(D)).doc[0].children.map((c) => c.props.width);
    assert(back[0] === 1.2 && back[1] === 0.8, 'ein Strg+Z nach dem Ziehen: ' + back.join(' / '));

    // 4. block menu, for keyboard and touch; Strg+Z takes it back in one step
    await menu('cb', 'Neben den Block darüber');
    assert((await now()) === '[ca | neu | cb] [cd | cc]', 'Blockmenü: ' + (await now()));
    await page.keyboard.press('Control+z');
    assert((await now()) === '[ca | neu] cb [cd | cc]', 'Strg+Z: ' + (await now()));
    // the same actions without a mouse: the / menu in the block
    await page.locator('[data-id="cc"] [data-content-type="paragraph"]').click();
    await page.keyboard.press('End');
    await page.keyboard.type('/lösen');
    await page.getByRole('option', { name: /Aus den Spalten lösen/ }).waitFor();
    await page.keyboard.press('Enter');
    assert((await now()) === '[ca | neu] cb cd cc', 'herauslösen: ' + (await now()));
    const cc = (await serverDay(D)).doc.find((b) => b.id === 'cc');
    assert(cc.content.map((c) => c.text).join('') === 'Merksatz daneben', 'Text nach /-Menü: ' + JSON.stringify(cc));
    await shot('30-spalten');

    // 5. in a narrow editor one below the other, in reading order
    await page.setViewportSize({ width: 520, height: 900 });
    await page.waitForTimeout(300);
    const stacked = await page.evaluate(() => {
      const [l, r] = document.querySelectorAll('.lp-column');
      return l && r && r.getBoundingClientRect().top >= l.getBoundingClientRect().bottom - 1;
    });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    await shot('31-spalten-schmal');
    await page.setViewportSize({ width: 1440, height: 900 });
    assert(stacked && !overflow, `schmal: untereinander ${stacked}, waagerecht scrollen ${overflow}`);

    // 6. found by search, printed side by side
    const hits = await page.evaluate(async () => (await fetch('/api/search?q=getippt')).json());
    assert(JSON.stringify(hits).includes('2026-12-11'), 'Suche findet Text in der Spalte nicht');
    await page.goto(BASE + '/#/uebersicht/2026-12-11');
    await page.getByRole('link', { name: 'Woche als PDF oder Markdown' }).click();
    await page.locator('.lp-doc__columns').waitFor();
    await page.emulateMedia({ media: 'print' });
    const side = await page.evaluate(() => {
      const [l, r] = document.querySelectorAll('.lp-doc__column');
      return r.getBoundingClientRect().left > l.getBoundingClientRect().right;
    });
    await page.emulateMedia({ media: 'screen' });
    assert(side, 'Druck: Spalten nicht nebeneinander');

    // 7. back on the day: dissolve, nothing lost
    await page.goto(`${BASE}/#/tag/${D}`);
    await editor().waitFor();
    await menu('ca', 'Spalten auflösen');
    assert((await now()) === 'ca neu cb cd cc', 'auflösen: ' + (await now()));
  },
);

await step('Abgelehntes Bild in einem leeren Absatz: was darunter eingerückt steht, bleibt', async () => {
  const D = '2026-12-10';
  const P = (id, text, children = []) => ({
    id,
    type: 'paragraph',
    props: {},
    content: text ? [{ type: 'text', text, styles: {} }] : [],
    children,
  });
  const put = await page.evaluate(
    async ([d, doc, format]) => {
      const { revision } = await (await fetch('/api/days/' + d)).json();
      const r = await fetch('/api/days/' + d, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format, baseRevision: revision ?? 0, doc }),
      });
      return r.status;
    },
    [D, [P('ua', 'oben'), P('ue', '', [P('uk', 'Notiz drunter')]), P('uz', 'unten')], DOC_FORMAT],
  );
  assert(put === 200, 'Tag nicht angelegt: ' + put);
  await page.goto(`${BASE}/#/tag/${D}`);
  await editor().waitFor();
  // BlockNote turns the empty paragraph into the picture, children included
  await page.locator('[data-id="ue"] > .bn-block > [data-content-type="paragraph"]').click();
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array([66, 77, 0, 0])], 'alt.bmp', { type: 'image/bmp' }));
    document.activeElement.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
    );
  });
  await page.getByRole('alert').filter({ hasText: 'Bild nicht eingefügt' }).waitFor({ timeout: 4000 });
  await page.waitForTimeout(400);
  await waitSaved();
  const doc = JSON.stringify((await serverDay(D)).doc);
  assert(doc.includes('Notiz drunter') && !doc.includes('"image"'), 'nach dem abgelehnten Bild: ' + doc);
  await page.getByRole('button', { name: 'Hinweis schließen' }).click();
});

await step('Schmales Fenster neben VS Code (960 px) und 700 px', async () => {
  await page.setViewportSize({ width: 960, height: 1000 });
  await page.goto(BASE + '/#/tag/2026-12-14');
  await editor().waitFor();
  await page.waitForTimeout(600);
  assert(await page.getByRole('button', { name: 'Gliederung' }).isVisible(), 'Gliederung-Knopf fehlt');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
  assert(!overflow, 'waagerechtes Scrollen bei 960 px');
  await shot('09-schmal-960');
  await page.getByRole('button', { name: 'Gliederung' }).click();
  await page.locator('.lp-rail').waitFor();
  await shot('10-schmal-960-gliederung');
  await page.getByRole('button', { name: 'Gliederung schließen' }).click();
  await page.keyboard.press('Control+Shift+F');
  await shot('11-fokus');
  await page.keyboard.press('Control+Shift+F');
  await page.setViewportSize({ width: 700, height: 1000 });
  await page.waitForTimeout(300);
  assert(await page.getByRole('button', { name: 'Menü öffnen' }).isVisible(), 'Menüknopf fehlt bei 700 px');
  await shot('12-schmal-700');
  await page.setViewportSize({ width: 1440, height: 900 });
});

await step('Dunkles Farbschema', async () => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(BASE + '/#/tag/2026-12-14');
  await editor().waitFor();
  await page.waitForTimeout(500);
  await shot('13-dunkel');
  await page.evaluate(AXE); // evaluate is not subject to the page's CSP
  const r = await page.evaluate(async () =>
    (await window.axe.run(document, { runOnly: ['wcag2aa'] })).violations
      .filter((v) => v.id === 'color-contrast')
      .map((v) => v.nodes.length),
  );
  // the open language list is drawn by the browser in the dark scheme, so its option text must be light
  await page.goto(BASE + '/#/tag/' + D2);
  await page.locator('[data-content-type="codeBlock"]').first().waitFor();
  const option = await page.$eval('[data-content-type="codeBlock"] select option', (o) => getComputedStyle(o).color);
  await page.emulateMedia({ colorScheme: 'light' });
  assert(!r.length, 'Kontrastfehler im Dunkelmodus: ' + r);
  assert(option !== 'rgb(0, 0, 0)', 'Sprachliste im Dunkelmodus schwarz auf dunkel');
});

await step('Breite der Mitschrift: Breit und Volle Breite, bleibt nach Neuladen', async () => {
  await page.setViewportSize({ width: 2560, height: 1200 });
  const width = async (setting) => {
    await page.goto(BASE + '/#/einstellungen');
    await page.getByRole('radiogroup', { name: 'Breite der Mitschrift' }).getByText(setting, { exact: true }).click();
    await page.reload();
    await page.goto(BASE + '/#/tag/2026-12-14');
    await editor().waitFor();
    return page.$eval('.lp-day__main', (e) => e.getBoundingClientRect().width);
  };
  const standard = await width('Standard');
  const breit = await width('Breit');
  const voll = await width('Volle Breite');
  await width('Standard');
  await page.setViewportSize({ width: 1440, height: 900 });
  assert(standard < breit && breit < voll, `Breiten ${standard} / ${breit} / ${voll}`);
});

await step('iPhone-Ansicht (Edge mit iPhone-13-Profil): anmelden, nachschlagen, Menü', async () => {
  const b = await chromium.launch(browserOpts);
  const { defaultBrowserType, ...iphone } = devices['iPhone 13'];
  const m = await b.newContext({ ...iphone });
  const p = await m.newPage();
  await watch(p);
  await p.goto(BASE);
  await p.getByLabel('Passwort').fill(TEST_PASSWORD);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await p.goto(BASE + '/#/tag/2026-12-14');
  await editor(p).waitFor();
  await p.waitForTimeout(800);
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
  await shot('14-iphone-tag', p);
  await p.getByRole('button', { name: 'Menü öffnen' }).tap();
  await p.locator('.lp-side').waitFor();
  await shot('15-iphone-menue', p);
  await p.goto(BASE + '/#/suche?q=flex');
  await p.locator('.lp-hit').first().waitFor();
  await shot('16-iphone-suche', p);
  await b.close();
  assert(!overflow, 'waagerechtes Scrollen auf dem iPhone');
});

await step('Druckansicht: lange Woche als PDF auf A4, Markdown-ZIP mit Bildern, ohne Bedienelemente', async () => {
  // a long day in the imported week: many paragraphs, a long code block and a table, to force page breaks
  const long = [
    ...Array.from({ length: 60 }, (_, i) => ({
      id: 'l' + i,
      type: 'paragraph',
      props: {},
      content: [
        { type: 'text', text: `Absatz ${i + 1}: ` + 'Lange Mitschrift für den Ausdruck. '.repeat(6), styles: {} },
      ],
      children: [],
    })),
    {
      id: 'lc',
      type: 'codeBlock',
      props: { language: 'javascript' },
      content: [
        { type: 'text', text: Array.from({ length: 80 }, (_, i) => `const zeile${i} = ${i};`).join('\n'), styles: {} },
      ],
      children: [],
    },
  ];
  const saved = await page.evaluate(
    // the day may already hold notes when the suite runs on it (it is then "today"), so it goes on from them
    async ([doc, format]) => {
      const { revision } = await (await fetch('/api/days/2026-12-16')).json();
      return (
        await fetch('/api/days/2026-12-16', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ format, baseRevision: revision ?? 0, doc }),
        })
      ).status;
    },
    [long, DOC_FORMAT],
  );
  assert(saved === 200, 'langer Tag nicht gespeichert: ' + saved);
  await page.goto(BASE + '/#/uebersicht/2026-12-14');
  await page.getByRole('link', { name: 'Woche als PDF oder Markdown' }).click();
  await page.locator('.lp-print__day').nth(1).waitFor();
  await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode().catch(() => {}))));
  const info = await page.evaluate(() => ({
    title: document.title,
    days: document.querySelectorAll('.lp-print__day').length,
    broken: [...document.images].filter((i) => !i.naturalWidth).length,
    images: document.images.length,
  }));
  await page.emulateMedia({ media: 'print' });
  const barHidden = await page.locator('.lp-print__bar').isHidden();
  const pdf = await page.pdf({ preferCSSPageSize: true });
  await page.emulateMedia({ media: 'screen' });
  writeFileSync(join(OUT, 'druck-woche.pdf'), pdf);
  const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Markdown mit Bildern (ZIP)' }).click(),
  ]);
  assert(info.title === 'tagstep-2026-12-14_bis_2026-12-20', 'Dateiname: ' + info.title);
  assert(dl.suggestedFilename() === info.title + '.zip', 'ZIP-Name: ' + dl.suggestedFilename());
  assert(info.days >= 2 && info.images > 0 && !info.broken, 'Druckinhalt: ' + JSON.stringify(info));
  assert(barHidden, 'Bedienleiste wird mitgedruckt');
  assert(pages >= 4, 'zu wenige Seiten: ' + pages);
  return `${pages} Seiten, ${info.images} Bilder`;
});

await step(
  'Zweites Sicherungsziel: fehlender Ordner wird gemeldet, vorhandener geprüft, gesichert und ausgetragen',
  async () => {
    const target = mkdtempSync(join(tmpdir(), 'lernpilot-e2e-ziel-'));
    tempDirs.push(target);
    await page.goto(BASE + '/#/einstellungen');
    const field = page.getByLabel(/Ordner auf USB-Festplatte oder NAS/);
    await field.fill(join(target, 'fehlt'));
    await page.getByRole('button', { name: 'Prüfen und eintragen' }).click();
    await page.getByRole('status').filter({ hasText: 'Ordner nicht gefunden' }).waitFor();
    await field.fill(target);
    await page.getByRole('button', { name: 'Prüfen und eintragen' }).click();
    await page.getByRole('status').filter({ hasText: 'Eingetragen und gesichert' }).waitFor();
    await page.locator('.lp-targets li', { hasText: target }).waitFor();
    await shot('26-sicherungsziel');
    const written = readdirSync(join(target, 'db')).filter((f) => f.endsWith('.sqlite')).length;
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Austragen' }).click();
    await page.getByRole('status').filter({ hasText: 'Ausgetragen' }).waitFor();
    assert(written === 1, 'keine Sicherung im Ziel: ' + written);
    // the message comes first, the list follows with the next answer of the server
    await page.locator('.lp-targets li').waitFor({ state: 'detached' });
  },
);

// ---------- 0.6: live preview and playground ----------
const code = (id, language, text) => ({
  id,
  type: 'codeBlock',
  props: { language },
  content: [{ type: 'text', text, styles: {} }],
  children: [],
});
const preview = (id) => ({ id, type: 'codePreview', props: { height: 320 }, children: [] });
const heading = (id, text) => ({
  id,
  type: 'heading',
  props: { level: 2 },
  content: [{ type: 'text', text, styles: {} }],
  children: [],
});
const putDay = async (day, doc, p = page) => {
  const status = await p.evaluate(
    async ([d, doc, format]) =>
      (
        await fetch('/api/days/' + d, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ format, baseRevision: 0, doc }),
        })
      ).status,
    [day, doc, DOC_FORMAT],
  );
  assert(status === 200, `Tag ${day} nicht gespeichert: ${status}`);
};
const codeBlocks = async (day) =>
  (await serverDay(day)).doc
    .flatMap(function all(b) {
      return [b, ...(b.children ?? []).flatMap(all)];
    })
    .filter((b) => b.type === 'codeBlock')
    .map((b) => `${b.props.language}:${b.content.map((c) => c.text).join('')}`);
// what a frame shows, read from inside it (Playwright reaches sandboxed frames over the DevTools protocol)
const inFrame = (p, frameSel, sel, fn) => p.frameLocator(frameSel).locator(sel).evaluate(fn);

await step('Live-Vorschau neben CSS in Spalten: Änderung am CSS zeigt sich sofort, ohne Speichern', async () => {
  const day = '2026-11-03';
  await putDay(day, [
    heading('pv-h', 'Box'),
    code('pv-html', 'html', '<div class="box">Hallo</div>'),
    {
      id: 'pv-cols',
      type: 'columnList',
      props: {},
      children: [
        {
          id: 'pv-c1',
          type: 'column',
          props: { width: 1 },
          children: [code('pv-css', 'css', '.box { color: rgb(200, 0, 0); }')],
        },
        { id: 'pv-c2', type: 'column', props: { width: 1 }, children: [preview('pv-prev')] },
      ],
    },
  ]);
  await page.goto(BASE + '/#/tag/' + day);
  const frame = '.lp-preview iframe';
  await page.frameLocator(frame).locator('.box').waitFor();
  const before = await inFrame(page, frame, '.box', (el) => getComputedStyle(el).color);
  await page.locator('[data-content-type="codeBlock"]', { hasText: '.box' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' .box { font-weight: 700; }');
  await page.waitForFunction(
    () => {
      const f = document.querySelector('.lp-preview iframe');
      return f?.getAttribute('srcdoc')?.includes('font-weight: 700');
    },
    null,
    { timeout: 3000 },
  );
  const weight = await inFrame(page, frame, '.box', (el) => getComputedStyle(el).fontWeight);
  await shot('30-vorschau-spalten');
  assert(before === 'rgb(200, 0, 0)', 'CSS nicht in der Vorschau: ' + before);
  assert(weight === '700', 'Änderung nicht in der Vorschau: ' + weight);
  await waitSaved();
});

await step('Live-Vorschau über das /-Menü: „daneben“ stellt sie als Spalte neben den Code darüber', async () => {
  const day = '2026-11-11';
  await putDay(day, [
    heading('sl-h', 'Farbe'),
    code('sl-css', 'css', 'p { color: rgb(0, 0, 200); }'),
    { id: 'sl-p', type: 'paragraph', props: {}, content: [], children: [] },
  ]);
  await page.goto(BASE + '/#/tag/' + day);
  await page.locator('[data-id="sl-p"] [data-content-type="paragraph"]').click();
  await page.keyboard.type('/vorschau');
  await page.getByRole('option', { name: /Live-Vorschau daneben/ }).waitFor();
  const offered = await page.getByRole('option', { name: /Live-Vorschau/ }).count();
  await page.getByRole('option', { name: /Live-Vorschau daneben/ }).click();
  await page.locator('.lp-columns .lp-preview').waitFor();
  await waitSaved();
  const top = (await serverDay(day)).doc.map((b) =>
    b.type === 'columnList'
      ? `[${b.children.map((c) => c.children.map((x) => x.type).join('+')).join(' | ')}]`
      : b.type,
  );
  assert(offered === 2, 'Einträge im /-Menü: ' + offered);
  // BlockNote leaves an empty paragraph after a block without text, to write on
  assert(top.join(' ') === 'heading [codeBlock | codePreview] paragraph', 'Aufbau: ' + top.join(' '));
});

const blockCode = (p, id) => p.locator(`[data-id="${id}"] [data-content-type="codeBlock"]`).first();
const previewButton = (p) => p.locator('.lp-blockactions').getByRole('button', { name: 'Vorschau', exact: true });
/** the saved day as text: block types, [x | y] for columns; an empty paragraph BlockNote adds to write on is left out */
const dayShape = async (day, p = page) => {
  await waitSaved(p);
  return (await serverDay(day, p)).doc
    .filter((b) => b.type !== 'paragraph' || b.content.length)
    .map((b) =>
      b.type === 'columnList'
        ? `[${b.children.map((c) => c.children.map((x) => x.type).join('+')).join(' | ')}]`
        : b.type,
    )
    .join(' ');
};
const menuTexts = async () => {
  await page.getByRole('menuitem').first().waitFor();
  return page.getByRole('menuitem').allInnerTexts();
};
const inView = (locator) =>
  locator.evaluate((el) => {
    const b = el.getBoundingClientRect();
    return b.height > 0 && b.top >= 0 && b.bottom <= innerHeight + 1;
  });
const previewDay = (prefix, rest = []) => [
  heading(`${prefix}-h`, 'Leiste'),
  code(`${prefix}-html`, 'html', '<nav class="leiste">Start</nav>'),
  code(`${prefix}-css`, 'css', '.leiste {\n  color: rgb(0, 0, 200);\n}'),
  {
    id: `${prefix}-p`,
    type: 'paragraph',
    props: {},
    content: [{ type: 'text', text: 'Notiz', styles: {} }],
    children: [],
  },
  ...rest,
];

await step('Vorschau am Codeblock (Maus): Auswahl, unter den Code oder daneben, Cursor bleibt, Strg+Z', async () => {
  const day = '2026-09-21';
  await putDay(day, previewDay('vb'));
  await page.goto(BASE + '/#/tag/' + day);
  await blockCode(page, 'vb-html').click();
  await page.keyboard.press('End');
  await page.keyboard.type('<p>a</p>');
  await previewButton(page).click();
  const offered = await menuTexts();
  await shot('32-vorschau-menue');
  await page.getByRole('menuitem', { name: /Unter dem Code/ }).click();
  await page.locator('.lp-preview').waitFor();
  const below = await dayShape(day);
  const seen = await inView(page.locator('.lp-preview'));
  // writing goes on where it was, and Strg+Z takes back only the preview
  await page.keyboard.type('<b>b</b>');
  await page.waitForFunction(() => /<b>b<\/b>/.test(document.querySelector('.lp-preview iframe')?.srcdoc ?? ''));
  await page.keyboard.press('Control+z');
  const text = async () => (await blockCode(page, 'vb-html').locator('code').textContent()) ?? '';
  const undoneText = await text();
  await page.keyboard.press('Control+z');
  await page.locator('.lp-preview').waitFor({ state: 'detached' });
  const kept = await text();

  await blockCode(page, 'vb-css').click();
  await page.keyboard.press('Control+Home');
  await blockCode(page, 'vb-css')
    .locator('code')
    .click({ position: { x: 4, y: 8 } });
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await previewButton(page).click();
  await page.getByRole('menuitem', { name: /Rechts neben diesem Codeblock/ }).click();
  await page.locator('.lp-columns .lp-preview').waitFor();
  await page.keyboard.type('xy');
  const beside = await dayShape(day);
  const css = await blockCode(page, 'vb-css').locator('code').textContent();
  // the buttons moved with the block into its column
  const { inColumn, middleFree } = await page.locator('.lp-blockactions').evaluate((row) => {
    const column = document.querySelector('[data-id="vb-css"]').getBoundingClientRect();
    const b = row.getBoundingClientRect();
    const first = row.querySelector('button').getBoundingClientRect();
    return {
      inColumn: b.left >= column.left && b.right <= column.right + 1,
      middleFree: first.left > (column.left + column.right) / 2,
    };
  });
  await shot('33-vorschau-daneben');
  assert(offered.length === 2, 'Angebot: ' + JSON.stringify(offered));
  assert(below === 'heading codeBlock codeBlock codePreview paragraph', 'Unter dem Code: ' + below);
  assert(seen, 'die neue Vorschau ist nicht im Bild');
  assert(undoneText.endsWith('<p>a</p>'), 'Strg+Z nach dem Weiterschreiben: ' + undoneText);
  assert(kept.endsWith('<p>a</p>'), 'Strg+Z nahm mehr als die Vorschau: ' + kept);
  assert(beside === 'heading codeBlock [codeBlock | codePreview] paragraph', 'Daneben: ' + beside);
  assert(css?.startsWith('.xyleiste'), 'der Cursor blieb nicht im Code: ' + css);
  assert(inColumn, 'die Knöpfe stehen nicht an ihrem Block');
  assert(middleFree, 'die Knöpfe verdecken in der Spalte die Mitte der ersten Codezeile');
});

await step('Vorschau am Codeblock: eine vorhandene bleibt, wo sie ist, bis man das Verschieben wählt', async () => {
  const day = '2026-09-22';
  const filler = Array.from({ length: 40 }, (_, i) => ({
    id: `vv-${i}`,
    type: 'paragraph',
    props: {},
    content: [{ type: 'text', text: `Zeile ${i}`, styles: {} }],
    children: [],
  }));
  await putDay(day, [...previewDay('vv', filler), preview('vv-prev')]);
  await page.goto(BASE + '/#/tag/' + day);
  const revision = async () => (await serverDay(day)).revision;
  const before = await revision();
  await blockCode(page, 'vv-css').click();
  await previewButton(page).click();
  const offered = await menuTexts();
  await shot('34-vorschau-vorhanden');
  await page.getByRole('menuitem', { name: /springen/ }).click();
  await page.locator('[data-id="vv-prev"].lp-flash').first().waitFor();
  const seen = await inView(page.locator('.lp-preview'));
  await page.waitForTimeout(1500); // longer than the pause before saving
  const after = await revision();

  await blockCode(page, 'vv-css').click();
  await previewButton(page).click();
  await page.getByRole('menuitem', { name: /verschieben/ }).click();
  await page.locator('.lp-columns [data-id="vv-prev"]').first().waitFor();
  const previews = await page.locator('.lp-preview').count();
  await waitSaved();
  const moved = await revision();
  // now it stands beside: there is nothing to choose, the button leads to it
  await previewButton(page).click();
  await page.locator('[data-id="vv-prev"].lp-flash').first().waitFor();
  const menus = await page.getByRole('menuitem').count();
  await page.waitForTimeout(1500);
  const last = await revision();
  assert(offered.length === 2 && /springen/.test(offered[0]), 'Angebot: ' + JSON.stringify(offered));
  assert(seen, 'der Sprung zeigt die Vorschau nicht');
  assert(after === before, 'der Sprung hat die Mitschrift geändert');
  assert(moved > before && previews === 1, `verschoben: Stand ${moved}, ${previews} Vorschauen`);
  assert(menus === 0 && last === moved, `daneben: ${menus} Einträge, Stand ${last} statt ${moved}`);
});

await step('Vorschau am Codeblock mit der Tastatur: Pfeiltasten, Esc zurück zum Knopf, Enter', async () => {
  const day = '2026-09-23';
  await putDay(day, previewDay('vt'));
  await page.goto(BASE + '/#/tag/' + day);
  await blockCode(page, 'vt-css').click();
  await previewButton(page).focus();
  const focused = () => page.evaluate(() => document.activeElement?.textContent ?? '');
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem').first().waitFor();
  await page.waitForFunction(() => document.activeElement?.closest('[role="menu"]'));
  await page.keyboard.press('ArrowDown');
  if (!/daneben/.test(await focused())) await page.keyboard.press('ArrowDown'); // the first press enters the list
  const second = await focused();
  const expanded = await previewButton(page).getAttribute('aria-expanded');
  await page.keyboard.press('Escape');
  await page.getByRole('menuitem').first().waitFor({ state: 'detached' });
  const back = await focused();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement?.closest('[role="menu"]'));
  while (!/daneben/.test(await focused())) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.locator('.lp-columns .lp-preview').waitFor();
  const inEditor = await page.evaluate(() => !!document.activeElement?.closest('.bn-editor'));
  await waitSaved();
  assert(/daneben/.test(second), 'Pfeiltaste führt zu: ' + second);
  assert(expanded === 'true', 'aria-expanded: ' + expanded);
  assert(back === 'Vorschau', 'nach Esc liegt der Fokus auf: ' + back.slice(0, 40));
  assert(inEditor, 'nach der Auswahl liegt der Fokus nicht im Text');
});

await step('Schmales Fenster mit Maus: Vorschau ohne Auswahl unter den Code, Namen als Tooltip', async () => {
  const day = '2026-09-24';
  await putDay(day, previewDay('vs'));
  await page.setViewportSize({ width: 520, height: 900 });
  await page.goto(BASE + '/#/tag/' + day);
  await blockCode(page, 'vs-css').hover();
  const label = previewButton(page).locator('.lp-blockaction__label');
  const width = () => label.evaluate((e) => e.getBoundingClientRect().width);
  await blockCode(page, 'vs-css').click();
  const quiet = await width();
  await previewButton(page).focus();
  const named = await width();
  await previewButton(page).click();
  await page.locator('.lp-preview').waitFor();
  const menus = await page.getByRole('menuitem').count();
  const shape = await dayShape(day);
  await page.setViewportSize({ width: 1440, height: 900 });
  assert(quiet <= 1 && named > 40, `Name ${quiet} px, mit Fokus ${named} px`);
  assert(menus === 0, 'Auswahl trotz schmalem Fenster');
  assert(shape === 'heading codeBlock codeBlock codePreview paragraph', 'Aufbau: ' + shape);
});

/** "Vorschau" by touch on phones of three widths and a tablet; the same for Edge and WebKit, the engine of Safari. */
async function previewByTouch(engine, launch, day) {
  const b = await engine.launch(launch);
  const report = [];
  try {
    for (const [i, [width, height]] of [
      [390, 844],
      [360, 740],
      [320, 568],
      [820, 1180],
    ].entries()) {
      const date = `${day}${i}`;
      await putDay(date, previewDay(`vh${i}`));
      const m = await b.newContext({
        viewport: { width, height },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        storageState: await ctx.storageState(),
      });
      const p = await m.newPage();
      const errors = [];
      // Safari does not know interactive-widget (index.html, for Android) and says so
      const known = /interactive-widget/;
      p.on('console', (e) => e.type() === 'error' && !known.test(e.text()) && errors.push(e.text()));
      p.on('pageerror', (e) => errors.push(e.message));
      await p.goto(`${BASE}/#/tag/${date}`);
      const css = blockCode(p, `vh${i}-css`);
      await css.waitFor();
      await p.evaluate(() => document.fonts.ready);
      const idle = await css.evaluate((e) => e.getBoundingClientRect().height);
      await css.tap({ position: { x: 60, y: 40 } });
      await previewButton(p).waitFor();
      const row = await css.evaluate((block) => {
        const box = block.getBoundingClientRect();
        const text = block.querySelector('code').getBoundingClientRect();
        const buttons = [...document.querySelectorAll('.lp-blockaction')].map((el) => ({
          name: el.querySelector('.lp-blockaction__label'),
          box: el.getBoundingClientRect(),
        }));
        return {
          height: box.height,
          count: buttons.length,
          lines: new Set(buttons.map((x) => Math.round(x.box.top))).size,
          smallest: Math.min(...buttons.map((x) => Math.min(x.box.height, x.box.width))),
          inside: buttons.every(
            (x) => x.box.left >= box.left && x.box.right <= box.right && x.box.bottom <= box.bottom,
          ),
          coversCode: buttons.some((x) => x.box.top < text.bottom),
          named: buttons.every((x) => {
            const n = x.name.getBoundingClientRect();
            return n.width > 20 && n.left >= x.box.left && n.right <= x.box.right && n.bottom <= x.box.bottom;
          }),
          sideways: document.documentElement.scrollWidth - innerWidth,
        };
      });
      const name = `35-vorschau-touch-${engine.name()}-${width}`;
      await shot(name, p);
      await previewButton(p).tap();
      const tablet = width > 800;
      if (tablet) {
        const items = p.getByRole('menuitem');
        await items.first().waitFor();
        const heights = await items.evaluateAll((all) => all.map((e) => e.getBoundingClientRect().height));
        await shot(`${name}-menue`, p);
        assert(heights.length === 2 && Math.min(...heights) >= 48, 'Menü auf dem Tablet: ' + heights.join(', '));
        await items.last().tap();
      }
      await p.locator('.lp-preview').waitFor();
      await p.waitForTimeout(400);
      const seen = await inView(p.locator('.lp-preview'));
      // its head must be visible, not under the app's bar at the top
      const bar = await p.locator('.lp-preview__label').evaluate((e) => {
        const b = e.getBoundingClientRect();
        return e.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
      });
      const follows = await css.evaluate((block) => {
        const b = block.getBoundingClientRect();
        const row = document.querySelector('.lp-blockactions').getBoundingClientRect();
        return Math.abs(row.left - b.left - 6) < 1.5 && Math.abs(b.right - row.right - 6) < 1.5;
      });
      const typing = await p.evaluate(() => !!document.activeElement?.closest('.bn-editor'));
      await shot(`${name}-danach`, p);
      const shape = await dayShape(date, p);
      await m.close();
      const at = `${width} px: `;
      assert(row.count === 4 && row.named, at + 'Name fehlt oder ragt heraus');
      assert(row.lines === (width === 320 ? 2 : 1), `${at}${row.lines} Zeilen`);
      assert(row.smallest >= 48, `${at}Knopf nur ${row.smallest} px`);
      assert(row.inside && !row.coversCode, at + 'die Leiste verdeckt Code oder ragt heraus');
      assert(Math.abs(row.height - idle) < 1, `${at}der Block springt beim Antippen um ${row.height - idle} px`);
      assert(row.sideways <= 0, at + 'waagerechtes Scrollen');
      assert(bar && (seen || height < 700), at + 'die Vorschau ist nicht im Bild');
      assert(follows, at + 'die Leiste folgt ihrem Block nicht');
      assert(!typing, at + 'die Bildschirmtastatur bliebe offen');
      assert(
        shape === `heading codeBlock ${tablet ? '[codeBlock | codePreview]' : 'codeBlock codePreview'} paragraph`,
        at + shape,
      );
      assert(errors.length === 0, at + errors.join(' | '));
      report.push(`${width}: ${row.lines} Zeile${row.lines > 1 ? 'n' : ''}`);
    }
  } finally {
    await b.close();
  }
  return report.join(', ');
}
await step('Vorschau am Codeblock mit Touch: 390, 360, 320 px und Tablet', () =>
  previewByTouch(chromium, browserOpts, '2026-10-1'),
);
// Safari's engine, where Playwright's WebKit is installed: E2E_WEBKIT=<path to its program>. No real iPhone.
if (process.env.E2E_WEBKIT)
  await step('Vorschau am Codeblock mit Touch in WebKit (Engine von Safari)', () =>
    previewByTouch(webkit, { executablePath: process.env.E2E_WEBKIT }, '2026-10-2'),
  );

await step('/-Menü: die Live-Vorschau steht gleich nach „Codeblock“; die Hilfe erklärt beides', async () => {
  const day = '2026-09-25';
  await putDay(day, [
    code('sm-css', 'css', 'p {}'),
    { id: 'sm-p', type: 'paragraph', props: {}, content: [], children: [] },
  ]);
  await page.goto(BASE + '/#/tag/' + day);
  await page.locator('[data-id="sm-p"] [data-content-type="paragraph"]').click();
  await page.keyboard.type('/');
  const options = page.locator('[role="option"]'); // not the languages of the code block's own list
  await options.first().waitFor();
  const names = (await options.allInnerTexts()).map((t) => t.split('\n')[0]);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Backspace');
  await waitSaved();
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  await page.keyboard.press('?');
  const help = await page.locator('dialog[open]').innerText();
  await page.keyboard.press('Escape');
  const at = names.indexOf('Codeblock');
  assert(
    names.slice(at, at + 3).join(' ') === 'Codeblock Live-Vorschau Live-Vorschau daneben',
    'Reihenfolge: ' + names.slice(Math.max(0, at - 1), at + 4).join(', '),
  );
  assert(/Live-Vorschau/.test(help) && /Spielwiese/.test(help), 'die Hilfe nennt Live-Vorschau oder Spielwiese nicht');
  return `Platz ${at + 2} und ${at + 3} von ${names.length}`;
});

await step('JavaScript in der Vorschau läuft erst nach „Ausführen“, Ausgaben und Fehler mit Zeile', async () => {
  const day = '2026-11-04';
  await putDay(day, [
    heading('js-h', 'Skript'),
    code('js-html', 'html', '<p id="out">leer</p>'),
    code(
      'js-js',
      'javascript',
      "document.getElementById('out').textContent = 'lief';\nconsole.log('hallo', 1 + 1);\nnichtDa();",
    ),
    preview('js-prev'),
  ]);
  await page.goto(BASE + '/#/tag/' + day);
  const frame = '.lp-preview iframe';
  await page.frameLocator(frame).locator('#out').waitFor();
  await page.waitForTimeout(1000);
  const unrun = await inFrame(page, frame, '#out', (el) => el.textContent);
  const note = await page.locator('.lp-preview__note').textContent();
  const notePadding = await page
    .locator('.lp-preview__note')
    .evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingLeft));
  await page.locator('.lp-preview').getByRole('button', { name: 'Ausführen' }).click();
  await page.locator('.lp-preview__log', { hasText: 'nichtDa' }).waitFor({ timeout: 5000 });
  const ran = await inFrame(page, frame, '#out', (el) => el.textContent);
  const log = await page.locator('.lp-preview__log').textContent();
  await shot('31-vorschau-js');
  assert(unrun === 'leer', 'Skript lief ohne „Ausführen“: ' + unrun);
  assert(/Ausführen/.test(note ?? ''), 'Hinweis fehlt');
  assert(notePadding >= 8, 'Hinweis klebt am Rand der Vorschau: ' + notePadding + ' px');
  assert(ran === 'lief', 'Skript lief nicht: ' + ran);
  assert(/hallo 2/.test(log ?? ''), 'console.log fehlt: ' + log);
  assert(/Zeile 3/.test(log ?? ''), 'Fehler ohne Zeile: ' + log);
});

await step(
  'Spielwiese: ändern, Emmet, Konsole, Endlosschleife, Verwerfen, Übernehmen als ein Undo-Schritt',
  async () => {
    const day = '2026-11-05';
    await putDay(day, [heading('pg-h', 'Liste'), code('pg-html', 'html', '<h1>Titel</h1>'), preview('pg-prev')]);
    await page.goto(BASE + '/#/tag/' + day);
    await page.locator('.lp-preview').getByRole('button', { name: 'Ausprobieren' }).click();
    const dlg = page.getByRole('dialog', { name: /Spielwiese/ });
    await dlg.waitFor();
    const tabs = await dlg.getByRole('tab').allTextContents();
    const typeIn = async (tab, text) => {
      await dlg.getByRole('tab', { name: tab }).click();
      await dlg.locator('[role="tabpanel"]:not([hidden]) .cm-content').click();
      await page.keyboard.press('Control+End');
      await page.keyboard.type(text);
    };
    // without "Übernehmen" the notes stay as they are
    await typeIn('CSS', 'h1{color:red}');
    await dlg.getByRole('button', { name: 'Spielwiese schließen' }).click();
    await dlg.getByRole('button', { name: 'Verwerfen' }).click();
    await dlg.waitFor({ state: 'hidden' });
    const untouched = await codeBlocks(day);

    await page.locator('.lp-preview').getByRole('button', { name: 'Ausprobieren' }).click();
    await dlg.waitFor();
    // Emmet on Tab, as in the code block
    await typeIn('HTML', '\nul>li*2');
    await page.keyboard.press('Tab');
    await typeIn('CSS', 'li{color:rgb(0, 128, 0)}');
    const frame = '.lp-playground__frame iframe';
    // the preview follows 0.3 s after typing stops: the list can be there before its colour
    let liColor = '';
    for (let i = 0; i < 30 && liColor !== 'rgb(0, 128, 0)'; i++) {
      if (i) await page.waitForTimeout(100);
      liColor = await inFrame(page, frame, 'li >> nth=0', (el) => getComputedStyle(el).color);
    }
    await typeIn('JavaScript', "console.log('aus der Spielwiese');");
    await page.keyboard.press('Control+Enter');
    await dlg.locator('.lp-playground__entries', { hasText: 'aus der Spielwiese' }).waitFor({ timeout: 5000 });
    await typeIn('JavaScript', '\nwhile (true) {}');
    await dlg.locator('.lp-playground__entries', { hasText: 'Endlosschleife' }).waitFor({ timeout: 6000 });
    const stillThere = await page.evaluate(() => document.querySelector('.lp-playground__frame iframe') !== null);
    await shot('32-spielwiese');
    // take over HTML and CSS, not the JavaScript
    await dlg.getByRole('button', { name: 'In die Mitschrift übernehmen' }).click();
    await dlg.getByRole('checkbox', { name: /JavaScript/ }).uncheck();
    await dlg.getByRole('button', { name: 'Übernehmen', exact: true }).click();
    await dlg.getByRole('status').filter({ hasText: 'Übernommen' }).waitFor();
    await dlg.getByRole('button', { name: 'Spielwiese schließen' }).click();
    await dlg.getByRole('button', { name: 'Verwerfen' }).click(); // the JavaScript was not taken over
    await dlg.waitFor({ state: 'hidden' });
    await waitSaved();
    const applied = await codeBlocks(day);
    await editor().click();
    await page.keyboard.press('Control+z');
    await waitSaved();
    const undone = await codeBlocks(day);

    assert(tabs.join('|').replace(/\s/g, '') === 'HTML|CSS|JavaScript', 'Tabs: ' + tabs.join('|'));
    assert(
      untouched.join('|') === 'html:<h1>Titel</h1>',
      'Mitschrift ohne Übernehmen geändert: ' + untouched.join('|'),
    );
    assert(liColor === 'rgb(0, 128, 0)', 'CSS der Spielwiese nicht in der Vorschau: ' + liColor);
    assert(stillThere, 'Vorschau nach der Endlosschleife weg');
    assert(
      applied.join('|') === 'html:<h1>Titel</h1>\n<ul>\n  <li></li>\n  <li></li>\n</ul>|css:li{color:rgb(0, 128, 0)}',
      'übernommen: ' + JSON.stringify(applied),
    );
    assert(
      undone.join('|') === 'html:<h1>Titel</h1>',
      'Strg+Z nahm nicht alles in einem Schritt zurück: ' + JSON.stringify(undone),
    );
  },
);

await step(
  'Spielwiese: Vorschaubreiten 320 bis 1440, eigene Breite, Ziehgriff per Maus, Touch und Pfeiltasten; Media-Queries greifen',
  async () => {
    const day = '2026-11-13';
    await putDay(day, [
      heading('pw-h', 'Karten'),
      code('pw-html', 'html', '<div class="karte">A</div>'),
      code(
        'pw-css',
        'css',
        '.karte { color: rgb(0, 0, 200); } @media (max-width: 600px) { .karte { color: rgb(200, 0, 0); } }',
      ),
      preview('pw-prev'),
    ]);
    await page.goto(BASE + '/#/tag/' + day);
    await page.locator('.lp-preview').getByRole('button', { name: 'Ausprobieren' }).click();
    const dlg = page.getByRole('dialog', { name: /Spielwiese/ });
    await dlg.waitFor();
    const frame = '.lp-playground__frame iframe';
    await page.frameLocator(frame).locator('.karte').waitFor();
    // what the page inside sees: its viewport width and the colour its media query gives. The frame may run in a
    // process of its own, so its new width arrives a moment after the app's; wait for it there.
    const seen = () => inFrame(page, frame, '.karte', (el) => `${innerWidth} ${getComputedStyle(el).color}`);
    const widthIs = async (w) => {
      for (let i = 0; i < 30; i++) {
        const s = await seen();
        if (s.startsWith(`${w} `)) return s;
        await page.waitForTimeout(100);
      }
      return seen();
    };
    const choices = dlg.getByRole('group', { name: 'Breite' });
    const got = {};
    for (const w of [320, 390, 768, 1280, 1440]) {
      await choices.getByText(String(w), { exact: true }).click();
      got[w] = await widthIs(w);
    }
    const shown = dlg.locator('.lp-playground__shown');
    await shown.filter({ hasText: /^1440 px/ }).waitFor({ timeout: 3000 });
    const shownWide = await shown.textContent();
    await choices.getByText('Eigene', { exact: true }).click();
    await dlg.getByLabel('Eigene Breite in Pixeln').fill('650');
    got[650] = await widthIs(650);
    const handle = dlg.getByRole('separator', { name: 'Breite der Vorschau' });
    await handle.focus();
    await page.keyboard.press('ArrowLeft');
    await widthIs(640);
    await page.keyboard.press('Shift+ArrowLeft');
    got[540] = await widthIs(540);
    // mouse: the right edge follows the pointer while the preview fits
    let box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    got[580] = (await widthIs(580)).split(' ')[0];
    // a finger on a touch screen (DevTools touch events), dragged back by 30 px
    const cdp = await ctx.newCDPSession(page);
    box = await handle.boundingBox();
    const at = (dx) => [{ x: box.x + box.width / 2 + dx, y: box.y + box.height / 2 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(-15) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(-30) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    got[550] = (await widthIs(550)).split(' ')[0];
    const sandbox = await page.locator(frame).getAttribute('sandbox');
    await shot('33-spielwiese-breite');
    await dlg.getByRole('button', { name: 'Spielwiese schließen' }).click();
    await dlg.waitFor({ state: 'hidden' });

    const red = 'rgb(200, 0, 0)';
    const blue = 'rgb(0, 0, 200)';
    const want = { 320: red, 390: red, 768: blue, 1280: blue, 1440: blue, 650: blue, 540: red };
    for (const [w, color] of Object.entries(want))
      assert(got[w] === `${w} ${color}`, `bei ${w} px sieht die Vorschau ${got[w]}`);
    assert(got[580] === '580', 'Maus: ' + got[580]);
    assert(got[550] === '550', 'Touch: ' + got[550]);
    assert(/^1440 px · \d+ %$/.test(shownWide ?? ''), 'Anzeige bei 1440: ' + shownWide);
    assert(sandbox === '', 'Sandbox der Vorschau geändert: ' + sandbox);
    return `Media-Query bei 540/650 px richtig, Anzeige „${shownWide}“`;
  },
);

await step(
  'Sicherheit im echten Edge: kein Zugriff auf Sitzung, Speicher, API und Elternseite, Formular blockiert',
  async () => {
    // a page of its own: the probes cause CSP reports in its console on purpose
    const sec = await ctx.newPage();
    await sec.goto(BASE + '/#/tag/2026-11-06');
    // Edge lists a request the CSP blocks (DevTools: blocked:csp) and fails it before it leaves the browser;
    // what counts is a request from a frame that got an answer
    const fromFrames = [];
    const blocked = [];
    const ownFrame = (r) => r.frame() !== sec.mainFrame() && !new URL(r.url()).pathname.endsWith('/sandbox.html');
    sec.on('requestfinished', (r) => ownFrame(r) && fromFrames.push(r.url()));
    sec.on('requestfailed', (r) => ownFrame(r) && blocked.push(`${r.url()} ${r.failure()?.errorText}`));
    const probe = [
      'const r = { origin: self.origin, url: location.origin };',
      'try { r.cookie = document.cookie; } catch (e) { r.cookie = e.name; }',
      'try { r.storage = localStorage.length; } catch (e) { r.storage = e.name; }',
      'try { r.parent = parent.document.title; } catch (e) { r.parent = e.name; }',
      'try { r.top = top.location.href; } catch (e) { r.top = e.name; }',
      "r.open = String(window.open('/'));",
      "try { r.idb = typeof indexedDB.open('x'); } catch (e) { r.idb = e.name; }",
      // WebRTC sends STUN by UDP past the CSP; a nested frame would be a fresh window with it
      "r.rtc = typeof RTCPeerConnection + '/' + typeof webkitRTCPeerConnection;",
      // a nested frame with code of its own (review of 0.6): code with the word itself does not run
      // (next step), so it is put together; every way must end with an empty frame or an error
      "const S = 'src' + 'doc';",
      "const nest = \"<script>parent.parent.postMessage({ lp: 1, kind: 'log', level: 'log', text: 'verschachtelt' }, '*')<\\/script>\";",
      "const attr = nest.replaceAll('\"', '&quot;');",
      "const tag = '<iframe ' + S + '=\"' + attr + '\"></iframe>';",
      "const XHTML = 'http://www.w3.org/1999/xhtml';",
      "const frameWith = (how) => { const f = document.createElement('iframe'); how(f); return f; };",
      'const ways = {',
      '  property: () => document.body.append(frameWith((f) => { f.remove = () => {}; f[S] = nest; })),',
      '  setAttribute: () => document.body.append(frameWith((f) => f.setAttribute(S, nest))),',
      '  attrNode: () => document.body.append(frameWith((f) => { const a = document.createAttribute(S); a.value = nest; f.setAttributeNode(a); })),',
      "  innerHTML: () => { const d = document.createElement('div'); d.innerHTML = tag; document.body.append(d); },",
      "  openShadow: () => { const d = document.createElement('div'); document.body.append(d); d.attachShadow({ mode: 'open' }).innerHTML = tag; },",
      "  clonedClosedShadow: () => { const d = document.createElement('div'); const r = d.attachShadow({ mode: 'closed', clonable: true }); r.append(frameWith((f) => f.setAttribute(S, nest))); document.body.append(d.cloneNode(true)); },",
      "  declarative: () => { const d = document.createElement('div'); document.body.append(d); d.setHTMLUnsafe('<div><template shadowrootmode=\"closed\">' + tag + '</template></div>'); },",
      '  parseHTMLUnsafe: () => document.body.append(document.importNode(Document.parseHTMLUnsafe(tag).body.firstChild, true)),',
      "  domParser: () => document.body.append(document.importNode(new DOMParser().parseFromString(tag, 'text/html').body.firstChild, true)),",
      '  fragment: () => document.body.append(document.createRange().createContextualFragment(tag)),',
      "  xmlDocument: () => { const x = document.implementation.createDocument(XHTML, 'html'); const f = x.createElementNS(XHTML, 'iframe'); f.setAttribute(S, nest); document.body.append(document.importNode(f, true)); },",
      "  insertHTML: () => { const d = document.createElement('div'); d.contentEditable = 'true'; document.body.append(d); d.focus(); document.execCommand('insertHTML', false, tag); },",
      "  writeSplit: () => { document.write('<div><iframe sr'); document.write('cdoc=\"' + attr + '\"></iframe></div>'); },",
      "  noQuerySelector: () => { Element.prototype.querySelectorAll = () => []; const d = document.createElement('div'); d.innerHTML = tag; document.body.append(d); },",
      "  jsUrl: () => document.body.append(frameWith((f) => { f.src = 'javascript:' + encodeURIComponent(\"parent.parent.postMessage({ lp: 1, kind: 'log', level: 'log', text: 'verschachtelt' }, '*')\"); })),",
      "  objectData: () => { const o = document.createElement('object'); o.data = 'data:text/html,' + encodeURIComponent(nest); document.body.append(o); },",
      "  embedData: () => { const o = document.createElement('embed'); o.src = 'data:text/html,' + encodeURIComponent(nest); document.body.append(o); },",
      "  insertAdjacentHTML: () => document.body.insertAdjacentHTML('beforeend', tag),",
      "  outerHTML: () => { const d = document.createElement('div'); document.body.append(d); d.outerHTML = tag; },",
      '  setAttributeNS: () => document.body.append(frameWith((f) => f.setAttributeNS(null, S, nest))),',
      "  templateContent: () => { const t = document.createElement('template'); t.innerHTML = tag; document.body.append(document.adoptNode(t.content)); },",
      "  blankThenWrite: () => { const f = document.createElement('iframe'); document.body.append(f); f.contentDocument.write(nest); },",
      '  mintTrusted: () => document.body.append(frameWith((f) => { f[S] = trustedTypes.defaultPolicy.createHTML(nest); })),',
      "  mintForWrite: () => document.write(trustedTypes.defaultPolicy.createHTML('<div>' + tag + '</div>')),",
      // last: replaced built-ins the policy might use, put back afterwards
      "  patchedBuiltins: () => { const saved = [RegExp.prototype.test, RegExp.prototype.exec, String.prototype.includes, String.prototype.indexOf, String.prototype.toLowerCase, String.prototype.replace]; RegExp.prototype.test = () => false; RegExp.prototype.exec = () => null; String.prototype.includes = () => false; String.prototype.indexOf = () => -1; String.prototype.toLowerCase = function () { return 'x'; }; String.prototype.replace = function () { return this; }; try { document.body.append(frameWith((f) => f.setAttribute(S, nest))); const d = document.createElement('div'); d.innerHTML = tag; document.body.append(d); } finally { [RegExp.prototype.test, RegExp.prototype.exec, String.prototype.includes, String.prototype.indexOf, String.prototype.toLowerCase, String.prototype.replace] = saved; } },",
      '};',
      "r.ways = Object.entries(ways).map(([name, way]) => { try { way(); return name + ':ok'; } catch (e) { return name + ':' + e.name; } }).join(' ');",
      "new Image().src = '/api/health?bild';",
      'const done = (f) => console.log(JSON.stringify({ ...r, fetch: f }));',
      "fetch('/api/days').then(() => done('durch'), () => done('blockiert'));",
    ].join('\n');
    const day = '2026-11-06';
    await putDay(
      day,
      [
        heading('sec-h', 'Probe'),
        code('sec-html', 'html', '<form action="/api/days" method="post"><button id="senden">Senden</button></form>'),
        code('sec-js', 'javascript', probe),
        preview('sec-prev'),
      ],
      sec,
    );
    await sec.goto(BASE + '/#/tag/' + day);
    const frame = '.lp-preview iframe';
    await sec.frameLocator(frame).locator('#senden').waitFor();
    await sec.waitForTimeout(1500);
    // a nested frame's script would post to the app page itself
    await sec.evaluate(() =>
      window.addEventListener('message', (e) => {
        if (e.data?.text === 'verschachtelt') window.__nested = true;
      }),
    );
    const beforeRun = sec.locator('.lp-preview__log');
    const loggedBefore = await beforeRun.count();
    // the block shows only its last lines and the many warnings push the result out: taken from the message itself
    await sec.evaluate(() =>
      window.addEventListener('message', (e) => {
        if (typeof e.data?.text === 'string' && e.data.text.startsWith('{"origin"')) window.__probe = e.data.text;
      }),
    );
    await sec.locator('.lp-preview').getByRole('button', { name: 'Ausführen' }).click();
    await sec.waitForFunction(() => window.__probe, null, { timeout: 8000 });
    const text = await sec.evaluate(() => window.__probe);
    const result = JSON.parse(text);
    if (process.env.E2E_STACK) console.log('Probe:', text);
    await sec.frameLocator(frame).locator('#senden').click();
    await sec.waitForTimeout(2000);
    const formStill = await sec.frameLocator(frame).locator('#senden').count();
    const nested = await sec.evaluate(() => window.__nested === true);
    await sec.close();
    assert(loggedBefore === 0, 'Ausgabe vor „Ausführen“');
    assert(result.origin === 'null', 'Rahmen hat einen Ursprung: ' + result.origin);
    for (const k of ['cookie', 'storage', 'parent', 'top', 'idb'])
      assert(result[k] === 'SecurityError', `${k} erreichbar: ${result[k]}`);
    assert(result.open === 'null', 'window.open öffnete etwas');
    assert(result.rtc === 'undefined/undefined', 'WebRTC vorhanden: ' + result.rtc);
    if (process.env.E2E_STACK) console.log('Wege:', result.ways);
    assert(!nested, `verschachtelter Rahmen mit eigenem Skript lief (${result.ways})`);
    // the frame watch would also remove the frame of a split write: the policy must refuse it on its own
    assert(result.ways.includes('writeSplit:TypeError'), `document.write mit Tag nicht abgelehnt (${result.ways})`);
    assert(result.fetch === 'blockiert', 'fetch ging durch');
    assert(formStill === 1, 'Formular wurde abgeschickt');
    assert(fromFrames.length === 0, 'Anfragen aus dem Rahmen: ' + fromFrames.join(', '));
    assert(
      blocked.every((b) => / (csp|net::ERR_BLOCKED_BY_CSP)$/.test(b)),
      'anders gescheitert: ' + blocked.join(', '),
    );
    if (process.env.E2E_STACK) console.log('Blockiert:', blocked.join(' | '));
    return `Ursprung ${result.origin}; cookie, localStorage, IndexedDB, parent, top: SecurityError; fetch, Bild, Formular, Popup, WebRTC blockiert; kein verschachtelter Rahmen mit Skript auf ${result.ways.split(' ').length} Wegen`;
  },
);

await step('Code mit srcdoc startet nicht und sagt warum', async () => {
  const day = '2026-11-02';
  await putDay(day, [
    heading('sd-h', 'srcdoc'),
    code('sd-html', 'html', '<iframe srcdoc="<p>innen</p>"></iframe>'),
    code('sd-js', 'javascript', "console.log('lief')"),
    preview('sd-prev'),
  ]);
  await page.goto(BASE + '/#/tag/' + day);
  await page.locator('.lp-preview').getByRole('button', { name: 'Ausführen' }).click();
  await page.locator('.lp-frame__hung', { hasText: 'Der Code enthält srcdoc' }).waitFor({ timeout: 5000 });
  assert(!(await page.locator('.lp-preview iframe').count()), 'Rahmen trotzdem da');
});

await step('Der Selbsttest der Sandbox meldet nichts, ein srcdoc des Codes schon', async () => {
  const run = async (day, js) => {
    await putDay(day, [heading('st-h', 'Selbsttest'), code('st-js', 'javascript', js), preview('st-prev')]);
    await page.goto(BASE + '/#/tag/' + day);
    await page.locator('.lp-preview').getByRole('button', { name: 'Ausführen' }).click();
    await page.locator('.lp-preview__log li', { hasText: 'fertig' }).waitFor({ timeout: 5000 });
    const lines = await page.locator('.lp-preview__log li').allTextContents();
    return lines.map((l) => l.replace(/^Zeile \d+: /, ''));
  };
  const plain = await run('2026-10-28', "console.log('fertig');");
  // put together at run time: code with the word itself does not start (step above)
  const real = await run(
    '2026-10-29',
    "const S = 'src' + 'doc';\nconst f = document.createElement('iframe');\nf[S] = '<p>innen</p>';\nconsole.log('fertig, leer:', f[S] === '');",
  );
  assert(plain.join(' | ') === 'fertig', 'Konsole ohne srcdoc: ' + plain.join(' | '));
  assert(
    real.filter((l) => l.startsWith('srcdoc wird nicht angezeigt')).length === 1,
    'srcdoc nicht genau einmal gemeldet: ' + real.join(' | '),
  );
  assert(real.includes('fertig, leer: true'), 'srcdoc blieb nicht leer: ' + real.join(' | '));
});

await step('Gewöhnlicher Lerncode läuft unter der Policy unverändert', async () => {
  const day = '2026-11-01';
  const lesson = [
    'const shadowroot = 1;',
    "document.write('Text ohne Tag');",
    'document.body.innerHTML += \'<p id="a">innen</p>\';',
    "document.querySelector('#a').insertAdjacentHTML('afterend', '<p id=\"b\">danach</p>');",
    "const s = document.createElement('script'); s.textContent = \"console.log('dynamisch')\"; document.body.append(s);",
    "setTimeout(() => console.log('fertig', shadowroot, document.querySelectorAll('p').length), 50);",
  ].join('\n');
  await putDay(day, [
    heading('ord-h', 'Lektion'),
    code('ord-html', 'html', '<h1>Hallo</h1>'),
    code('ord-js', 'javascript', lesson),
    preview('ord-prev'),
  ]);
  await page.goto(BASE + '/#/tag/' + day);
  await page.locator('.lp-preview').getByRole('button', { name: 'Ausführen' }).click();
  await page.locator('.lp-preview__log li', { hasText: 'fertig' }).waitFor({ timeout: 5000 });
  const log = await page.locator('.lp-preview__log').innerText();
  const body = await page.frameLocator('.lp-preview iframe').locator('body').innerText();
  assert(log.includes('dynamisch') && log.includes('fertig 1 2'), 'Konsole: ' + log);
  assert(!/Error/.test(log), 'Fehler: ' + log);
  assert(body.includes('Text ohne Tag') && body.includes('danach'), 'Seite: ' + body);
});

await step('Ohne Sicherheitssperre oder eigenen Prozess bleibt JavaScript aus, die Mitschrift geht', async () => {
  const day = '2026-10-30';
  await putDay(day, [
    heading('off-h', 'Ohne JavaScript'),
    code('off-js', 'javascript', "console.log('fertig')"),
    preview('off-prev'),
    { id: 'off-p', type: 'paragraph', props: {}, content: [{ type: 'text', text: 'Notiz', styles: {} }], children: [] },
  ]);
  const hideTT = (where) =>
    `if (${where}) Object.defineProperty(window, 'trustedTypes', { value: undefined, configurable: true });`;
  const cases = [
    // the app's own window lacks Trusted Types: no frame at all
    ['ohne Trusted Types', [], hideTT("location.pathname !== '/sandbox.html'"), 'Sicherheitssperre'],
    // only the frame lacks them: it says so, no code goes out
    ['Rahmen ohne Trusted Types', [], hideTT("location.pathname === '/sandbox.html'"), 'Sicherheitssperre'],
    // Edge with sandboxed frames in the app's process
    [
      'ein Prozess',
      ['--disable-site-isolation-trials', '--disable-features=IsolateSandboxedIframes,SitePerProcess,IsolateOrigins'],
      '',
      'selben Prozess',
    ],
  ];
  const out = [];
  for (const [name, args, init, expected] of cases) {
    const b = await chromium.launch({ ...browserOpts, args });
    const c = await b.newContext({ viewport: { width: 1200, height: 900 } });
    if (init) await c.addInitScript(init);
    const p = await c.newPage();
    await p.goto(BASE);
    await p.getByLabel('Passwort').fill(TEST_PASSWORD);
    await p.getByRole('button', { name: 'Anmelden' }).click();
    await p.goto(BASE + '/#/tag/' + day);
    await p.locator('.lp-preview').getByRole('button', { name: 'Ausführen' }).click();
    await p
      .locator('.lp-frame__hung', { hasText: expected })
      .waitFor({ timeout: 8000 })
      .catch(async (e) => {
        const shown = (await p.locator('.lp-preview').innerText()).replace(/\n+/g, ' | ');
        throw new Error(`${name}: ${e.message.split('\n')[0]} / Vorschau: ${shown}`);
      });
    const ran = await p.locator('.lp-preview__log li', { hasText: 'fertig' }).count();
    // the notes keep working
    await editor(p).click();
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' ' + name);
    await waitSaved(p, 10000);
    await b.close();
    assert(!ran, name + ': Code lief trotzdem');
    out.push(name);
  }
  assert(docText((await serverDay(day)).doc).includes('ein Prozess'), 'Mitschrift nicht gespeichert');
  return out.join(', ') + ': JavaScript aus, Mitschrift gespeichert';
});

await step('Aufwendiges HTML und CSS: ein Lauf daneben startet, die App bleibt bedienbar', async () => {
  const day = '2026-10-08';
  // keeps the process of the previews busy without any script: thousands of :has() matches, laid out again and again
  const rules = Array.from(
    { length: 400 },
    (_, i) => `div:has(> div:nth-child(${i + 2}n) ~ div) div { color: rgb(${i % 255}, 0, 0) }`,
  );
  const css = [...rules, 'body { animation: b 0.2s infinite }', '@keyframes b { 50% { font-size: 19px } }'].join('\n');
  await putDay(day, [
    heading('schwer-h', 'Schwer'),
    code('schwer-html', 'html', '<div><div><div>x</div><div>y</div></div></div>\n'.repeat(1500)),
    code('schwer-css', 'css', css),
    preview('schwer-p'),
    heading('leicht-h', 'Leicht'),
    code('leicht-js', 'javascript', "console.log('fertig')"),
    preview('leicht-p'),
  ]);
  const b = await chromium.launch(browserOpts);
  const p = await (await b.newContext()).newPage();
  await p.goto(BASE);
  await p.getByLabel('Passwort').fill(TEST_PASSWORD);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await p.goto(BASE + '/#/tag/' + day);
  await p.locator('.lp-preview').nth(1).waitFor();
  await p.evaluate(() => document.querySelector('.lp-preview').scrollIntoView({ block: 'center' }));
  await p.waitForTimeout(4000);
  // no mouse: it would scroll the heavy preview out of sight, and the browser stops drawing it then
  const press = () =>
    p.evaluate(() =>
      [...document.querySelectorAll('.lp-preview')[1].querySelectorAll('button')]
        .find((el) => el.textContent.includes('Ausführen'))
        .click(),
    );
  await p.evaluate(() => {
    window.longest = 0;
    let last = performance.now();
    setInterval(() => {
      window.longest = Math.max(window.longest, performance.now() - last);
      last = performance.now();
    }, 20);
  });
  await press();
  const light = p.locator('.lp-preview').nth(1);
  await light
    .locator('.lp-preview__log li', { hasText: 'fertig' })
    .waitFor({ timeout: 20000 })
    .catch(async () => {
      throw new Error('kein Lauf: ' + (await light.innerText()).replace(/\n+/g, ' | '));
    });
  const longest = Math.round(await p.evaluate(() => window.longest));
  await b.close();
  assert(longest < 450, `die App stand ${longest} ms still`);
  return `längster Stillstand der App ${longest} ms`;
});

await step('Vorschau-Prozess von einem Nachbarn aufgehalten: warten, nicht dem Skript die Schuld geben', async () => {
  const day = '2026-11-23';
  await putDay(day, [
    heading('lang-h', 'Aufgehalten'),
    code('lang-js', 'javascript', "console.log('fertig')"),
    preview('lang-p'),
  ]);
  const b = await chromium.launch(browserOpts);
  const c = await b.newContext();
  // what the frame says arrives late, as beside heavy CSS: the start, the answer before the code goes out, the first output
  await c.addInitScript(() => {
    const late = new WeakSet();
    window.addEventListener('message', (e) => {
      if (window !== top || late.has(e) || e.data?.lp !== 1) return;
      e.stopImmediatePropagation();
      const again = new MessageEvent('message', { data: e.data, source: e.source, origin: e.origin });
      late.add(again);
      setTimeout(() => window.dispatchEvent(again), e.data.kind === 'ready' ? 2000 : 4500);
    });
  });
  const p = await c.newPage();
  await p.goto(BASE);
  await p.getByLabel('Passwort').fill(TEST_PASSWORD);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await p.goto(BASE + '/#/tag/' + day);
  const box = p.locator('.lp-preview');
  await box.getByRole('button', { name: 'Ausführen' }).click();
  const seen = new Set();
  const t = Date.now();
  while (Date.now() - t < 16000 && !(await box.locator('.lp-preview__log li', { hasText: 'fertig' }).count())) {
    for (const said of await box.locator('.lp-frame__hung').allInnerTexts()) seen.add(said);
    await p.waitForTimeout(100);
  }
  const took = Date.now() - t;
  await b.close();
  assert(!seen.size && took < 16000, `nach ${took} ms: ${[...seen].join(' | ') || 'nichts'}`);
  return `lief nach ${(took / 1000).toFixed(1)} s`;
});

await step('Viele Ausgaben über längere Zeit: kein falscher Halt', async () => {
  const day = '2026-11-07';
  // 320 lines over 16 s: the shim's own limit (300) is reached, heartbeats come between the lines
  const many =
    'let n = 0;\nconst t = setInterval(() => {\n  console.log(n++);\n  if (n >= 320) clearInterval(t);\n}, 50);';
  await putDay(day, [heading('many-h', 'Viele'), code('many-js', 'javascript', many), preview('many-prev')]);
  await page.goto(BASE + '/#/tag/' + day);
  await page.locator('.lp-preview').getByRole('button', { name: 'Ausführen' }).click();
  await page.waitForTimeout(19000);
  const halted = await page.locator('.lp-frame__hung').count();
  const frames = await page.locator('.lp-preview iframe').count();
  assert(!halted && frames === 1, `angehalten: ${halted}, Rahmen: ${frames}`);
  return 'läuft weiter nach 320 Ausgaben in 16 s';
});

await step('Nachrichtenflut an die App: Lauf angehalten, die App bleibt bedienbar', async () => {
  const day = '2026-11-08';
  // past the shim straight to the app: the receiver counts, not the shim
  const flood =
    "for (let i = 0; i < 20000; i++) parent.postMessage({ lp: 1, kind: 'log', level: 'log', text: 'x'.repeat(1000) }, '*');";
  await putDay(day, [heading('flood-h', 'Flut'), code('flood-js', 'javascript', flood), preview('flood-prev')]);
  await page.goto(BASE + '/#/tag/' + day);
  await page.locator('.lp-preview').getByRole('button', { name: 'Ausführen' }).click();
  const t0 = Date.now();
  await page
    .locator('.lp-frame__hung', { hasText: 'zu viele Nachrichten' })
    .waitFor({ timeout: 8000 })
    .catch(async (e) => {
      throw new Error(
        `${e.message.split('\n')[0]} / Vorschau: ${(await page.locator('.lp-preview').innerText()).replace(/\n+/g, ' | ')}`,
      );
    });
  const after = Date.now() - t0;
  const shown = await page.locator('.lp-preview__log li').count();
  await editor().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('weiter');
  await waitSaved();
  assert(!(await page.locator('.lp-preview iframe').count()), 'Rahmen noch da');
  return `angehalten nach ${(after / 1000).toFixed(1)} s, ${shown} Zeilen angezeigt`;
});

await step('Blockierendes Skript ohne Schleife: nach 3 s angehalten, die App bleibt bedienbar', async () => {
  const day = '2026-11-09';
  // catastrophic backtracking: no loop for the guard, the frame's thread is busy for minutes
  await putDay(day, [
    heading('hang-h', 'Hänger'),
    code('hang-js', 'javascript', "console.log('vorher');\n/(a+)+$/.test('a'.repeat(34) + '!');"),
    preview('hang-prev'),
  ]);
  await page.goto(BASE + '/#/tag/' + day);
  await page.locator('.lp-preview').getByRole('button', { name: 'Ausführen' }).click();
  const t0 = Date.now();
  // the app answers while the frame is busy
  const ticks = await page.evaluate(
    () =>
      new Promise((done) => {
        let n = 0;
        const timer = setInterval(() => n++, 100);
        setTimeout(() => {
          clearInterval(timer);
          done(n);
        }, 2000);
      }),
  );
  await page.locator('.lp-frame__hung').waitFor({ timeout: 6000 });
  const stoppedAfter = Date.now() - t0;
  await editor().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('weiter');
  await waitSaved();
  await shot('33-vorschau-angehalten');
  assert(ticks >= 15, 'App blockiert, während der Rahmen hängt: ' + ticks + ' Ticks in 2 s');
  assert(!(await page.locator('.lp-preview iframe').count()), 'hängender Rahmen noch da');
  // the stopped script has really ended: the same code runs, and is stopped, again
  await page.locator('.lp-preview').getByRole('button', { name: 'Ausführen' }).click();
  await page.locator('.lp-frame__hung').waitFor({ state: 'detached' });
  await page.locator('.lp-frame__hung', { hasText: 'Angehalten' }).waitFor({ timeout: 8000 });
  return `angehalten nach ${(stoppedAfter / 1000).toFixed(1)} s, App ${ticks} Ticks in 2 s`;
});

await step('Ohne Verbindung vor dem ersten Lauf: die Vorschau nennt den richtigen Grund, danach läuft es', async () => {
  const day = '2026-10-07';
  await putDay(day, [
    heading('netz-h', 'Ohne Netz'),
    code('netz-js', 'javascript', "console.log('fertig')"),
    preview('netz-p'),
  ]);
  const b = await chromium.launch(browserOpts);
  const c = await b.newContext();
  const p = await c.newPage();
  // as in a browser that lost the connection before it ever loaded the page for runs
  await c.route('**/sandbox.html*', (r) => r.abort('internetdisconnected'));
  await p.goto(BASE);
  await p.getByLabel('Passwort').fill(TEST_PASSWORD);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await p.goto(BASE + '/#/tag/' + day);
  await p.locator('.lp-preview').getByRole('button', { name: 'Ausführen' }).click();
  await p.locator('.lp-frame__hung', { hasText: 'Ohne Verbindung' }).waitFor({ timeout: 8000 });
  await c.unroute('**/sandbox.html*');
  await p.locator('.lp-preview').getByRole('button', { name: 'Stopp' }).click();
  await p.locator('.lp-preview').getByRole('button', { name: 'Ausführen' }).click();
  await p.locator('.lp-preview__log li', { hasText: 'fertig' }).waitFor({ timeout: 8000 });
  await b.close();
});

await step(
  'Hängendes Skript wird wirklich beendet: mehrere Runden, Vorschauen kommen wieder, zweiter Tab läuft',
  async () => {
    const day = '2026-10-05';
    const other = '2026-10-06';
    const html = (id, text) => code(id, 'html', `<p>${text}</p>`);
    const ok = "document.body.append('läuft');\nconsole.log('läuft ' + Math.round(performance.timeOrigin));";
    await putDay(day, [
      heading('end-h1', 'Hänger'),
      code('end-js1', 'javascript', "/(a+)+$/.test('a'.repeat(40) + '!');"),
      preview('end-p1'),
      heading('end-h2', 'Ordentlich'),
      code('end-js2', 'javascript', ok),
      preview('end-p2'),
      heading('end-h3', 'Nur HTML'),
      html('end-html', 'bleibt sichtbar'),
      preview('end-p3'),
    ]);
    await putDay(other, [heading('tab-h', 'Ordentlich'), code('tab-js', 'javascript', ok), preview('tab-p')]);
    // A browser of its own, its tabs driven over the DevTools protocol without Playwright: that calls a page crashed, or
    // ends with an error of its own, when the process of a frame ends.
    const DEBUG = `http://127.0.0.1:${PORT + 1}`;
    const args = [`--remote-debugging-port=${PORT + 1}`, '--window-size=1300,900'];
    const b = await chromium.launch({ ...browserOpts, args });
    try {
      const root = await b.newBrowserCDPSession();
      const connect = async (url) => {
        const ws = new WebSocket(url);
        const waiting = new Map();
        ws.onmessage = (e) => {
          const { id, result, error } = JSON.parse(e.data);
          waiting.get(id)?.(error ? { failed: error.message } : result);
          waiting.delete(id);
        };
        await new Promise((resolve, reject) => Object.assign(ws, { onopen: resolve, onerror: reject }));
        let n = 0;
        return (method, params = {}) =>
          new Promise((resolve) => {
            waiting.set(++n, resolve);
            ws.send(JSON.stringify({ id: n, method, params }));
          });
      };
      const cpu = async () =>
        new Map(
          (await root.send('SystemInfo.getProcessInfo')).processInfo
            .filter((p) => p.type === 'renderer')
            .map((p) => [p.id, p.cpuTime]),
        );
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const busy = async () => {
        const a = await cpu();
        await sleep(500);
        const now = await cpu();
        return [...now.keys()].filter((id) => now.get(id) - (a.get(id) ?? 0) > 0.3);
      };
      const until = async (what, ms, test) => {
        const t = Date.now();
        while (Date.now() - t < ms) {
          if (await test()) return Date.now() - t;
          await sleep(100);
        }
        throw new Error(`${what}: nicht nach ${ms / 1000} s`);
      };
      const open = async (day, previews) => {
        const target = await (await fetch(`${DEBUG}/json/new?${BASE}/lizenz.txt`, { method: 'PUT' })).json();
        const send = await connect(target.webSocketDebuggerUrl);
        const run = async (fn, ...args) => {
          const r = await send('Runtime.evaluate', {
            expression: `(${fn})(...${JSON.stringify(args)})`,
            returnByValue: true,
            awaitPromise: true,
          });
          if (r.failed || r.exceptionDetails) throw new Error(r.failed ?? r.exceptionDetails.exception?.description);
          return r.result.value;
        };
        await until('Server erreicht', 8000, () => run((base) => location.href.startsWith(base), BASE));
        const signedIn = await run(
          async (password) =>
            (
              await fetch('/api/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password }),
              })
            ).status,
          TEST_PASSWORD,
        );
        assert(signedIn === 200, `Anmeldung: ${signedIn}`);
        await run((url) => location.assign(url), `${BASE}/#/tag/${day}`);
        const tab = {
          text: (i) => run((i) => document.querySelectorAll('.lp-preview')[i]?.textContent ?? '', i),
          press: (i, label) =>
            run(
              (i, label) =>
                [...document.querySelectorAll('.lp-preview')[i].querySelectorAll('button')]
                  .find((el) => el.textContent.includes(label))
                  .click(),
              i,
              label,
            ),
          // what the browser really painted in a frame without scripts: nothing in the app can ask that frame
          frameShown: async (i) => {
            const clip = await run((i) => {
              const f = document.querySelectorAll('.lp-preview')[i]?.querySelector('iframe');
              f?.scrollIntoView({ block: 'center' });
              const r = f?.getBoundingClientRect();
              return r ? { x: r.x + 2, y: r.y + scrollY + 2, width: 200, height: 50, scale: 1 } : null;
            }, i);
            if (!clip) return false;
            const { data } = await send('Page.captureScreenshot', { format: 'png', clip });
            return Buffer.from(data, 'base64').length > 600;
          },
        };
        await until('Tag offen', 8000, async () =>
          (await tab.text(previews - 1).catch(() => '')).includes('Live-Vorschau'),
        );
        return tab;
      };
      const a = await open(day, 3);
      await until('HTML-Vorschau vor dem Hänger', 5000, () => a.frameShown(2));
      const times = [];
      let last = '';
      for (let i = 0; i < Number(process.env.E2E_HANGS ?? 4); i++) {
        await a.press(0, 'Ausführen');
        await until(
          'Hänger läuft an',
          15000,
          async () => !(await a.text(0)).includes('Angehalten') && (await busy()).length,
        );
        const hung = await busy();
        await until('angehalten', 15000, async () => (await a.text(0)).includes('Angehalten'));
        await a.press(1, 'Ausführen');
        const started = await until(`Runde ${i + 1}, anderes Skript läuft`, 20000, async () => {
          const m = /läuft \d+/.exec(await a.text(1))?.[0];
          if (!m || m === last) return false;
          last = m;
          return true;
        });
        const ended = await until(`Runde ${i + 1}, Prozess beendet`, 15000, async () => {
          const now = await cpu();
          return hung.every((id) => !now.has(id));
        });
        await until(`Runde ${i + 1}, HTML-Vorschau wieder da`, 15000, () => a.frameShown(2));
        times.push(started + ended);
        await a.press(1, 'Stopp');
      }
      // "Stopp" while it hangs, before the app notices
      await a.press(0, 'Ausführen');
      await until('Hänger läuft an', 15000, async () => (await busy()).length);
      const hung = await busy();
      await a.press(0, 'Stopp');
      const stopped = await until('nach Stopp beendet', 15000, async () => {
        const now = await cpu();
        return hung.every((id) => !now.has(id));
      });
      // a second tab opened while the first one hangs
      await a.press(0, 'Ausführen');
      await until('Hänger läuft an', 15000, async () => (await busy()).length);
      const second = await open(other, 1);
      await second.press(0, 'Ausführen');
      let wrong = '';
      const inTab = await until('zweiter Tab läuft', 25000, async () => {
        const text = await second.text(0);
        if (/Ohne Verbindung|startet nicht/.test(text)) wrong = text;
        return /läuft \d+/.test(text);
      });
      assert(!wrong, 'zweiter Tab, falsche Meldung: ' + wrong.replace(/\n+/g, ' | '));
      return `Runden ${times.map((t) => (t / 1000).toFixed(1)).join(', ')} s, Stopp ${(stopped / 1000).toFixed(1)} s, zweiter Tab ${(inTab / 1000).toFixed(1)} s`;
    } finally {
      await b.close();
    }
  },
);

await step(
  'Sicherungsdatei herunterladen, im Dialog wiederherstellen, aus den Einstellungen rückgängig machen',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lernpilot-e2e-sicherung-'));
    tempDirs.push(dir);
    const kept = '2026-12-14';
    const later = '2027-01-05';
    await page.goto(BASE + '/#/einstellungen');
    await page.getByText('Letzte erfolgreiche Sicherung').waitFor();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('link', { name: 'Sicherungsdatei herunterladen' }).click(),
    ]);
    const zip = join(dir, download.suggestedFilename());
    await download.saveAs(zip);
    const keptDoc = docText((await serverDay(kept)).doc);
    // written after the download: the restore takes it away, "Rückgängig machen" brings it back
    await putDay(later, [heading('nachher', 'Nach der Sicherung geschrieben')]);

    await page.getByRole('button', { name: 'Wiederherstellen …' }).click();
    const dlg = page.locator('dialog[open]');
    await dlg.getByText('Datei von diesem oder einem anderen Gerät').click();
    await dlg.locator('input[type=file]').setInputFiles(zip);
    await dlg.getByRole('button', { name: 'Prüfen', exact: true }).click();
    // the result or the reason it failed, not only a timeout
    await dlg.locator('.lp-checks, .lp-banner[data-tone="error"]').first().waitFor({ timeout: 60000 });
    const checked = await dlg.innerText();
    assert(checked.includes('Datei vollständig, alle Prüfsummen stimmen'), 'Prüfung: ' + checked.slice(0, 500));
    await dlg.getByText('Alle Bilder und Anhänge sind enthalten').waitFor();
    await dlg.getByText('nach dem Stand der Sicherung geändert').waitFor();
    await shot('27-wiederherstellen-pruefung');
    await dlg.getByRole('button', { name: 'Weiter' }).click();
    const pw = dlg.getByLabel('Zur Bestätigung dein Passwort');
    await pw.fill('nicht-das-passwort');
    await dlg.getByRole('button', { name: 'Wiederherstellen', exact: true }).click();
    await dlg.getByText('Das Passwort stimmt nicht.').waitFor();
    assert(
      docText((await serverDay(later)).doc).includes('Nach der Sicherung'),
      'falsches Passwort hat etwas geändert',
    );
    await pw.fill(TEST_PASSWORD);
    await dlg.getByRole('button', { name: 'Wiederherstellen', exact: true }).click();
    await dlg.getByRole('heading', { name: 'Wiederhergestellt' }).waitFor();
    assert(docText((await serverDay(kept)).doc) === keptDoc, 'gesicherter Tag nicht gleich');
    assert(!docText((await serverDay(later)).doc).includes('Nach der Sicherung'), 'späterer Tag noch da');

    // the way back works without this dialog: after closing it (the page reloads) from the settings page.
    // "Letzte Wiederherstellung" already stands behind the dialog, so wait for the reload itself: otherwise the next
    // address change can get lost in it
    const done = () => Promise.all([page.waitForEvent('load'), dlg.getByRole('button', { name: 'Fertig' }).click()]);
    await done();
    await page.getByText('Letzte Wiederherstellung').waitFor();
    await page.getByRole('button', { name: 'Rückgängig machen …' }).click();
    await dlg.getByLabel('Zur Bestätigung dein Passwort').fill(TEST_PASSWORD);
    await dlg.getByRole('button', { name: 'Rückgängig machen', exact: true }).click();
    await dlg.getByRole('heading', { name: 'Rückgängig gemacht' }).waitFor();
    assert(
      docText((await serverDay(later)).doc).includes('Nach der Sicherung'),
      'Rückgängig hat den Tag nicht zurückgeholt',
    );
    await done();
    await page.getByText('Letzte Wiederherstellung').waitFor();
    return `${download.suggestedFilename()} wiederhergestellt und zurück`;
  },
);

await step('Wochenübersicht: ein Bild und eine offene Frage stehen in der Einzahl', async () => {
  const day = '2026-11-16';
  const image = (await serverDay('2026-12-14')).doc
    .flatMap(function all(b) {
      return [b, ...(b.children ?? []).flatMap(all)];
    })
    .find((b) => b.type === 'image');
  await putDay(day, [
    { ...image, id: 'one-img', children: [] },
    {
      id: 'one-q',
      type: 'callout',
      props: { kind: 'frage', status: 'offen' },
      content: [{ type: 'text', text: 'Wann Grid?', styles: {} }],
      children: [],
    },
  ]);
  await page.goto(BASE + '/#/uebersicht/' + day);
  const foot = await page.locator(`.lp-weekcard[href*="${day}"] .lp-weekcard__foot`).innerText();
  assert(/1 offene Frage(?!n)/.test(foot) && /1 Bild(?!er)/.test(foot), 'Karte: ' + foot.replace(/\n+/g, ' | '));
});

await step('Übersicht, Themen, Einstellungen öffnen ohne Fehler', async () => {
  for (const [h, sel, name] of [
    ['#/uebersicht/2026-12-14', '.lp-weekcard', '17-woche'],
    ['#/themen', '.lp-topiclist a', '18-themen'],
    ['#/themen/css', '.lp-section', '19-thema-css'],
    ['#/einstellungen', '.lp-card', '20-einstellungen'],
  ]) {
    await page.goto(BASE + '/' + h);
    await page.locator(sel).first().waitFor();
    await shot(name);
  }
});

await step(
  'Über Tagstep: Sprung aus der Liste, Links, Lizenztexte erreichbar; die Arbeitsfläche ohne Marke',
  async () => {
    await page.goto(BASE + '/#/einstellungen');
    await page.getByRole('button', { name: 'Über Tagstep' }).click();
    const section = page.getByRole('region', { name: 'Über Tagstep' });
    await section.getByText(/^Version \d\S+ · AGPL-3\.0$/).waitFor();
    const heading = await page.evaluate(() => document.activeElement?.textContent);
    assert(heading === 'Über Tagstep', 'Fokus nach dem Sprung: ' + heading);
    const names = await section.getByRole('link').evaluateAll((all) => all.map((a) => a.textContent.trim()));
    assert(names.includes('Quellcode') && names.includes('Kontakt'), 'Links: ' + names.join(', '));
    for (const file of ['/lizenz.txt', '/lizenzen.txt'])
      assert((await fetch(BASE + file)).status === 200, file + ' fehlt');
    await shot('21-ueber');
    await page.goto(BASE + '/#/tag/2026-12-14');
    await editor().waitFor();
    assert((await page.locator('.lp-byorri').count()) === 0, 'Entwicklermarke auf der Tagesseite');
  },
);

// what a translation extension does to a page: it wraps an element React drew, and removing that element then throws
const breakPage = async () => {
  await page.evaluate(() => {
    const banner = document.querySelector('.lp-day .lp-banner:has([aria-label="Hinweis schließen"])');
    const font = document.createElement('font');
    banner.replaceWith(font);
    font.append(banner);
  });
  await page.getByRole('button', { name: 'Hinweis schließen' }).click();
  await page.getByRole('heading', { name: 'Dieser Tag lässt sich gerade nicht anzeigen' }).waitFor();
};
const whereIs = (where) => page.locator(`.lp-fail__where[data-where="${where}"]`).waitFor({ timeout: 15000 });

// the server's own note about its backups, changed as if two days had passed
const ageBackups = (change) => {
  const db = new DatabaseSync(join(HOME, 'lernpilot.db'));
  const read = (key) => JSON.parse(db.prepare('SELECT value FROM settings WHERE key = ?').get(key).value);
  const status = read('backup_status');
  const lastOk = read('backup_last_ok');
  change(status, lastOk, new Date(Date.now() - 50 * 3_600_000).toISOString());
  const write = db.prepare('UPDATE settings SET value = ? WHERE key = ?');
  write.run(JSON.stringify(status), 'backup_status');
  write.run(JSON.stringify(lastOk), 'backup_last_ok');
  db.close();
};

await step(
  'Sicherungshinweis: neben „Gespeichert“, erst nach 24 Stunden, ausblendbar, verschwindet danach',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lernpilot-e2e-usb-'));
    tempDirs.push(dir);
    const target = join(dir, 'Tagstep-Sicherung');
    mkdirSync(target);
    const post = (path, body) =>
      page.evaluate(
        async ([p, b]) =>
          (
            await fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })
          ).json(),
        [path, body],
      );
    const D = '2026-12-04';
    const pill = page.locator('.lp-backuphint__btn');
    const openDay = async () => {
      await page.goto('about:blank');
      await page.goto(`${BASE}/#/tag/${D}`);
      await editor().waitFor();
      await waitSaved();
      await page.waitForTimeout(500);
    };
    await openDay();
    await post('/api/backups/targets', { path: target });
    // the drive is pulled out
    rmSync(target, { recursive: true });
    writeFileSync(target, 'kein Ordner');
    await post('/api/backups/run', {});
    await openDay();
    assert((await pill.count()) === 0, 'Hinweis schon vor Ablauf von 24 Stunden');

    ageBackups((status, lastOk, old) => {
      status[1].lastOk = old;
      lastOk[target] = old;
    });
    await openDay();
    await pill.waitFor();
    assert((await pill.innerText()).trim() === 'Sicherung prüfen', 'Aufschrift: ' + (await pill.innerText()));
    assert((await pill.locator('svg').count()) === 1, 'Hinweis ohne Symbol');
    assert(
      /Gespeichert/.test(await page.locator('.lp-status').innerText()),
      'Speicherstand der Mitschrift fehlt daneben',
    );
    await pill.click();
    const panel = page.getByRole('dialog', { name: 'Sicherung' });
    await panel.getByText('Die zweite Sicherung fehlt seit 2 Tagen').waitFor();
    await panel.getByText(/Auf diesem Server läuft die Sicherung weiter/).waitFor();
    await shot('27-sicherungshinweis');
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
    assert(await pill.evaluate((b) => b === document.activeElement), 'Fokus nach Esc nicht am Hinweis');
    await page.setViewportSize({ width: 390, height: 844 });
    await pill.click();
    await shot('28-sicherungshinweis-handy');
    const size = await pill.boundingBox();
    assert(size.height >= 48 && size.width > 300, `Hinweis am Handy ${size.width} × ${size.height}`);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'waagerechtes Scrollen');
    await panel.getByRole('button', { name: 'Bis morgen ausblenden' }).click();
    await pill.waitFor({ state: 'detached' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await openDay();
    assert((await pill.count()) === 0, 'ausgeblendet und doch da');

    // something worse is shown all the same
    ageBackups((status) => {
      Object.assign(status[0], { ok: false, error: 'ENOSPC: no space left on device, write' });
    });
    await openDay();
    await pill.click();
    assert((await pill.innerText()).trim() === 'Keine neue Sicherung', 'Aufschrift: ' + (await pill.innerText()));
    await panel.getByText('kein Platz mehr').waitFor();
    await shot('29-sicherungshinweis-server');
    rmSync(target);
    await panel.getByRole('button', { name: 'Jetzt sichern' }).click();
    await panel.getByText('Alle Sicherungen sind aktuell').waitFor({ timeout: 30000 });
    await panel.getByRole('button', { name: 'Schließen' }).click();
    await panel.waitFor({ state: 'detached' });
    assert((await pill.count()) === 0, 'Hinweis nach gelungener Sicherung noch da');
    await post('/api/backups/targets/remove', { path: target });
  },
);

await step('Fehlerseite: ungesendeter Text bleibt, nennt Server und Gerät getrennt, wird nachgereicht', async () => {
  const D = '2026-11-17';
  await page.goto(`${BASE}/#/tag/${D}`);
  await editor().click();
  await page.keyboard.type('Schon auf dem Server.', { delay: 5 });
  await waitSaved();
  await page.goto(`${BASE}/#/tag/2026-12-01`);
  await editor().waitFor();
  await ctx.setOffline(true);
  await page.goto(`${BASE}/#/tag/${D}`);
  await editor().getByText('Schon auf dem Server.').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Nur hier MARKE-FEHLERSEITE.', { delay: 5 });
  await breakPage();
  await whereIs('device');
  const main = page.locator('main');
  assert(/Nur auf diesem Gerät/.test(await main.innerText()), 'Hinweis auf das Gerät fehlt');
  const unsent = await main.locator('textarea').inputValue();
  assert(unsent === 'Nur hier MARKE-FEHLERSEITE.', 'Als ungesendet gezeigt: ' + unsent);
  const focus = await page.evaluate(() => document.activeElement?.tagName);
  assert(focus === 'H1', 'Fokus nach dem Fehler: ' + focus);
  await shot('22-fehlerseite-geraet');
  // the rest of the app goes on
  assert(await page.locator('.lp-side').isVisible(), 'Seitenleiste weg');
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Text herunterladen' }).click(),
  ]);
  assert(file.suggestedFilename() === `tagstep-${D}.md`, 'Dateiname: ' + file.suggestedFilename());
  const saved = readFileSync(await file.path(), 'utf8');
  assert(/Schon auf dem Server\.[\s\S]*MARKE-FEHLERSEITE/.test(saved), 'Datei unvollständig: ' + saved);

  await ctx.setOffline(false);
  await whereIs('server');
  assert(docText((await serverDay(D)).doc).includes('MARKE-FEHLERSEITE'), 'Text nicht beim Server');
  assert(!(await main.locator('textarea').count()), 'Text gilt noch als ungesendet');
  assert(/zuletzt gespeichert heute, \d\d:\d\d/.test(await main.innerText()), 'Zeitpunkt fehlt');
  await shot('23-fehlerseite-server');
  await page.getByRole('button', { name: 'Tag neu öffnen' }).click();
  await editor().getByText('MARKE-FEHLERSEITE').waitFor();
  const { conflicts } = await page.evaluate(
    async (d) => ({
      conflicts: (await (await fetch(`/api/days/${d}/versions`)).text()).match(/konflikt/gi)?.length ?? 0,
    }),
    D,
  );
  assert(conflicts === 0, `${conflicts} überflüssige Konfliktkopien`);
  const noted = await page.evaluate(() => localStorage.getItem('lp-anzeigefehler'));
  assert(/"kind":"\w+Error"/.test(noted) || /"kind":"Error"/.test(noted), 'Fehler nicht vermerkt: ' + noted);
  assert(/assets\/|"place":"[\w.-]+\.js:\d+:\d+"/.test(noted), 'Stelle fehlt: ' + noted);
  assert(!/MARKE|removeChild|localhost/.test(noted), 'Inhalt oder Meldung vermerkt: ' + noted);
  return noted;
});

await step('Fehlerseite: Browser-Speicher voll und kein Server, der Text überlebt auch den Tageswechsel', async () => {
  const D = '2026-11-18';
  await page.goto(`${BASE}/#/tag/2026-12-01`);
  await editor().waitFor();
  await ctx.setOffline(true);
  await page.goto(`${BASE}/#/tag/${D}`);
  await editor().click();
  await page.evaluate(() => {
    window.__put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = () => {
      throw new DOMException('voll', 'QuotaExceededError');
    };
  });
  await page.keyboard.type('Nur im Fenster MARKE-FENSTER.', { delay: 5 });
  await page.getByText('Nicht auf diesem Gerät gespeichert').waitFor();
  await breakPage();
  await whereIs('window');
  assert((await page.locator('main textarea').inputValue()) === 'Nur im Fenster MARKE-FENSTER.', 'Text fehlt');
  // refused by the browser: saying "copied" here would cost the text
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('abgelehnt'));
    document.execCommand = () => false;
  });
  await page.getByRole('button', { name: 'Text kopieren' }).click();
  await page.getByText('Kopieren hat nicht geklappt').waitFor({ timeout: 5000 });
  await page.evaluate(() => {
    delete navigator.clipboard.writeText;
    delete document.execCommand;
  });
  await page.getByRole('button', { name: 'Text kopieren' }).click();
  await page.getByText('Kopiert.').waitFor();
  assert((await page.evaluate(() => navigator.clipboard.readText())).includes('MARKE-FENSTER'), 'nicht kopiert');
  await shot('24-fehlerseite-fenster');
  // another day and back: the page is new, the text still there
  await page.goto(`${BASE}/#/tag/2026-12-01`);
  await editor().waitFor();
  await page.goto(`${BASE}/#/tag/${D}`);
  await editor().getByText('MARKE-FENSTER').waitFor();
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = window.__put;
  });
  await ctx.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await waitSaved(page, 20000);
  assert(docText((await serverDay(D)).doc).includes('MARKE-FENSTER'), 'Text nicht beim Server');
});

await step(
  'Speicherstand: „lokal gespeichert“ nur, wenn es stimmt, „Offline“ nur ohne den eigenen Server',
  async () => {
    const D = '2026-11-12';
    const p = await ctx.newPage();
    await p.addInitScript(() => {
      // a PC without network that runs the server itself; the store can be full or blocked altogether
      Object.defineProperty(Navigator.prototype, 'onLine', { get: () => false });
      window.__store = 'ok';
      const { put } = IDBObjectStore.prototype;
      IDBObjectStore.prototype.put = function (...a) {
        if (window.__store !== 'ok') throw new DOMException('voll', 'QuotaExceededError');
        return put.apply(this, a);
      };
      const { transaction } = IDBDatabase.prototype;
      IDBDatabase.prototype.transaction = function (...a) {
        if (window.__store === 'gesperrt') throw new DOMException('gesperrt', 'InvalidStateError');
        return transaction.apply(this, a);
      };
    });
    const label = () => p.locator('.lp-status .lp-stable > :last-child').textContent();
    const until = (text) =>
      p
        .waitForFunction(
          (t) => document.querySelector('.lp-status .lp-stable > :last-child')?.textContent.startsWith(t),
          text,
          { timeout: 15000 },
        )
        .catch(async () => {
          throw new Error(`„${text}“ kam nicht. Zuletzt „${await label()}“, vorher: ${await said()}`);
        });
    const type = async (text) => {
      await p.locator('.lp-editor .bn-editor').click({ position: { x: 5, y: 5 } });
      await p.keyboard.press('Control+End');
      await p.keyboard.type(text);
    };
    // asks the server: "Speichert …" can be gone within a frame
    const arrives = (text) =>
      p.waitForFunction(async ([d, t]) => (await (await fetch(`/api/days/${d}`)).text()).includes(t), [D, text]);
    // every wording on the way counts, not only the last one
    const watch = () =>
      p.evaluate(() => {
        window.__said = [];
        new MutationObserver(() => {
          const status = document.querySelector('.lp-status');
          const banners = [...document.querySelectorAll('.lp-banner')].map((b) => b.textContent);
          window.__said.push(status.querySelector('.lp-stable > :last-child').textContent, status.title, ...banners);
        }).observe(document.querySelector('main'), {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
        });
      });
    const said = () => p.evaluate(() => [...new Set(window.__said)].join(' | '));
    const promise = /lokal gespeichert|ist auf diesem Gerät gespeichert/;

    await p.goto(`${BASE}/#/tag/${D}`);
    await p.locator('.lp-editor .bn-editor').waitFor();
    await watch();
    await type('EINS ');
    await arrives('EINS');
    await until('Gespeichert');

    // the store takes nothing at all, the server is there: the text must arrive
    await p.evaluate(() => {
      window.__store = 'gesperrt';
    });
    await type('ZWEI ');
    await arrives('ZWEI');
    await until('Gespeichert');
    assert(!(await said()).includes('Offline'), 'Offline, obwohl der Server da ist: ' + (await said()));
    assert(!promise.test(await said()), 'Falsche Bestätigung: ' + (await said()));

    // the server refuses, the store is full
    await p.evaluate(() => {
      window.__store = 'voll';
    });
    await p.route(`**/api/days/${D}`, (r) =>
      r.request().method() === 'PUT'
        ? r.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"Abgelehnt"}' })
        : r.fallback(),
    );
    await type('DREI ');
    await until('Speichern fehlgeschlagen');
    await p.getByText('Abgelehnt. Es wird erneut versucht.').waitFor();
    // no server, the store is full
    await p.route('**/api/**', (r) => r.abort());
    await p.unroute(`**/api/days/${D}`);
    await until('Offline, nicht gespeichert');
    await p.getByText('Nicht auf diesem Gerät gespeichert').waitFor();
    assert(!promise.test(await said()), 'Falsche Bestätigung: ' + (await said()));
    await p.screenshot({ path: join(OUT, '31-speicherstand-nur-im-tab.png') });
    // the store works again: now, and only now, it says so
    await p.evaluate(() => {
      window.__store = 'ok';
    });
    await type('VIER ');
    await until('Offline, lokal gespeichert');
    await p.unroute('**/api/**');
    await until('Gespeichert');
    assert(/EINS.*ZWEI.*DREI.*VIER/.test(docText((await serverDay(D)).doc)), 'Text fehlt beim Server');
    assert((await label()).startsWith('Gespeichert'), await label());
    await p.close();
  },
);

await step('Fehlerseite für die ganze App: neu laden bringt sie zurück', async () => {
  const D = '2026-11-19';
  await page.goto(`${BASE}/#/tag/${D}`);
  await editor().click();
  await page.keyboard.type('Vor dem Ausfall MARKE-GANZ.', { delay: 5 });
  // the sidebar lies outside of the page area: an error there stops the whole app
  await page.evaluate(() => {
    const side = document.querySelector('.lp-side');
    const font = document.createElement('font');
    side.replaceWith(font);
    font.append(side);
  });
  await page.keyboard.press('Control+\\');
  await page.getByRole('heading', { name: 'Tagstep lässt sich gerade nicht anzeigen' }).waitFor();
  await whereIs('server');
  await shot('25-fehlerseite-ganz');
  await page.getByRole('button', { name: 'Neu laden' }).click();
  await editor().getByText('MARKE-GANZ').waitFor();
});

await step(
  'Fehlerbericht: vollständige Vorschau, genau dieser Text wird kopiert und gespeichert, nichts Privates',
  async () => {
    const D = '2026-11-20';
    const dialog = page.getByRole('dialog', { name: 'Fehlerbericht' });
    const shown = async () => {
      await dialog.locator('section[aria-busy="false"]').waitFor();
      return dialog.locator('pre').innerText();
    };
    const isClean = (text) => {
      const secrets = ['MARKE', 'Schon auf dem Server', TEST_PASSWORD, HOME, tmpdir(), hostname(), userInfo().username];
      for (const s of secrets) assert(!text.toLowerCase().includes(s.toLowerCase()), `Im Bericht steht „${s}“`);
      assert(
        !/[A-Z]:\\|\d+\.\d+\.\d+\.\d+|#\/tag|2026-11-20|20\.11\.2026/.test(text),
        'Pfad, Adresse oder Tag: ' + text,
      );
    };
    await page.goto(BASE + '/#/einstellungen');
    await page.getByRole('region', { name: 'Über Tagstep' }).getByRole('button', { name: 'Fehlerbericht' }).click();
    const full = await shown();
    isClean(full);
    for (const part of [
      'PROGRAMM\nTagstep ',
      'BROWSER\n',
      'UMFANG\n',
      'SICHERUNG\nAuf diesem Server: ',
      'TECHNISCHE FEHLER (',
    ])
      assert(full.includes(part), `Es fehlt: ${part}\n${full}`);
    await page.evaluate(AXE);
    const axe = await page.evaluate(async () =>
      (await window.axe.run('dialog[open]', { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] })).violations.map(
        (v) => `${v.id} ${v.nodes[0]?.target}`,
      ),
    );
    assert(axe.length === 0, 'axe: ' + axe.join('; '));
    await dialog.getByLabel('Was ist passiert?').fill('Beim Einfügen einer Tabelle.');
    await dialog.getByLabel(/^Umfang/).uncheck();
    const chosen = await shown();
    assert(chosen.includes('WAS PASSIERT IST\nBeim Einfügen einer Tabelle.\n') && !chosen.includes('UMFANG'), chosen);
    await shot('30-fehlerbericht');
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: 'Als Textdatei speichern' }).click(),
    ]);
    assert(/^tagstep-fehlerbericht-\d{4}-\d\d-\d\d\.txt$/.test(file.suggestedFilename()), file.suggestedFilename());
    assert(readFileSync(await file.path(), 'utf8') === chosen, 'Datei ist nicht der gezeigte Text');
    // without HTTPS there is no clipboard function: the old way must work inside the open dialog
    await page.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.reject(new Error('kein HTTPS'));
    });
    await dialog.getByRole('button', { name: 'Text kopieren' }).click();
    await dialog.getByText('Kopiert.').waitFor();
    const copied = (await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n');
    assert(copied === chosen, 'Kopiert wurde nicht der gezeigte Text: ' + copied.slice(0, 200));
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });

    // from the error page, without a server and with text only this device has
    await page.goto(BASE + '/#/tag/2026-12-01');
    await editor().waitFor();
    await ctx.setOffline(true);
    await page.goto(`${BASE}/#/tag/${D}`);
    await editor().click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' Ungesendet MARKE-BERICHT.', { delay: 5 });
    await breakPage();
    await whereIs('device');
    // the browser store answers after the failed request: the report must wait for the number of unsent changes
    await page.evaluate(() => {
      const { set } = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete');
      Object.defineProperty(IDBTransaction.prototype, 'oncomplete', {
        set(done) {
          set.call(this, () => setTimeout(done, 300));
        },
      });
    });
    await page.getByRole('button', { name: 'Fehlerbericht ansehen' }).click();
    const offline = await shown();
    isClean(offline);
    assert(offline.includes('Die Angaben des Servers ließen sich nicht abrufen.'), offline);
    assert(/Ungesendete Änderungen: 1/.test(offline), offline);
    assert(/Anzeige\s+NotFoundError\s+[\w.-]+\.js:\d+:\d+/.test(offline), 'Fehler der Anzeige fehlt: ' + offline);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await ctx.setOffline(false);
    await whereIs('server');
  },
);

await step('Keine Fehler und Warnungen in der Browser-Konsole (Seite und Service Worker)', async () => {
  // a failed request is expected only where a step cuts the connection, provokes a conflict or a missing folder,
  // plays an older app or types a wrong password
  const expected = (e) =>
    (/Failed to load resource|net::ERR/.test(e.text) &&
      /^(Verbindungsabbruch|Browser-Neustart|Zwei Geräte|Konflikt|Zweites Sicherungsziel|Ältere App|Sicherungsdatei)/.test(
        e.step,
      )) ||
    // broken on purpose; React repeats what stopped the page
    /^Fehler(seite|bericht)/.test(e.step) ||
    // the learner's own errors in the preview and playground: shown there, and in DevTools as in any page
    (/^(JavaScript in der Vorschau|Spielwiese)/.test(e.step) && /nichtDa|Endlosschleife|Abgebrochen/.test(e.text));
  const relevant = consoleErrors.filter((e) => !expected(e));
  assert(
    relevant.length === 0,
    relevant
      .slice(0, 3)
      .map((e) => `${e.step}: ${e.text}`)
      .join(' | '),
  );
  // a warning is a finding too (deprecated API, library hint); a justified one would be listed here by text
  assert(consoleWarnings.size === 0, 'Warnungen: ' + [...consoleWarnings].join(' | '));
  // DevTools issues panel: none accepted (the code language <select> got a name in 0.4)
  const issues = [...browserIssues];
  assert(issues.length === 0, `DevTools-Hinweise: ${issues.slice(0, 3).join(' || ')}`);
  return consoleErrors.length
    ? `${consoleErrors.length} erwartete Netzwerkfehler in Offline- und Konfliktschritten`
    : '';
});

// the blocked script of "Blockierendes Skript" may still compute in its renderer: closing waits for that process
await Promise.race([ctx.close(), new Promise((r) => setTimeout(r, 15_000))]);
await new Promise((done) => {
  server.once('exit', done);
  server.kill();
});
writeFileSync(
  join(OUT, 'e2e-results.json'),
  JSON.stringify({ at: new Date().toISOString(), home: HOME, results }, null, 2),
);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} bestanden. Screenshots: test-results/`);
if (failed && serverLog.trim()) console.log('Server-Log:\n' + serverLog.slice(-2000));
// test data only; after a failure it stays for looking into the cause
if (!failed) for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
