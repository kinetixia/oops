import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { project, lines } from './helper.mjs';

async function game(t) {
  const p = await project(t, { files: { 'app.txt': lines(40), 'keep.txt': 'data\n' } });
  await p.start();
  await p.ask('add a menu');
  await p.edit('app.txt', 'line 3\n', 'menu\n');
  await p.ask('fix saving');
  await p.bash("sed -i 's/^line 20$/save broken/' app.txt && rm keep.txt && echo junk > new.txt");
  await p.ask('add a shop');
  await p.edit('app.txt', 'line 35\n', 'shop\n', { agent_id: 'a1', agent_type: 'builder' });
  p.write('app.txt', p.read('app.txt').replace('line 39\n', 'my own edit\n'));
  const later = new Date(Date.now() + 10_000);
  fs.utimesSync(p.file('app.txt'), later, later);
  return p;
}

test('one step in the middle goes away, everything else stays', async (t) => {
  const p = await game(t);
  const result = await p.undo({ steps: [2] });
  assert.equal(result.done, true);
  const text = p.read('app.txt');
  for (const part of ['menu', 'line 20', 'shop', 'my own edit']) assert.match(text, new RegExp(`^${part}$`, 'm'));
  assert.doesNotMatch(text, /broken/);
  assert.equal(p.read('keep.txt'), 'data\n');
  assert.equal(p.has('new.txt'), false);
});

test('an undo can be undone', async (t) => {
  const p = await game(t);
  const before = p.read('app.txt');
  const { step } = await p.undo({ steps: [2] });
  assert.equal((await p.steps()).find((s) => s.n === 2).state, 'undone');
  await p.undo({ steps: [step] });
  assert.equal(p.read('app.txt'), before);
  assert.equal(p.has('keep.txt'), false);
  assert.equal(p.has('new.txt'), true);
  assert.equal((await p.steps()).find((s) => s.n === 2).state, 'active');
});

test('steps know who made them and which request they belong to', async (t) => {
  const p = await game(t);
  await p.send('Stop');
  const steps = await p.steps();
  assert.deepEqual(steps.map((s) => [s.n, s.who, s.ask]), [
    [1, 'claude', 'add a menu'], [2, 'claude', 'fix saving'], [3, 'subagent', 'add a shop'], [4, 'you', undefined],
  ]);
});

test('undoing a request leaves the user\'s edits alone', async (t) => {
  const p = await game(t);
  await p.undo({ since: 1 });
  const text = p.read('app.txt');
  assert.match(text, /my own edit/);
  assert.doesNotMatch(text, /menu|shop|broken/);
});

test('overlapping later change stops the undo and names the step', async (t) => {
  const p = await project(t, { files: { 'a.txt': lines(10) } });
  await p.start();
  await p.edit('a.txt', 'line 5', 'red');
  await p.edit('a.txt', 'line 9', 'far away');
  await p.edit('a.txt', 'red', 'blue');
  const before = p.read('a.txt');
  const stopped = await p.undo({ steps: [1] });
  assert.equal(stopped.stopped, true);
  assert.deepEqual(stopped.conflicts[0].blockedBy.map((s) => s.n), [3]);
  assert.equal(p.read('a.txt'), before);
  const both = await p.undo({ steps: [1] }, { withLater: true });
  assert.equal(both.done, true);
  assert.equal(p.read('a.txt'), lines(10).replace('line 9', 'far away'));
});

test('a preview writes nothing', async (t) => {
  const p = await game(t);
  const before = p.read('app.txt');
  const result = await p.undo({ steps: [2] }, { preview: true });
  assert.equal(result.preview, true);
  assert.equal(result.files.length, 3);
  assert.equal(p.read('app.txt'), before);
  assert.equal(p.has('new.txt'), true);
});

test('only the named file is undone when asked', async (t) => {
  const p = await game(t);
  await p.undo({ steps: [2], files: ['keep.txt'] });
  assert.equal(p.has('keep.txt'), true);
  assert.match(p.read('app.txt'), /broken/);
  assert.equal((await p.steps()).find((s) => s.n === 2).state, 'partly');
  await p.undo({ steps: [2] });
  assert.doesNotMatch(p.read('app.txt'), /broken/);
});

