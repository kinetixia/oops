import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { openStore, settings } from '../src/store.mjs';
import { handle } from '../src/record.mjs';
import { loadSteps, undo, restore } from '../src/undo.mjs';

const base = fs.realpathSync(os.tmpdir());
export const hookFile = path.resolve(import.meta.dirname, '../src/hook.mjs');
export const cliFile = path.resolve(import.meta.dirname, '../cli/oops.mjs');

/** A throwaway project plus stand-ins for the events Claude Code sends. */
export async function project(t, { files = {}, git = true, env = {} } = {}) {
  const top = fs.mkdtempSync(path.join(base, 'oops-test-'));
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  const root = path.join(top, 'game');
  fs.mkdirSync(root);
  const file = (name) => path.join(root, name);
  const write = (name, text) => { fs.mkdirSync(path.dirname(file(name)), { recursive: true }); fs.writeFileSync(file(name), text); };
  const read = (name) => fs.readFileSync(file(name), 'utf8');
  const has = (name) => fs.existsSync(file(name));
  for (const [name, text] of Object.entries(files)) write(name, text);
  if (git) execFileSync('git', ['init', '-q'], { cwd: root });
  const config = settings({ OOPS_HOME: path.join(top, 'home'), ...env });
  const store = await openStore(root, config);
  let calls = 0;
  const send = (event, extra = {}) => handle(store, { hook_event_name: event, session_id: 's1', cwd: root, ...extra });
  const tool = async (name, input, work, extra = {}) => {
    const id = `call-${calls += 1}`;
    const event = { tool_name: name, tool_input: input, tool_use_id: id, ...extra };
    await send('PreToolUse', event);
    await work?.();
    await send('PostToolUse', event);
  };
  return {
    top, root, file, write, read, has, store, send, tool,
    env: { ...process.env, OOPS_HOME: config.home, CLAUDE_PROJECT_DIR: root },
    start: () => send('SessionStart', { source: 'startup' }),
    ask: (prompt) => send('UserPromptSubmit', { prompt }),
    edit: (name, from, to, extra) => tool('Edit', { file_path: file(name) }, () => write(name, read(name).replace(from, to)), extra),
    create: (name, text, extra) => tool('Write', { file_path: file(name) }, () => write(name, text), extra),
    bash: (command, extra, input = {}) => tool('Bash', { command, ...input }, () => execFileSync('sh', ['-c', command], { cwd: root, stdio: 'ignore' }), extra),
    steps: async () => (await loadSteps(store)).steps,
    undo: (choice, options) => undo(store, choice, options),
    restore: (choice, options) => restore(store, choice, options),
  };
}

export const lines = (count, word = 'line') => `${Array.from({ length: count }, (_, i) => `${word} ${i + 1}`).join('\n')}\n`;

export function runNode(args, { input = '', env, cwd } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('close', (code) => resolve({ code, out, err }));
    child.stdin.end(input);
  });
}
