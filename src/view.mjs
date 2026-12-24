// Text for people and for Claude: diffs and the outcome of an undo.
import { isSecretFile } from './secrets.mjs';
import { isText, partsOf } from './hunks.mjs';
import { diffTrees, readBlobs } from './snapshot.mjs';

const MAX_DIFF = 60_000;
const MAX_FILE = 4 * 1048576;

const inBatches = async (items, work, size = 6) => {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...await Promise.all(items.slice(i, i + size).map(work)));
  return out;
};

/** One file as numbered parts. `before` and `after` are { data, sha }, or nothing when there is no file. */
async function diffOf(store, path, before, after) {
  const kind = !before ? 'created' : !after ? 'deleted' : 'changed';
  const base = { path, kind, parts: [] };
  if (isSecretFile(path)) return { ...base, hidden: true };
  const both = [before, after].map((side) => side ?? { data: Buffer.alloc(0) });
  if (both.some(({ data }) => data.length > MAX_FILE)) return { ...base, big: true };
  if (!both.every(({ data }) => isText(data))) return { ...base, binary: true };
  let room = MAX_DIFF;
  let cut = false;
  const parts = [];
  for (const { n, line, text } of await partsOf(store, ...both)) {
    if (room <= 0) { cut = true; break; }
    parts.push({ n, line, text: text.slice(0, room) });
    if (text.length > room) cut = true;
    room -= text.length;
  }
  return { ...base, parts, ...(cut && { cut }) };
}

async function diffsOf(store, files, limit) {
  const some = files.slice(0, limit);
  const blobs = await readBlobs(store, some.flatMap(([, { before, after }]) => [before?.sha, after?.sha]).filter(Boolean));
  const side = (entry) => entry && { sha: entry.sha, data: blobs.get(entry.sha) ?? Buffer.alloc(0) };
  return inBatches(some, ([path, { before, after }]) => diffOf(store, path, side(before), side(after)));
}

/** What a step changed, file by file. Files with `split` can be undone part by part. */
export async function stepDiffs(store, step, limit = 40) {
  const files = new Map();
  for (const { files: list } of step.commits) {
    for (const file of list) {
      const known = files.get(file.path);
      files.set(file.path, { before: known ? known.before : file.before, after: file.after, times: (known?.times ?? 0) + 1 });
    }
  }
  const diffs = await diffsOf(store, [...files], limit);
  for (const diff of diffs) {
    const { before, after, times } = files.get(diff.path);
    if (before && after && times === 1 && diff.parts.length > 1 && !diff.cut) diff.split = true;
    const gone = (step.state === 'partly' ? step.gone ?? [] : []).filter((item) => item.files.includes(diff.path));
    if (gone.some((item) => !item.parts)) diff.gone = true;
    for (const part of diff.parts) if (diff.gone || gone.some((item) => item.parts?.includes(part.n))) part.gone = true;
  }
  return diffs;
}

/** What several steps changed together, from before the first to after the last of them. */
export async function totalDiffs(store, steps, chosen, limit = 60) {
  const place = (step, entry) => step.order.get(entry.commit);
  const entries = chosen.flatMap((step) => step.commits.map((entry) => ({ entry, at: place(step, entry) }))).sort((a, b) => a.at - b.at);
  const [first, last] = [entries[0], entries.at(-1)];
  const names = new Set(chosen.flatMap((step) => step.files));
  const files = (await diffTrees(store, first.entry.parent, last.entry.commit)).filter((file) => names.has(file.path));
  const others = steps.filter((step) => !chosen.includes(step) && step.commits.some((entry) => place(step, entry) > first.at && place(step, entry) < last.at
    && entry.files.some((file) => names.has(file.path))));
  return { diffs: await diffsOf(store, files.map((file) => [file.path, file]), limit), count: files.length, others };
}

/** What an undo would change, from the contents worked out by the plan. */
export const planDiffs = (store, contents, limit = 40) => inBatches([...contents].slice(0, limit), ([path, { before, after }]) => (
  diffOf(store, path, before && { data: before }, after && { data: after })));

export function diffText(diffs) {
  return diffs.map((file) => {
    const title = `--- ${file.path} (${file.kind}${file.gone ? ', already undone' : ''})`;
    if (file.hidden) return `${title}\n[may hold secrets, contents not shown]`;
    if (file.binary) return `${title}\n[not a text file]`;
    if (file.big) return `${title}\n[too large to show]`;
    const parts = file.parts.map((part) => `@@ ${file.split ? `part ${part.n}, ` : ''}line ${part.line}${part.gone && !file.gone ? ', already undone' : ''} @@\n${part.text}`);
    return [title, ...parts, ...(file.cut ? ['[cut, the file has more changes]'] : [])].join('\n');
  }).join('\n');
}

