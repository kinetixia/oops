// Random sessions with a known right answer: every step changes its own lines,
// so leaving a step out must give exactly the files as if it never happened.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { project } from './helper.mjs';

function dice(seed) {
  let state = seed;
  return (max) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor((state / 2147483648) * max); };
}

function replay(steps, skipped) {
  const files = new Map([0, 1, 2].map((i) => [`f${i}.txt`, Array.from({ length: 120 }, (_, line) => `f${i} line ${line}`)]));
  steps.forEach((step, index) => { if (!skipped.has(index)) step(files); });
  return new Map([...files].map(([name, text]) => [name, `${text.flat().join('\n')}\n`]));
}

const session = (seed) => {
  const roll = dice(seed);
  const free = [0, 1, 2].flatMap((file) => Array.from({ length: 24 }, (_, slot) => [file, slot * 5 + 2]));
  const steps = [];
  const count = 6 + roll(5);
  for (let i = 0; i < count; i += 1) {
    const kind = roll(5);
    if (kind === 0) { steps.push((files) => files.set(`new${i}.txt`, [`made by ${i}`])); continue; }
    const spots = Array.from({ length: 1 + roll(3) }, () => free.splice(roll(free.length), 1)[0]);
    steps.push((files) => {
      for (const [file, line] of spots) {
        const text = files.get(`f${file}.txt`);
        text[line] = kind === 1 ? [] : kind === 2 ? [text[line], `added by ${i}`, `also by ${i}`] : `changed by ${i}`;
      }
    });
  }
  return { roll, steps };
};

const write = (p, files) => {
  for (const name of fs.readdirSync(p.root)) if (name.endsWith('.txt') && !files.has(name)) fs.rmSync(p.file(name));
  for (const [name, text] of files) if (!p.has(name) || p.read(name) !== text) p.write(name, text);
};
const read = (p) => new Map(fs.readdirSync(p.root).filter((name) => name.endsWith('.txt')).sort().map((name) => [name, p.read(name)]));
const sorted = (files) => new Map([...files].sort(([a], [b]) => (a < b ? -1 : 1)));

for (const seed of Array.from({ length: Number(process.env.OOPS_SEEDS ?? 12) }, (_, i) => i + 1 + Number(process.env.OOPS_FIRST ?? 0))) {
  test(`random session ${seed}`, async (t) => {
    const { roll, steps } = session(seed);
    const p = await project(t);
    write(p, replay(steps, new Set(steps.keys())));
    await p.start();
    for (let i = 0; i < steps.length; i += 1) {
      const later = new Set([...steps.keys()].filter((index) => index > i));
      await p.tool('Bash', { command: `step ${i}` }, () => write(p, replay(steps, later)));
    }
    const full = read(p);
    const saved = await p.steps();
    assert.equal(saved.length, steps.length);
    const drop = new Set([...steps.keys()].filter(() => roll(3) === 0));
    if (!drop.size) drop.add(roll(steps.length));
    const result = await p.undo({ steps: [...drop].map((index) => saved[index].n) });
    assert.equal(result.done, true, JSON.stringify(result.conflicts));
    assert.deepEqual(read(p), sorted(replay(steps, drop)));
    await p.undo({ steps: [result.step] });
    assert.deepEqual(read(p), full);
  });
}