test('binary files, links, run permission and odd names survive the round trip', { skip: process.platform === 'win32' }, async (t) => {
  const p = await project(t, { files: { 'plain.txt': 'x\n' } });
  const bytes = Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 7) % 256));
  const odd = 'dir with space/zażółć "q" \n \u0001 tab\t.bin';
  fs.mkdirSync(p.file('dir with space'));
  fs.writeFileSync(p.file(odd), bytes);
  fs.writeFileSync(p.file('run.sh'), '#!/bin/sh\n', { mode: 0o755 });
  fs.symlinkSync('plain.txt', p.file('link'));
  await p.start();
  await p.bash("rm -rf 'dir with space' run.sh link");
  assert.equal(p.has('run.sh'), false);
  await p.undo({ steps: [1] });
  assert.deepEqual(fs.readFileSync(p.file(odd)), bytes);
  assert.equal(fs.statSync(p.file('run.sh')).mode & 0o111, 0o111);
  assert.equal(fs.readlinkSync(p.file('link')), 'plain.txt');
});

test('line endings and lfs rules in .gitattributes never change the bytes', async (t) => {
  const p = await project(t, { files: { '.gitattributes': '* text=auto eol=crlf\n*.psd filter=lfs\n', 'win.txt': 'a\r\nb\nc\r\n', 'x.psd': 'raw\n' } });
  await p.start();
  await p.bash('rm win.txt x.psd');
  await p.undo({ steps: [1] });
  assert.equal(p.read('win.txt'), 'a\r\nb\nc\r\n');
  assert.equal(p.read('x.psd'), 'raw\n');
});

test('a file and a folder that swapped places come back', async (t) => {
  const p = await project(t, { files: { thing: 'file\n', 'box/inner.txt': 'inner\n' } });
  await p.start();
  await p.bash('rm thing && mkdir thing && echo new > thing/a.txt && rm -r box && echo flat > box');
  await p.undo({ steps: [1] });
  assert.equal(p.read('thing'), 'file\n');
  assert.equal(p.read('box/inner.txt'), 'inner\n');
});

test('deleted .env comes back although git ignores it', async (t) => {
  const p = await project(t, { files: { '.gitignore': '.env\nnode_modules/\n', '.env': 'KEY=abc\n', 'node_modules/x/i.js': '1' } });
  await p.start();
  await p.bash('rm .env');
  const [step] = await p.steps();
  assert.deepEqual(step.files, ['.env']);
  await p.undo({ steps: [1] });
  assert.equal(p.read('.env'), 'KEY=abc\n');
});

test('the project\'s own git is never touched', async (t) => {
  const p = await game(t);
  const list = () => fs.readdirSync(p.file('.git'), { recursive: true }).sort().join('\n');
  const before = list();
  await p.undo({ steps: [2] });
  assert.equal(list(), before);
});

test('names that other code still uses are reported', async (t) => {
  const p = await project(t, { files: { 'src/save.ts': 'export const version = 1;\n', 'src/menu.ts': 'start();\n' } });
  await p.start();
  await p.edit('src/save.ts', 'version = 1;\n', 'version = 1;\nexport function saveProgress() {}\n');
  await p.edit('src/menu.ts', 'start();', "import { saveProgress } from './save';\nsaveProgress();");
  const result = await p.undo({ steps: [1] });
  assert.equal(result.leftovers[0].name, 'saveProgress');
  assert.equal(result.leftovers[0].uses[0].file, 'src/menu.ts');
});

test('things outside the files are named, not hidden', async (t) => {
  const p = await project(t, { files: { 'a.txt': 'a\n' } });
  await p.start();
  await p.tool('Bash', { command: 'echo b > a.txt && git push origin main' }, () => p.write('a.txt', 'b\n'));
  const result = await p.undo({ steps: [1] });
  assert.match(result.notRestored[0], /git push/);
});

test('a folder that became a link to somewhere else is not written through', { skip: process.platform === 'win32' }, async (t) => {
  const p = await project(t, { files: { 'data/a.txt': 'old\n' } });
  await p.start();
  await p.bash('rm -r data');
  fs.mkdirSync(`${p.top}/outside`);
  fs.symlinkSync(`${p.top}/outside`, p.file('data'));
  await assert.rejects(p.undo({ steps: [1] }));
  assert.deepEqual(fs.readdirSync(`${p.top}/outside`), []);
});
