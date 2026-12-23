import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { project, runNode } from './helper.mjs';
import { startUi } from '../src/ui.mjs';

const serverFile = path.resolve(import.meta.dirname, '../src/server.mjs');

async function game(t) {
  const p = await project(t, { files: { 'a.txt': 'one\n', '.env': 'KEY=supersecret\n' } });
  await p.start();
  await p.ask('Napraw logowanie');
  await p.edit('a.txt', 'one', 'two');
  await p.bash('echo KEY=othersecret > .env');
  return p;
}

async function talk(p, calls) {
  const input = [{ id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { method: 'notifications/initialized' }, ...calls]
    .map((message) => (typeof message === 'string' ? message : JSON.stringify({ jsonrpc: '2.0', ...message }))).join('\n');
  // The server ends with its input, so keep it open until everything is answered.
  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, [serverFile], { env: { ...p.env, OOPS_NO_BROWSER: '1' }, cwd: p.root });
  const answers = [];
  const wanted = calls.length + 1;
  await new Promise((resolve, reject) => {
    let text = '';
    const timer = setTimeout(() => reject(new Error('no answer')), 20_000);
    child.stdout.on('data', (chunk) => {
      text += chunk;
      const parts = text.split('\n');
      text = parts.pop();
      answers.push(...parts.map((part) => JSON.parse(part)));
      if (answers.length >= wanted) { clearTimeout(timer); resolve(); }
    });
    child.stdin.write(`${input}\n`);
  });
  child.stdin.end();
  return new Map(answers.map((answer) => [answer.id, answer]));
}
const call = (id, name, args = {}) => ({ id, method: 'tools/call', params: { name, arguments: args } });
const text = (answer) => answer.result.content[0].text;

test('Claude can find a step by the user\'s words and undo it', async (t) => {
  const p = await game(t);
  const first = await talk(p, [{ id: 1, method: 'tools/list' }, call(2, 'oops_timeline', { query: 'LOGOWANIE' }), call(3, 'oops_show', { step: 1 }), call(4, 'oops_undo', { steps: [1], preview: true })]);
  assert.equal(first.get(1).result.tools.length, 5);
  assert.match(text(first.get(2)), /Request 1: "Napraw logowanie"\n {2}step 1 \[Claude/);
  assert.match(text(first.get(3)), /-one\n\+two/);
  assert.match(text(first.get(4)), /Preview, nothing was changed/);
  assert.equal(p.read('a.txt'), 'two\n');
  const second = await talk(p, [call(1, 'oops_undo', { requests: [1], files: ['a.txt'] })]);
  assert.match(text(second.get(1)), /Checked on disk: 1 of 1/);
  assert.equal(p.read('a.txt'), 'one\n');
});

test('secret files are never shown', async (t) => {
  const p = await game(t);
  const answers = await talk(p, [call(1, 'oops_show', { step: 2 }), call(2, 'oops_undo', { steps: [2], preview: true })]);
  for (const id of [1, 2]) {
    assert.match(text(answers.get(id)), /\.env/);
    assert.doesNotMatch(text(answers.get(id)), /secret\b.*KEY|supersecret|othersecret/);
  }
});

test('bad calls get an answer and change nothing', async (t) => {
  const p = await game(t);
  const answers = await talk(p, [
    call(1, 'oops_undo', { steps: ['1; rm'] }), call(2, 'oops_undo', {}), call(3, 'oops_undo', { steps: [99] }),
    call(4, 'oops_show', {}), call(5, 'oops_undo', { stepz: [1] }), { id: 6, method: 'nope' }, call(7, 'nope'), 'garbage',
  ]);
  for (const id of [1, 2, 3, 4, 5]) assert.equal(answers.get(id).result.isError, true);
  assert.equal(answers.get(6).error.code, -32601);
  assert.equal(answers.get(null).error.code, -32700);
  assert.equal(p.read('a.txt'), 'two\n');
});

test('the page only answers with its key, address and origin', async (t) => {
  const p = await game(t);
  const { server, url } = await startUi(p.store);
  t.after(() => server.close());
  const { port, hash } = new URL(url);
  const key = hash.slice(1);
  const ask = (route, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path: route, method, headers }, (response) => {
      let data = '';
      response.on('data', (chunk) => { data += chunk; });
      response.on('end', () => resolve({ code: response.statusCode, data }));
    });
    request.on('error', reject);
    request.end(body);
  });
  const good = { 'x-oops-key': key };
  assert.equal((await ask('/')).code, 200);
  assert.equal((await ask('/api/steps')).code, 401);
  assert.equal((await ask('/api/steps', { headers: { 'x-oops-key': 'x'.repeat(key.length) } })).code, 401);
  assert.equal((await ask('/api/steps', { headers: { ...good, host: 'evil.example' } })).code, 403);
  assert.equal((await ask('/api/undo', { method: 'POST', headers: { ...good, origin: 'https://evil.example' }, body: '{"steps":[1]}' })).code, 403);
  assert.equal((await ask('/../package.json', { headers: good })).code, 404);
  assert.equal(p.read('a.txt'), 'two\n');
  assert.doesNotMatch((await ask('/api/step?n=2', { headers: good })).data, /supersecret|othersecret/);
  assert.equal((await ask('/api/undo', { method: 'POST', headers: good, body: '{"steps":["1"]}' })).code, 409);
  const done = JSON.parse((await ask('/api/undo', { method: 'POST', headers: good, body: '{"steps":[1]}' })).data);
  assert.equal(done.done, true);
  assert.equal(p.read('a.txt'), 'one\n');
});

