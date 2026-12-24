// Saves the project's files into the hidden history. One scan finds what
// changed, and only those files are read, so a step costs milliseconds.
import fs from 'node:fs';
import path from 'node:path';
import { splitZ } from './git.mjs';
import { writeFileAtomic } from './store.mjs';

const IGNORED_MAX_BYTES = 1024 * 1024;
const IGNORED_MAX_FILES = 200;
// Models, maps and films. Reading many of them at once would hold Claude up.
const LARGE_BYTES = 25 * 1024 * 1024;
const LARGE_AT_ONCE = 300 * 1024 * 1024;
const NOT_YET = 'too large to read in passing, remembered from the next start on';
/** Notes from before 0.4.0 say it only in words. */
export const isLarge = (gap) => gap.large || /^larger than /.test(gap.why);
const IGNORED_SKIP = /(\.log|\.tmp|\.pid|\.sock|\.DS_Store|Thumbs\.db)$/i;

export const unsavedNote = (store) => path.join(store.dir, 'unsaved');

const neverFile = (store) => path.join(store.dir, 'never.json');
/** Files the user asked to drop from the history for good. */
export function neverKept(store) {
  try { return JSON.parse(fs.readFileSync(neverFile(store), 'utf8')); } catch { return []; }
}
export const setNeverKept = (store, files) => writeFileAtomic(neverFile(store), JSON.stringify([...new Set(files)]));
export const isUnder = (file, names) => names.some((name) => file === name || file.startsWith(`${name}/`));

const handFile = (store) => path.join(store.dir, 'handwritten.json');
/** Files in a tool's own folder that Claude wrote itself, such as a settings file. Those are kept. */
export function handWritten(store) {
  try { return new Set(JSON.parse(fs.readFileSync(handFile(store), 'utf8'))); } catch { return new Set(); }
}
export function keepHandWritten(store, file) {
  const known = handWritten(store);
  if (known.has(file) || !toolFiles(store.root)(file)) return;
  writeFileAtomic(handFile(store), JSON.stringify([...known, file].slice(-1000)));
}

/**
 * Tells whether a file lies in a folder that a tool fills for itself. Such a folder hides itself
 * with a .gitignore that says only "*", like .pytest_cache, .playermind or .rocore. What a tool
 * writes there is nobody's step, and putting it back would only confuse the tool.
 */
export function toolFiles(root) {
  const known = new Map();
  const hides = (folder) => {
    if (!known.has(folder)) {
      let lines = [];
      try { lines = fs.readFileSync(path.join(root, folder, '.gitignore'), 'utf8').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#')); } catch { /* it has none */ }
      known.set(folder, lines.length > 0 && lines.every((line) => line === '*'));
    }
    return known.get(folder);
  };
  return (file) => {
    for (let at = file.indexOf('/'); at > 0; at = file.indexOf('/', at + 1)) if (hides(file.slice(0, at))) return true;
    return false;
  };
}

/** Brings the index in line with the disk. Returns what could not be covered. */
export async function scan(store, before = []) {
  const { root, config } = store;
  const [changedRaw, ignoredRaw] = await Promise.all([
    store.git(['ls-files', '-z', '-m', '-d', '-o', '--exclude-standard']),
    config.keepIgnored
      ? store.git(['ls-files', '-z', '-o', '-i', '--exclude-standard', '--directory'])
      : Buffer.alloc(0),
  ]);
  const never = neverKept(store);
  const gaps = never.map((name) => ({ path: name, why: 'you asked not to keep it' }));
  const inToolFolder = toolFiles(root);
  const byHand = handWritten(store);
  const nobodys = (file) => inToolFolder(file) && !byHand.has(file);
  // A file that was too large until now has no earlier version here. Taken in now, it would look
  // as if this step had made it, and an undo would delete it. So `coverLarge` takes it in later.
  const outside = new Set(before.filter(isLarge).map((gap) => gap.path));
  if (outside.size) for (const file of (await indexEntries(store, [...outside])).keys()) outside.delete(file);
  let room = LARGE_AT_ONCE;
  const add = [];
  const remove = [];
  const consider = (file, ignored) => {
    if (never.length && isUnder(file, never)) return;
    if (!ignored && nobodys(file)) return;
    if (file.endsWith('/')) {
      if (!ignored) gaps.push({ path: file, why: 'separate git repository' });
      return;
    }
    let stat;
    try { stat = fs.lstatSync(path.join(root, file)); } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') { if (!ignored) remove.push(file); }
      else gaps.push({ path: file, why: 'no permission to read it' });
      return;
    }
    if (stat.isDirectory()) { if (!ignored) remove.push(file); return; }
    if (!stat.isFile() && !stat.isSymbolicLink()) return;
    const limit = ignored ? IGNORED_MAX_BYTES : config.maxFileBytes;
    if (stat.size > limit) {
      if (!ignored) gaps.push({ path: file, why: `larger than ${Math.round(limit / 1048576)} MB`, large: true });
      return;
    }
    if (!ignored && (outside.has(file) || (stat.size > LARGE_BYTES && (room -= stat.size) < 0))) {
      gaps.push({ path: file, why: NOT_YET, large: true });
      return;
    }
    if (stat.isFile()) {
      try { fs.accessSync(path.join(root, file), fs.constants.R_OK); } catch {
        gaps.push({ path: file, why: 'no permission to read it' });
        return;
      }
    }
    add.push(file);
  };
  for (const file of new Set(splitZ(changedRaw))) consider(file, false);
  const ignored = splitZ(ignoredRaw).filter((file) => !file.endsWith('/') && !IGNORED_SKIP.test(file) && !nobodys(file));
  if (ignored.length <= IGNORED_MAX_FILES) for (const file of ignored) consider(file, true);
  else gaps.push({ path: '.gitignore', why: `${ignored.length} ignored files, too many to keep` });

  // Until the change is committed, this note tells the next run to look again.
  if (remove.length || add.length) fs.writeFileSync(unsavedNote(store), '');
  if (remove.length) await store.git(['update-index', '--force-remove', '-z', '--stdin'], { input: `${remove.join('\0')}\0` });
  if (add.length) {
    try {
      await store.git(['update-index', '--add', '--replace', '-z', '--stdin'], { input: `${add.join('\0')}\0` });
    } catch {
      // A file vanished or became unreadable between the scan and now. Go one by one.
      for (const file of add) {
        try { await store.git(['update-index', '--add', '--remove', '--replace', '-z', '--stdin'], { input: `${file}\0` }); }
        catch { gaps.push({ path: file, why: 'changed while it was being read' }); }
      }
    }
  }
  return { touched: [...remove, ...add], gaps };
}

