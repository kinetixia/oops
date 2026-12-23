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

// Harder sessions: changes sit on neighbouring lines and files get new names on the way.
// The undo may refuse here, but when it goes through the result has to be exact.
const crowded = (seed) => {
  const roll = dice(seed * 7919);
  const free = [0, 1].flatMap((file) => Array.from({ length: 30 }, (_, line) => [file, line + 20]));
  const steps = Array.from({ length: 6 + roll(6) }, (_, i) => {
    const kind = roll(6);
    if (kind === 5) { const file = roll(2); return (files) => { files[file].name = `moved-${i}/f${file}.txt`; }; }
    const spots = Array.from({ length: 1 + roll(3) }, () => free.splice(roll(free.length), 1)[0]);
    return (files) => {
      for (const [file, line] of spots) {
        const { text } = files[file];
        text[line] = kind === 1 ? [] : kind === 2 ? [text[line], `added by ${i}`] : kind === 3 ? [`before by ${i}`, text[line]] : `changed by ${i}`;
      }
    };
  });
  return { roll, steps };
};
const played = (steps, skipped) => {
  const files = [0, 1].map((i) => ({ name: `f${i}.txt`, text: Array.from({ length: 70 }, (_, line) => `f${i} line ${line}`) }));
  steps.forEach((step, index) => { if (!skipped.has(index)) step(files); });
  return new Map(files.map(({ name, text }) => [name, `${text.flat().join('\n')}\n`]).sort());
};
const readAll = (p) => new Map(fs.readdirSync(p.root, { recursive: true }).filter((name) => name.endsWith('.txt')).map((name) => name.replaceAll('\\', '/')).sort().map((name) => [name, p.read(name)]));

let exact = 0;
const harder = Array.from({ length: Number(process.env.OOPS_SEEDS ?? 12) }, (_, i) => i + 1 + Number(process.env.OOPS_FIRST ?? 0));
for (const seed of harder) {
  test(`crowded session ${seed}`, async (t) => {
    const { roll, steps } = crowded(seed);
    const p = await project(t);
    const put = (files) => {
      for (const name of readAll(p).keys()) if (!files.has(name)) fs.rmSync(p.file(name));
      for (const [name, text] of files) if (!p.has(name) || p.read(name) !== text) p.write(name, text);
    };
    put(played(steps, new Set(steps.keys())));
    await p.start();
    for (let i = 0; i < steps.length; i += 1) await p.tool('Bash', { command: `step ${i}` }, () => put(played(steps, new Set([...steps.keys()].filter((index) => index > i)))));
    const full = readAll(p);
    const saved = await p.steps();
    const drop = new Set([...steps.keys()].filter(() => roll(4) === 0));
    if (!drop.size) drop.add(roll(steps.length));
    const result = await p.undo({ steps: [...drop].map((index) => saved.find((step) => step.label === `step ${index}`).n) });
    if (!result.done) { assert.equal(result.stopped, true); assert.deepEqual(readAll(p), full); return; }
    exact += 1;
    assert.deepEqual(readAll(p), played(steps, drop));
    await p.undo({ steps: [result.step] });
    assert.deepEqual(readAll(p), full);
  });
}
test('most crowded sessions go through', () => assert.ok(exact > harder.length / 2, `${exact} of ${harder.length}`));
