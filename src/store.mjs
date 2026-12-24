// Where the history lives, who may write to it and how long it stays.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { git } from './git.mjs';

const number = (value, fallback) => (Number(value) > 0 ? Number(value) : fallback);

export function settings(env = process.env) {
  return {
    off: /^(off|0|false)$/i.test(env.OOPS ?? ''),
    home: env.OOPS_HOME || path.join(os.homedir(), '.oops'),
    keepDays: number(env.OOPS_KEEP_DAYS, 30),
    maxFileBytes: number(env.OOPS_MAX_FILE_MB, 100) * 1024 * 1024,
    keepIgnored: !/^(off|0|false)$/i.test(env.OOPS_IGNORED ?? ''),
  };
}

const real = (dir) => { try { return fs.realpathSync.native(dir); } catch { return path.resolve(dir); } };
const inside = (child, parent) => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

/** The nearest folder above that holds a git repository. */
function topLevel(dir) {
  for (let at = dir; ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, '.git'))) return at;
    if (at === path.dirname(at)) return null;
  }
}

/** The folder whose files are remembered. Subagents in a separate worktree get their own. */
export function findRoot({ projectDir, cwd }) {
  const start = real(projectDir || cwd || process.cwd());
  const here = cwd ? real(cwd) : start;
  const worktree = here.match(/^(.*[\\/]\.claude[\\/]worktrees[\\/][^\\/]+)/)?.[1];
  let root = worktree ?? topLevel(start) ?? start;
  if (!worktree && !inside(here, root)) root = topLevel(here) ?? root;
  const home = real(os.homedir());
  if (root === path.parse(root).root || inside(home, root)) {
    return { root, refused: `${root} is not a project folder, so nothing in it is remembered. Start Claude Code inside a project.` };
  }
  return { root };
}

/** The real place of a file that may not exist yet. */
function realFile(file) {
  const rest = [];
  for (let at = file; ; at = path.dirname(at)) {
    try { return path.join(fs.realpathSync.native(at), ...rest); } catch { /* look one folder higher */ }
    if (at === path.dirname(at)) return file;
    rest.unshift(path.basename(at));
  }
}

/** A file's name inside the project, or null. The project may have been opened through a link. */
export function locate(root, file) {
  const rel = path.relative(root, realFile(path.resolve(root, file)));
  return rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? null : rel.split(path.sep).join('/');
}

/** The git project a file outside this one belongs to. Loose files elsewhere are not remembered. */
export function otherProject(root, file) {
  const dir = path.dirname(realFile(path.resolve(root, file)));
  if (inside(dir, root) || !topLevel(dir)) return null;
  const found = findRoot({ projectDir: dir, cwd: dir });
  return found.refused || found.root === root ? null : found.root;
}

const elsewhereFile = (store) => path.join(store.dir, 'elsewhere.json');
/** Other projects Claude changed while working in this one. */
export function elsewhere(store) {
  try { return JSON.parse(fs.readFileSync(elsewhereFile(store), 'utf8')).filter((root) => typeof root === 'string' && fs.existsSync(root)); } catch { return []; }
}
export function noteElsewhere(store, root) {
  const known = elsewhere(store);
  if (!known.includes(root)) writeFileAtomic(elsewhereFile(store), JSON.stringify([...known, root].slice(-20)));
}

/** The checked out git branch, read without starting git. */
export function branchOf(root) {
  try {
    let dir = path.join(root, '.git');
    if (fs.statSync(dir).isFile()) dir = path.resolve(root, fs.readFileSync(dir, 'utf8').match(/^gitdir: (.+)$/m)[1].trim());
    const text = fs.readFileSync(path.join(dir, 'HEAD'), 'utf8').trim();
    const name = text.match(/^ref: refs\/heads\/(.+)$/)?.[1];
    if (name === '.invalid') return undefined;
    return name ?? (/^[0-9a-f]{40,64}$/.test(text) ? text.slice(0, 7) : undefined);
  } catch { return undefined; }
}

export async function openStore(root, config = settings()) {
  const name = path.basename(root).replace(/[^\w.-]+/g, '-').slice(0, 40) || 'project';
  const id = createHash('sha256').update(root).digest('hex').slice(0, 12);
  const dir = path.join(config.home, `${name}-${id}`);
  const store = {
    root,
    dir,
    config,
    gitDir: path.join(dir, 'history.git'),
    stateFile: path.join(dir, 'state.json'),
    git: (args, options = {}) => git(args, {
      cwd: root,
      ...options,
      env: { GIT_DIR: path.join(dir, 'history.git'), GIT_WORK_TREE: root, ...options.env },
    }),
  };
  // Another process may create or delete the history at any time, so look every time.
  Object.defineProperty(store, 'exists', { get: () => fs.existsSync(path.join(store.gitDir, 'oops-ready')) });
  return store;
}