const list = (items, max = 25) => (items.length > max ? [...items.slice(0, max), `and ${items.length - max} more`] : items);
const name = (step) => `step ${step.n} (${step.yours && !step.switched ? "the user's own change" : step.label})`;
const branchText = (report) => (report.branches?.length ? [`The project is on the git branch ${report.branches[0].now} now. Made on another branch: ${report.branches.map((step) => `step ${step.n} on ${step.branch}`).join(', ')}.`] : []);

export function reportText(report) {
  const out = [];
  const parts = report.only && `part ${report.only.parts.join(', ')} of ${report.only.path} in `;
  const steps = `${parts ?? ''}${list(report.steps.map(name)).join(', ')}`;
  if (report.before) return restoreText(report);
  if (report.stopped) {
    out.push(`Nothing was undone. ${report.conflicts.length === 1 ? 'One file is' : `${report.conflicts.length} files are`} in the way:`);
    for (const conflict of report.conflicts) {
      const blocked = list(conflict.blockedBy.map(name), 12).join(', ');
      out.push(`- ${conflict.path}: ${conflict.why}${blocked ? `, by ${blocked}` : ''}`);
    }
    out.push('Ways on: with_later=true also undoes the steps named above. skip_conflicts=true undoes the rest and leaves these files as they are.');
    if (report.conflicts.some((conflict) => conflict.blockedBy.some((step) => step.yours))) out.push("One of them is the user's own work. Ask the user before undoing it.");
    out.push(...branchText(report));
    return out.join('\n');
  }
  if (report.nothing) return [`Nothing to change: the files already look as if ${steps} never happened.`, ...branchText(report)].join('\n');
  out.push(report.preview ? `Preview, nothing was changed. Undoing ${steps} would touch:` : `Undone: ${steps}.`);
  for (const line of list(report.files.map((file) => `- ${file.path}: ${file.what}`))) out.push(line);
  if (report.alsoUndone.length) out.push(`Also undone, because they changed the same lines: ${report.alsoUndone.map(name).join(', ')}.`);
  if (report.conflicts.length) out.push(`Left as they are: ${report.conflicts.map((conflict) => `${conflict.path} (${conflict.why})`).join(', ')}.`);
  out.push(...closing(report));
  return out.join('\n');
}

function closing(report) {
  const out = [];
  if (report.done) out.push(`Checked on disk: ${report.checked} of ${report.checked} files match. This is step ${report.step}, undo that step to bring everything back.`);
  if (report.untouched?.length) out.push(`Too large to be remembered, so these stay as they are even if the steps changed them: ${list(report.untouched, 8).join(', ')}.`);
  if (report.leftovers?.length) {
    out.push('Still used elsewhere, needs a look (found by reading text, so it can be wrong):');
    for (const item of report.leftovers) out.push(`- ${item.name} from ${item.from}: ${item.uses.map((use) => `${use.file}:${use.line}`).join(', ')}`);
  }
  if (report.notRestored.length) out.push(`Files are not everything. These stay as they are: ${report.notRestored.join('; ')}.`);
  return [...out, ...branchText(report)];
}

function restoreText(report) {
  const when = `before ${name(report.before)}`;
  const own = report.own.map((step) => `step ${step.n} (${step.files.slice(0, 5).join(', ')})`).join(', ');
  if (report.nothing) return `Nothing to change: the files already are as they were ${when}.`;
  if (report.stopped) return `Nothing was changed. Going back to ${when} would also take back the user's own work: ${own}. Ask the user first. If they agree, use with_own=true. To keep their work, use oops_undo with since=${report.before.n}.`;
  const out = [report.preview ? `Preview, nothing was changed. Going back to ${when} would touch:` : `The files are back as they were ${when}:`];
  for (const line of list(report.files.map((file) => `- ${file.path}: ${file.what}`))) out.push(line);
  if (own) out.push(`This ${report.preview ? 'would take' : 'took'} back the user's own work too: ${own}.`);
  return [...out, ...closing(report)].join('\n');
}

export function gapsText(gaps, missed = [], others = []) {
  const out = [];
  if (others.length) out.push(`Other projects changed from here, each with its own steps: ${others.join(', ')}.`);
  if (gaps.length) out.push(`Not remembered: ${list(gaps.map((gap) => `${gap.path} (${gap.why})`), 8).join(', ')}.`);
  if (missed.length) out.push(`${missed.length} moment${missed.length === 1 ? ' was' : 's were'} missed, the last one ${new Date(missed.at(-1).t).toISOString()}: ${missed.at(-1).error}`);
  return out.join('\n');
}
