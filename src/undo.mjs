// Takes chosen steps out of the current files and leaves everything else.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, splitZ } from './git.mjs';
import { readState, writeState, withLock, createStore, replaceFile } from './store.mjs';
import { scan, isLarge, writeTree, head, diffTrees, indexEntries, readBlobs, commit, treeWith, unsavedNote } from './snapshot.mjs';
import { isSecretFile } from './secrets.mjs';
import { saveNow } from './record.mjs';
import { readSteps, whoText } from './timeline.mjs';
import { leftovers } from './leftovers.mjs';
import { isText, mergeNeighbours, touchedLater, withoutParts } from './hunks.mjs';

export class Refusal extends Error {}

const same = (a, b) => (!a && !b) || (a && b && a.mode === b.mode && a.sha && a.sha === b.sha);
const isLink = (entry) => entry?.mode === '120000';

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
    [now, after, before].forEach(({ data }, index) => fs.writeFileSync(names[index], data, { mode: 0o600 }));
    const out = await git(['merge-file', '-p', '-q', ...names], { cwd: dir, okCodes: Array.from({ length: 128 }, (_, code) => code) });
    if (out.exitCode === 0) return { data: Buffer.from(out) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const data = await mergeNeighbours(store, after, now, before);
  return data && { data, near: true };
}

const renames = new WeakMap();
/** Files that one saved commit moved: old name to new name. */
async function renamesOf(store, entry) {
  if (!entry.files.some((file) => !file.after) || !entry.files.some((file) => !file.before)) return new Map();
  if (!renames.has(entry)) {
    const parts = splitZ(await store.git(['diff-tree', '-r', '-z', '-M60%', '-l2000', '--diff-filter=R', '--name-status', entry.parent, entry.commit]));
    const moved = new Map();
    for (let i = 0; i + 2 < parts.length; i += 3) moved.set(parts[i + 1], parts[i + 2]);
    renames.set(entry, moved);
  }
  return renames.get(entry);
}

/** Every change of the chosen steps, newest first. A moved file is one change with two names. */
async function changesOf(store, chosen, files) {
  const entries = chosen
    .flatMap((step) => step.commits.map((entry) => ({ step, entry, order: step.order.get(entry.commit) })))
    .sort((a, b) => b.order - a.order);
  const changes = [];
  for (const { step, entry, order } of entries) {
    const { commit } = entry;
    const picked = new Map(entry.files.filter((file) => matches(file.path, files)).map((file) => [file.path, file]));
    for (const [from, to] of picked.size > 1 ? await renamesOf(store, entry) : []) {
      const [old, now] = [picked.get(from), picked.get(to)];
      if (!old || !now) continue;
      picked.delete(from);
      picked.delete(to);
      changes.push({ step, order, commit, path: to, from, before: old.before, after: now.after });
    }
    for (const file of picked.values()) changes.push({ step, order, commit, ...file });
  }
  return changes;
}

/**
 * Works out what every touched file would look like, without writing anything.
 * An entry is null (no file) or { mode, sha } or { mode, data } for merged text.
 * `only` limits one step to some parts of one file: { step, path, parts }.
 */
