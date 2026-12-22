import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { project, runNode, cliFile } from './helper.mjs';
import { find } from '../src/find.mjs';

async function broken(t) {
  const p = await project(t, { files: { '.gitignore': 'node_modules/\n', 'value.txt': 'good\n', 'node_modules/dep/ok': 'yes\n', 'log.txt': '' } });
  await p.start();
  for (let i = 1; i <= 9; i += 1) {
    if (i === 6) await p.bash('echo bad > value.txt', {}, { command: 'echo bad > value.txt', description: 'Clean up values' });
    else await p.create(`f${i}.txt`, `${i}\n`);
  }
  return p;
}
const check = 'test -f node_modules/dep/ok && grep -q good value.txt';

test('the breaking step is found and undoing it is tried out', { skip: process.platform === 'win32' }, async (t) => {
  const p = await broken(t);
  const result = await find(p.store, check);
  assert.equal(result.found, true);
  assert.equal(result.step, 6);
  assert.equal(result.undoHelps, true);
  assert.ok(result.tries <= 9, `${result.tries} tries`);
  assert.equal(p.read('value.txt'), 'bad\n');
  assert.equal(p.has('node_modules/dep/ok'), true);
});

test('it says so when nothing is broken or it was always broken', { skip: process.platform === 'win32' }, async (t) => {
  const p = await broken(t);
  assert.equal((await find(p.store, 'true')).reason, 'works');
  assert.equal((await find(p.store, 'false')).reason, 'always');
});

test('a command that hangs is stopped', { skip: process.platform === 'win32' }, async (t) => {
  const p = await broken(t);
  const started = Date.now();
  const result = await find(p.store, 'sleep 30', { timeout: 300 });
  assert.equal(result.reason, 'always');
  assert.ok(Date.now() - started < 10_000);
});

test('the command line tool finds, undoes and forgets', { skip: process.platform === 'win32' }, async (t) => {
  const p = await broken(t);
  const oops = (...args) => runNode([cliFile, ...args], { env: p.env, cwd: p.root });
  const found = await oops('find', '--', 'sh', '-c', check);
  assert.match(found.out, /Step 6 broke it, by Claude: Clean up values/);
  assert.match(found.out, /works again/);
  assert.match((await oops('list')).out, /step 6/);
  assert.match((await oops('undo', '6')).out, /Checked on disk: 1 of 1/);
  assert.equal(p.read('value.txt'), 'good\n');
  assert.equal((await oops('undo', '6')).code, 1);
  assert.equal((await oops('undo', 'x; rm -rf')).code, 1);
  assert.equal((await oops('forget')).code, 1);
  assert.equal((await oops('forget', '--yes')).code, 0);
  assert.equal(fs.existsSync(p.store.dir), false);
  assert.equal(p.has('f1.txt'), true);
});