export const writeTree = async (store, env) => (await store.git(['write-tree'], { env })).toString().trim();

const refFile = (store) => path.join(store.gitDir, 'refs', 'heads', 'main');

/** The newest saved commit and its tree. The note in `state` saves a git call when it is current. */
export async function head(store, state) {
  if (state?.head) {
    try { if (fs.readFileSync(refFile(store), 'utf8').trim() === state.head.commit) return state.head; } catch { /* packed */ }
  }
  const line = (await store.git(['log', '-1', '--format=%H %T'], { okCodes: [0, 128] })).toString().trim();
  if (!line) return null;
  const [commit, tree] = line.split(' ');
  return { commit, tree };
}

const RAW = /^:(\d+) (\d+) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])\d*$/;
const NOTHING = /^0+$/;

export function parseRaw(parts) {
  const files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const match = parts[i].match(RAW);
    if (!match) continue;
    files.push({
      path: parts[i + 1],
      before: NOTHING.test(match[3]) ? null : { mode: match[1], sha: match[3] },
      after: NOTHING.test(match[4]) ? null : { mode: match[2], sha: match[4] },
    });
  }
  return files;
}

export async function diffTrees(store, from, to) {
  if (from === to) return [];
  return parseRaw(splitZ(await store.git(['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-abbrev', from, to])));
}

/** The tree `base` with only the given files taken over from their new version. */
export async function treeWith(store, base, files) {
  const env = { GIT_INDEX_FILE: path.join(store.dir, `split.${process.pid}.index`) };
  try {
    await store.git(['read-tree', base], { env });
    const lines = files.map((file) => (file.after
      ? `${file.after.mode} ${file.after.sha} 0\t${file.path}`
      : `0 ${'0'.repeat(40)} 0\t${file.path}`));
    // Deletions first, so a folder can take the place of a file.
    lines.sort((a, b) => Number(b.startsWith('0 ')) - Number(a.startsWith('0 ')));
    await store.git(['update-index', '-z', '--index-info'], { env, input: `${lines.join('\0')}\0` });
    return await writeTree(store, env);
  } finally {
    fs.rmSync(env.GIT_INDEX_FILE, { force: true });
  }
}

export async function commit(store, tree, parent, meta) {
  const args = ['commit-tree', tree, ...(parent ? ['-p', parent] : [])];
  const sha = (await store.git(args, { input: JSON.stringify(meta) })).toString().trim();
  fs.mkdirSync(path.dirname(refFile(store)), { recursive: true });
  writeFileAtomic(refFile(store), `${sha}\n`);
  return sha;
}

export async function readBlobs(store, shas) {
  const wanted = [...new Set(shas)];
  const blobs = new Map();
  if (!wanted.length) return blobs;
  const out = await store.git(['cat-file', '--batch'], { input: `${wanted.join('\n')}\n` });
  let at = 0;
  for (const sha of wanted) {
    const end = out.indexOf(10, at);
    const header = out.subarray(at, end).toString().split(' ');
    if (header[1] === 'missing') { at = end + 1; continue; }
    const size = Number(header[2]);
    blobs.set(sha, out.subarray(end + 1, end + 1 + size));
    at = end + 1 + size + 1;
  }
  return blobs;
}

/** Current index entries for the given files. */
export async function indexEntries(store, paths) {
  const args = ['ls-files', '-s', '-z'];
  if (paths && paths.length <= 200) args.push('--', ...paths);
  const wanted = paths && new Set(paths);
  const entries = new Map();
  for (const line of splitZ(await store.git(args))) {
    const tab = line.indexOf('\t');
    const file = line.slice(tab + 1);
    if (wanted && !wanted.has(file)) continue;
    const [mode, sha] = line.slice(0, tab).split(' ');
    entries.set(file, { mode, sha });
  }
  return entries;
}
