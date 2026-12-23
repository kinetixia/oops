import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { project, lines, runNode, cliFile, hookFile } from './helper.mjs';
import { mergeNeighbours, partsOf } from '../src/hunks.mjs';
import { stepDiffs, totalDiffs, reportText, diffText } from '../src/view.mjs';
import { neverKept } from '../src/snapshot.mjs';
import { readState, elsewhere, openStore, settings } from '../src/store.mjs';
import { loadSteps } from '../src/undo.mjs';

const posix = { skip: process.platform === 'win32' };
const get = async (p, n) => (await p.steps()).find((step) => step.n === n);

async function threeParts(t) {
  const p = await project(t, { files: { 'a.txt': lines(40), 'b.txt': 'b\n' } });
  await p.start();
  await p.tool('Bash', { command: 'restyle' }, () => p.write('a.txt', p.read('a.txt').replace('line 5\n', 'red\n').replace('line 20\n', '').replace('line 35\n', 'line 35\nextra\n')));
  return p;
}

test('one part of a step goes away, the other parts stay', async (t) => {
  const p = await threeParts(t);
  const [file] = await stepDiffs(p.store, await get(p, 1));
  assert.equal(file.split, true);
  assert.deepEqual(file.parts.map((part) => [part.n, part.line]), [[1, 2], [2, 17], [3, 32]]);
  assert.match(file.parts[1].text, /^ line 19\n-line 20\n line 21$/m);
  const result = await p.undo({ steps: [1], parts: [2] });
  assert.equal(result.done, true);
  const text = p.read('a.txt');
  assert.equal(text, lines(40).replace('line 5\n', 'red\n').replace('line 35\n', 'line 35\nextra\n'));
  const step = await get(p, 1);
  assert.equal(step.state, 'partly');
  assert.deepEqual((await stepDiffs(p.store, step))[0].parts.map((part) => !!part.gone), [false, true, false]);
  await p.undo({ steps: [1] });
  assert.equal(p.read('a.txt'), lines(40));
  await p.undo({ steps: [3] });
  await p.undo({ steps: [2] });
  assert.doesNotMatch(p.read('a.txt'), /line 20/);
  assert.equal((await get(p, 1)).state, 'active');
});

test('a part can be undone although the file changed later', async (t) => {
  const p = await threeParts(t);
  await p.edit('a.txt', 'line 1\n', 'new top\nline 1\n');
  await p.edit('a.txt', 'extra', 'EXTRA');
  await p.undo({ steps: [1], parts: [1] });
  assert.match(p.read('a.txt'), /new top[\s\S]*^line 5$[\s\S]*^EXTRA$/m);
  const stopped = await p.undo({ steps: [1], parts: [3] });
  assert.equal(stopped.stopped, true);
  assert.deepEqual(stopped.conflicts[0].blockedBy.map((step) => step.n), [3]);
  const both = await p.undo({ steps: [1], parts: [3] }, { withLater: true });
  assert.equal(both.done, true);
  assert.doesNotMatch(p.read('a.txt'), /extra|line 20$/im);
});

test('impossible parts are refused and nothing changes', async (t) => {
  const p = await threeParts(t);
  await p.bash('echo x > b.txt; echo n > new.txt');
  const before = p.read('a.txt');
  await assert.rejects(p.undo({ steps: [1], parts: [4] }), /3 parts/);
  await assert.rejects(p.undo({ steps: [1, 2], parts: [1] }), /one step/);
  await assert.rejects(p.undo({ steps: [2], parts: [1] }), /Name the one file/);
  await assert.rejects(p.undo({ steps: [2], files: ['new.txt'], parts: [1] }), /as a whole/);
  assert.equal(p.read('a.txt'), before);
});