export async function plan(store, chosen, { files, only } = {}, steps = chosen) {
  const changes = await changesOf(store, chosen, files);
  const blobs = new Map();
  const load = async (entries) => {
    for (const [sha, data] of await readBlobs(store, entries.flatMap((entry) => (entry?.sha && !blobs.has(entry.sha) ? [entry.sha] : [])))) blobs.set(sha, data);
  };
  const bytes = (entry) => entry.data ?? blobs.get(entry.sha);
  const result = new Map();
  const start = async (paths) => {
    const fresh = paths.filter((name) => !result.has(name));
    if (!fresh.length) return;
    const current = await indexEntries(store, fresh);
    await load([...current.values()]);
    for (const name of fresh) result.set(name, { now: current.get(name) ?? null, next: current.get(name) ?? null, merged: false });
  };
  await start([...new Set(changes.flatMap((change) => [change.path, ...(change.from ? [change.from] : [])]))]);
  await load(changes.flatMap((change) => [change.before, change.after]));

  const equal = (a, b) => same(a, b) || (a && b && a.mode === b.mode && bytes(a)?.equals(bytes(b)));
  let later;
  /** Where a file went that a later, kept step moved to another place. */
  const follow = async (name, order) => {
    later ??= steps.filter((step) => !chosen.includes(step))
      .flatMap((step) => step.commits.map((entry) => ({ entry, order: step.order.get(entry.commit) })))
      .sort((a, b) => a.order - b.order);
    let at = name;
    for (const item of later) {
      if (item.order <= order || !item.entry.files.some((file) => file.path === at && !file.after)) continue;
      const to = (await renamesOf(store, item.entry)).get(at);
      if (!to) return null;
      at = to;
    }
    if (at === name) return null;
    await start([at]);
    return result.get(at).next ? at : null;
  };
  /** The current contents without this change, or the reason why that can't be told. */
  const takeOut = async (next, after, before) => {
    if ([next, before, after].some(isLink)) return { why: 'it is a link that was changed again later' };
    const mode = next.mode === after.mode ? before.mode : next.mode;
    const [now, then, old] = [next, after, before].map((entry) => ({ sha: entry.sha, data: bytes(entry) }));
    if (then.data.equals(old.data)) return { entry: { mode, data: now.data } };
    if (![now, then, old].every(({ data }) => isText(data))) return { why: 'it is not a text file and it was changed again later' };
    const merged = await mergeText(store, now, then, old);
    return merged ? { entry: { mode, data: merged.data }, near: merged.near } : { why: 'the same lines were changed again later' };
  };

  const conflicts = [];
  for (const { step, order, commit: at, path: original, from, before, after } of changes) {
    let name = original;
    let file = result.get(name);
    if (file.conflict || (from && result.get(from).conflict)) continue;
    const stop = (why, lines) => { file.conflict = why; conflicts.push({ path: name, names: [...new Set([original, name, ...(from ? [from] : [])])], step: step.n, why, lines }); };
    if (from) {
      const origin = result.get(from);
      if (!file.next && await follow(name, order)) { stop('the file was moved again later'); continue; }
      if (file.next && !origin.next) {
        const out = equal(file.next, after) ? { entry: before } : await takeOut(file.next, after, before);
        if (out.why) { stop(out.why); continue; }
        Object.assign(origin, { next: out.entry, merged: !!out.entry.data, near: out.near, movedFrom: name });
        file.next = null;
        file.movedTo = from;
      } else if (!origin.next) origin.next = before;
      else if (!equal(origin.next, before)) stop(`${from} was moved here and created again later`);
      else if (equal(file.next, after)) file.next = null;
      else if (file.next) stop('the file was created here and changed later');
      continue;
    }
    if (!file.next && after) {
      const moved = await follow(name, order);
      if (moved) { name = moved; file = result.get(name); file.followed = original; if (file.conflict) continue; }
    }
    let goal = before;
    if (only && only.step === step.n) {
      const cut = await withoutParts(store, { sha: before.sha, data: bytes(before) }, { sha: after.sha, data: bytes(after) }, only.parts);
      if (cut.unknown) throw new Refusal(`${original} has ${cut.count} part${cut.count === 1 ? '' : 's'} in step ${step.n}, so there is no part ${cut.unknown}.`);
      goal = { mode: after.mode, data: cut.data };
    }
    if (equal(file.next, after)) { file.next = goal; continue; }
    if (equal(file.next, goal)) continue;
    if (!file.next) { stop('the file was deleted later'); continue; }
    if (!after) { stop('the file was deleted here and created again later'); continue; }
    if (!goal) { stop('the file was created here and changed later'); continue; }
    const out = await takeOut(file.next, after, goal);
    if (out.why) {
      const text = [goal, after].map((entry) => ({ sha: entry.sha, data: bytes(entry) }));
      stop(out.why, name === original && text.every(({ data }) => isText(data)) && { commit: at, text });
      continue;
    }
    file.next = out.entry;
    file.merged = true;
    file.near ||= out.near;
  }
  return { result, conflicts, bytes };
}

