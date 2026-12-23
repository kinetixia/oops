const key = location.hash.slice(1);
const pl = (navigator.language || '').toLowerCase().startsWith('pl');
const T = pl ? {
  search: 'Szukaj kroków', whole: 'Wybierz wszystkie kroki tego polecenia', edited: (name) => `Zmiana w ${name}`, undid: (n) => `Cofnięto krok ${n}`,
  effect: (text) => (text.includes(':') ? text.split(':')[0] : 'migracja bazy danych'), you: 'Twoja zmiana', claude: 'Claude', oops: 'oops', unknown: 'nie wiadomo kto', outside: 'Poza poleceniem',
  empty: 'Nic tu jeszcze nie ma. Poproś Claude o jakąś zmianę, a pojawi się na tej liście.', noMatch: 'Żaden krok nie pasuje.',
  pick: 'Wybierz krok z lewej strony. Zobaczysz, co zmienił i co się stanie, gdy go cofniesz.', step: 'Krok', steps: 'Kroki',
  undo: 'Cofnij ten krok', undoMany: (n) => `Cofnij wybrane kroki (${n})`, back: 'Przywróć', backMany: (n) => `Przywróć wszystkie cofnięte razem (${n})`, list: 'Wróć do listy',
  would: 'Co zmieni cofnięcie', did: 'Co zmienił ten krok', unsure: 'Nie ma pewności, kto to zmienił. W tym samym czasie działało coś jeszcze.',
  stays: 'Tego cofnięcie nie zmieni:', blocked: 'Późniejsze zmiany dotyczą tych samych miejsc:', by: 'przeszkadza', yours: 'Twoja własna zmiana',
  later: (n) => `Cofnij też: ${n}`, skip: 'Cofnij resztę, te pliki zostaw', nothing: 'Pliki wyglądają już tak, jakby tego kroku nie było.',
  undone: 'Ten krok jest cofnięty.', left: 'Kod dalej używa czegoś, co właśnie zniknęło. Sprawdź te miejsca:', done: (n) => `Cofnięte. Sprawdzone na dysku: ${n}.`,
  secret: 'Ten plik może zawierać hasła, więc jego treść jest ukryta.', binary: 'To nie jest plik tekstowy.', cut: 'Dalsza część jest ucięta.', same: 'Treść się nie zmieniła.',
  big: 'Ten plik jest za duży, żeby go tu pokazać.', onlyPart: 'Cofnij tylko ten fragment', onlyFile: 'Cofnij tylko ten plik', partGone: 'Ten fragment jest już cofnięty.',
  line: 'wiersz', switched: (name) => `Przejście na gałąź ${name}`, went: (n) => `Powrót do stanu sprzed kroku ${n}`, partOf: (n) => `Cofnięto część kroku ${n}`, onBranch: (name) => `gałąź ${name}`,
  goBack: 'Wróć do stanu sprzed tego kroku', goBackTitle: (n) => `Powrót do stanu sprzed kroku ${n}`, goBackText: 'Pliki będą dokładnie takie, jak tuż przed tym krokiem. Późniejsze zmiany znikną, ale ten powrót też da się cofnąć.',
  goBackDo: 'Wróć', goBackOwn: 'Wróć, moje zmiany też zabierz', own: 'Zniknie też Twoja własna praca:', cancel: 'Nie teraz', alreadyThere: 'Pliki są już takie jak przed tym krokiem.', went2: (n) => `Gotowe. Sprawdzone na dysku: ${n}.`,
  created: 'nowy plik', deleted: 'usunięty', changed: '', willCreate: 'wróci', willDelete: 'zniknie', gaps: 'Tego oops nie zapamiętuje:', pickBox: (n) => `Zaznacz krok ${n}`, more: (n) => `i ${n} więcej`,
} : {
  search: 'Search steps', whole: 'Choose every step of this request', edited: (name) => `Edited ${name}`, undid: (n) => `Undid step ${n}`,
  effect: (text) => text, you: 'Your change', claude: 'Claude', oops: 'oops', unknown: 'not known who', outside: 'Outside a request',
  empty: 'Nothing here yet. Ask Claude to change something and it will show up in this list.', noMatch: 'No step matches.',
  pick: 'Choose a step on the left to see what it changed and what undoing it would do.', step: 'Step', steps: 'Steps',
  undo: 'Undo this step', undoMany: (n) => `Undo chosen steps (${n})`, back: 'Bring it back', backMany: (n) => `Bring back all undone together (${n})`, list: 'Back to the list',
  would: 'What undoing changes', did: 'What this step changed', unsure: 'It is not certain who changed this. Something else was running at the same time.',
  stays: 'Undoing does not change this:', blocked: 'Later changes touch the same places:', by: 'in the way', yours: 'your own change',
  later: (n) => `Also undo ${n}`, skip: 'Undo the rest, leave these files', nothing: 'The files already look as if this step never happened.',
  undone: 'This step is undone.', left: 'Code still uses something that is now gone. Look at these places:', done: (n) => `Undone. Checked on disk: ${n}.`,
  secret: 'This file may hold passwords, so its contents are hidden.', binary: 'This is not a text file.', cut: 'The rest is cut off.', same: 'The contents did not change.',
  big: 'This file is too large to show here.', onlyPart: 'Undo only this part', onlyFile: 'Undo only this file', partGone: 'This part is already undone.',
  line: 'line', switched: (name) => `Switched to the branch ${name}`, went: (n) => `Went back to before step ${n}`, partOf: (n) => `Undid part of step ${n}`, onBranch: (name) => `branch ${name}`,
  goBack: 'Go back to before this step', goBackTitle: (n) => `Go back to before step ${n}`, goBackText: 'The files will be exactly as they were just before this step. Later changes go away, but going back can be undone too.',
  goBackDo: 'Go back', goBackOwn: 'Go back, take my changes too', own: 'Your own work goes away too:', cancel: 'Not now', alreadyThere: 'The files already are as they were before this step.', went2: (n) => `Done. Checked on disk: ${n}.`,
  created: 'new file', deleted: 'deleted', changed: '', willCreate: 'comes back', willDelete: 'goes away', gaps: 'oops does not remember:', pickBox: (n) => `Choose step ${n}`, more: (n) => `and ${n} more`,
};
document.documentElement.lang = pl ? 'pl' : 'en';
for (const node of document.querySelectorAll('[data-t]')) node.textContent = T[node.dataset.t];

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
  return node;
};
const search = $('search');
search.placeholder = T.search;

