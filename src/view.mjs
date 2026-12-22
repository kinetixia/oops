// Text for people and for Claude: diffs and the outcome of an undo.
import { isSecretFile } from './secrets.mjs';

const MAX_DIFF = 60_000;
const DIFF = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '-U3'];
const body = (text) => { const at = text.indexOf('\n@@'); return at < 0 ? '' : text.slice(at + 1); };

async function diffOf(store, path, before, after) {
  if (isSecretFile(path)) return { path, hidden: true, text: '' };
  if (!before && !after) return { path, text: '' };
  const empty = (await store.git(['hash-object', '-w', '--stdin'], { input: '' })).toString().trim();
  const raw = (await store.git(['diff', ...DIFF, before ?? empty, after ?? empty])).toString('utf8');
  if (/^Binary files /m.test(raw) && !raw.includes('\n@@')) return { path, binary: true, text: '' };
  const text = body(raw);
  return text.length > MAX_DIFF ? { path, text: text.slice(0, MAX_DIFF), cut: true } : { path, text };
}

const inBatches = async (items, work, size = 6) => {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...await Promise.all(items.slice(i, i + size).map(work)));
  return out;
};

/** What a step changed, file by file. */
export async function stepDiffs(store, step, limit = 40) {
  const files = new Map();
  for (const { files: list } of step.commits) {
    for (const file of list) {
      const known = files.get(file.path);
      files.set(file.path, { before: known ? known.before : file.before, after: file.after });
    }
  }
  return inBatches([...files].slice(0, limit), async ([path, { before, after }]) => ({
    ...await diffOf(store, path, before?.sha, after?.sha),
    kind: !before ? 'created' : !after ? 'deleted' : 'changed',
  }));
}

/** What an undo would change, from the contents worked out by the plan. */
export async function planDiffs(store, contents, limit = 40) {
  const blob = async (data) => (data ? (await store.git(['hash-object', '-w', '--stdin'], { input: data })).toString().trim() : undefined);
  return inBatches([...contents].slice(0, limit), async ([path, { before, after }]) => ({
    ...await diffOf(store, path, await blob(before), await blob(after)),
    kind: !before ? 'created' : !after ? 'deleted' : 'changed',
  }));
}

export function diffText(diffs) {
  return diffs.map((file) => {
    const title = `--- ${file.path} (${file.kind})`;
    if (file.hidden) return `${title}\n[may hold secrets, contents not shown]`;
    if (file.binary) return `${title}\n[not a text file]`;
    return `${title}\n${file.text}${file.cut ? '\n[cut, the file has more changes]' : ''}`;
  }).join('\n');
}

const list = (items, max = 25) => (items.length > max ? [...items.slice(0, max), `and ${items.length - max} more`] : items);
const name = (step) => `step ${step.n} (${step.yours ? "the user's own change" : step.label})`;

export function reportText(report) {
  const out = [];
  const steps = report.steps.map(name).join(', ');
  if (report.stopped) {
    out.push(`Nothing was undone. ${report.conflicts.length === 1 ? 'One file is' : `${report.conflicts.length} files are`} in the way:`);
    for (const conflict of report.conflicts) {
      const blocked = conflict.blockedBy.map(name).join(', ');
      out.push(`- ${conflict.path}: ${conflict.why}${blocked ? `, by ${blocked}` : ''}`);
    }
    out.push('Ways on: with_later=true also undoes the steps named above. skip_conflicts=true undoes the rest and leaves these files as they are.');
    if (report.conflicts.some((conflict) => conflict.blockedBy.some((step) => step.yours))) out.push("One of them is the user's own work. Ask the user before undoing it.");
    return out.join('\n');
  }
  if (report.nothing) return `Nothing to change: the files already look as if ${steps} never happened.`;
  out.push(report.preview ? `Preview, nothing was changed. Undoing ${steps} would touch:` : `Undone: ${steps}.`);
  for (const line of list(report.files.map((file) => `- ${file.path}: ${file.what}`))) out.push(line);
  if (report.alsoUndone.length) out.push(`Also undone, because they changed the same lines: ${report.alsoUndone.map(name).join(', ')}.`);
  if (report.conflicts.length) out.push(`Left as they are: ${report.conflicts.map((conflict) => `${conflict.path} (${conflict.why})`).join(', ')}.`);
  if (report.done) out.push(`Checked on disk: ${report.checked} of ${report.checked} files match. This undo is step ${report.step}, undo that step to bring everything back.`);
  if (report.leftovers?.length) {
    out.push('Still used elsewhere, needs a look (found by reading text, so it can be wrong):');
    for (const item of report.leftovers) out.push(`- ${item.name} from ${item.from}: ${item.uses.map((use) => `${use.file}:${use.line}`).join(', ')}`);
  }
  if (report.notRestored.length) out.push(`Files are not everything. These stay as they are: ${report.notRestored.join('; ')}.`);
  return out.join('\n');
}

export function gapsText(gaps, missed = []) {
  const out = [];
  if (gaps.length) out.push(`Not remembered: ${list(gaps.map((gap) => `${gap.path} (${gap.why})`), 8).join(', ')}.`);
  if (missed.length) out.push(`${missed.length} moment${missed.length === 1 ? ' was' : 's were'} missed, the last one ${new Date(missed.at(-1).t).toISOString()}: ${missed.at(-1).error}`);
  return out.join('\n');
}