test('Claude can add up a request, go back in time and reach another project', async (t) => {
  const p = await game(t);
  const other = path.join(p.top, 'library');
  const { openStore, noteElsewhere, settings } = await import('../src/store.mjs');
  fs.mkdirSync(path.join(other, '.git'), { recursive: true });
  fs.writeFileSync(path.join(other, 'lib.txt'), 'old\n');
  const store = await openStore(other, settings({ OOPS_HOME: p.env.OOPS_HOME }));
  const { handle } = await import('../src/record.mjs');
  const event = { session_id: 's1', cwd: other, tool_name: 'Edit', tool_input: { file_path: path.join(other, 'lib.txt') }, tool_use_id: 'z' };
  await handle(store, { hook_event_name: 'PreToolUse', ...event });
  fs.writeFileSync(path.join(other, 'lib.txt'), 'new\n');
  await handle(store, { hook_event_name: 'PostToolUse', ...event });
  assert.match(text((await talk(p, [call(1, 'oops_timeline', { project: other })])).get(1)), /no other project/);
  noteElsewhere(p.store, other);
  const answers = await talk(p, [
    call(1, 'oops_show', { request: 1 }), call(2, 'oops_restore', { before: 1, files: ['a.txt'], preview: true }),
    call(3, 'oops_show', {}), call(4, 'oops_timeline'), call(5, 'oops_undo', { steps: [1], project: other }), call(6, 'oops_timeline', { project: '/' }),
  ]);
  assert.match(text(answers.get(1)), /Request 1: "Napraw logowanie"\. 2 steps, 2 files[\s\S]*-one\n\+two/);
  assert.doesNotMatch(text(answers.get(1)), /supersecret|othersecret/);
  assert.match(text(answers.get(2)), /Going back to before step 1/);
  assert.equal(answers.get(3).result.isError, true);
  assert.ok(text(answers.get(4)).includes(other));
  assert.match(text(answers.get(5)), /Checked on disk: 1 of 1/);
  assert.equal(fs.readFileSync(path.join(other, 'lib.txt'), 'utf8'), 'old\n');
  assert.equal(answers.get(6).result.isError, true);
  assert.equal(p.read('a.txt'), 'two\n');
});

test('the page can undo a part and go back', async (t) => {
  const p = await game(t);
  await p.tool('Bash', { command: 'write' }, () => p.write('a.txt', 'two\n1\n2\n3\n4\n5\n'));
  await p.tool('Bash', { command: 'both ends' }, () => p.write('a.txt', 'TWO\n1\n2\n3\n4\nFIVE\n'));
  const { server, url } = await startUi(p.store);
  t.after(() => server.close());
  const { origin, hash } = new URL(url);
  const post = async (route, body) => (await fetch(origin + route, { method: 'POST', headers: { 'x-oops-key': hash.slice(1) }, body: JSON.stringify(body) })).json();
  assert.equal((await post('/api/undo', { steps: [4], files: 'a.txt', parts: [1] })).error, 'The file names have the wrong form.');
  assert.equal((await post('/api/undo', { steps: [4], files: ['a.txt'], parts: [2] })).done, true);
  assert.equal(p.read('a.txt'), 'TWO\n1\n2\n3\n4\n5\n');
  assert.equal((await post('/api/preview-back', { before: 3 })).files.length, 1);
  assert.equal((await post('/api/back', { before: 3 })).done, true);
  assert.equal(p.read('a.txt'), 'two\n');
  p.write('mine.txt', 'x\n');
  const later = new Date(Date.now() + 10_000);
  fs.utimesSync(p.file('mine.txt'), later, later);
  assert.equal((await post('/api/back', { before: 1 })).stopped, true);
  assert.equal(p.has('mine.txt'), true);
});
