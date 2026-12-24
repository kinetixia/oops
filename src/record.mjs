// Turns hook events into steps: who changed which files, and why.
import fs from 'node:fs';
import path from 'node:path';
import { createStore, readState, writeState, withLock, locate, branchOf } from './store.mjs';
import { scan, isLarge, keepHandWritten, writeTree, head, diffTrees, treeWith, commit, unsavedNote } from './snapshot.mjs';
import { outsideEffects, oneLine, onlyReads, secretTarget } from './effects.mjs';

const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SHELLS = new Set(['Bash', 'PowerShell']);
const HOOK_AFTERMATH_MS = 3000;
const STALE_MS = 6 * 3600_000;

const sameFile = (a, b) => (process.platform === 'win32' || process.platform === 'darwin'
  ? a.toLowerCase() === b.toLowerCase() : a === b);

export const isOwnTool = (name) => /^mcp__(plugin_oops_)?oops__/.test(name);

/** Describes a tool call, or returns null when it can't change files. */
export function describeCall(root, input) {
  const { tool_name: tool, tool_input: args = {} } = input;
  if (!tool || isOwnTool(tool)) return null;
  const call = {
    call: input.tool_use_id ?? `${tool}-${Date.now()}`,
    tool,
    who: input.agent_id ? 'subagent' : 'claude',
    session: input.session_id,
    t: Date.now(),
  };
  if (input.agent_id) { call.agentId = input.agent_id; call.agent = oneLine(input.agent_type || 'subagent', 60); }
  if (EDITS.has(tool)) {
    const file = args.file_path ?? args.notebook_path;
    if (typeof file !== 'string') return null;
    call.file = locate(root, file);
    if (!call.file) return null;
    call.label = `${tool === 'Write' ? 'Write' : 'Edit'} ${call.file}`;
    return call;
  }
  if (SHELLS.has(tool)) {
    const command = String(args.command ?? '');
    if (onlyReads(command)) return null;
    const secret = secretTarget(command);
    call.detail = secret ? `[command text hidden, it uses ${oneLine(secret, 80)}]` : oneLine(command, 600);
    call.label = oneLine(args.description || (secret ? `Command that uses ${secret}` : command), 120);
    call.background = args.run_in_background === true;
    const effects = outsideEffects(command);
    if (effects.length) call.effects = effects;
    return call;
  }
  if (tool.startsWith('mcp__')) {
    call.label = oneLine(tool.replace(/^mcp__/, '').replace(/__/g, ': '), 120);
    return call;
  }
  return null;
}

/** Decides whose change each file is. */
export function assign(state, files, finishing, savedAt = () => Infinity) {
  const running = Object.values(state.running);
  const shells = running.filter((call) => !call.file);
  const background = Object.values(state.background);
  const groups = new Map();
  const put = (key, owner, file, unsure) => {
    const group = groups.get(key) ?? { owner, files: [], unsure: false };
    group.files.push(file);
    group.unsure ||= unsure;
    groups.set(key, group);
  };
  for (const file of files) {
    const direct = running.find((call) => call.file && sameFile(call.file, file.path));
    const recent = state.recent?.[file.path];
    if (direct) put(direct.call, direct, file, false);
    else if (shells.length) {
      const owner = shells.find((call) => call.call === finishing) ?? shells[0];
      put(owner.call, owner, file, shells.length > 1);
    } else if (recent && savedAt(file.path) - recent.t < HOOK_AFTERMATH_MS) {
      // A formatter hook usually rewrites the file right after Claude's edit.
      put(recent.call, recent, file, true);
    } else if (background.length) {
      const owner = background[0];
      put(owner.call, owner, file, true);
    } else put('you', { who: 'you', label: 'Changed outside Claude' }, file, false);
  }
  return [...groups.values()];
}

async function save(store, state, options) {
  const saved = await saveChanges(store, state, options);
  fs.rmSync(unsavedNote(store), { force: true });
  return saved;
}