async function api(path, body) {
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-oops-key': key, ...(body && { 'content-type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

let data = { steps: [] };
let stamp = '';
let chosen = new Set();
let fresh = new Set();
let turn = 0;

const plain = (text) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replaceAll('ł', 'l');
const who = (step) => (step.who === 'subagent' ? step.whoText : T[step.who] ?? step.who);
const label = (step) => {
  if (step.switched) return T.switched(step.switched.to);
  if (step.who === 'you') return T.you;
  if (step.kind === 'restore') return T.went(step.before);
  if (step.kind === 'undo') return (step.undoes.length === 1 && step.undoes[0].partly ? T.partOf : T.undid)(step.undoes.map((target) => target.n).sort((a, b) => a - b).join(', '));
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(step.tool)) return T.edited(step.files[0].split('/').pop());
  return step.label;
};
const time = (t) => new Date(t).toLocaleString(pl ? 'pl' : undefined, { dateStyle: 'medium', timeStyle: 'short' });

// Two uneven strokes, a little different for every step, as a hand would draw them.
function pen(seed) {
  const wobble = (n) => ((Math.sin(seed * 12.9 + n * 78.2) * 43758.5) % 1) * 5;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'pen');
  svg.setAttribute('viewBox', '0 0 100 48');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  for (const [y1, y2] of [[15 + wobble(1), 10 + wobble(2)], [37 + wobble(3), 33 + wobble(4)]]) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', `M0 ${y1} C 25 ${y1 - 5 + wobble(5)}, 60 ${y2 + 7 + wobble(6)}, 100 ${y2}`);
    path.setAttribute('pathLength', '1');
    svg.append(path);
  }
  return svg;
}

/** One stroke through a line of code that has been taken out. */
function strike(seed) {
  const svg = pen(seed);
  svg.setAttribute('class', 'strike');
  svg.setAttribute('viewBox', '0 2 100 20');
  svg.lastChild.remove();
  return svg;
}

