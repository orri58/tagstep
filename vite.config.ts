import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { SANDBOX_POLICY } from './shared/playground.ts';
import { PRODUCT } from './shared/product.ts';
import { noticesText, ownLicence, packageOf, runtimePackages } from './tools/licenses.ts';

// The dev server talks to a development server only (LERNPILOT_PORT, default 8441): a cookie for localhost is
// sent to every port, so a proxy to the production port would edit the real notes with the real session.
const PRODUCTION_PORT = 8430;
const VERSION = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;
const api = Number(process.env.LERNPILOT_PORT ?? 8441);
if (api === PRODUCTION_PORT) throw new Error('vite: die Produktion (Port 8430) ist kein Ziel für die Entwicklung');
// the Host stays the dev server's, so the server's same-site check sees the page's own address
const target = { target: `http://127.0.0.1:${api}`, changeOrigin: false };

// The frame for runs is not served by the service worker (the browser does not send navigations of an opaque
// frame through it), so the browser's own cache keeps it for offline use: the address changes with the content
// and with its policy, which the browser keeps with the cached copy (server/app.ts sends both).
const sandboxHash = createHash('sha256')
  .update(readFileSync('web/public/sandbox.html'))
  .update(SANDBOX_POLICY)
  .update('SAMEORIGIN')
  .digest('hex')
  .slice(0, 12);

// web/public is served as it is; the page for runs needs its own policy here as well as from the server
const sandboxHeaders: Plugin = {
  name: 'lp-sandbox-headers',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.url?.split('?')[0] === '/sandbox.html') {
        res.setHeader('Content-Security-Policy', SANDBOX_POLICY);
        res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      }
      next();
    });
  },
};

// the visible name comes from product.json (ADR 0007): page title here, the installed app's name in the manifest
const productName: Plugin = {
  name: 'lp-product-name',
  transformIndexHtml: (html) =>
    html.replaceAll('%APP_NAME%', PRODUCT.name).replace('%APP_DESCRIPTION%', PRODUCT.description),
  closeBundle() {
    const file = 'dist/manifest.webmanifest';
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    Object.assign(manifest, { name: PRODUCT.name, short_name: PRODUCT.shortName, description: PRODUCT.description });
    writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  },
};

// the app's own licence as /lizenz.txt; licence texts of every package in the bundle and of the server's runtime
// packages as /lizenzen.txt
const notices: Plugin = {
  name: 'lp-notices',
  apply: 'build',
  generateBundle(_options, bundle) {
    const folders = new Set(runtimePackages('.'));
    const ids = Object.values(bundle).flatMap((out) =>
      out.type === 'chunk' ? (out.moduleIds ?? Object.keys(out.modules)) : [],
    );
    for (const id of ids) {
      const folder = packageOf(id);
      if (folder) folders.add(folder);
    }
    this.emitFile({
      type: 'asset',
      fileName: 'lizenz.txt',
      source: ownLicence(PRODUCT.name, PRODUCT.copyright, readFileSync('LICENSE', 'utf8')),
    });
    this.emitFile({
      type: 'asset',
      fileName: 'lizenzen.txt',
      source: noticesText('.', folders, PRODUCT.name, VERSION, ids),
    });
  },
};

// Shiki's GLSL grammar has no licence, so ours takes its place; shikiNotices stops a build that still contains the original
const ownGlsl = {
  find: /^(\.\/glsl\.mjs|@shikijs\/langs-precompiled\/glsl)$/,
  replacement: resolve('web/src/editor/glsl.ts'),
};

export default defineConfig({
  root: 'web',
  resolve: { alias: [ownGlsl] },
  plugins: [react(), sandboxHeaders, productName, notices],
  define: { __SANDBOX_URL__: JSON.stringify(`/sandbox.html?v=${sandboxHash}`) },
  build: { outDir: '../dist', emptyOutDir: true, chunkSizeWarningLimit: 4000 },
  server: {
    port: 5180,
    proxy: { '/api': target, '/files': target },
  },
});