test('changes on neighbouring lines are kept apart', async (t) => {
  const p = await project(t, { files: { 'list.txt': 'import a\nimport z\n' } });
  await p.start();
  await p.edit('list.txt', 'import a\n', 'import a\nimport shop\n');
  await p.edit('list.txt', 'import shop\n', 'import shop\nimport menu\n');
  await p.edit('list.txt', 'import z', 'import Z');
  const result = await p.undo({ steps: [1] });
  assert.equal(result.done, true);
  assert.equal(p.read('list.txt'), 'import a\nimport menu\nimport Z\n');
  assert.match(result.files[0].what, /neighbouring/);
});

test('neighbours are only joined when their order is certain', async (t) => {
  const p = await project(t);
  await p.start();
  const join = async (base, ours, theirs) => (await mergeNeighbours(p.store, ...[base, ours, theirs].map((text) => ({ data: Buffer.from(text) }))))?.toString() ?? null;
  assert.equal(await join('a\nb\nc\n', 'a\nB\nc\n', 'A\nb\nc\n'), 'A\nB\nc\n');
  assert.equal(await join('a\nb\nc\n', 'a\nx\nb\nc\n', 'a\ny\nb\nc\n'), null);
  assert.equal(await join('a\nb\nc\n', 'a\nB\nc\n', 'a\nBB\nc\n'), null);
  assert.equal(await join('a\nb\nc\nd\n', 'a\nb\nx\nc\nd\n', 'a\nd\n'), null);
  assert.equal(await join('a\nb\n', 'a\nB\n', 'a\nB\n'), 'a\nB\n');
  assert.equal(await join('a\nb', 'a\nb\nc', 'A\nb'), 'A\nb\nc');
  assert.equal(await join('a\r\nb\r\n', 'a\r\nB\r\n', 'A\r\nb\r\n'), 'A\r\nB\r\n');
});

test('parts survive odd bytes and a missing last line break', async (t) => {
  const p = await project(t);
  await p.start();
  const old = Buffer.from([0xff, 0xfe, 10, 65, 10, 66, 10, 67, 10, 68, 10, 69]);
  const now = Buffer.from([0xff, 0xfd, 10, 65, 10, 66, 10, 67, 10, 68, 10, 70]);
  const parts = await partsOf(p.store, { data: old }, { data: now });
  assert.equal(parts.length, 2);
  fs.writeFileSync(p.file('x.txt'), old);
  await p.send('Stop');
  await p.tool('Bash', { command: 'edit' }, () => fs.writeFileSync(p.file('x.txt'), now));
  await p.undo({ steps: [2], parts: [2] });
  assert.deepEqual(fs.readFileSync(p.file('x.txt')), Buffer.concat([now.subarray(0, -1), Buffer.from([69])]));
});

test('a change follows its file to a new name', posix, async (t) => {
  const p = await project(t, { files: { 'src/menu.txt': lines(30), 'src/other.txt': lines(12, 'other') } });
  await p.start();
  await p.edit('src/menu.txt', 'line 5\n', 'broken\n');
  await p.bash('mv src lib');
  await p.bash('mv lib/menu.txt lib/main-menu.txt');
  await p.edit('lib/main-menu.txt', 'line 25\n', 'later\n');
  const result = await p.undo({ steps: [1] });
  assert.equal(result.done, true, JSON.stringify(result.conflicts));
  assert.equal(p.read('lib/main-menu.txt'), lines(30).replace('line 25\n', 'later\n'));
  assert.equal(p.has('src'), false);
  await p.undo({ steps: [5] });
  assert.match(p.read('lib/main-menu.txt'), /^broken$/m);
});

test('a move is undone without losing later edits', posix, async (t) => {
  const p = await project(t, { files: { 'old.txt': lines(30) } });
  await p.start();
  await p.bash('mv old.txt new.txt');
  await p.edit('new.txt', 'line 9\n', 'later\n');
  const result = await p.undo({ steps: [1] });
  assert.equal(result.done, true, JSON.stringify(result.conflicts));
  assert.equal(p.has('new.txt'), false);
  assert.equal(p.read('old.txt'), lines(30).replace('line 9\n', 'later\n'));
  await p.undo({ steps: [3] });
  assert.equal(p.has('old.txt'), false);
  assert.match(p.read('new.txt'), /later/);
});