function drawList() {
  const words = plain(search.value).split(/\s+/).filter(Boolean);
  const steps = data.steps.filter((step) => {
    const text = plain([label(step), step.detail, step.ask, who(step), ...step.files].filter(Boolean).join(' '));
    return words.every((word) => text.includes(word));
  }).reverse();
  const list = $('list');
  const focused = document.activeElement?.id;
  list.replaceChildren();
  if (!steps.length) list.append(el('p', { className: 'empty', textContent: data.steps.length ? T.noMatch : T.empty }));
  let group;
  let request = null;
  for (const step of steps) {
    const now = step.who === 'oops' ? 'undo' : step.r ?? 'none';
    if (now !== request) {
      request = now;
      if (step.r) {
        // People think in requests, so one click on it takes everything it changed.
        const all = data.steps.filter((item) => item.r === step.r).map((item) => item.n);
        const whole = el('button', { type: 'button', id: `ask-${step.n}`, textContent: step.ask || '…', title: T.whole });
        whole.addEventListener('click', () => { chosen = new Set(all); drawList(); show(true); });
        list.append(el('h2', { className: 'ask' }, whole));
      } else if (now !== 'undo') list.append(el('h2', { className: 'ask none', textContent: T.outside }));
      else list.append(el('div', { className: 'ask' }));
      group = el('ol', { className: 'steps' });
      list.append(group);
    }
    const files = step.files.slice(0, 4).join(', ') + (step.files.length > 4 ? ` ${T.more(step.files.length - 4)}` : '');
    const open = el('button', { type: 'button', className: 'open', id: `open-${step.n}` },
      el('span', { className: 'label', textContent: label(step) }), el('span', { className: 'files', textContent: files, title: step.files.slice(0, 60).join('\n') }));
    open.setAttribute('aria-pressed', chosen.has(step.n));
    open.addEventListener('click', () => { chosen = new Set([step.n]); drawList(); show(true); });
    const box = el('input', { type: 'checkbox', checked: chosen.has(step.n), id: `box-${step.n}` });
    box.setAttribute('aria-label', T.pickBox(step.n));
    box.addEventListener('change', () => { if (box.checked) chosen.add(step.n); else chosen.delete(step.n); drawList(); show(false); });
    const crossed = step.state === 'undone';
    group.append(el('li', { className: `step ${step.who}${chosen.has(step.n) ? ' chosen' : ''}${crossed ? ' undone' : ''}${fresh.has(step.n) ? ' fresh' : ''}` },
      el('span', { className: 'number', textContent: step.n }), open, crossed && el('span', { className: 'hidden', textContent: T.undone }), box, crossed && pen(step.n)));
  }
  for (const line of list.querySelectorAll('.pen')) {
    const item = line.parentElement;
    line.style.width = `${Math.max(item.querySelector('.label').offsetWidth, item.querySelector('.files').offsetWidth) + 20}px`;
    line.style.height = `${item.offsetHeight}px`;
  }
  if (focused) $(focused)?.focus({ preventScroll: true });
}

/** `step` is given when its files and parts can be undone on their own. */
function drawDiffs(diffs, future, step) {
  return diffs.map((file) => {
    const kind = future ? { created: T.willCreate, deleted: T.willDelete, changed: '' }[file.kind] : T[file.kind];
    const title = el('h4', {}, el('span', { textContent: kind ? `${file.path} (${kind})` : file.path }));
    const box = el('div', { className: 'file' }, title);
    const only = (text, name, parts) => button(text, 'only', () => act({ steps: [step.n], files: [file.path], parts }, box, `${text}: ${name}`));
    if (step && step.files.length > 1 && !file.gone) title.append(only(T.onlyFile, file.path));
    if (file.hidden) box.append(el('p', { textContent: T.secret }));
    else if (file.binary) box.append(el('p', { textContent: T.binary }));
    else if (file.big) box.append(el('p', { textContent: T.big }));
    else if (!file.parts.length) box.append(el('p', { textContent: T.same }));
    for (const part of file.parts) {
      const pre = el('pre', {}, el('span', { className: 'where', textContent: `${T.line} ${part.line}` }));
      for (const line of part.text.split('\n')) {
        if (line.startsWith('\\')) continue;
        const name = line[0] === '+' ? 'plus' : line[0] === '-' ? 'minus' : '';
        const row = el('span', { className: name });
        if (part.gone && name) row.append(el('i', {}, line, strike(pre.childElementCount)));
        else row.textContent = line || ' ';
        pre.append(row);
      }
      const block = el('div', { className: `part${part.gone ? ' gone' : ''}` }, pre);
      if (part.gone) block.append(el('span', { className: 'hidden', textContent: T.partGone }));
      else if (step && file.split) block.append(only(T.onlyPart, `${file.path}, ${T.line} ${part.line}`, [part.n]));
      box.append(block);
    }
    if (file.cut) box.append(el('p', { textContent: T.cut }));
    return box;
  });
}

