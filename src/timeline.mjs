// Reads the history back as a list of steps.
import { randomBytes } from 'node:crypto';
import { parseRaw } from './snapshot.mjs';

export async function readSteps(store) {
  if (!store.exists) return { steps: [], start: null };
  // File names may hold any character, so the separators have to be unguessable.
  const mark = randomBytes(12).toString('hex');
  const out = (await store.git([
    'log', '--first-parent', '--reverse', '--raw', '--no-abbrev', '--no-renames', '-z', `--format=${mark}%H%x02%T%x02%P%x02%B${mark}`,
  ], { okCodes: [0, 128] })).toString('utf8');
  const steps = new Map();
  let start = null;
  const chunks = out.split(mark).slice(1);
  for (let i = 0; i < chunks.length; i += 2) {
    const [commit, tree, parents, body] = chunks[i].split('\u0002');
    let meta;
    try { meta = JSON.parse(body); } catch { meta = {}; }
    if (!start) { start = { commit, tree, t: meta.t }; continue; }
    const files = parseRaw(chunks[i + 1].replace(/^[\n\0]+/, '').split('\0').filter(Boolean));
    let step = steps.get(meta.n);
    if (!step) {
      step = { ...meta, commits: [], state: 'active' };
      delete step.v;
      steps.set(meta.n, step);
    }
    step.unsure ||= meta.unsure;
    step.last = meta.t;
    step.commits.push({ commit, tree, parent: parents.split(' ')[0], files });
  }
  const list = [...steps.values()];
  markUndone(list);
  for (const step of list) step.files = [...new Set(step.commits.flatMap((entry) => entry.files.map((file) => file.path)))];
  return { steps: list, start };
}

/** Later undos win, and undoing an undo brings its steps back. */
export function markUndone(steps) {
  const byNumber = new Map(steps.map((step) => [step.n, step]));
  for (const step of [...steps].reverse()) {
    if (!step.undoes || step.state === 'undone') continue;
    for (const target of step.undoes) {
      const found = byNumber.get(target.n);
      if (!found || found.state === 'undone') continue;
      found.state = target.partly ? 'partly' : 'undone';
      if (target.files) (found.gone ??= []).push({ by: step.n, files: target.files, ...(target.parts && { parts: target.parts }) });
    }
  }
}

const plain = (text) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l');

export function filterSteps(steps, { query, file, request, session, limit } = {}) {
  let found = steps;
  if (request) found = found.filter((step) => step.r === request);
  if (session) found = found.filter((step) => step.session === session);
  if (file) found = found.filter((step) => step.files.some((name) => name === file || name.startsWith(`${file.replace(/\/$/, '')}/`) || name.endsWith(`/${file}`)));
  if (query) {
    const words = plain(query).split(/\s+/).filter(Boolean);
    found = found.filter((step) => {
      const text = plain([step.label, step.detail, step.ask, step.agent, ...step.files].filter(Boolean).join(' '));
      return words.some((word) => text.includes(word));
    });
  }
  return limit ? found.slice(-limit) : found;
}

const WHO = { claude: 'Claude', subagent: 'subagent', you: 'the user', oops: 'oops' };
export const whoText = (step) => (step.who === 'subagent' && step.agent ? `subagent ${step.agent}` : WHO[step.who] ?? step.who);

export function describeSteps(steps, branch) {
  const lines = [];
  let request;
  for (const step of steps) {
    if (step.r !== request) {
      request = step.r;
      lines.push(request ? `Request ${request}: "${step.ask}"` : 'Outside a request:');
    }
    const files = step.files.length > 6 ? `${step.files.slice(0, 6).join(', ')} and ${step.files.length - 6} more` : step.files.join(', ');
    const notes = [
      step.state === 'undone' && 'already undone',
      step.state === 'partly' && 'partly undone',
      step.branch && branch && step.branch !== branch && `on the git branch ${step.branch}`,
      step.unsure && 'not certain who changed it',
      step.effects && `also: ${step.effects.join('; ')}`,
    ].filter(Boolean);
    lines.push(`  step ${step.n} [${whoText(step)}, ${new Date(step.t).toLocaleString('sv-SE')}] ${step.label} -> ${files}${notes.length ? ` (${notes.join('; ')})` : ''}`);
  }
  return lines.join('\n');
}