test('a file moved twice is never written to two places', posix, async (t) => {
  const p = await project(t, { files: { 'one.txt': lines(30) } });
  await p.start();
  await p.bash('mv one.txt two.txt');
  await p.bash('mv two.txt three.txt');
  const stopped = await p.undo({ steps: [1] });
  assert.equal(stopped.stopped, true);
  assert.deepEqual(stopped.conflicts[0].blockedBy.map((step) => step.n), [2]);
  assert.deepEqual(fs.readdirSync(p.root).filter((name) => name.endsWith('.txt')), ['three.txt']);
  await p.undo({ steps: [1] }, { withLater: true });
  assert.deepEqual(fs.readdirSync(p.root).filter((name) => name.endsWith('.txt')), ['one.txt']);
});

test('a created file goes away under its new name too', posix, async (t) => {
  const p = await project(t);
  await p.start();
  await p.create('draft.txt', lines(10));
  await p.bash('mv draft.txt final.txt');
  await p.undo({ steps: [1] });
  assert.equal(p.has('final.txt'), false);
  assert.equal(p.has('draft.txt'), false);
});

test('files go back to a moment exactly, and return', async (t) => {
  const p = await project(t, { files: { 'a.txt': lines(9), 'keep.txt': 'k\n' } });
  await p.start();
  await p.edit('a.txt', 'line 1\n', 'one\n');
  const moment = p.read('a.txt');
  await p.edit('a.txt', 'line 2\n', 'two\n');
  await p.undo({ steps: [2] });
  await p.create('new.txt', 'n\n');
  await p.edit('a.txt', 'one\n', 'ONE\n');
  const full = p.read('a.txt');
  const result = await p.restore({ before: 2 });
  assert.equal(result.done, true);
  assert.equal(p.read('a.txt'), moment);
  assert.equal(p.has('new.txt'), false);
  assert.equal(p.read('keep.txt'), 'k\n');
  assert.deepEqual((await p.steps()).map((step) => step.state), ['active', 'undone', 'undone', 'undone', 'undone', 'active']);
  await p.undo({ steps: [result.step] });
  assert.equal(p.read('a.txt'), full);
  assert.equal(p.read('new.txt'), 'n\n');
  assert.deepEqual((await p.steps()).slice(0, 5).map((step) => step.state), ['active', 'undone', 'active', 'active', 'active']);
});

test('going back asks before it takes the user\'s own work', async (t) => {
  const p = await project(t, { files: { 'a.txt': lines(9), 'b.txt': 'b\n' } });
  await p.start();
  await p.edit('a.txt', 'line 1\n', 'one\n');
  p.write('b.txt', 'mine\n');
  await p.edit('a.txt', 'line 2\n', 'two\n');
  const stopped = await p.restore({ before: 1 });
  assert.equal(stopped.stopped, true);
  assert.match(reportText(stopped), /own work: step \d+ \(b\.txt\)/);
  assert.equal(p.read('b.txt'), 'mine\n');
  const one = await p.restore({ before: 1, files: ['a.txt'] });
  assert.equal(one.done, true);
  assert.equal(p.read('a.txt'), lines(9));
  assert.equal(p.read('b.txt'), 'mine\n');
  assert.equal((await p.restore({ before: 1 }, { withOwn: true })).done, true);
  assert.equal(p.read('b.txt'), 'b\n');
});

test('the total of a request is one diff', async (t) => {
  const p = await project(t, { files: { 'a.txt': lines(9), 'b.txt': 'b\n' } });
  await p.start();
  await p.ask('numbers as words');
  await p.edit('a.txt', 'line 1\n', 'uno\n');
  await p.edit('a.txt', 'uno\n', 'one\n');
  await p.create('new.txt', 'n\n');
  const { steps } = await loadSteps(p.store);
  const { diffs, count, others } = await totalDiffs(p.store, steps, steps.filter((step) => step.r === 1));
  assert.equal(count, 2);
  assert.equal(others.length, 0);
  assert.doesNotMatch(diffText(diffs), /uno/);
  assert.match(diffText(diffs), /-line 1\n\+one/);
});

