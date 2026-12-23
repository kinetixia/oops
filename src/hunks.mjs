// Compares two versions of a file line by line. A step can be taken apart into
// numbered parts, and changes on neighbouring lines can be told from each other.

import { randomBytes } from 'node:crypto';

const CONTEXT = 3;

// latin1 keeps every byte as one character, so any file comes out as it went in.
const split = (data) => { const lines = data.toString('latin1').split('\n').map((line) => `${line}\n`); const last = lines.pop().slice(0, -1); return last ? [...lines, last] : lines; };
const join = (lines) => Buffer.from(lines.join(''), 'latin1');
const shown = (line) => Buffer.from(line.replace(/\n$/, ''), 'latin1').toString('utf8');

export const isText = (buffer) => !buffer.subarray(0, 8000).includes(0);

/**
 * Changed places between two texts: lines from..to of the first become newFrom..newTo of the second.
 * A text is { data, sha }. Without a sha it is stored first.
 */
async function places(store, before, after) {
  const shas = [];
  for (const { data, sha } of [before, after]) shas.push(sha ?? (await store.git(['hash-object', '-w', '--stdin'], { input: data })).toString().trim());
  if (shas[0] === shas[1]) return [];
  const out = (await store.git(['diff', '-U0', '--text', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', ...shas])).toString('latin1');
  return readPlaces(out);
}

function readPlaces(out) {
  return [...out.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map(([, start, length = 1, newStart, newLength = 1]) => {
    // Git names the line before an empty place, everything else counts from one.
    const from = Number(start) - (Number(length) ? 1 : 0);
    const newFrom = Number(newStart) - (Number(newLength) ? 1 : 0);
    return { from, to: from + Number(length), newFrom, newTo: newFrom + Number(newLength) };
  });
}

/**
 * Follows the lines a change left behind through later commits and names the
 * commits that touched them again. Lines around them only move.
 */
export async function touchedLater(store, file, commit, before, after) {
  const regions = (await places(store, before, after)).map((place) => ({ from: place.newFrom, to: place.newTo }));
  const mark = randomBytes(12).toString('hex');
  const out = (await store.git(['log', '--first-parent', '--reverse', '-p', '-U0', '--text', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames',
    `--format=${mark}%H`, `${commit}..refs/heads/main`, '--', file])).toString('latin1');
  const hits = new Set();
  for (const chunk of out.split(mark).slice(1)) {
    const steps = readPlaces(chunk);
    for (const region of regions) {
      let [low, high] = [0, 0];
      for (const place of steps) {
        const grown = place.newTo - place.newFrom - (place.to - place.from);
        const samePoint = place.from === place.to && region.from === region.to && place.from === region.from;
        if (samePoint || (place.to > region.from && place.from < region.to)) {
          hits.add(chunk.slice(0, chunk.indexOf('\n')));
          region.from = Math.min(region.from, place.from);
          region.to = Math.max(region.to, place.to);
          high += grown;
        } else if (place.to <= region.from) { low += grown; high += grown; }
      }
      region.from += low;
      region.to += high;
    }
  }
  return hits;
}

/** The numbered parts of a change. Places with at most one line between them belong together. */
export async function partsOf(store, before, after) {
  const parts = [];
  for (const place of await places(store, before, after)) {
    const last = parts.at(-1);
    if (last && place.newFrom - last.newTo <= 1) Object.assign(last, { to: place.to, newTo: place.newTo });
    else parts.push({ ...place });
  }
  const [old, now] = [split(before.data), split(after.data)];
  let free = 0;
  return parts.map((part, index) => {
    const start = Math.max(free, part.newFrom - CONTEXT);
    const end = Math.min(parts[index + 1]?.newFrom ?? now.length, part.newTo + CONTEXT);
    free = end;
    const mark = (sign, lines) => lines.flatMap((line) => [`${sign}${shown(line)}`, ...(line.endsWith('\n') ? [] : ['\\ No newline at end of file'])]);
    const text = [
      ...mark(' ', now.slice(start, part.newFrom)),
      ...mark('-', old.slice(part.from, part.to)),
      ...mark('+', now.slice(part.newFrom, part.newTo)),
      ...mark(' ', now.slice(part.newTo, end)),
    ].join('\n');
    return { ...part, n: index + 1, line: start + 1, text };
  });
}

/** `after` with only the chosen parts put back to how they were in `before`. */
export async function withoutParts(store, before, after, numbers) {
  const parts = await partsOf(store, before, after);
  const unknown = numbers.find((n) => n > parts.length);
  if (unknown) return { unknown, count: parts.length };
  const [old, now] = [split(before.data), split(after.data)];
  const out = [];
  let at = 0;
  for (const part of parts) {
    if (!numbers.includes(part.n)) continue;
    out.push(...now.slice(at, part.newFrom), ...old.slice(part.from, part.to));
    at = part.newTo;
  }
  return { data: join([...out, ...now.slice(at)]), count: parts.length };
}

/**
 * Joins two sets of changes to the same text. Git gives up when they touch.
 * This only gives up when they overlap or when their order would be a guess.
 */
export async function mergeNeighbours(store, base, ours, theirs) {
  const all = [];
  for (const [side, version] of [ours, theirs].entries()) {
    const lines = split(version.data);
    for (const place of await places(store, base, version)) all.push({ side, ...place, lines: lines.slice(place.newFrom, place.newTo) });
  }
  all.sort((a, b) => a.from - b.from || a.to - b.to || a.side - b.side);
  const text = split(base.data);
  const out = [];
  let at = 0;
  let last;
  for (const place of all) {
    if (last && last.from === place.from && last.to === place.to) {
      if (last.lines.join('') === place.lines.join('')) continue;
      return null;
    }
    if (place.from < at) return null;
    out.push(...text.slice(at, place.from), ...place.lines);
    at = place.to;
    last = place;
  }
  out.push(...text.slice(at));
  // A last line without a line break can only stay the last one.
  if (out.slice(0, -1).some((line) => !line.endsWith('\n'))) return null;
  return join(out);
}
