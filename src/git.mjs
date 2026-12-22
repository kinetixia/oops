// Every git call goes through here. The user's own git settings and variables
// are kept out, so a hook, filter or alias of theirs can never run or change
// what gets stored.
import { spawn } from 'node:child_process';
import { devNull } from 'node:os';

function cleanEnv(extra) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.toUpperCase().startsWith('GIT_')) env[key] = value;
  }
  return {
    ...env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: devNull,
    GIT_ATTR_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_LITERAL_PATHSPECS: '1',
    GIT_AUTHOR_NAME: 'oops',
    GIT_AUTHOR_EMAIL: 'oops@localhost',
    GIT_COMMITTER_NAME: 'oops',
    GIT_COMMITTER_EMAIL: 'oops@localhost',
    LC_ALL: 'C',
    ...extra,
  };
}

export class GitError extends Error {
  constructor(args, code, stderr) {
    super(`git ${args[0]} failed (${code}): ${stderr.trim().slice(0, 400)}`);
    this.code = code;
  }
}

/** Runs git and returns stdout as a Buffer. */
export function git(args, { cwd, env, input, timeout = 60_000, okCodes = [0] } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, env: cleanEnv(env), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [];
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeout);
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => { if (err.length < 8000) err += chunk; });
    child.stdin.on('error', () => {});
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new GitError(args, 'timeout', `no answer after ${timeout} ms`));
      if (!okCodes.includes(code)) return reject(new GitError(args, code, err));
      const buffer = Buffer.concat(out);
      buffer.exitCode = code;
      resolve(buffer);
    });
    child.stdin.end(input ?? '');
  });
}

export const splitZ = (buffer) => buffer.toString('utf8').split('\0').filter((part) => part !== '');