const stepName = (step) => `${T.step.toLowerCase()} ${step.n}${step.switched ? ` (${T.switched(step.switched.to)})` : step.yours ? ` (${T.yours})` : ''}`;
const listOf = (items) => el('ul', {}, ...items.map((text) => el('li', { textContent: text })));

function heading(steps) {
  const [step] = steps;
  const nodes = [el('button', { type: 'button', className: 'back', textContent: T.list, onclick: () => document.body.classList.remove('reading') })];
  if (steps.length === 1) {
    nodes.push(el('h2', { textContent: label(step) }), el('p', { className: 'about' }, [`${T.step} ${step.n}`, who(step), time(step.t), step.branch && step.branch !== data.branch && T.onBranch(step.branch)].filter(Boolean).join(', '),
      ...(step.detail && step.detail !== step.label ? [el('br'), el('code', { textContent: step.detail })] : [])));
    if (step.unsure) nodes.push(el('p', { className: 'note', textContent: T.unsure }));
  } else {
    const oneRequest = step.r && steps.every((item) => item.r === step.r);
    const numbers = `${T.steps} ${steps.map((item) => item.n).join(', ')}`;
    nodes.push(el('h2', { textContent: oneRequest ? step.ask : numbers }), el('p', { className: 'about', textContent: oneRequest ? numbers : '' }));
  }
  return nodes;
}

const reasons = (report) => listOf(report.conflicts.map((item) => `${item.path}: ${item.blockedBy.map(stepName).join(', ') || item.why}`));

/** Sends one undo and redraws the page. `place` holds the buttons and gets the reason when it fails. */
async function act(body, place, name, path = '/api/undo') {
  const buttons = $('detail').querySelectorAll('.actions button, button.only');
  for (const item of buttons) item.disabled = true;
  place.querySelector(':scope > .note.red.why')?.remove();
  const fail = (...content) => {
    place.append(el('div', { className: 'note red why', role: 'alert' }, ...content));
    for (const item of buttons) item.disabled = false;
  };
  try {
    const report = await api(path, body);
    if (report.stopped && body.files) return fail(T.blocked, reasons(report));
    if (report.nothing && body.files) return fail(T.nothing);
    if (report.done) {
      const before = new Set(data.steps.filter((step) => step.state === 'undone').map((step) => step.n));
      await load(true);
      fresh = new Set(data.steps.filter((step) => step.state === 'undone' && !before.has(step.n)).map((step) => step.n));
      drawList();
      fresh = new Set();
    }
    await show(false, report);
  } catch (error) { fail(error.message); }
}

/** Shows what going back to an earlier moment would change, and asks. */
async function askBack(step) {
  const mine = turn += 1;
  $('detail').inert = true;
  const nodes = [heading([step])[0], el('h2', { textContent: T.goBackTitle(step.n) }), el('p', { className: 'note', textContent: T.goBackText })];
  const actions = el('div', { className: 'actions' });
  try {
    const report = await api('/api/preview-back', { before: step.n });
    if (mine !== turn) return;
    const own = report.own.length > 0;
    if (!report.files.length) nodes.push(el('p', { className: 'note', textContent: T.alreadyThere }));
    if (own) nodes.push(el('div', { className: 'note red' }, T.own, listOf(report.own.map((item) => `${T.step.toLowerCase()} ${item.n}: ${item.files.slice(0, 5).join(', ')}`))));
    if (report.notRestored.length) nodes.push(el('div', { className: 'note' }, T.stays, listOf(report.notRestored.map(T.effect))));
    if (report.files.length) actions.append(button(own ? T.goBackOwn : T.goBackDo, 'main', () => act({ before: step.n, withOwn: own }, actions, '', '/api/back')));
    actions.append(button(T.cancel, 'quiet', () => show(false)));
    nodes.push(actions);
    if (report.files.length) nodes.push(el('h3', { textContent: T.would }), ...drawDiffs(report.diffs, true));
  } catch (error) {
    if (mine !== turn) return;
    nodes.push(el('p', { className: 'note red', textContent: error.message }));
  }
  $('detail').inert = false;
  $('detail').replaceChildren(...nodes);
  $('detail').scrollTop = 0;
}

const button = (text, name, run) => el('button', { type: 'button', className: name, textContent: text, onclick: run });

