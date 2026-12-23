// Runs the installed Claude Code with this plugin against a stand-in for the
// model, so the real hooks and tools fire without an account.
// Usage: node test/real-claude.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';

const top = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'oops-real-'));
const root = path.join(top, 'game');
fs.mkdirSync(root);
execFileSync('git', ['init', '-q'], { cwd: root });
const file = (name) => path.join(root, name);
fs.writeFileSync(file('app.txt'), `${Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n')}\n`);
fs.writeFileSync(file('keep.txt'), 'data\n');

const plan = [
  ['Read', { file_path: file('app.txt') }],
  ['Edit', { file_path: file('app.txt'), old_string: 'line 3\n', new_string: 'menu\n' }],
  ['Bash', { command: "sed -i 's/^line 15$/broken/' app.txt && rm keep.txt && echo junk > new.txt", description: 'Fix saving' }],
  ['Edit', { file_path: file('app.txt'), old_string: 'line 27\n', new_string: 'shop\n' }],
  ['mcp__plugin_oops_oops__oops_timeline', {}],
  ['mcp__plugin_oops_oops__oops_undo', { steps: [2] }],
  ['mcp__plugin_oops_oops__oops_show', { request: 1 }],
  ['mcp__plugin_oops_oops__oops_restore', { before: 3, files: ['app.txt'], preview: true }],
];
const results = [];

const server = http.createServer((request, response) => {
  let body = '';
  request.on('data', (chunk) => { body += chunk; });
  request.on('end', () => {
    if (!request.url.includes('/v1/messages') || request.url.includes('count_tokens')) { response.writeHead(200, { 'content-type': 'application/json' }); return response.end('{"input_tokens":1}'); }
    const { messages, tools, stream, model } = JSON.parse(body);
    const answered = messages.flatMap((message) => (Array.isArray(message.content) ? message.content : [])).filter((part) => part.type === 'tool_result');
    let block = { type: 'text', text: 'ok' };
    if (tools?.some((tool) => tool.name === 'Bash')) {
      if (answered.length) results[answered.length - 1] = JSON.stringify(answered.at(-1).content);
      const next = plan[answered.length];
      if (next) block = { type: 'tool_use', id: `toolu_${answered.length}`, name: next[0], input: next[1] };
    }
    const stop = block.type === 'tool_use' ? 'tool_use' : 'end_turn';
    const message = { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
    if (!stream) { response.writeHead(200, { 'content-type': 'application/json' }); return response.end(JSON.stringify({ ...message, content: [block], stop_reason: stop })); }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send('message_start', { message });
    send('content_block_start', { index: 0, content_block: block.type === 'text' ? { type: 'text', text: '' } : { ...block, input: {} } });
    send('content_block_delta', { index: 0, delta: block.type === 'text' ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
    send('content_block_stop', { index: 0 });
    send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } });
    send('message_stop', {});
    response.end();
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

const env = {};
for (const [name, value] of Object.entries(process.env)) if (!/^(CLAUDE|ANTHROPIC)/.test(name)) env[name] = value;
Object.assign(env, {
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ANTHROPIC_API_KEY: 'stand-in', NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1',
  CLAUDE_CONFIG_DIR: path.join(top, 'config'), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', OOPS_HOME: path.join(top, 'home'),
});
const child = spawn('claude', ['-p', 'Fix saving in my game', '--plugin-dir', path.resolve(import.meta.dirname, '..'),
  '--allowedTools', 'Bash,Edit,Read,mcp__plugin_oops_oops__oops_timeline,mcp__plugin_oops_oops__oops_undo,mcp__plugin_oops_oops__oops_show,mcp__plugin_oops_oops__oops_restore'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
child.stdout.on('data', (chunk) => { out += chunk; });
child.stderr.on('data', (chunk) => { out += chunk; });
const timer = setTimeout(() => child.kill('SIGKILL'), 90_000);
await new Promise((resolve) => child.on('close', resolve));
clearTimeout(timer);
server.close();
try {
  assert.equal(results.length, plan.length, `Claude Code stopped early: ${out}\n${results.join('\n')}`);
  console.log(JSON.parse(results[4])[0]?.text ?? results[4]);
  console.log(JSON.parse(results[5])[0]?.text ?? results[5]);
  assert.match(results[6], /\+menu/);
  assert.match(results[7], /Preview, nothing was changed\. Going back/);
  const text = fs.readFileSync(file('app.txt'), 'utf8');
  assert.match(text, /^menu$/m);
  assert.match(text, /^shop$/m);
  assert.match(text, /^line 15$/m);
  assert.equal(fs.readFileSync(file('keep.txt'), 'utf8'), 'data\n');
  assert.equal(fs.existsSync(file('new.txt')), false);
  console.log('\nPassed with the real Claude Code.');
} finally {
  fs.rmSync(top, { recursive: true, force: true });
}