test('steps know their git branch, and switching is not the user\'s edit', async (t) => {
  const p = await project(t, { files: { 'a.txt': lines(9) } });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { cwd: p.root, stdio: 'ignore' });
  git('checkout', '-b', 'main2');
  git('add', '.');
  git('commit', '-m', 'one');
  await p.start();
  git('checkout', '-b', 'shop');
  await p.edit('a.txt', 'line 1\n', 'shop\n');
  git('commit', '-am', 'two');
  git('checkout', 'main2');
  await p.send('Stop');
  const steps = await p.steps();
  assert.equal(steps[0].branch, 'shop');
  assert.deepEqual(steps[1].switched, { from: 'shop', to: 'main2' });
  assert.match(steps[1].label, /Switched to the git branch main2/);
  const result = await p.undo({ steps: [1] });
  assert.equal(result.nothing, true);
  assert.match(reportText(result), /on the git branch main2 now.*step 1 on shop/s);
});

test('a project opened through a link is remembered', posix, async (t) => {
  const p = await project(t, { files: { 'a.txt': 'one\n' } });
  const link = `${p.top}/link`;
  fs.symlinkSync(p.root, link);
  const env = { ...p.env, CLAUDE_PROJECT_DIR: link };
  const hook = (event) => runNode([hookFile], { env, input: JSON.stringify({ session_id: 's', cwd: link, ...event }) });
  await hook({ hook_event_name: 'SessionStart' });
  for (const [name, text] of [['a.txt', 'two\n'], ['sub/new.txt', 'n\n']]) {
    const event = { tool_name: 'Write', tool_input: { file_path: `${link}/${name}` }, tool_use_id: name };
    await hook({ hook_event_name: 'PreToolUse', ...event });
    p.write(name, text);
    await hook({ hook_event_name: 'PostToolUse', ...event });
  }
  assert.deepEqual((await p.steps()).map((step) => [step.who, step.label]), [['claude', 'Write a.txt'], ['claude', 'Write sub/new.txt']]);
});

test('an edit in another project is remembered there', async (t) => {
  const p = await project(t, { files: { 'a.txt': 'a\n' } });
  const other = `${p.top}/library`;
  fs.mkdirSync(other);
  execFileSync('git', ['init', '-q'], { cwd: other });
  fs.writeFileSync(`${other}/lib.txt`, 'old\n');
  const hook = (event) => runNode([hookFile], { env: p.env, input: JSON.stringify({ session_id: 's', cwd: p.root, ...event }) });
  await hook({ hook_event_name: 'SessionStart' });
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'fix the library' });
  const event = { tool_name: 'Edit', tool_input: { file_path: `${other}/lib.txt` }, tool_use_id: 'x' };
  await hook({ hook_event_name: 'PreToolUse', ...event });
  fs.writeFileSync(`${other}/lib.txt`, 'new\n');
  await hook({ hook_event_name: 'PostToolUse', ...event });
  assert.equal((await p.steps()).length, 0);
  assert.deepEqual(elsewhere(p.store), [other]);
  const store = await openStore(other, settings({ OOPS_HOME: p.env.OOPS_HOME }));
  const { steps } = await loadSteps(store);
  assert.deepEqual(steps.map((step) => [step.label, step.ask]), [['Edit lib.txt', 'fix the library']]);
  // A loose file outside any project is left alone.
  const loose = { tool_name: 'Write', tool_input: { file_path: `${p.top}/loose.txt` }, tool_use_id: 'y' };
  await hook({ hook_event_name: 'PreToolUse', ...loose });
  assert.deepEqual(elsewhere(p.store), [other]);
});