async function saveChanges(store, state, { finishing, session } = {}) {
  const interrupted = fs.existsSync(unsavedNote(store));
  const { gaps, touched } = await scan(store, state.gaps);
  state.gaps = [...gaps.filter(isLarge), ...gaps.filter((gap) => !isLarge(gap))].slice(0, 200);
  const branch = branchOf(store.root);
  const switched = state.branch && branch && state.branch !== branch ? { from: state.branch, to: branch } : null;
  state.branch = branch;
  if (switched) state.recent = {};
  const last = await head(store, state);
  if (last && !touched.length && !interrupted && last === state.head) return [];
  const tree = await writeTree(store);
  if (!last) {
    state.head = { commit: await commit(store, tree, null, { v: 1, kind: 'start', t: Date.now() }), tree };
    return [];
  }
  state.head = { commit: last.commit, tree: last.tree };
  if (last.tree === tree) return [];
  // With one file there is nothing to split, so its name is all that is needed.
  const files = touched.length === 1 && !interrupted ? [{ path: touched[0] }] : await diffTrees(store, last.tree, tree);
  const groups = assign(state, files, finishing, (file) => {
    try { return fs.lstatSync(path.join(store.root, file)).mtimeMs; } catch { return Infinity; }
  });
  let parent = last.commit;
  let base = last.tree;
  const saved = [];
  for (const [index, group] of groups.entries()) {
    const { owner } = group;
    owner.n ??= state.nextStep++;
    const next = index === groups.length - 1 ? tree : await treeWith(store, base, group.files);
    const request = owner.request ?? (owner.who === 'you' ? undefined : state.requests[owner.session ?? session]);
    const meta = {
      v: 1, kind: 'step', n: owner.n, t: Date.now(), who: owner.who,
      label: switched && owner.who === 'you' ? `Switched to the git branch ${oneLine(switched.to, 80)}` : owner.label,
      ...(branch && { branch }),
      ...(switched && owner.who === 'you' && { switched }),
      ...(owner.tool && { tool: owner.tool }),
      ...(owner.detail && { detail: owner.detail }),
      ...(owner.agent && { agent: owner.agent }),
      ...(owner.effects && { effects: owner.effects }),
      ...((owner.session ?? session) && { session: owner.session ?? session }),
      ...(request && { r: request.r, ask: request.text }),
      ...(group.unsure && { unsure: true }),
    };
    parent = await commit(store, next, parent, meta);
    base = next;
    if (owner.file) {
      state.recent ??= {};
      for (const file of group.files) state.recent[file.path] = { ...owner, t: Date.now() };
    }
    state.head = { commit: parent, tree: next };
    saved.push(owner.n);
  }
  return saved;
}

/** Saves whatever is on disk right now. The caller holds the lock. */
export async function saveNow(store, state = readState(store)) {
  if (state.missing) await repairCounters(store, state);
  const saved = await save(store, state);
  writeState(store, state);
  return saved;
}

const TAIL = 512 * 1024;
/**
 * A command that the user or another plugin refused never reports back. Its answer is in the
 * transcript all the same, and without this look it would count as still running.
 */
