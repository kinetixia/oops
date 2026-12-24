// Other plugins and tools write into the project too. Their files are nobody's step.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { project } from './helper.mjs';
import { readState } from '../src/store.mjs';
import { isDue, maintain } from '../src/maintain.mjs';
import { outsideEffects } from '../src/effects.mjs';

const HIDDEN = '# local data\n*\n';

test('the working files of another tool are not steps, and an undo leaves them alone', async (t) => {
  const p = await project(t, { files: { 'shop.lua': 'price = 1\n' } });
  await p.start();
  await p.ask('make a shop');
  await p.tool('mcp__plugin_playermind_playermind__playermind_init', {}, () => { p.write('.playermind/.gitignore', HIDDEN); p.write('.playermind/index.json', '1'); });
  await p.edit('shop.lua', '1', '2');
  p.write('.playermind/index.json', '2');
  p.write('.playermind/runs/a.json', '{}');
  await p.send('Stop');
  const steps = await p.steps();
  assert.deepEqual(steps.map((step) => [step.who, step.files]), [['claude', ['shop.lua']]]);
  await p.undo({ requests: [1] });
  assert.equal(p.read('shop.lua'), 'price = 1\n');
  assert.equal(p.read('.playermind/index.json'), '2');
  assert.equal(p.read('.playermind/.gitignore'), HIDDEN);
});

test('going back to a moment is not stopped by the working files of another tool', async (t) => {
  const p = await project(t, { files: { 'shop.lua': 'price = 1\n', '.rocore/.gitignore': '*\n' } });
  await p.start();
  await p.edit('shop.lua', '1', '2');
  p.write('.rocore/guard/watch.json', '{}');
  await p.edit('shop.lua', '2', '3');
  const [first] = await p.steps();
  await p.restore({ before: first.n });
  assert.equal(p.read('shop.lua'), 'price = 1\n');
  assert.equal(p.has('.rocore/guard/watch.json'), true);
});

test('a file that Claude writes into such a folder is remembered', async (t) => {
  const p = await project(t, { files: { '.streetsmith/.gitignore': '*\n', '.streetsmith/cards.json': '{"a":1}\n', '.streetsmith/map.json': '1' } });
  await p.start();
  await p.edit('.streetsmith/cards.json', '1', '2');
  p.write('.streetsmith/map.json', '2');
  await p.edit('.streetsmith/cards.json', '2', '3');
  const mine = (await p.steps()).filter((step) => step.who === 'claude');
  assert.deepEqual(mine.map((step) => step.files), [['.streetsmith/cards.json'], ['.streetsmith/cards.json']]);
  await p.undo({ steps: [mine[1].n] });
  assert.equal(p.read('.streetsmith/cards.json'), '{"a":2}\n');
  await p.undo({ steps: [mine[0].n] });
  assert.equal(p.read('.streetsmith/cards.json'), '{"a":1}\n');
});

test('a busy tool folder does not push .env out, and a folder that keeps files is not taken for one', async (t) => {
  const p = await project(t, { files: { '.gitignore': '.env\n', '.env': 'A=1\n', 'logs/.gitignore': '*\n!.gitignore\n', 'logs/a.txt': '1\n' } });
  p.write('.cache/.gitignore', '*');
  for (let i = 0; i < 230; i += 1) p.write(`.cache/${i}`, 'x');
  await p.start();
  await p.bash('echo A=2 > .env; echo 2 > logs/a.txt');
  const [step] = await p.steps();
  assert.deepEqual([...step.files].sort(), ['.env', 'logs/a.txt']);
  assert.deepEqual(readState(p.store).gaps, []);
});

test('a history from before 0.3.0 is cleaned once', async (t) => {
  const p = await project(t, { files: { 'a.txt': '1\n', '.rocore/state.json': '1' } });
  // Without the .gitignore the folder looks like any other, as it did to older versions.
  await p.start();
  await p.edit('a.txt', '1', '2');
  await p.bash('echo 2 > .rocore/state.json');
  await p.bash('echo 3 > .rocore/state.json; echo 3 > a.txt');
  p.write('.rocore/.gitignore', '*\n');
  assert.equal((await p.steps()).length, 3);
  assert.equal(isDue(p.store), true);
  await maintain(p.store);
  assert.equal(isDue(p.store), false);
  const steps = await p.steps();
  assert.deepEqual(steps.map((step) => [step.n, step.files]), [[1, ['a.txt']], [3, ['a.txt']]]);
  p.write('.rocore/state.json', '4');
  await p.edit('a.txt', '3', '4');
  await p.undo({ steps: [3], }, { withLater: true });
  assert.equal(p.read('a.txt'), '2\n');
  assert.equal(p.read('.rocore/state.json'), '4');
});

test('a refused command does not make the next step uncertain', async (t) => {
  const p = await project(t, { files: { 'a.txt': '1\n' } });
  const transcript = path.join(p.top, 'talk.jsonl');
  fs.writeFileSync(transcript, '');
  await p.start();
  const refused = { tool_name: 'Bash', tool_input: { command: 'sudo make install' }, tool_use_id: 'R', transcript_path: transcript };
  await p.send('PreToolUse', refused);
  fs.appendFileSync(transcript, `${JSON.stringify({ message: { content: [{ type: 'tool_result', tool_use_id: 'R', is_error: true }] } })}\n`);
  await p.bash('echo 2 > a.txt', { transcript_path: transcript });
  const [step] = await p.steps();
  assert.equal(step.unsure, undefined);
  assert.equal(step.label, 'echo 2 > a.txt');
});

test('what stunttux does in its copy is not called an installation', async (t) => {
  const engine = '/home/ann/.claude/plugins/cache/stunttux/cli/stunttux';
  assert.deepEqual(outsideEffects(`${engine} run --cwd /home/ann/shop -- env A=b bash -c 'sudo apt install -y jq'`), []);
  assert.deepEqual(outsideEffects(`'/home/an na/cli/stunttux' run -- apt install -y jq`), []);
  assert.match(outsideEffects(`${engine} apply --expect f3`)[0], /stunttux undo/);
  assert.equal(outsideEffects('apt install stunttux').length, 1);
  const p = await project(t, { files: { 'a.txt': '1\n' } });
  await p.start();
  const call = { tool_name: 'Bash', tool_use_id: 'I' };
  await p.send('PreToolUse', { ...call, tool_input: { command: 'sudo apt install -y jq' } });
  p.write('a.txt', '2\n');
  await p.send('PostToolUse', { ...call, tool_input: { command: `${engine} run -- bash -c 'sudo apt install -y jq'` } });
  const [step] = await p.steps();
  assert.equal(step.effects, undefined);
});
