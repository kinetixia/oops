// Forgets steps older than the limit and packs the rest.
import fs from 'node:fs';
import path from 'node:path';
import { readState, writeState, withLock, writeFileAtomic } from './store.mjs';
import { splitZ } from './git.mjs';
import { head, isUnder, neverKept, setNeverKept } from './snapshot.mjs';
import { readSteps } from './timeline.mjs';
import { Refusal } from './undo.mjs';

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

/**
 * Rewrites the history as if the given files had never been in it, and stops
 * keeping them. For a password or a key that should not lie around in old steps.
 */
export async function forgetFiles(store, names) {
  return withLock(store, async () => {
    const state = readState(store);
    const { steps, start } = await readSteps(store);
    const clean = names.map((name) => name.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '')).filter(Boolean);
    if (!clean.length) throw new Refusal('Say which file to forget.');
    const messages = new Map();
    const log = splitZ(await store.git(['log', '--first-parent', '-z', '--format=%H%x02%B']));
    for (const item of log) { const at = item.indexOf('\u0002'); messages.set(item.slice(0, at), item.slice(at + 1).trim()); }
    const base = splitZ(await store.git(['ls-tree', '-r', '-z', start.commit])).map((line) => {
      const [, mode, sha, path] = line.match(/^(\d+) \w+ ([0-9a-f]+)\t([\s\S]*)$/);
      return { path, after: { mode, sha } };
    });
    const entries = [{ commit: start.commit, files: base }, ...steps.flatMap((step) => step.commits)];
    const order = new Map([...messages.keys()].reverse().map((sha, index) => [sha, index]));
    entries.sort((a, b) => order.get(a.commit) - order.get(b.commit));
    const hit = new Set(entries.flatMap((entry) => entry.files.map((file) => file.path)).filter((file) => isUnder(file, clean)));
    const unknown = clean.filter((name) => ![...hit].some((file) => isUnder(file, [name])));
    if (unknown.length) throw new Refusal(`Not in the history: ${unknown.join(', ')}. Names are relative to ${store.root}.`);

    const quote = (name) => `"${name.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n')}"`;
    const out = [];
    let kept = 0;
    for (const { commit, files } of entries) {
      const rest = files.filter((file) => !hit.has(file.path));
      if (!rest.length && commit !== start.commit) continue;
      const message = Buffer.from(messages.get(commit));
      let t = 0;
      try { t = Math.floor(JSON.parse(message).t / 1000) || 0; } catch { /* keeps zero */ }
      kept += 1;
      out.push(`commit refs/oops/clean\nmark :${kept}\ncommitter oops <oops@localhost> ${t} +0000\ndata ${message.length}\n`, message, '\n');
      if (kept > 1) out.push(`from :${kept - 1}\n`);
      // Deletions first, so a folder can take the place of a file.
      for (const file of rest) if (!file.after) out.push(`D ${quote(file.path)}\n`);
      for (const file of rest) if (file.after) out.push(`M ${file.after.mode} ${file.after.sha} ${quote(file.path)}\n`);
      out.push('\n');
    }
    await store.git(['fast-import', '--quiet', '--force'], { input: Buffer.concat(out.map((part) => Buffer.from(part))), timeout: 5 * 60_000 });
    const fresh = (await store.git(['rev-parse', 'refs/oops/clean'])).toString().trim();
    setNeverKept(store, [...neverKept(store), ...clean]);
    writeFileAtomic(path.join(store.gitDir, 'refs', 'heads', 'main'), `${fresh}\n`);
    fs.rmSync(path.join(store.gitDir, 'shallow'), { force: true });
    await store.git(['update-ref', '-d', 'refs/oops/clean']);
    await store.git(['update-index', '--force-remove', '-z', '--stdin'], { input: `${[...hit].join('\0')}\0` });
    delete state.head;
    state.head = await head(store);
    state.gaps = [];
    for (const file of hit) delete state.recent?.[file];
    writeState(store, state);
    await store.git(['gc', '-q', '--prune=now'], { timeout: 10 * 60_000 });
    return { files: [...hit], dropped: entries.length - kept };
  });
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