function forgetRefused(state, input) {
  const waiting = Object.entries(state.running).filter(([key, item]) => key !== input.tool_use_id && !item.agentId && item.session === input.session_id);
  if (!waiting.length || input.agent_id || typeof input.transcript_path !== 'string') return;
  let text = '';
  try {
    const file = fs.openSync(input.transcript_path, 'r');
    try {
      const size = fs.fstatSync(file).size;
      const part = Buffer.alloc(Math.min(size, TAIL));
      fs.readSync(file, part, 0, part.length, size - part.length);
      text = part.toString();
    } finally { fs.closeSync(file); }
  } catch { return; }
  const answered = new Set([...text.matchAll(/"tool_use_id":\s*"([^"]+)"/g)].map((match) => match[1]));
  for (const [key] of waiting) if (answered.has(key)) delete state.running[key];
}

function forget(state, test) {
  for (const [key, call] of Object.entries(state.running)) if (test(call)) delete state.running[key];
}

/** `ask` is what the user asked for, when the hook of the request went to another project. */
export async function handle(store, input, { ask } = {}) {
  const event = input.hook_event_name;
  const call = event.endsWith('ToolUse') || event === 'PostToolUseFailure' ? describeCall(store.root, input) : null;
  if (event.includes('ToolUse') && !call) return null;
  return withLock(store, async () => {
    await createStore(store);
    const state = readState(store);
    if (state.missing) await repairCounters(store, state);
    const now = Date.now();
    forget(state, (item) => now - item.t > STALE_MS);
    const session = input.session_id;
    if (ask && !(state.requests[session]?.t >= ask.t)) state.requests[session] = { r: state.nextRequest++, text: ask.text, t: ask.t };
    let saved = [];
    if (event === 'PreToolUse') {
      forgetRefused(state, input);
      if (call.file) keepHandWritten(store, call.file);
      saved = await save(store, state, { session });
      call.request = state.requests[session];
      state.running[call.call] = call;
    } else if (event === 'PostToolUse' || event === 'PostToolUseFailure') {
      const known = state.running[call.call];
      // stunttux may have sent the command to its copy of the system after the first hook saw it.
      if (known && call.effects) known.effects = call.effects;
      else if (known) delete known.effects;
      if (!known) { call.request = state.requests[session]; state.running[call.call] = call; }
      saved = await save(store, state, { finishing: call.call, session });
      const done = state.running[call.call];
      if (done?.background) state.background[call.call] = done;
      delete state.running[call.call];
    } else if (event === 'UserPromptSubmit') {
      await store.git(['update-index', '-q', '--refresh'], { okCodes: [0, 1] });
      saved = await save(store, state, { session });
      forget(state, (item) => item.session === session && !item.agentId);
      state.recent = {};
      const text = oneLine(cleanPrompt(input.prompt ?? ''), 240);
      state.requests[session] = { r: state.nextRequest++, text, t: now };
      const sessions = Object.entries(state.requests).sort((a, b) => b[1].t - a[1].t).slice(0, 30);
      state.requests = Object.fromEntries(sessions);
    } else {
      saved = await save(store, state, { session });
      if (event === 'SubagentStop') forget(state, (item) => item.agentId && item.agentId === input.agent_id);
      if (event === 'Stop') {
        forget(state, (item) => item.session === session && !item.agentId);
        const tasks = input.background_tasks;
        if (Array.isArray(tasks) && !tasks.some((task) => task.type === 'shell' || task.type === 'monitor')) {
          for (const [key, item] of Object.entries(state.background)) if (item.session === session) delete state.background[key];
        }
      }
      if (event === 'SessionEnd') {
        forget(state, (item) => item.session === session);
        for (const [key, item] of Object.entries(state.background)) if (item.session === session) delete state.background[key];
      }
    }
    writeState(store, state);
    return saved;
  });
}

const cleanPrompt = (prompt) => String(prompt)
  .replace(/<(ide_[a-z_]+|system-reminder)>[\s\S]*?<\/\1>/g, ' ')
  .replace(/<\/?pasted_content[^>]*>/g, ' ');

/** state.json was lost or damaged: numbers continue after the highest one in the history. */
async function repairCounters(store, state) {
  const out = await store.git(['log', '--format=%B%x00'], { okCodes: [0, 128] });
  for (const body of out.toString().split('\0')) {
    try {
      const meta = JSON.parse(body);
      if (meta.n >= state.nextStep) state.nextStep = meta.n + 1;
      if (meta.r >= state.nextRequest) state.nextRequest = meta.r + 1;
    } catch { /* not one of ours */ }
  }
  delete state.missing;
}
