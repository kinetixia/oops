// Things a command did that putting files back can't undo, and labels that
// are safe to store and show.
import { isSecretFile } from './secrets.mjs';

/** What stunttux was asked to do. It sends system changes to a copy, so most of them never reach the real system. */
const STUNTTUX = /^\s*(?:'[^']*\/stunttux'|"[^"]*\/stunttux"|(?:[^\s'"]*\/)?stunttux)\s+([\w-]+)/;

const OUTSIDE = [
  [/\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*push\b/, 'git push: the commits stay on the server'],
  [/\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*(commit|merge|rebase|reset|tag|branch|stash|cherry-pick|am|revert)\b/, 'git $1: your git history was not changed back'],
  [/\b(npm|pnpm|yarn|bun|cargo|twine|gem)\s+(publish|upload|push)\b/, '$1 $2: the package stays published'],
  [/\b(npm|pnpm|yarn|bun|pip3?|uv|poetry|bundle|composer|cargo|go|brew|apt|apt-get)\s+(install|i|ci|add|remove|uninstall|update|upgrade|get|sync)\b/, '$1 $2: installed packages were not changed back'],
  [/\b(psql|mysql|mariadb|sqlite3|mongosh?|redis-cli)\b/, '$1: the database was not changed back'],
  [/\b(migrate|migration|db:\w+|prisma\s+(db|migrate)|alembic|supabase\s+db)\b/, 'a database migration was not changed back'],
  [/\b(vercel|netlify|flyctl|fly|heroku|wrangler|firebase|railway|kubectl|terraform|pulumi|ansible-playbook|serverless)\b/, '$1: the deployment or server was not changed back'],
  [/\b(aws|gcloud|az|gh|glab)\s+\w+/, '$1: nothing online was changed back'],
  [/\bcurl\b[^|;&]*(\s-X\s*(POST|PUT|PATCH|DELETE)|\s--request\s*(POST|PUT|PATCH|DELETE)|\s-d\b|\s--data|\s-F\b|\s-T\b)/i, 'curl: the request that was sent stays sent'],
  [/\b(docker|podman)\s+(compose\s+)?(run|up|down|rm|rmi|push|build|volume|system)\b/, '$1 $3: containers and volumes were not changed back'],
  [/\b(ssh|scp|rsync|sftp)\b/, '$1: the other machine was not changed back'],
  [/\b(systemctl|launchctl|crontab|kill|pkill|killall)\b/, '$1: running programs were not changed back'],
];

export function outsideEffects(command) {
  const double = command.match(STUNTTUX)?.[1];
  if (double === 'apply') return ['stunttux apply: the real system was changed, and only stunttux undo takes that back'];
  if (double) return [];
  const found = new Set();
  for (const [pattern, text] of OUTSIDE) {
    const match = command.match(pattern);
    if (match) found.add(text.replace(/\$(\d)/g, (_, index) => match[index] ?? ''));
  }
  return [...found];
}

export function redact(text) {
  return String(text)
    .replace(/-----BEGIN [^-]+-----[\s\S]*?(-----END [^-]+-----|$)/g, '[secret]')
    .replace(/\b(sk|pk|rk|ghp|gho|ghs|ghu|github_pat|glpat|xox[abprs]|npm|hf|AIza|AKIA|ASIA|eyJ)[-_A-Za-z0-9.]{12,}/g, '[secret]')
    .replace(/(\b(?:bearer|basic|token)\s+)[A-Za-z0-9+/_=.-]{8,}/gi, '$1[secret]')
    .replace(/(\b[\w-]*(?:pass(?:word|wd)?|secret|token|key|auth|credentials?)[\w-]*["']?\s*[:=]\s*["']?)[^\s"'&;]+/gi, '$1[secret]')
    .replace(/(\s--?(?:password|passwd|token|secret|api-key)[ =])\S+/gi, '$1[secret]')
    .replace(/(\w+:\/\/[^\s:/@]+:)[^\s@/]+@/g, '$1[secret]@');
}

/** A command that writes to a file with secrets is stored without its text. */
export function secretTarget(command) {
  return command.split(/[\s"'=<>|&;()]+/).find((word) => word && isSecretFile(word.replaceAll('\\', '/')));
}

export const oneLine = (text, max) => {
  const flat = redact(text).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

const READ_ONLY = /^(ls|cat|head|tail|wc|pwd|echo|which|whoami|date|file|stat|du|df|tree|grep|egrep|fgrep|rg|git (status|log|diff|show|blame|rev-parse|ls-files)|node --version|npm (ls|view|--version))(\s|$)/;
/** Commands that plainly can't change a file don't need a saved step. */
export const onlyReads = (command) => READ_ONLY.test(command.trim()) && !/[;&|<>`$()\n\\]|--output|--ext-diff|--pre\b/.test(command);
