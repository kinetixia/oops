// Other plugins and tools write into the project too. Their files are nobody's step.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { project } from './helper.mjs';
import { readState } from '../src/store.mjs';
import { isDue, maintain } from '../src/maintain.mjs';
import { outsideEffects } from '../src/effects.mjs';
import { reportText } from '../src/view.mjs';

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
  const p = await project(t, { files: { '.cobblecat/.gitignore': '*\n', '.cobblecat/cards.json': '{"a":1}\n', '.cobblecat/map.json': '1' } });
  await p.start();
  await p.edit('.cobblecat/cards.json', '1', '2');
  p.write('.cobblecat/map.json', '2');
  await p.edit('.cobblecat/cards.json', '2', '3');
  const mine = (await p.steps()).filter((step) => step.who === 'claude');
  assert.deepEqual(mine.map((step) => step.files), [['.cobblecat/cards.json'], ['.cobblecat/cards.json']]);
  await p.undo({ steps: [mine[1].n] });
  assert.equal(p.read('.cobblecat/cards.json'), '{"a":2}\n');
  await p.undo({ steps: [mine[0].n] });
  assert.equal(p.read('.cobblecat/cards.json'), '{"a":1}\n');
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

const MB = 1048576;
const model = (size, letter) => Buffer.alloc(size, letter);

test('a city map of 30 MB is remembered and comes back after a rebuild', async (t) => {
  const p = await project(t, { files: { 'src/main.js': 'start()\n' } });
  await p.start();
  await p.tool('Bash', { command: 'node build.mjs' }, () => { p.write('public/map/Street.glb', model(30 * MB, 'a')); });
  await p.tool('Bash', { command: 'node build.mjs again' }, () => { p.write('public/map/Street.glb', model(30 * MB, 'b')); });
  assert.deepEqual(readState(p.store).gaps, []);
  await p.undo({ steps: [2] });
  assert.equal(fs.readFileSync(p.file('public/map/Street.glb'))[0], 97);
});

test('a file that was too large once is taken in without a step, and no undo deletes it', async (t) => {
  const p = await project(t, { files: { 'src/main.js': 'one\n' }, env: { OOPS_MAX_FILE_MB: '1' } });
  await p.start();
  await p.edit('src/main.js', 'one', 'two');
  p.write('town.glb', model(2 * MB, 'a'));
  await p.edit('src/main.js', 'two', 'three');
  p.store.config.maxFileBytes = 100 * MB; // the newer version has a higher limit
  await p.edit('src/main.js', 'three', 'four');
  assert.deepEqual((await p.steps()).flatMap((step) => step.files), ['src/main.js', 'src/main.js', 'src/main.js']);
  assert.equal(isDue(p.store), true);
  await maintain(p.store);
  assert.deepEqual(readState(p.store).gaps, []);
  assert.equal((await p.steps()).length, 3);
  await p.tool('Bash', { command: 'node build.mjs' }, () => { p.write('town.glb', model(2 * MB, 'b')); });
  await p.undo({ steps: [4] });
  assert.equal(fs.readFileSync(p.file('town.glb'))[0], 97);
  await p.restore({ before: 1 });
  assert.equal(p.read('src/main.js'), 'one\n');
  assert.equal(fs.readFileSync(p.file('town.glb'))[0], 97);
});

test('an undo names the files that are too large to be put back', async (t) => {
  const p = await project(t, { files: { 'src/main.js': 'one\n', 'old.glb': model(2 * MB, 'a') }, env: { OOPS_MAX_FILE_MB: '1' } });
  await p.start();
  await p.edit('src/main.js', 'one', 'two');
  await new Promise((resolve) => setTimeout(resolve, 20));
  await p.tool('Bash', { command: 'node build.mjs' }, () => { p.write('town.glb', model(2 * MB, 'a')); p.write('src/main.js', 'three\n'); });
  const result = await p.undo({ steps: [2] });
  assert.deepEqual(result.untouched, ['town.glb']);
  assert.match(reportText(result), /stay as they are even if the steps changed them: town\.glb/);
});

test('an undone module that the game still imports is named', async (t) => {
  const p = await project(t, { files: { 'src/main.js': "import * as THREE from 'three'\n" } });
  await p.start();
  await p.tool('Bash', { command: 'node install.mjs' }, () => { for (const name of ['index.js', 'car.js']) p.write(`src/kimpact/${name}`, 'export const wheel = 1\n'); p.write('public/map/Street.glb', 'glTF'); });
  await p.edit('src/main.js', "'three'", "'three'\nimport { wheel } from './kimpact/index.js'\nload('/map/Street.glb')");
  const { leftovers } = await p.undo({ steps: [1] });
  assert.deepEqual(leftovers.map((item) => [item.name, item.uses[0].line]).sort(), [['public/map/Street.glb', 3], ['src/kimpact/index.js', 2]]);
});

test('removing one module does not blame words and files of another', async (t) => {
  const p = await project(t, { files: {
    'src/kimpact/play.js': "import { Look } from './three.js'\nconst late = 1, parked = []\nexport const play = () => late + parked.length + new Look()\n",
    'src/kimpact/three.js': 'export class Look {}\n',
  } });
  await p.start();
  await p.tool('Bash', { command: 'node install.mjs' }, () => { p.write('src/ruckus/three.js', 'export class TownView {}\nconst parked = 2\n'); p.write('src/ruckus/fire.js', "import './three.js'\nconst late = 2\nexport function ignite() { return late }\n"); });
  await p.edit('src/kimpact/play.js', "import { Look } from './three.js'", "import { Look } from './three.js'\nimport { ignite } from '../ruckus/fire.js'");
  const { leftovers } = await p.undo({ steps: [1] });
  assert.deepEqual(leftovers.map((item) => item.name), ['src/ruckus/fire.js']);
});