async function show(focus, outcome) {
  const detail = $('detail');
  const mine = turn += 1;
  const steps = data.steps.filter((step) => chosen.has(step.n));
  if (!steps.length) {
    document.body.classList.remove('reading');
    detail.inert = false;
    detail.replaceChildren(data.steps.length ? el('p', { className: 'empty', textContent: T.pick }) : '');
    return;
  }
  if (focus) document.body.classList.add('reading');
  const nodes = heading(steps);
  const actions = el('div', { className: 'actions' });
  let effect = [];
  detail.inert = true;
  try {
    if (outcome?.done) {
      nodes.push(el('p', { className: 'note', textContent: (outcome.before ? T.went2 : T.done)(outcome.checked) }));
      if (outcome.leftovers?.length) nodes.push(el('div', { className: 'note red' }, T.left, listOf(outcome.leftovers.map((item) => `${item.name}: ${item.uses.map((use) => `${use.file}:${use.line}`).join(', ')}`))));
    }
    const active = steps.filter((step) => step.state !== 'undone');
    if (!active.length) {
      const undos = [...new Set(steps.map((step) => data.steps.findLast((item) => item.undoes && item.state !== 'undone' && item.undoes.some((target) => target.n === step.n))?.n))].filter(Boolean);
      if (!outcome) nodes.push(el('p', { className: 'note', textContent: T.undone }));
      const all = new Set(undos.flatMap((n) => data.steps.find((step) => step.n === n).undoes.map((target) => target.n)));
      if (undos.length) { actions.append(button(all.size > steps.length ? T.backMany(all.size) : T.back, 'quiet', () => act({ steps: undos }, actions))); nodes.push(actions); }
    } else {
      const numbers = active.map((step) => step.n);
      const report = await api('/api/preview', { steps: numbers });
      if (mine !== turn) return;
      if (report.notRestored.length) nodes.push(el('div', { className: 'note' }, T.stays, listOf(report.notRestored.map(T.effect))));
      if (report.stopped) {
        nodes.push(el('div', { className: 'note red' }, T.blocked, reasons(report)));
        const more = [...new Map(report.conflicts.flatMap((item) => item.blockedBy).map((step) => [step.n, step])).values()];
        if (more.length) actions.append(button(T.later(more.map(stepName).join(', ')), '', () => act({ steps: numbers, withLater: true }, actions)));
        if (report.files.length) actions.append(button(T.skip, 'quiet', () => act({ steps: numbers, skipConflicts: true }, actions)));
        if (steps.length === 1 && active[0].kind === 'step') actions.append(button(T.goBack, 'quiet', () => askBack(active[0])));
        nodes.push(actions);
      } else if (!report.files.length) nodes.push(el('p', { className: 'note', textContent: T.nothing }));
      else {
        actions.append(button(numbers.length > 1 ? T.undoMany(numbers.length) : T.undo, 'main', () => act({ steps: numbers }, actions)));
        if (steps.length === 1 && active[0].kind === 'step') actions.append(button(T.goBack, 'quiet', () => askBack(active[0])));
        nodes.push(actions);
        if (steps.length > 1 || !report.exact) effect = [el('h3', { textContent: T.would }), ...drawDiffs(report.diffs, true)];
      }
    }
    if (steps.length === 1) {
      const { diffs } = await api(`/api/step?n=${steps[0].n}`);
      if (mine !== turn) return;
      nodes.push(el('h3', { textContent: T.did }), ...drawDiffs(diffs, false, steps[0].state === 'undone' ? null : steps[0]));
    }
    nodes.push(...effect);
  } catch (error) {
    if (mine !== turn) return;
    nodes.push(el('p', { className: 'note red', textContent: error.message }));
  }
  detail.inert = false;
  detail.replaceChildren(...nodes);
  detail.scrollTop = 0;
  if (focus && matchMedia('(max-width: 860px)').matches) { scrollTo(0, 0); detail.focus({ preventScroll: true }); }
}

async function load(quiet) {
  const next = await api(`/api/steps?stamp=${encodeURIComponent(stamp)}`);
  if (next.same) return false;
  data = next;
  stamp = next.stamp;
  $('project').textContent = data.project;
  document.title = `${data.project}: oops`;
  const gaps = $('gaps');
  gaps.hidden = !data.gaps?.length;
  gaps.textContent = `${T.gaps} ${(data.gaps ?? []).slice(0, 8).map((gap) => gap.path).join(', ')}`;
  if (!quiet) drawList();
  return true;
}

search.addEventListener('input', drawList);
try {
  await load();
  await show(false);
} catch (error) {
  $('detail').replaceChildren(el('p', { className: 'note red', textContent: error.message }));
}
setInterval(async () => {
  if (document.hidden) return;
  try { if (await load() && !chosen.size) await show(false); } catch { /* the session ended, the page keeps what it has */ }
}, 3000);