/** Which later steps stand in the way of a conflicting file. */
async function blockers(store, steps, chosen, conflicts, { files, only }) {
  const inTheWay = new Set();
  for (const conflict of conflicts) {
    const own = steps.find((item) => item.n === conflict.step);
    const later = steps.filter((step) => step !== own && !chosen.includes(step) && step.state !== 'undone'
      && lastIndex(step) > lastIndex(own) && step.files.some((file) => conflict.names.includes(file)));
    const helps = async (more) => {
      const attempt = await plan(store, [...chosen, ...more], { files: files?.length ? [...files, ...conflict.names] : conflict.names, only }, steps);
      return !attempt.conflicts.some((item) => item.names.some((name) => conflict.names.includes(name)));
    };
    let found = null;
    let likely = later;
    if (conflict.lines) {
      // In a long history many steps touch the file, but only a few touch these lines.
      const hits = await touchedLater(store, conflict.path, conflict.lines.commit, ...conflict.lines.text);
      const touching = later.filter((step) => step.commits.some((entry) => hits.has(entry.commit)));
      const real = touching.filter((step) => !step.undoes);
      for (const some of [real, touching]) {
        if (!some.length || !await helps(some)) continue;
        found = some;
        likely = some.length > 1 ? some : [];
        break;
      }
    }
    for (const step of likely.slice(-12)) if (await helps([step])) { found = [step]; break; }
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
    replaceFile(temp, target);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

const verb = (file) => {
  if (file.movedFrom) return `moved back from ${file.movedFrom}${file.merged ? ', later changes kept' : ''}`;
  if (file.movedTo) return `moved back to ${file.movedTo}`;
  if (!file.next) return file.followed ? `removed, it was created as ${file.followed}` : 'removed';
  if (!file.now) return 'brought back';
  if (!file.merged) return 'put back';
  return `${file.followed ? `taken out of the file, which was called ${file.followed} then` : 'taken out of the file'}, later changes kept${file.near ? '. Some of them are on the neighbouring lines, look at the result' : ''}`;
};
const differs = (file, bytes) => !same(file.now, file.next)
  && !(file.now && file.next && file.now.mode === file.next.mode && bytes(file.now).equals(bytes(file.next)));
const contentsOf = (changed, bytes) => new Map(changed.map(([name, file]) => [name, { before: file.now && bytes(file.now), after: file.next && bytes(file.next) }]));

/** Checks which parts of which file are meant, before anything is planned. */
function partChoice(chosen, { files, parts }) {
  if (!parts?.length) return undefined;
  if (chosen.length !== 1) throw new Refusal('Parts can only be taken out of one step at a time.');
  const [step] = chosen;
  const names = step.files.filter((file) => matches(file, files));
  if (names.length !== 1) throw new Refusal(`Step ${step.n} changed several files. Name the one file these parts are in.`);
  const found = step.commits.flatMap((entry) => entry.files).filter((file) => file.path === names[0]);
  if (found.length !== 1 || !found[0].before || !found[0].after) throw new Refusal(`${names[0]} has no parts in step ${step.n}. It can only be undone as a whole.`);
  return { step: step.n, path: names[0], parts: [...new Set(parts)].sort((a, b) => a - b) };
}

/** Writes the planned files, checks them on disk and saves the result as a step. Puts everything back on a failure. */
async function carryOut(store, state, changed, bytes, meta) {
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
  await scan(store, state.gaps);
  const last = await head(store);
  const tree = await writeTree(store);
  const n = state.nextStep++;
  const commitId = await commit(store, tree, last.commit, { v: 1, n, t: Date.now(), who: 'oops', ...(state.branch && { branch: state.branch }), ...meta });
  state.head = { commit: commitId, tree };
  fs.rmSync(unsavedNote(store), { force: true });
  writeState(store, state);
  return { done: true, step: n, checked: changed.length, leftovers: await leftovers(store, changed, bytes) };
}

async function prepare(store, work) {
  if (!store.exists) throw new Refusal('Nothing has been remembered in this project yet.');
  return withLock(store, async () => {
    await createStore(store);
    const state = readState(store);
    await saveNow(store, state);
    const { steps } = await loadSteps(store);
    return work(state, steps);
  });
}

/**
 * Undoes steps. Nothing is written when a file conflicts, unless skipConflicts is set.
 * The undo is saved as a step of its own, so it can be undone too.
 */
export const undo = (store, choice, { preview = false, withLater = false, skipConflicts = false } = {}) => prepare(store, async (state, steps) => {
  let chosen = chooseSteps(steps, choice);
  const scope = { files: choice.files, only: partChoice(chosen, choice) };
  if (scope.only) scope.files = [scope.only.path];
  let planned = await plan(store, chosen, scope, steps);
  let inTheWay = await blockers(store, steps, chosen, planned.conflicts, scope);
  const added = [];
  if (withLater) {
    for (let round = 0; planned.conflicts.length && inTheWay.length && round < 20; round += 1) {
      added.push(...inTheWay);
      chosen = [...chosen, ...inTheWay].sort((a, b) => b.n - a.n);
      // A file can have another name in the step that is in the way.
      if (scope.files?.length) scope.files = [...new Set([...scope.files, ...planned.conflicts.flatMap((conflict) => conflict.names)])];
      planned = await plan(store, chosen, scope, steps);
      inTheWay = await blockers(store, steps, chosen, planned.conflicts, scope);
    }
  }
  const { result, conflicts, bytes } = planned;
  const changed = [...result].filter(([, file]) => !file.conflict && differs(file, bytes));
  const report = {
    steps: chosen.map(summary).reverse(),
    alsoUndone: added.map(summary),
    ...(scope.only && { only: scope.only }),
    files: changed.map(([name, file]) => ({ path: name, what: verb(file) })),
    // Nothing built on these steps, so the undo is simply their opposite.
    exact: changed.every(([, file]) => !file.merged && !file.movedFrom && !file.movedTo && !file.followed),
    conflicts: conflicts.map(({ names, lines, ...conflict }) => ({ ...conflict, blockedBy: (conflict.blockedBy ?? []).map((n) => summary(steps.find((step) => step.n === n))) })),
    notRestored: [...new Set(chosen.flatMap((step) => step.effects ?? []))],
    branches: otherBranches(chosen, state.branch),
    gaps: state.gaps ?? [],
    untouched: largeSince(store, state, steps, chosen),
    done: false,
  };
  const contents = contentsOf(changed, bytes);
  if (conflicts.length && !skipConflicts) return { ...report, stopped: true, contents };
  if (preview) return { ...report, preview: true, contents };
  if (!changed.length) return { ...report, nothing: true };

  const left = new Set(conflicts.flatMap((conflict) => conflict.names));
  const undoes = chosen.map((step) => {
    const files = step.files.filter((file) => matches(file, scope.files) && !left.has(file));
    if (scope.only?.step === step.n) return { n: step.n, partly: true, files, parts: scope.only.parts };
    return files.length < step.files.length ? { n: step.n, partly: true, files: files.slice(0, 200) } : { n: step.n };
  });
  const what = chosen.length > 1 ? `${chosen.length} steps` : `${scope.only ? 'part of ' : ''}step ${chosen[0].n}: ${chosen[0].label}`;
  return { ...report, ...await carryOut(store, state, changed, bytes, { kind: 'undo', label: `Undid ${what}`.slice(0, 160), undoes }) };
});

/**
 * Puts files back exactly as they were before a step, the user's own later edits included.
 * With `withOwn` unset it stops when that would take back work of the user.
 */
export const restore = (store, { before: n, files }, { preview = false, withOwn = false } = {}) => prepare(store, async (state, steps) => {
  const step = steps.find((item) => item.n === n);
  if (!step) throw new Refusal(`There is no step ${n} in the history.`);
  const first = step.commits[0];
  const from = step.order.get(first.commit);
  const last = await head(store, state);
  const list = (await diffTrees(store, last.commit, first.parent)).filter((file) => matches(file.path, files));
  const blobs = await readBlobs(store, list.flatMap((file) => [file.before?.sha, file.after?.sha]).filter(Boolean));
  const bytes = (entry) => blobs.get(entry.sha);
  const changed = list.map((file) => [file.path, { now: file.before, next: file.after }]);
  const names = new Set(list.map((file) => file.path));
  const undoes = [];
  for (const item of steps) {
    const gone = item.commits.filter((entry) => item.order.get(entry.commit) >= from);
    const touched = [...new Set(gone.flatMap((entry) => entry.files.map((file) => file.path)))].filter((file) => matches(file, files));
    if (!touched.length) continue;
    const whole = gone.length === item.commits.length && touched.length === item.files.length;
    undoes.push({ n: item.n, ...(!whole && { partly: true, files: touched.slice(0, 200) }) });
  }
  const taken = undoes.map((target) => steps.find((item) => item.n === target.n)).filter((item) => item.state !== 'undone');
  const own = taken.filter((item) => item.who === 'you' && item.files.some((file) => names.has(file)));
  const report = {
    before: summary(step),
    steps: taken.map(summary),
    own: own.map((item) => ({ ...summary(item), files: item.files.filter((file) => names.has(file)) })),
    files: changed.map(([name, file]) => ({ path: name, what: verb(file) })),
    notRestored: [...new Set(taken.flatMap((item) => item.effects ?? []))],
    branches: otherBranches([step], state.branch),
    conflicts: [], alsoUndone: [], gaps: state.gaps ?? [], untouched: largeSince(store, state, steps, [step]), done: false,
  };
  const contents = contentsOf(changed, bytes);
  if (preview) return { ...report, preview: true, contents };
  if (!changed.length) return { ...report, nothing: true };
  if (own.length && !withOwn) return { ...report, stopped: true, contents };
  return { ...report, ...await carryOut(store, state, changed, bytes, { kind: 'restore', label: `Went back to before step ${n}`, before: n, undoes }) };
});

/** Files too large to be remembered that changed since the first of these steps began. */
function largeSince(store, state, steps, chosen) {
  const first = steps.indexOf(steps.find((step) => chosen.includes(step)));
  const since = first > 0 ? steps[first - 1].last : 0;
  return (state.gaps ?? []).filter((gap) => {
    if (!isLarge(gap)) return false;
    try { return fs.lstatSync(path.join(store.root, gap.path)).mtimeMs > since; } catch { return false; }
  }).map((gap) => gap.path);
}

const otherBranches = (steps, branch) => (branch ? steps.filter((step) => step.branch && step.branch !== branch).map((step) => ({ n: step.n, branch: step.branch, now: branch })) : []);
const summary = (step) => ({ n: step.n, label: step.label, who: whoText(step), yours: step.who === 'you', ...(step.switched && { switched: step.switched }) });

/** The tree the project would have after undoing these steps, for trying it out elsewhere. */
export async function treeWithout(store, chosen, steps) {
  const { result, conflicts } = await plan(store, chosen, {}, steps);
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