// Folders that tools can rebuild. Only used where the project has no .gitignore entry for them.
const REBUILDABLE = ['node_modules/', '.venv/', 'venv/', '__pycache__/', '.next/', '.nuxt/', '.turbo/', '.gradle/', '.DS_Store', '.claude/worktrees/'];

export async function createStore(store) {
  if (store.exists) return;
  fs.mkdirSync(store.dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') { fs.chmodSync(store.config.home, 0o700); fs.chmodSync(store.dir, 0o700); }
  await git(['init', '-q', '--template=', '--initial-branch=main', store.gitDir], { cwd: store.dir, env: { GIT_DIR: store.gitDir } });
  let exclude = '';
  try {
    exclude = path.resolve(store.root, (await git(['rev-parse', '--git-path', 'info/exclude'], { cwd: store.root })).toString().trim());
  } catch { /* the project is not a git repository */ }
  const quoted = (value) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const core = {
    bare: 'false',
    autocrlf: 'false',
    safecrlf: 'false',
    hooksPath: quoted(path.join(store.gitDir, 'no-hooks')),
    fsmonitor: 'false',
    untrackedCache: 'false',
    logAllRefUpdates: 'false',
    longpaths: 'true',
    excludesFile: quoted(exclude || path.join(store.gitDir, 'no-excludes')),
  };
  fs.appendFileSync(path.join(store.gitDir, 'config'), `[core]\n${Object.entries(core).map(([key, value]) => `\t${key} = ${value}\n`).join('')}[gc]\n\tauto = 0\n[maintenance]\n\tauto = false\n`);
  fs.mkdirSync(path.join(store.gitDir, 'info'), { recursive: true });
  // Bytes go in and come out unchanged, whatever .gitattributes in the project says.
  fs.writeFileSync(path.join(store.gitDir, 'info', 'attributes'), '* -text !eol -filter -ident !working-tree-encoding !merge\n');
  fs.writeFileSync(path.join(store.gitDir, 'info', 'exclude'), `${REBUILDABLE.join('\n')}\n`);
  fs.writeFileSync(path.join(store.dir, 'project.json'), JSON.stringify({ root: store.root, created: new Date().toISOString() }));
  fs.writeFileSync(path.join(store.gitDir, 'oops-ready'), '1');
}

/** Windows refuses for a moment while a virus scanner or an editor has the file open. */
export function replaceFile(from, to) {
  for (let left = process.platform === 'win32' ? 20 : 0; ; left -= 1) {
    try { return fs.renameSync(from, to); } catch (error) {
      if (left <= 0 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

export function writeFileAtomic(file, data, mode = 0o600) {
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temp, data, { mode });
    replaceFile(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

export function readState(store) {
  const empty = { seq: 0, nextStep: 1, nextRequest: 1, running: {}, background: {}, requests: {}, gaps: [], cleaned: 0 };
  try { return { ...empty, ...JSON.parse(fs.readFileSync(store.stateFile, 'utf8')) }; } catch { return { ...empty, missing: true }; }
}
export function writeState(store, state) {
  const { missing, ...rest } = state;
  writeFileAtomic(store.stateFile, JSON.stringify(rest));
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One writer at a time. Hooks of parallel tools and subagents all come through here. */
export async function withLock(store, work, waitMs = 12_000) {
  const lock = path.join(store.dir, 'lock');
  const token = `${process.pid} ${randomBytes(6).toString('hex')}`;
  const deadline = Date.now() + waitMs;
  fs.mkdirSync(store.dir, { recursive: true, mode: 0o700 });
  for (;;) {
    try {
      fs.writeFileSync(lock, token, { flag: 'wx', mode: 0o600 });
      break;
    } catch (error) {
      if (error.code !== 'EEXIST' && error.code !== 'EPERM') throw error;
      let owner = '';
      let age = 0;
      try { owner = fs.readFileSync(lock, 'utf8'); age = Date.now() - fs.statSync(lock).mtimeMs; } catch { continue; }
      const pid = Number(owner.split(' ')[0]);
      if ((pid && !alive(pid)) || (!pid && age > 2000) || age > 10 * 60_000) {
        // Take the dead lock away by name, so two waiting processes can't both remove it.
        const grave = `${lock}.${randomBytes(4).toString('hex')}`;
        try {
          fs.renameSync(lock, grave);
          const taken = fs.readFileSync(grave, 'utf8');
          if (taken !== owner) { try { fs.linkSync(grave, lock); } catch { /* somebody else holds it now */ } }
          fs.rmSync(grave, { force: true });
          fs.rmSync(path.join(store.gitDir, 'index.lock'), { force: true });
        } catch { /* another process was faster */ }
        continue;
      }
      if (Date.now() > deadline) throw new Error('the history is busy');
      await sleep(8 + Math.random() * 17);
    }
  }
  try { return await work(); } finally {
    try { if (fs.readFileSync(lock, 'utf8') === token) fs.rmSync(lock, { force: true }); } catch { /* already gone */ }
  }
}
