import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { project, lines, runNode, hookFile, cliFile } from './helper.mjs';
import { findRoot, readState } from '../src/store.mjs';
import { maintain } from '../src/maintain.mjs';
import { redact, onlyReads, outsideEffects } from '../src/effects.mjs';

test('two tools at once each keep their own files', async (t) => {
  const p = await project(t, { files: { 'a.txt': 'a\n', 'b.txt': 'b\n' } });
  await p.start();
  const a = { tool_name: 'Edit', tool_input: { file_path: p.file('a.txt') }, tool_use_id: 'A' };
  const b = { tool_name: 'Bash', tool_input: { command: 'echo 2 > b.txt' }, tool_use_id: 'B' };
  await p.send('PreToolUse', a);
  await p.send('PreToolUse', b);
  p.write('a.txt', 'A\n');
  p.write('b.txt', 'B\n');
  await p.send('PostToolUse', b);
  await p.send('PostToolUse', a);
  const steps = await p.steps();
  assert.deepEqual(steps.map((s) => [s.tool, s.files]).sort(), [['Bash', ['b.txt']], ['Edit', ['a.txt']]]);
  await p.undo({ steps: [steps.find((s) => s.tool === 'Bash').n] });
  assert.equal(p.read('a.txt'), 'A\n');
  assert.equal(p.read('b.txt'), 'b\n');
});

test('a slow command seen by several hooks stays one step', async (t) => {
  const p = await project(t, { files: { 'a.txt': '1\n' } });
  await p.start();
  const slow = { tool_name: 'Bash', tool_input: { command: './build' }, tool_use_id: 'S' };
  await p.send('PreToolUse', slow);
  p.write('a.txt', '2\n');
  await p.create('other.txt', 'x\n');
  p.write('a.txt', '3\n');
  await p.send('PostToolUse', slow);
  const steps = await p.steps();
  const build = steps.find((s) => s.label === './build');
  assert.equal(build.commits.length, 2);
  await p.undo({ steps: [build.n] });
  assert.equal(p.read('a.txt'), '1\n');
  assert.equal(p.read('other.txt'), 'x\n');
});

test('changes of a background command are marked as not certain', async (t) => {
  const p = await project(t, { files: { 'a.txt': '1\n' } });
  await p.start();
  await p.bash('true', {}, { run_in_background: true, command: 'watch-build' });
  p.write('a.txt', '2\n');
  await p.send('Stop', { background_tasks: [{ type: 'shell' }] });
  const [step] = await p.steps();
  assert.equal(step.unsure, true);
  assert.equal(step.label, 'watch-build');
});

test('a failed or interrupted command still counts', async (t) => {
  const p = await project(t, { files: { 'a.txt': '1\n' } });
  await p.start();
  const event = { tool_name: 'Bash', tool_input: { command: 'make' }, tool_use_id: 'F' };
  await p.send('PreToolUse', event);
  p.write('a.txt', '2\n');
  await p.ask('stop, do something else');
  const [step] = await p.steps();
  assert.equal(step.who, 'claude');
  assert.equal(step.label, 'make');
});

test('hooks running at the same time as real processes lose nothing', async (t) => {
  const p = await project(t, { files: { 'a.txt': '1\n' } });
  const hook = (event) => runNode([hookFile], { env: p.env, input: JSON.stringify({ session_id: 's', cwd: p.root, ...event }) });
  await hook({ hook_event_name: 'SessionStart' });
  const events = Array.from({ length: 8 }, (_, i) => ({ tool_name: 'Write', tool_input: { file_path: p.file(`f${i}.txt`) }, tool_use_id: `w${i}`, agent_id: `g${i}`, agent_type: 'worker' }));
  await Promise.all(events.map((event) => hook({ hook_event_name: 'PreToolUse', ...event })));
  events.forEach((_, i) => p.write(`f${i}.txt`, `${i}\n`));
  await Promise.all(events.map((event) => hook({ hook_event_name: 'PostToolUse', ...event })));
  const steps = await p.steps();
  assert.equal(steps.length, 8);
  assert.deepEqual(steps.map((s) => s.files.length), Array(8).fill(1));
  assert.equal(new Set(steps.map((s) => s.n)).size, 8);
  assert.equal(fs.existsSync(path.join(p.store.dir, 'missed.jsonl')), false);
  assert.equal(fs.existsSync(path.join(p.store.dir, 'lock')), false);
});

test('a broken hook input never fails the session', async (t) => {
  const p = await project(t);
  for (const input of ['', 'not json', '{}', '{"hook_event_name":"PreToolUse","tool_name":"Edit","tool_input":null}', '[]']) {
    const { code, out } = await runNode([hookFile], { env: p.env, input });
    assert.equal(code, 0);
    assert.equal(out, '');
  }
});

test('a dead process does not lock the history for ever', async (t) => {
  const p = await project(t, { files: { 'a.txt': '1\n' } });
  await p.start();
  fs.writeFileSync(path.join(p.store.dir, 'lock'), '999999999 abc');
  fs.writeFileSync(path.join(p.store.gitDir, 'index.lock'), '');
  await p.create('b.txt', 'b\n');
  assert.equal((await p.steps()).length, 1);
});

test('a lost or damaged state file does not reuse numbers', async (t) => {
  const p = await project(t, { files: { 'a.txt': '1\n' } });
  await p.start();
  await p.ask('one');
  await p.create('b.txt', 'b\n');
  fs.writeFileSync(p.store.stateFile, '{"nextSt');
  await p.ask('two');
  await p.create('c.txt', 'c\n');
  assert.deepEqual((await p.steps()).map((s) => [s.n, s.r]), [[1, 1], [2, 2]]);
});

