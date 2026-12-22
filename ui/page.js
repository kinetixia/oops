const key = location.hash.slice(1);
const pl = (navigator.language || '').toLowerCase().startsWith('pl');
const T = pl ? {
  search: 'Szukaj kroków', whole: 'Wybierz wszystkie kroki tego polecenia', edited: (name) => `Zmiana w ${name}`, undid: (n) => `Cofnięto krok ${n}`,
  effect: (text) => (text.includes(':') ? text.split(':')[0] : 'migracja bazy danych'), you: 'Twoja zmiana', claude: 'Claude', oops: 'oops', unknown: 'nie wiadomo kto', outside: 'Poza poleceniem',
  empty: 'Nic tu jeszcze nie ma. Poproś Claude o jakąś zmianę, a pojawi się na tej liście.', noMatch: 'Żaden krok nie pasuje.',
  pick: 'Wybierz krok z lewej strony. Zobaczysz, co zmienił i co się stanie, gdy go cofniesz.', step: 'Krok', steps: 'Kroki',
  undo: 'Cofnij ten krok', undoMany: (n) => `Cofnij wybrane kroki (${n})`, back: 'Przywróć', list: 'Wróć do listy',
  would: 'Co zmieni cofnięcie', did: 'Co zmienił ten krok', unsure: 'Nie ma pewności, kto to zmienił. W tym samym czasie działało coś jeszcze.',
  stays: 'Tego cofnięcie nie zmieni:', blocked: 'Późniejsze zmiany dotyczą tych samych miejsc:', by: 'przeszkadza', yours: 'Twoja własna zmiana',
  later: (n) => `Cofnij też: ${n}`, skip: 'Cofnij resztę, te pliki zostaw', nothing: 'Pliki wyglądają już tak, jakby tego kroku nie było.',
  undone: 'Ten krok jest cofnięty.', left: 'Kod dalej używa czegoś, co właśnie zniknęło. Sprawdź te miejsca:', done: (n) => `Cofnięte. Sprawdzone na dysku: ${n}.`,
  secret: 'Ten plik może zawierać hasła, więc jego treść jest ukryta.', binary: 'To nie jest plik tekstowy.', cut: 'Dalsza część jest ucięta.', same: 'Treść się nie zmieniła.',
  created: 'nowy plik', deleted: 'usunięty', changed: '', willCreate: 'wróci', willDelete: 'zniknie', gaps: 'Tego oops nie zapamiętuje:', pickBox: (n) => `Zaznacz krok ${n}`, more: (n) => `i ${n} więcej`,
} : {
  search: 'Search steps', whole: 'Choose every step of this request', edited: (name) => `Edited ${name}`, undid: (n) => `Undid step ${n}`,
  effect: (text) => text, you: 'Your change', claude: 'Claude', oops: 'oops', unknown: 'not known who', outside: 'Outside a request',
  empty: 'Nothing here yet. Ask Claude to change something and it will show up in this list.', noMatch: 'No step matches.',
  pick: 'Choose a step on the left to see what it changed and what undoing it would do.', step: 'Step', steps: 'Steps',
  undo: 'Undo this step', undoMany: (n) => `Undo chosen steps (${n})`, back: 'Bring it back', list: 'Back to the list',
  would: 'What undoing changes', did: 'What this step changed', unsure: 'It is not certain who changed this. Something else was running at the same time.',
  stays: 'Undoing does not change this:', blocked: 'Later changes touch the same places:', by: 'in the way', yours: 'your own change',
  later: (n) => `Also undo ${n}`, skip: 'Undo the rest, leave these files', nothing: 'The files already look as if this step never happened.',
  undone: 'This step is undone.', left: 'Code still uses something that is now gone. Look at these places:', done: (n) => `Undone. Checked on disk: ${n}.`,
  secret: 'This file may hold passwords, so its contents are hidden.', binary: 'This is not a text file.', cut: 'The rest is cut off.', same: 'The contents did not change.',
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
  if (step.who === 'you') return T.you;
  if (step.kind === 'undo') return T.undid(step.undoes.map((target) => target.n).sort((a, b) => a - b).join(', '));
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
    const now = step.kind === 'undo' ? 'undo' : step.r ?? 'none';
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

function drawDiffs(diffs, future) {
  return diffs.map((file) => {
    const kind = future ? { created: T.willCreate, deleted: T.willDelete, changed: '' }[file.kind] : T[file.kind];
    const box = el('div', { className: 'file' }, el('h4', { textContent: kind ? `${file.path} (${kind})` : file.path }));
    if (file.hidden) box.append(el('p', { textContent: T.secret }));
    else if (file.binary) box.append(el('p', { textContent: T.binary }));
    else if (!file.text) box.append(el('p', { textContent: T.same }));
    else {
      const pre = el('pre');
      for (const line of file.text.replace(/\n$/, '').split('\n')) {
        if (line.startsWith('\\')) continue;
        const name = line.startsWith('@@') ? 'where' : line[0] === '+' ? 'plus' : line[0] === '-' ? 'minus' : '';
        pre.append(el('span', { className: name, textContent: name === 'where' ? line.replace(/^@@ -(\d+)(?:,\d+)? \+(\d+).*?@@/, (_, from, to) => `${pl ? 'wiersz' : 'line'} ${Number(to) || from} `) : line || ' ' }));
      }
      box.append(pre);
      if (file.cut) box.append(el('p', { textContent: T.cut }));
    }
    return box;
  });
}

const stepName = (step) => `${T.step.toLowerCase()} ${step.n}${step.yours ? ` (${T.yours})` : ''}`;
const listOf = (items) => el('ul', {}, ...items.map((text) => el('li', { textContent: text })));

function heading(steps) {
  const [step] = steps;
  const nodes = [el('button', { type: 'button', className: 'back', textContent: T.list, onclick: () => document.body.classList.remove('reading') })];
  if (steps.length === 1) {
    nodes.push(el('h2', { textContent: label(step) }), el('p', { className: 'about' }, `${T.step} ${step.n}, ${who(step)}, ${time(step.t)}`,
      ...(step.detail && step.detail !== step.label ? [el('br'), el('code', { textContent: step.detail })] : [])));
    if (step.unsure) nodes.push(el('p', { className: 'note', textContent: T.unsure }));
  } else {
    const oneRequest = step.r && steps.every((item) => item.r === step.r);
    const numbers = `${T.steps} ${steps.map((item) => item.n).join(', ')}`;
    nodes.push(el('h2', { textContent: oneRequest ? step.ask : numbers }), el('p', { className: 'about', textContent: oneRequest ? numbers : '' }));
  }
  return nodes;
}

async function act(steps, options, buttons) {
  for (const button of buttons.querySelectorAll('button')) button.disabled = true;
  try {
    const report = await api('/api/undo', { steps, ...options });
    if (report.done) {
      const before = new Set(data.steps.filter((step) => step.state === 'undone').map((step) => step.n));
      await load(true);
      fresh = new Set(data.steps.filter((step) => step.state === 'undone' && !before.has(step.n)).map((step) => step.n));
      drawList();
      fresh = new Set();
    }
    await show(false, report);
  } catch (error) {
    $('detail').append(el('p', { className: 'note red', textContent: error.message }));
    for (const button of buttons.querySelectorAll('button')) button.disabled = false;
  }
}

const button = (text, name, run) => el('button', { type: 'button', className: name, textContent: text, onclick: run });

async function show(focus, outcome) {
  const detail = $('detail');
  const mine = turn += 1;
  const steps = data.steps.filter((step) => chosen.has(step.n));
  if (!steps.length) {
    document.body.classList.remove('reading');
    detail.replaceChildren(data.steps.length ? el('p', { className: 'empty', textContent: T.pick }) : '');
    return;
  }
  if (focus) document.body.classList.add('reading');
  const nodes = heading(steps);
  const actions = el('div', { className: 'actions' });
  try {
    if (outcome?.done) {
      nodes.push(el('p', { className: 'note', textContent: T.done(outcome.checked) }));
      if (outcome.leftovers?.length) nodes.push(el('div', { className: 'note red' }, T.left, listOf(outcome.leftovers.map((item) => `${item.name}: ${item.uses.map((use) => `${use.file}:${use.line}`).join(', ')}`))));
    }
    const active = steps.filter((step) => step.state !== 'undone');
    if (!active.length) {
      const undos = [...new Set(steps.map((step) => data.steps.findLast((item) => item.kind === 'undo' && item.state !== 'undone' && item.undoes.some((target) => target.n === step.n))?.n))].filter(Boolean);
      if (!outcome) nodes.push(el('p', { className: 'note', textContent: T.undone }));
      if (undos.length) { actions.append(button(T.back, 'quiet', () => act(undos, {}, actions))); nodes.push(actions); }
    } else {
      const numbers = active.map((step) => step.n);
      const report = await api('/api/preview', { steps: numbers });
      if (mine !== turn) return;
      if (report.notRestored.length) nodes.push(el('div', { className: 'note' }, T.stays, listOf(report.notRestored.map(T.effect))));
      if (report.stopped) {
        nodes.push(el('div', { className: 'note red' }, T.blocked, listOf(report.conflicts.map((item) => `${item.path}: ${item.blockedBy.map(stepName).join(', ') || item.why}`))));
        const more = [...new Map(report.conflicts.flatMap((item) => item.blockedBy).map((step) => [step.n, step])).values()];
        if (more.length) actions.append(button(T.later(more.map(stepName).join(', ')), '', () => act(numbers, { withLater: true }, actions)));
        if (report.files.length) actions.append(button(T.skip, 'quiet', () => act(numbers, { skipConflicts: true }, actions)));
        nodes.push(actions);
      } else if (!report.files.length) nodes.push(el('p', { className: 'note', textContent: T.nothing }));
      else {
        actions.append(button(numbers.length > 1 ? T.undoMany(numbers.length) : T.undo, 'main', () => act(numbers, {}, actions)));
        nodes.push(actions, el('h3', { textContent: T.would }), ...drawDiffs(report.diffs, true));
      }
    }
    if (steps.length === 1) {
      const { diffs } = await api(`/api/step?n=${steps[0].n}`);
      if (mine !== turn) return;
      nodes.push(el('h3', { textContent: T.did }), ...drawDiffs(diffs, false));
    }
  } catch (error) {
    if (mine !== turn) return;
    nodes.push(el('p', { className: 'note red', textContent: error.message }));
  }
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
