// Forgets steps older than the limit and packs the rest.
import fs from 'node:fs';
import path from 'node:path';
import { readState, writeState, withLock, writeFileAtomic } from './store.mjs';
import { splitZ } from './git.mjs';
import { handWritten, head, indexEntries, isLarge, isUnder, neverKept, setNeverKept, toolFiles } from './snapshot.mjs';
import { readSteps } from './timeline.mjs';
import { Refusal } from './undo.mjs';

const DAY = 24 * 3600_000;

export function isDue(store) {
  if (!store.exists) return false;
  const state = readState(store);
  return !state.withoutTools || Date.now() - state.cleaned > DAY || waiting(store, state).length > 0;
}

/** Files that were too large to be remembered and are not any more. */
function waiting(store, state) {
  return (state.gaps ?? []).filter(isLarge).map((gap) => gap.path).filter((file) => {
    try { const stat = fs.lstatSync(path.join(store.root, file)); return stat.isFile() && stat.size <= store.config.maxFileBytes; } catch { return false; }
  });
}

/** Adds such files to the very beginning of the history, so no step seems to have made them. */
async function coverLarge(store) {
  const ready = [];
  // Reading them takes a while, so the hooks may go on in the meantime.
  for (const file of waiting(store, readState(store))) {
    const at = path.join(store.root, file);
    const { size, mtimeMs, mode } = fs.lstatSync(at);
    const sha = (await store.git(['hash-object', '-w', '--no-filters', '--', at], { timeout: 5 * 60_000 })).toString().trim();
    ready.push({ path: file, size, mtimeMs, after: { mode: mode & 0o100 ? '100755' : '100644', sha } });
  }
  if (!ready.length) return;
  await withLock(store, async () => {
    const state = readState(store);
    if (state.missing) return;
    const known = await indexEntries(store, ready.map((file) => file.path));
    const extra = ready.filter((file) => {
      if (known.has(file.path) || !state.gaps.some((gap) => isLarge(gap) && gap.path === file.path)) return false;
      try { const stat = fs.lstatSync(path.join(store.root, file.path)); return stat.size === file.size && stat.mtimeMs === file.mtimeMs; } catch { return false; }
    });
    if (!extra.length) return;
    await rewrite(store, state, { extra });
    writeState(store, state);
  });
}

export async function maintain(store, now = Date.now()) {
  await coverLarge(store).catch(() => {});
  await withLock(store, async () => {
    const state = readState(store);
    state.cleaned = now;
    if (!state.missing) {
      if (!state.withoutTools) {
        // Histories from before 0.3.0 hold the working files of other tools as if they were steps.
        const inToolFolder = toolFiles(store.root);
        const byHand = handWritten(store);
        // A history that can't be cleaned still works, so this is tried once and not at every start.
        await dropFromHistory(store, state, (file) => inToolFolder(file) && !byHand.has(file)).catch(() => {});
        state.withoutTools = true;
      }
      writeState(store, state);
    }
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
  await store.git(['-c', 'gc.packRefs=false', '-c', 'core.bigFileThreshold=20m', 'gc', '-q', '--prune=1.hour.ago'], { timeout: 10 * 60_000 });
}

const dropFromHistory = (store, state, pick, check) => rewrite(store, state, { pick, check });

/**
 * Rewrites the history as if the files that `pick` names had never been in it, and the files in
 * `extra` had been there from the start. The caller holds the lock, saves the state and packs the
 * history afterwards. `check` sees the names first.
 */
async function rewrite(store, state, { pick = () => false, check = () => {}, extra = [] }) {
  const { steps, start } = await readSteps(store);
  if (!start) return { files: [], dropped: 0 };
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
  const hit = new Set(entries.flatMap((entry) => entry.files.map((file) => file.path)).filter(pick));
  check(hit);
  if (!hit.size && !extra.length) return { files: [], dropped: 0 };
  base.push(...extra);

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
  writeFileAtomic(path.join(store.gitDir, 'refs', 'heads', 'main'), `${fresh}\n`);
  fs.rmSync(path.join(store.gitDir, 'shallow'), { force: true });
  await store.git(['update-ref', '-d', 'refs/oops/clean']);
  if (hit.size) await store.git(['update-index', '--force-remove', '-z', '--stdin'], { input: `${[...hit].join('\0')}\0` });
  if (extra.length) await store.git(['update-index', '-z', '--index-info'], { input: extra.map(({ path: file, after }) => `${after.mode} ${after.sha} 0\t${file}\0`).join('') });
  delete state.head;
  state.head = await head(store);
  const taken = new Set(extra.map((file) => file.path));
  state.gaps = extra.length ? state.gaps.filter((gap) => !taken.has(gap.path)) : [];
  for (const file of hit) delete state.recent?.[file];
  return { files: [...hit], dropped: entries.length - kept };
}

/** Takes files out of every step and stops keeping them, for example a password in an old step. */
export async function forgetFiles(store, names) {
  return withLock(store, async () => {
    const state = readState(store);
    const clean = names.map((name) => name.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '')).filter(Boolean);
    if (!clean.length) throw new Refusal('Say which file to forget.');
    const result = await dropFromHistory(store, state, (file) => isUnder(file, clean), (hit) => {
      const unknown = clean.filter((name) => ![...hit].some((file) => isUnder(file, [name])));
      if (unknown.length) throw new Refusal(`Not in the history: ${unknown.join(', ')}. Names are relative to ${store.root}.`);
    });
    setNeverKept(store, [...neverKept(store), ...clean]);
    writeState(store, state);
    await store.git(['gc', '-q', '--prune=now'], { timeout: 10 * 60_000 });
    return result;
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
