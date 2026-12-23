// The timeline page. Only this computer can reach it, and only with the key in the address.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readState, withLock } from './store.mjs';
import { saveNow } from './record.mjs';
import { loadSteps, undo, restore, Refusal } from './undo.mjs';
import { whoText } from './timeline.mjs';
import { stepDiffs, planDiffs } from './view.mjs';

const folder = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui');
const PAGES = { '/': ['page.html', 'text/html'], '/page.css': ['page.css', 'text/css'], '/page.js': ['page.js', 'text/javascript'] };
for (const set of ['latin', 'latin-ext']) for (const weight of [400, 700]) PAGES[`/andika-${set}-${weight}-normal.woff2`] = [`andika-${set}-${weight}-normal.woff2`, 'font/woff2'];

const light = (step) => ({
  n: step.n, kind: step.kind, who: step.who, whoText: whoText(step), tool: step.tool, label: step.label, detail: step.detail, t: step.t,
  r: step.r, ask: step.ask, files: step.files, state: step.state, unsure: step.unsure, effects: step.effects, undoes: step.undoes, before: step.before, branch: step.branch, switched: step.switched,
});

const readBody = (request) => new Promise((resolve, reject) => {
  let text = '';
  request.on('data', (chunk) => { text += chunk; if (text.length > 100_000) { reject(new Refusal('too large')); request.destroy(); } });
  request.on('end', () => { try { resolve(JSON.parse(text || '{}')); } catch { reject(new Refusal('not valid JSON')); } });
  request.on('error', reject);
});

const isNumbers = (value) => Array.isArray(value) && value.length > 0 && value.length <= 500 && value.every(Number.isInteger);

export function startUi(store, { port = 0 } = {}) {
  const key = randomBytes(24).toString('base64url');
  const right = (given) => typeof given === 'string' && given.length === key.length && timingSafeEqual(Buffer.from(given), Buffer.from(key));
  const server = http.createServer(async (request, response) => {
    const address = `127.0.0.1:${server.address().port}`;
    const reply = (code, data, type = 'application/json') => {
      response.writeHead(code, {
        'content-type': type.startsWith('font') ? type : `${type}; charset=utf-8`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'content-security-policy': "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      });
      response.end(type === 'application/json' ? JSON.stringify(data) : data);
    };
    try {
      // A page on the internet can point a name at this address. The Host line gives it away.
      if (request.headers.host !== address) return reply(403, { error: 'wrong address' });
      if (request.headers.origin && request.headers.origin !== `http://${address}`) return reply(403, { error: 'wrong origin' });
      const url = new URL(request.url, `http://${address}`);
      const page = PAGES[url.pathname];
      if (page && request.method === 'GET') return reply(200, fs.readFileSync(path.join(folder, page[0])), page[1]);
      if (!url.pathname.startsWith('/api/')) return reply(404, { error: 'not found' });
      if (!right(request.headers['x-oops-key'])) return reply(401, { error: 'This page has expired. Ask Claude to open the timeline again.' });

      if (url.pathname === '/api/steps' && request.method === 'GET') {
        if (store.exists) await withLock(store, () => saveNow(store));
        const { steps, start } = await loadSteps(store);
        const last = steps.at(-1);
        const stamp = `${steps.length}:${last?.n ?? 0}:${last?.last ?? 0}`;
        if (url.searchParams.get('stamp') === stamp) return reply(200, { stamp, same: true });
        const { gaps, branch } = readState(store);
        return reply(200, { stamp, branch, project: path.basename(store.root), since: start?.t, steps: steps.map(light), gaps });
      }
      if (url.pathname === '/api/step' && request.method === 'GET') {
        const { steps } = await loadSteps(store);
        const step = steps.find((item) => item.n === Number(url.searchParams.get('n')));
        if (!step) return reply(404, { error: 'This step is no longer in the history.' });
        return reply(200, { diffs: await stepDiffs(store, step) });
      }
      if ((url.pathname === '/api/preview' || url.pathname === '/api/undo') && request.method === 'POST') {
        const input = await readBody(request);
        if (input.files !== undefined && !(Array.isArray(input.files) && input.files.length <= 200 && input.files.every((file) => typeof file === 'string'))) throw new Refusal('The file names have the wrong form.');
        if (input.parts !== undefined && !isNumbers(input.parts)) throw new Refusal('The parts have the wrong form.');
        if (!isNumbers(input.steps)) throw new Refusal('Choose at least one step.');
        const preview = url.pathname === '/api/preview';
        const { contents, ...report } = await undo(store, { steps: input.steps, files: input.files, parts: input.parts }, {
          preview, withLater: input.withLater === true, skipConflicts: input.skipConflicts === true,
        });
        return reply(200, { ...report, diffs: preview && contents ? await planDiffs(store, contents) : undefined });
      }
      if ((url.pathname === '/api/preview-back' || url.pathname === '/api/back') && request.method === 'POST') {
        const input = await readBody(request);
        if (!Number.isInteger(input.before)) throw new Refusal('Choose a step.');
        const preview = url.pathname === '/api/preview-back';
        const { contents, ...report } = await restore(store, { before: input.before }, { preview, withOwn: input.withOwn === true });
        return reply(200, { ...report, diffs: preview ? await planDiffs(store, contents) : undefined });
      }
      return reply(404, { error: 'not found' });
    } catch (error) {
      return reply(error instanceof Refusal ? 409 : 500, { error: error.message });
    }
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      // The part after # never leaves the browser, so the key stays out of logs.
      resolve({ server, url: `http://127.0.0.1:${server.address().port}/#${key}` });
    });
  });
}

export function openInBrowser(url) {
  if (process.env.OOPS_NO_BROWSER || (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY && !process.env.WSL_DISTRO_NAME)) return Promise.resolve(false);
  const [command, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : ['xdg-open', [url]];
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => resolve(false));
    child.on('spawn', () => { child.unref(); resolve(true); });
  });
}