test('one file can be forgotten in every step', async (t) => {
  const secret = 'topsecretvalue';
  const p = await project(t, { files: { '.gitignore': '.env\n', '.env': `KEY=${secret}\n`, 'a.txt': 'one\n', 'odd "q" \\ ż\n.txt': 'x\n' } });
  await p.start();
  await p.ask('go');
  await p.edit('a.txt', 'one', 'two');
  await p.tool('Bash', { command: 'rotate' }, () => { p.write('.env', `KEY=${secret}2\n`); p.write('odd "q" \\ ż\n.txt', 'y\n'); });
  await p.tool('Bash', { command: 'only env' }, () => p.write('.env', `KEY=${secret}3\n`));
  await p.edit('a.txt', 'two', 'three');
  const everything = async () => (await p.store.git(['cat-file', '--batch-all-objects', '--batch'])).toString();
  assert.match(await everything(), new RegExp(secret));
  const oops = (...args) => runNode([cliFile, ...args], { env: p.env, cwd: p.root });
  assert.equal((await oops('forget', '--file', '.env')).code, 1);
  assert.match((await oops('forget', '--file', 'nope', '--yes')).err, /Not in the history/);
  const done = await oops('forget', '--file', '.env', '--yes');
  assert.equal(done.code, 0, done.err);
  assert.doesNotMatch(await everything(), new RegExp(secret));
  assert.equal(p.read('.env'), `KEY=${secret}3\n`);
  assert.deepEqual((await p.steps()).map((step) => [step.n, step.files.length]), [[1, 1], [2, 1], [4, 1]]);
  p.write('.env', `KEY=${secret}4\n`);
  await p.edit('a.txt', 'three', 'four');
  assert.doesNotMatch(await everything(), new RegExp(secret));
  assert.deepEqual(neverKept(p.store), ['.env']);
  assert.equal(readState(p.store).gaps[0].path, '.env');
  assert.deepEqual((await p.steps()).map((step) => step.n), [1, 2, 4, 5]);
  await p.undo({ steps: [1, 2, 4, 5] });
  assert.equal(p.read('a.txt'), 'one\n');
  assert.equal(p.read('odd "q" \\ ż\n.txt'), 'x\n');
});

test('the terminal takes parts, files, a range and a moment', async (t) => {
  const p = await threeParts(t);
  await p.create('new.txt', 'n\n');
  const oops = (...args) => runNode([cliFile, ...args], { env: p.env, cwd: p.root });
  assert.match((await oops('show', '1')).out, /@@ part 2, line 17 @@/);
  assert.equal((await oops('undo', '1', '--part', '1')).code, 0);
  assert.match(p.read('a.txt'), /line 5\n/);
  assert.equal((await oops('undo', '--part')).code, 1);
  assert.match((await oops('back', '2', '--file', 'new.txt')).out, /new\.txt: removed/);
  assert.equal((await oops('undo', '--since', '1')).code, 0);
  assert.equal(p.read('a.txt'), lines(40));
});

test('only the steps that touched the same lines are in the way', async (t) => {
  const p = await project(t, { files: { 'a.txt': lines(60) } });
  await p.start();
  await p.edit('a.txt', 'line 30\n', 'thirty\nthirty and a half\n');
  await p.edit('a.txt', 'line 2\n', 'two\nand more\nand more\n');
  await p.edit('a.txt', 'thirty\n', 'THIRTY\n');
  await p.edit('a.txt', 'line 50\n', '');
  await p.edit('a.txt', 'and a half\n', 'AND A HALF\n');
  await p.edit('a.txt', 'line 10\n', 'ten\n');
  const stopped = await p.undo({ steps: [1] });
  assert.deepEqual(stopped.conflicts[0].blockedBy.map((step) => step.n), [3, 5]);
  const result = await p.undo({ steps: [1] }, { withLater: true });
  assert.deepEqual(result.alsoUndone.map((step) => step.n), [3, 5]);
  assert.equal(p.read('a.txt'), lines(60).replace('line 2\n', 'two\nand more\nand more\n').replace('line 50\n', '').replace('line 10\n', 'ten\n'));
});
