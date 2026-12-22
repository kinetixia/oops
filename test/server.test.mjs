import test from 'node:test';
import assert from 'node:assert/strict';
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
  assert.equal(first.get(1).result.tools.length, 4);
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
