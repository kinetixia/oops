// Takes chosen steps out of the current files and leaves everything else.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.mjs';
import { readState, writeState, withLock, createStore } from './store.mjs';
import { scan, writeTree, head, indexEntries, readBlobs, commit, treeWith, unsavedNote } from './snapshot.mjs';
import { isSecretFile } from './secrets.mjs';
import { saveNow } from './record.mjs';
import { readSteps, whoText } from './timeline.mjs';
import { leftovers } from './leftovers.mjs';

export class Refusal extends Error {}

const same = (a, b) => (!a && !b) || (a && b && a.mode === b.mode && a.sha === b.sha);
const isLink = (entry) => entry?.mode === '120000';
const isText = (buffer) => !buffer.subarray(0, 8000).includes(0);

/** Picks the steps a request like "undo step 4" or "everything since step 9" means. */
export function chooseSteps(steps, { steps: numbers = [], requests = [], since, files } = {}) {
  const chosen = new Set();
  for (const n of numbers) {
    const step = steps.find((item) => item.n === n);
    if (!step) throw new Refusal(`There is no step ${n} in the history.`);
    chosen.add(step);
  }
  for (const r of requests) {
    const found = steps.filter((step) => step.r === r && step.who !== 'you' && step.kind === 'step');
    if (!found.length) throw new Refusal(`Request ${r} changed no files, or it is not in the history.`);
    for (const step of found) chosen.add(step);
  }
  if (since !== undefined) {
    const found = steps.filter((step) => step.n >= since && step.who !== 'you' && step.kind === 'step');
    if (!found.length) throw new Refusal(`Nothing was changed by Claude since step ${since}.`);
    for (const step of found) chosen.add(step);
  }
  if (!chosen.size) throw new Refusal('Say which steps or requests to undo.');
  let list = [...chosen].filter((step) => step.state !== 'undone');
  if (!list.length) throw new Refusal(chosen.size > 1 ? 'These steps are already undone.' : 'This step is already undone.');
  if (files?.length) {
    list = list.filter((step) => step.files.some((file) => matches(file, files)));
    if (!list.length) throw new Refusal('The chosen steps did not change those files.');
  }
  return list.sort((a, b) => b.n - a.n);
}

const matches = (file, wanted) => !wanted?.length || wanted.some((name) => {
  const clean = name.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/$/, '');
  return file === clean || file.startsWith(`${clean}/`);
});