test('a crash between saving files and writing the step loses nothing', async (t) => {
  const p = await project(t, { files: { 'a.txt': '1\n' } });
  await p.start();
  p.write('a.txt', '2\n');
  const { scan } = await import('../src/snapshot.mjs');
  await scan(p.store);
  await p.send('Stop');
  assert.equal((await p.steps()).length, 1);
});

test('too large files, nested repositories and unreadable files are reported', async (t) => {
  const p = await project(t, { files: { 'a.txt': '1\n' }, env: { OOPS_MAX_FILE_MB: '1' } });
  fs.writeFileSync(p.file('big.bin'), Buffer.alloc(2 * 1048576));
  fs.mkdirSync(p.file('inner'));
  execFileSync('git', ['init', '-q'], { cwd: p.file('inner') });
  p.write('inner/x.txt', 'x\n');
  await p.start();
  const gaps = readState(p.store).gaps.map((gap) => gap.path);
  assert.deepEqual(gaps.sort(), ['big.bin', 'inner/']);
});

test('a file that grew past the limit is never put back by mistake', async (t) => {
  const p = await project(t, { files: { 'data.txt': '1\n' }, env: { OOPS_MAX_FILE_MB: '1' } });
  await p.start();
  await p.edit('data.txt', '1', '2');
  const big = 'x'.repeat(2 * 1048576);
  p.write('data.txt', big);
  await assert.rejects(p.undo({ steps: [1] }), /changed while|larger/);
  assert.equal(p.read('data.txt'), big);
});

test('a home folder or a disk root is refused', () => {
  assert.match(findRoot({ projectDir: '/' }).refused, /not a project/);
  assert.match(findRoot({ projectDir: process.env.HOME }).refused, /not a project/);
});

test('a project without git works and skips node_modules', async (t) => {
  const p = await project(t, { git: false, files: { 'a.txt': '1\n', 'node_modules/x/index.js': '1\n' } });
  await p.start();
  await p.bash('rm a.txt && echo 2 > node_modules/x/index.js');
  assert.deepEqual((await p.steps())[0].files, ['a.txt']);
  await p.undo({ steps: [1] });
  assert.equal(p.read('a.txt'), '1\n');
});

test('old steps go away, newer ones still work', async (t) => {
  const p = await project(t, { files: { 'a.txt': lines(9) } });
  await p.start();
  await p.edit('a.txt', 'line 1\n', 'one\n');
  await p.edit('a.txt', 'line 5\n', 'five\n');
  await p.edit('a.txt', 'line 9\n', 'nine\n');
  const all = await p.steps();
  const day = 24 * 3600_000;
  const log = await p.store.git(['log', '--reverse', '--format=%B%x00']);
  const times = log.toString().split('\0').slice(0, 4).map((text) => JSON.parse(text).t);
  await maintain(p.store, times[2] + 30 * day - 1);
  const kept = await p.steps();
  assert.deepEqual(kept.map((s) => s.n), all.slice(1).map((s) => s.n));
  await p.undo({ steps: [3] });
  assert.match(p.read('a.txt'), /^one$/m);
  assert.match(p.read('a.txt'), /^line 9$/m);
  await p.create('b.txt', 'b\n');
  assert.equal((await p.steps()).at(-1).files[0], 'b.txt');
});

test('secrets do not end up in labels', () => {
  for (const text of ['export API_KEY=abc123secret', 'curl -H "Authorization: Bearer abcdefgh12345"', 'psql postgres://me:hunter22@db/x', 'x --token abcdef99', 'echo sk-ant-REDACTED']) {
    assert.doesNotMatch(redact(text), /abc123secret|abcdefgh12345|hunter22|abcdef99|1234567890/);
  }
});

test('only plain reading commands are skipped', () => {
  for (const command of ['ls -la', 'git status', 'cat a.txt', 'npm ls']) assert.equal(onlyReads(command), true, command);
  for (const command of ['cat a > b', 'ls; rm x', 'git checkout .', 'echo $(rm x)', 'rg --pre ./x y', 'git diff --output=a', 'ls\nrm x']) assert.equal(onlyReads(command), false, command);
  assert.deepEqual(outsideEffects('npm test'), []);
});

test('the history folder is private', { skip: process.platform === 'win32' }, async (t) => {
  const p = await project(t, { files: { '.env': 'A=1\n' } });
  await p.start();
  assert.equal(fs.statSync(p.store.dir).mode & 0o077, 0);
});

test('a git setting or hook of the project never runs', { skip: process.platform === 'win32' }, async (t) => {
  const p = await project(t, { files: { '.gitattributes': '* filter=evil diff=evil\n', 'a.txt': '1\n' } });
  const bad = `touch ${p.top}/ran`;
  for (const name of ['filter.evil.clean', 'filter.evil.smudge', 'diff.evil.textconv', 'core.fsmonitor']) execFileSync('git', ['config', name, bad], { cwd: p.root });
  fs.writeFileSync(p.file('.git/hooks/post-checkout'), `#!/bin/sh\n${bad}\n`, { mode: 0o755 });
  await p.start();
  await p.bash('rm a.txt');
  await p.undo({ steps: [1] });
  assert.equal(fs.existsSync(`${p.top}/ran`), false);
  assert.equal(p.read('a.txt'), '1\n');
});

test('a lost state file does not make numbers start again', async (t) => {
  const p = await project(t);
  await p.start();
  await p.tool('Bash', { command: 'one' }, () => p.write('one.txt', '1\n'));
  await p.tool('Bash', { command: 'two' }, () => p.write('two.txt', '2\n'));
  fs.rmSync(p.store.stateFile);
  const result = await p.undo({ steps: [1] });
  assert.equal(result.step, 3);
  assert.deepEqual((await p.steps()).map((step) => step.n), [1, 2, 3]);
});
