// Forgets steps older than the limit and packs the rest.
import fs from 'node:fs';
import path from 'node:path';
import { readState, writeState, withLock } from './store.mjs';

const DAY = 24 * 3600_000;

export const isDue = (store) => store.exists && Date.now() - readState(store).cleaned > DAY;

export async function maintain(store, now = Date.now()) {
  await withLock(store, async () => {
    const state = readState(store);
    state.cleaned = now;
    if (!state.missing) writeState(store, state);
    const limit = now - store.config.keepDays * DAY;
    const lines = (await store.git(['log', '--first-parent', '--format=%H %P%x00%B%x00'])).toString().split('\0');
    let cut = null;
    for (let i = 0; i + 1 < lines.length; i += 2) {
      let t = 0;
      try { t = JSON.parse(lines[i + 1]).t; } catch { /* keep looking */ }
      if (t && t < limit) { cut = lines[i].trim().split(' '); break; }
    }
    // Git treats a commit named in "shallow" as the first one, so everything older can go.
    if (cut && cut.length > 1) fs.writeFileSync(path.join(store.gitDir, 'shallow'), `${cut[0]}\n`);
    for (const name of fs.readdirSync(store.dir)) {
      if (/^(merge-|split\.|find\.)|\.tmp$|^lock\./.test(name)) {
        const file = path.join(store.dir, name);
        if (now - fs.statSync(file).mtimeMs > DAY) fs.rmSync(file, { recursive: true, force: true });
      }
    }
  });
  // Refs stay unpacked, because hooks write the newest commit into the ref file while this runs.
  await store.git(['-c', 'gc.packRefs=false', 'gc', '-q', '--prune=1.hour.ago'], { timeout: 10 * 60_000 });
}

export function forgetAll(store) {
  if (path.dirname(store.dir) !== path.resolve(store.config.home)) throw new Error('unexpected history folder');
  fs.rmSync(store.dir, { recursive: true, force: true });
}

export function sizeOf(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    try { total += entry.isDirectory() ? sizeOf(file) : fs.lstatSync(file).size; } catch { /* just removed */ }
  }
  return total;
}