async function mergeText(store, now, after, before) {
  const dir = fs.mkdtempSync(path.join(store.dir, 'merge-'));
  try {
    const names = ['now', 'after', 'before'].map((name) => path.join(dir, name));
    [now, after, before].forEach((data, index) => fs.writeFileSync(names[index], data, { mode: 0o600 }));
    const out = await git(['merge-file', '-p', '-q', ...names], { cwd: dir, okCodes: Array.from({ length: 128 }, (_, code) => code) });
    return out.exitCode === 0 ? Buffer.from(out) : null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Works out what every touched file would look like, without writing anything.
 * An entry is null (no file) or { mode, sha } or { mode, data } for merged text.
 */
export async function plan(store, chosen, { files } = {}) {
  const changes = chosen
    .flatMap((step) => step.commits.map((entry) => ({ step, entry })))
    .sort((a, b) => b.step.order.get(b.entry.commit) - a.step.order.get(a.entry.commit))
    .flatMap(({ step, entry }) => entry.files.filter((file) => matches(file.path, files)).map((file) => ({ step, ...file })));
  const paths = [...new Set(changes.map((change) => change.path))];
  const current = await indexEntries(store, paths);
  const blobs = await readBlobs(store, [
    ...changes.flatMap((change) => [change.before?.sha, change.after?.sha]),
    ...[...current.values()].map((entry) => entry.sha),
  ].filter((sha) => sha));
  const bytes = (entry) => entry.data ?? blobs.get(entry.sha);
  const result = new Map(paths.map((name) => [name, { now: current.get(name) ?? null, next: current.get(name) ?? null, merged: false }]));
  const conflicts = [];
  for (const { step, path: name, before, after } of changes) {
    const file = result.get(name);
    if (file.conflict) continue;
    const equal = (a, b) => same(a, b) || (a && b && a.mode === b.mode && bytes(a)?.equals(bytes(b)));
    if (equal(file.next, after)) { file.next = before; continue; }
    if (equal(file.next, before)) continue;
    const stop = (why) => { file.conflict = why; conflicts.push({ path: name, step: step.n, why }); };
    if (!file.next) { stop('the file was deleted later'); continue; }
    if (!after) { stop('the file was deleted here and created again later'); continue; }
    if (!before) { stop('the file was created here and changed later'); continue; }
    if ([file.next, before, after].some(isLink)) { stop('it is a link that was changed again later'); continue; }
    const mode = file.next.mode === after.mode ? before.mode : file.next.mode;
    const [now, then, old] = [file.next, after, before].map(bytes);
    if (then.equals(old)) { file.next = { mode, data: now }; continue; }
    if (![now, then, old].every(isText)) { stop('it is not a text file and it was changed again later'); continue; }
    const merged = await mergeText(store, now, then, old);
    if (!merged) { stop('the same lines were changed again later'); continue; }
    file.next = { mode, data: merged };
    file.merged = true;
  }
  return { result, conflicts, bytes };
}

/** Which later steps stand in the way of a conflicting file. */
async function blockers(store, steps, chosen, conflicts, files) {
  const inTheWay = new Set();
  for (const conflict of conflicts) {
    const later = steps.filter((step) => step.n !== conflict.step && !chosen.includes(step) && step.state !== 'undone'
      && lastIndex(step) > lastIndex(steps.find((item) => item.n === conflict.step)) && step.files.includes(conflict.path));
    let found = null;
    for (const step of later.slice(-12)) {
      const attempt = await plan(store, [...chosen, step], { files: [conflict.path] });
      if (!attempt.conflicts.length) { found = [step]; break; }
    }
    conflict.blockedBy = (found ?? later).map((step) => step.n);
    for (const step of found ?? later) inTheWay.add(step);
  }
  return [...inTheWay].sort((a, b) => a.n - b.n);
}
const lastIndex = (step) => Math.max(...step.order.values());

export async function loadSteps(store) {
  const { steps, start } = await readSteps(store);
  // Commits of one step can be interleaved with others, so remember their real order.
  let position = 0;
  const order = new Map();
  const out = await store.git(['rev-list', '--first-parent', '--reverse', 'refs/heads/main'], { okCodes: [0, 128] });
  for (const sha of out.toString().split('\n')) if (sha) order.set(sha, position++);
  for (const step of steps) step.order = new Map(step.commits.map((entry) => [entry.commit, order.get(entry.commit)]));
  return { steps, start };
}

function safeTarget(root, name) {
  const target = path.join(root, name);
  let dir = path.dirname(target);
  while (!fs.existsSync(dir)) dir = path.dirname(dir);
  const realDir = fs.realpathSync(dir);
  const rel = path.relative(fs.realpathSync(root), realDir);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Refusal(`${name} now leads outside the project, so it was left alone.`);
  if (rel.split(path.sep).join('/') !== path.relative(root, dir).split(path.sep).join('/')) throw new Refusal(`${name} now sits behind a link, so it was left alone.`);
  return target;
}

function onDisk(target) {
  let stat;
  try { stat = fs.lstatSync(target); } catch { return null; }
  if (stat.isSymbolicLink()) return { mode: '120000', data: Buffer.from(fs.readlinkSync(target)) };
  // Files inside a folder are checked one by one, the folder itself doesn't count.
  if (stat.isDirectory()) return null;
  if (!stat.isFile()) return { mode: 'other', data: Buffer.alloc(0) };
  return { mode: stat.mode & 0o100 ? '100755' : '100644', data: fs.readFileSync(target), perms: stat.mode & 0o777 };
}
const matchesDisk = (entry, disk, bytes) => {
  if (!entry || !disk) return !entry && !disk;
  if ((entry.mode === '120000') !== (disk.mode === '120000') || disk.mode === 'other') return false;
  return bytes(entry).equals(disk.data);
};

function put(root, name, entry, bytes) {
  const target = safeTarget(root, name);
  const old = onDisk(target);
  if (!entry) {
    fs.rmSync(target, { force: true });
    for (let dir = path.dirname(target); dir !== root && dir.startsWith(root); dir = path.dirname(dir)) {
      try { fs.rmdirSync(dir); } catch { break; }
    }
    return;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.oops-${process.pid}`;
  try {
    if (entry.mode === '120000') fs.symlinkSync(bytes(entry).toString(), temp);
    else {
      let perms = old?.perms ?? (isSecretFile(name) ? 0o600 : 0o666 & ~process.umask());
      perms = entry.mode === '100755' ? perms | 0o111 & ~process.umask() : perms & ~0o111;
      fs.writeFileSync(temp, bytes(entry), { flag: 'wx' });
      if (process.platform !== 'win32') fs.chmodSync(temp, perms);
    }
    fs.renameSync(temp, target);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

const verb = (file) => (!file.next ? 'removed' : !file.now ? 'brought back' : file.merged ? 'taken out of the file, later changes kept' : 'put back');

/**
 * Undoes steps. Nothing is written when a file conflicts, unless skipConflicts is set.
 * The undo is saved as a step of its own, so it can be undone too.
 */
export async function undo(store, choice, { preview = false, withLater = false, skipConflicts = false } = {}) {
  if (!store.exists) throw new Refusal('Nothing has been remembered in this project yet.');
  return withLock(store, async () => {
    await createStore(store);
    const state = readState(store);
    await saveNow(store, state);
    const { steps } = await loadSteps(store);
    let chosen = chooseSteps(steps, choice);
    let planned = await plan(store, chosen, choice);
    let inTheWay = planned.conflicts.length ? await blockers(store, steps, chosen, planned.conflicts, choice.files) : [];
    const added = [];
    if (withLater) {
      for (let round = 0; planned.conflicts.length && inTheWay.length && round < 20; round += 1) {
        added.push(...inTheWay);
        chosen = [...chosen, ...inTheWay].sort((a, b) => b.n - a.n);
        planned = await plan(store, chosen, choice);
        inTheWay = planned.conflicts.length ? await blockers(store, steps, chosen, planned.conflicts, choice.files) : [];
      }
    }
    const { result, conflicts, bytes } = planned;
    const changed = [...result].filter(([, file]) => !file.conflict && !same(file.now, file.next)
      && !(file.now && file.next && file.now.mode === file.next.mode && bytes(file.now).equals(bytes(file.next))));
    const report = {
      steps: chosen.map(summary).reverse(),
      alsoUndone: added.map(summary),
      files: changed.map(([name, file]) => ({ path: name, what: verb(file) })),
      conflicts: conflicts.map((conflict) => ({ ...conflict, blockedBy: (conflict.blockedBy ?? []).map((n) => summary(steps.find((step) => step.n === n))) })),
      notRestored: [...new Set(chosen.flatMap((step) => step.effects ?? []))],
      gaps: state.gaps ?? [],
      done: false,
    };
    const contents = new Map(changed.map(([name, file]) => [name, { before: file.now && bytes(file.now), after: file.next && bytes(file.next) }]));
    if (conflicts.length && !skipConflicts) return { ...report, stopped: true, contents };
    if (preview) return { ...report, preview: true, contents };
    if (!changed.length) return { ...report, nothing: true };

    // The disk must still be what was planned for. Somebody may have saved a file just now.
    for (const [name, file] of changed) {
      if (!matchesDisk(file.now, onDisk(safeTarget(store.root, name)), bytes)) {
        throw new Refusal(`${name} changed while this was being worked out. Nothing was undone, try again.`);
      }
    }
    const written = [];
    try {
      // Removals first, so a file can come back where a folder is now.
      for (const [name, file] of [...changed].sort((a, b) => Number(!!a[1].next) - Number(!!b[1].next))) {
        written.push([name, file]);
        put(store.root, name, file.next, bytes);
      }
      const wrong = changed.filter(([name, file]) => !matchesDisk(file.next, onDisk(path.join(store.root, name)), bytes));
      if (wrong.length) throw new Error(`${wrong[0][0]} did not end up as planned`);
    } catch (error) {
      const stuck = [];
      for (const [name, file] of written.reverse()) {
        try { put(store.root, name, file.now, bytes); } catch { stuck.push(name); }
      }
      throw new Refusal(`The undo failed and ${stuck.length ? `these files need a look: ${stuck.join(', ')}` : 'every file is back as it was'}. Reason: ${error.message}`);
    }

    await scan(store);
    const last = await head(store);
    const tree = await writeTree(store);
    const n = state.nextStep++;
    const partly = (step) => Boolean(choice.files?.length && step.files.some((file) => !matches(file, choice.files)))
      || conflicts.some((conflict) => step.files.includes(conflict.path));
    const commitId = await commit(store, tree, last.commit, {
      v: 1, kind: 'undo', n, t: Date.now(), who: 'oops',
      label: `Undid ${chosen.length === 1 ? `step ${chosen[0].n}: ${chosen[0].label}` : `${chosen.length} steps`}`.slice(0, 160),
      undoes: chosen.map((step) => ({ n: step.n, ...(partly(step) && { partly: true }) })),
    });
    state.head = { commit: commitId, tree };
    fs.rmSync(unsavedNote(store), { force: true });
    writeState(store, state);
    return { ...report, done: true, step: n, checked: changed.length, leftovers: await leftovers(store, changed, bytes) };
  });
}

const summary = (step) => ({ n: step.n, label: step.label, who: whoText(step), yours: step.who === 'you' });

/** The tree the project would have after undoing these steps, for trying it out elsewhere. */
export async function treeWithout(store, chosen) {
  const { result, conflicts } = await plan(store, chosen);
  if (conflicts.length) return null;
  const files = [];
  for (const [name, file] of result) {
    let after = file.next;
    if (after?.data) {
      const sha = (await store.git(['hash-object', '-w', '--stdin'], { input: after.data })).toString().trim();
      after = { mode: after.mode, sha };
    }
    files.push({ path: name, after });
  }
  return treeWith(store, (await head(store)).tree, files);
}

export const tempRoot = () => fs.realpathSync(os.tmpdir());
