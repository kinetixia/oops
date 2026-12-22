#!/usr/bin/env node
// The same history from a terminal, for when Claude isn't around.
import { settings, findRoot, openStore, withLock, readState } from '../src/store.mjs';
import { saveNow } from '../src/record.mjs';
import { loadSteps, undo, Refusal } from '../src/undo.mjs';
import { filterSteps, describeSteps } from '../src/timeline.mjs';
import { stepDiffs, diffText, reportText, gapsText } from '../src/view.mjs';
import { find } from '../src/find.mjs';
import { maintain, forgetAll, sizeOf } from '../src/maintain.mjs';
import { startUi, openInBrowser } from '../src/ui.mjs';

const HELP = `oops: undo one thing and keep the rest

  oops list [words]              remembered steps
  oops show 4                    what step 4 changed
  oops undo 4 [6 7]              undo these steps
      --preview                  only show what would change
      --with-later               also undo later steps that changed the same lines
      --skip-conflicts           leave files with overlapping changes alone
  oops find [--from 4] [--seconds 120] -- npm test
                                 find the step after which the command fails
  oops open                      the timeline in the browser, until Ctrl+C
  oops size                      where the history is and how big it is
  oops clean                     drop steps older than the limit
  oops forget --yes              delete this project's history`;

const whole = (text) => {
  if (!/^\d+$/.test(text ?? '')) throw new Refusal(`"${text ?? ''}" is not a step number.`);
  return Number(text);
};

async function main([command, ...rest]) {
  if (!command || command === 'help' || command === '--help') return console.log(HELP);
  const config = settings();
  const { root, refused } = findRoot({ projectDir: process.env.CLAUDE_PROJECT_DIR, cwd: process.cwd() });
  if (refused) throw new Refusal(refused);
  const store = await openStore(root, config);
  if (!store.exists) throw new Refusal(`Nothing has been remembered in ${root} yet.`);
  const flag = (name) => { const at = rest.indexOf(name); if (at < 0) return false; rest.splice(at, 1); return true; };
  if (command === 'list') {
    await withLock(store, () => saveNow(store));
    const { steps } = await loadSteps(store);
    const found = filterSteps(steps, { query: rest.join(' '), limit: 50 });
    console.log(found.length ? describeSteps(found) : 'No steps.');
    const gaps = gapsText(readState(store).gaps);
    if (gaps) console.log(gaps);
  } else if (command === 'show') {
    const { steps } = await loadSteps(store);
    const step = steps.find((item) => item.n === whole(rest[0]));
    if (!step) throw new Refusal(`There is no step ${rest[0]} in the history.`);
    console.log(diffText(await stepDiffs(store, step)));
  } else if (command === 'undo') {
    const options = { preview: flag('--preview'), withLater: flag('--with-later'), skipConflicts: flag('--skip-conflicts') };
    const report = await undo(store, { steps: rest.map(whole) }, options);
    console.log(reportText(report).replaceAll('with_later=true', '--with-later').replaceAll('skip_conflicts=true', '--skip-conflicts'));
    if (report.stopped) process.exitCode = 1;
  } else if (command === 'find') {
    const at = rest.indexOf('--');
    if (at < 0 || at === rest.length - 1) throw new Refusal('Say which command to try, for example: oops find -- npm test');
    const options = rest.slice(0, at);
    const value = (name) => { const index = options.indexOf(name); return index < 0 ? undefined : whole(options[index + 1]); };
    // One argument is a shell line as it is, several are kept apart by quoting.
    const words = rest.slice(at + 1);
    const line = words.length === 1 ? words[0] : words.map((word) => (/^[\w./:=@%+,-]+$/.test(word) ? word : process.platform === 'win32' ? `"${word}"` : `'${word.replaceAll("'", "'\\''")}'`)).join(' ');
    const result = await find(store, line, {
      from: value('--from'),
      timeout: (value('--seconds') ?? 120) * 1000,
      onTry: ({ what, ok, timedOut }) => console.log(`  ${what}: ${ok ? 'works' : timedOut ? 'no answer in time' : 'fails'}`),
    });
    if (!result.found) { console.log(result.message); if (result.output) console.log(result.output.trim().slice(-1500)); return; }
    console.log(`\nStep ${result.step} broke it, by ${result.who}: ${result.label}`);
    if (result.ask) console.log(`Request: "${result.ask}"`);
    console.log(`Files: ${result.files.slice(0, 20).join(', ')}`);
    if (result.unsure) console.log('It is not certain who made this change.');
    if (result.undoHelps === true) console.log(`Checked: with only step ${result.step} undone and everything else kept, the command works again.`);
    else if (result.undoHelps === false) console.log(`Undoing only step ${result.step} does not make the command work on today's files. Something later matters too.`);
    else if (result.undoHelps === null) console.log('Later steps changed the same lines, so this step can\'t be undone alone.');
    console.log(`Last output of the command:\n${result.output.trim().slice(-1500)}`);
  } else if (command === 'open') {
    const { url } = await startUi(store);
    const opened = await openInBrowser(url);
    console.log(`${opened ? 'Opened' : 'Open this address'}: ${url}\nCtrl+C closes it.`);
  } else if (command === 'size') {
    console.log(`${store.dir}\n${(sizeOf(store.dir) / 1048576).toFixed(1)} MB, steps are kept for ${config.keepDays} days`);
  } else if (command === 'clean') {
    await maintain(store);
    console.log('Cleaned.');
  } else if (command === 'forget') {
    if (!flag('--yes')) throw new Refusal(`This deletes every remembered step of ${root}. Your files stay. Add --yes to go on.`);
    await withLock(store, async () => forgetAll(store));
    console.log('The history of this project is gone.');
  } else throw new Refusal(`"${command}" is not a command.\n\n${HELP}`);
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error instanceof Refusal ? error.message : `oops could not do this: ${error.message}`);
  process.exitCode = 1;
});
