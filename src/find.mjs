// Finds the step that broke something. Works in a copy, so the project stays untouched.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { splitZ } from './git.mjs';
import { head } from './snapshot.mjs';
import { saveNow } from './record.mjs';
import { readState, withLock } from './store.mjs';
import { loadSteps, treeWithout, tempRoot, Refusal } from './undo.mjs';
import { whoText } from './timeline.mjs';

function run(command, cwd, timeout) {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: true, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let timedOut = false;
    const keep = (chunk) => { output = (output + chunk).slice(-4000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const stop = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeout);
    child.on('error', (error) => { clearTimeout(timer); resolve({ ok: false, code: null, output: String(error.message) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0 && !timedOut, code, timedOut, output }); });
  });
}

/**
 * Runs `command` on saved states until the first failing one is known.
 * Exit code 0 means it works.
 */
export async function find(store, command, { from, timeout = 120_000, onTry = () => {} } = {}) {
  if (!store.exists) throw new Refusal('Nothing has been remembered in this project yet.');
  const { steps, start, now } = await withLock(store, async () => {
    await saveNow(store, readState(store));
    return { ...(await loadSteps(store)), now: await head(store) };
  });
  const states = steps
    .flatMap((step) => step.commits.map((entry) => ({ step, tree: entry.tree, at: step.order.get(entry.commit) })))
    .sort((a, b) => a.at - b.at);
  let first = { step: null, tree: start.tree };
  let list = states;
  if (from !== undefined) {
    const index = states.findIndex((state) => state.step.n === from);
    if (index < 0) throw new Refusal(`There is no step ${from} in the history.`);
    first = index ? states[index - 1] : first;
    list = states.slice(index);
  }
  if (!list.length) throw new Refusal('There are no steps to search yet.');

  const dir = fs.mkdtempSync(path.join(tempRoot(), 'oops-find-'));
  const env = { GIT_WORK_TREE: dir, GIT_INDEX_FILE: path.join(store.dir, `find.${process.pid}.index`) };
  let tries = 0;
  const linked = [];
  try {
    const folders = splitZ(await store.git(['ls-files', '-z', '-o', '-i', '--exclude-standard', '--directory'])).filter((name) => name.endsWith('/'));
    const test = async (tree, what) => {
      await store.git(['read-tree', '--reset', '-u', tree], { env, cwd: dir });
      // Installed packages and other ignored folders are shared with the project.
      for (const folder of folders) {
        const target = path.join(dir, folder.slice(0, -1));
        if (fs.existsSync(target)) continue;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.symlinkSync(path.join(store.root, folder.slice(0, -1)), target, 'junction');
        linked.push(target);
      }
      tries += 1;
      const outcome = await run(command, dir, timeout);
      onTry({ ...outcome, what, tries });
      return outcome;
    };
    const current = await test(now.tree, 'now');
    if (current.ok) return { found: false, tries, reason: 'works', message: 'The command works on the current files, so there is nothing to look for.' };
    const oldest = await test(first.tree, 'before the first step');
    if (!oldest.ok) {
      return { found: false, tries, reason: 'always', output: oldest.output, message: 'The command already failed before the first remembered step, so none of these steps started it. It may also need something the copy does not have.' };
    }
    let good = -1;
    let bad = list.length - 1;
    while (bad - good > 1) {
      const middle = (good + bad) >> 1;
      if ((await test(list[middle].tree, `step ${list[middle].step.n}`)).ok) good = middle; else bad = middle;
    }
    const culprit = list[bad];
    const before = good < 0 ? first : list[good];
    const again = [await test(before.tree, 'check before'), await test(culprit.tree, `check step ${culprit.step.n}`)];
    if (!again[0].ok || again[1].ok) {
      return { found: false, tries, reason: 'flaky', message: 'The command gives different results on the same files, so the step can\'t be named with certainty.' };
    }
    const { step } = culprit;
    const result = { found: true, tries, step: step.n, label: step.label, who: whoText(step), files: step.files, ask: step.ask, unsure: step.unsure, output: again[1].output };
    if (step.state === 'active') {
      const without = await treeWithout(store, [step], steps);
      result.undoHelps = without ? (await test(without, `without step ${step.n}`)).ok : null;
    }
    return result;
  } finally {
    for (const link of linked) try { fs.unlinkSync(link); } catch { /* the command removed it */ }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    fs.rmSync(env.GIT_INDEX_FILE, { force: true });
  }
}
