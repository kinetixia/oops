// Entry point for every hook. It may never stop or slow Claude for long:
// whatever goes wrong is written down and the session goes on.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { settings, findRoot, openStore, locate, otherProject, noteElsewhere, readState } from './store.mjs';
import { handle, describeCall } from './record.mjs';
import { isDue } from './maintain.mjs';

async function main() {
  const config = settings();
  if (config.off) return;
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  const input = JSON.parse(text);
  const tool = input.hook_event_name.includes('ToolUse');
  const file = tool && (input.tool_input?.file_path ?? input.tool_input?.notebook_path);
  if (tool && !file && !describeCall(input.cwd ?? '/', input)) return;
  const main = findRoot({ projectDir: process.env.CLAUDE_PROJECT_DIR });
  const here = findRoot({ projectDir: process.env.CLAUDE_PROJECT_DIR, cwd: input.cwd });
  // An edit belongs to the project its file is in, wherever Claude was started.
  const other = typeof file === 'string' && !locate(here.root, file) ? otherProject(here.root, file) : null;
  const { root, refused } = other ? { root: other } : here;
  if (refused) {
    if (input.hook_event_name === 'SessionStart') console.log(JSON.stringify({ systemMessage: `oops: ${refused}` }));
    return;
  }
  const store = await openStore(root, config);
  let ask;
  if (root !== main.root && !main.refused) {
    const home = await openStore(main.root, config);
    ask = readState(home).requests[input.session_id];
    if (tool && home.exists) noteElsewhere(home, root);
  }
  try {
    await handle(store, input, { ask });
  } catch (error) {
    note(store, input, error);
    return;
  }
  if (input.hook_event_name === 'SessionStart' && isDue(store)) {
    spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli', 'oops.mjs'), 'clean'], {
      cwd: root, detached: true, stdio: 'ignore', windowsHide: true,
    }).unref();
  }
}

function note(store, input, error) {
  try {
    fs.mkdirSync(store.dir, { recursive: true, mode: 0o700 });
    const file = path.join(store.dir, 'missed.jsonl');
    let old = '';
    try { old = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-49).join('\n'); } catch { /* first one */ }
    const line = JSON.stringify({ t: Date.now(), event: input.hook_event_name, tool: input.tool_name, error: String(error.message).slice(0, 300) });
    fs.writeFileSync(file, `${old ? `${old}\n` : ''}${line}\n`, { mode: 0o600 });
  } catch { /* nothing more can be done here */ }
}

main().catch(() => {}).finally(() => { process.exitCode = 0; });
