// After an undo, other code may still use something that has just been removed.
// This looks for such names. It reads text, so it can miss some and it can be wrong.
import path from 'node:path';

const DEFINES = /(?:^|[\s;{(])(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:local\s+)?(?:function\*?|class|const|let|var|def|fn|func|struct|enum|trait|interface|type|module)\s+([A-Za-z_$][\w$]*)/gm;
const ENDINGS = 'mjs mts js jsx ts tsx cjs cts vue svelte py rb go rs java kt swift cs php lua luau c h cc cpp hpp dart scala ex exs'.split(' ');
const CODE = new RegExp(`\\.(${ENDINGS.join('|')})$`, 'i');
const PAGES = ['html', 'css', 'json', 'gd', 'tscn'];
const MOST = 40;

const EXPORTS = /(?:^|\n)\s*export\s+(?:default\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\*?|class|const|let|var|enum|interface|type)\s+([A-Za-z_$][\w$]*)|(?:^|\n)\s*export\s*\{([^}]*)\}/g;
const isModule = (file, text) => /\.(m?[jt]sx?|mts)$/i.test(file) && /(?:^|\n)\s*(?:export|import)\b/.test(text);
/** In a JavaScript module only what it exports can be missed elsewhere. */
function offered(file, text) {
  if (!isModule(file, text)) return names(text);
  const found = [...text.matchAll(EXPORTS)].flatMap((match) => (match[1] ? [match[1]] : match[2].split(',').map((part) => part.trim().split(/\s+as\s+/).at(-1))));
  return new Set(found.filter((name) => name.length > 3 && /^[\w$]+$/.test(name)));
}

const names = (text) => new Set([...text.matchAll(DEFINES)].map((match) => match[1]).filter((name) => name.length > 3));
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What the rest of the project may call a removed file: `./save`, `./kimpact/index.js`, `/map/street.glb`. */
function mentions(file) {
  const base = path.posix.basename(file);
  if (!CODE.test(base)) return new RegExp(`["'(/]${escape(base)}(?:[?#][^"')]*)?["')]`);
  const bare = base.replace(CODE, '');
  if (bare === 'index' || bare === '__init__') {
    const folder = path.posix.basename(path.posix.dirname(file));
    return folder === '.' ? null : new RegExp(`["'][^"']*/${escape(folder)}(?:/(?:${bare}(?:\\.[a-z]+)?)?)?["']`);
  }
  return bare.length < 3 ? null : new RegExp(`["'][^"']*/${escape(bare)}(?:\\.[a-z]+)?["']`);
}

/** False when the line loads another file of the same name, such as its own `./three.js`. */
function meant(hit, pattern, file) {
  const text = hit.text.match(pattern)?.[0];
  if (!text) return false;
  const name = text.slice(1, -1);
  if (!/^\.\.?\//.test(name)) return true;
  const target = path.posix.join(path.posix.dirname(hit.file), name);
  const plain = (at) => at.replace(/\/$/, '').replace(CODE, '').replace(/\/(index|__init__)$/, '');
  return plain(target) === plain(file);
}

/** Lines of the project's code with one of these texts. Models and pictures are never opened. */
async function linesWith(store, texts, endings) {
  if (!texts.length) return [];
  const out = await store.git(
    ['grep', '--cached', '-n', '-I', '-z', '-F', '--no-color', '-f', '-', '--', ...endings.map((ending) => `:(glob,icase)**/*.${ending}`)],
    { okCodes: [0, 1], timeout: 10_000, input: `${texts.join('\n')}\n`, env: { GIT_LITERAL_PATHSPECS: '0' } },
  );
  return out.toString('utf8').split('\n').filter(Boolean).map((line) => {
    const [file, number, text] = line.split('\0');
    return { file, line: Number(number), text: text ?? '' };
  });
}

export async function leftovers(store, changed, bytes) {
  const gone = new Map();
  const removed = [];
  for (const [file, { now, next }] of changed) {
    if (!now || now.mode === '120000') continue;
    if (!next) removed.push(file);
    if (!CODE.test(file)) continue;
    const text = bytes(now).toString('utf8');
    // Whoever used a removed module has to import it, and the search for its file name finds that.
    if (!next && isModule(file, text)) continue;
    const before = offered(file, text);
    const after = next ? offered(file, bytes(next).toString('utf8')) : new Set();
    for (const name of before) if (!after.has(name)) gone.set(name, file);
  }
  const found = [];
  const uses = (hits) => hits.slice(0, 5).map(({ file, line }) => ({ file, line }));

  const files = removed.map((file) => ({ file, pattern: mentions(file) })).filter(({ pattern }) => pattern);
  const part = (file) => { const base = path.posix.basename(file).replace(CODE, ''); return /^(index|__init__)$/.test(base) ? path.posix.basename(path.posix.dirname(file)) : base; };
  const inFiles = await linesWith(store, [...new Set(files.map(({ file }) => part(file)))].slice(0, 500), [...ENDINGS, ...PAGES]);
  for (const { file, pattern } of files) {
    const hits = inFiles.filter((hit) => meant(hit, pattern, file));
    if (hits.length && found.length < MOST) found.push({ name: file, from: file, uses: uses(hits) });
  }

  // A removed file whose own name is still used says enough, its functions need no list of their own.
  const told = new Set(found.map((item) => item.from));
  const wanted = [...gone].filter(([, from]) => !told.has(from)).slice(0, 500);
  const inCode = await linesWith(store, wanted.map(([name]) => name), ENDINGS);
  for (const [name, from] of wanted) {
    const word = new RegExp(`(?<![\\w$])${escape(name)}(?![\\w$])`);
    const hits = inCode.filter((hit) => word.test(hit.text));
    const defined = hits.some((hit) => names(hit.text).has(name));
    if (!defined && hits.length && found.length < MOST) found.push({ name, from, uses: uses(hits) });
  }
  return found;
}
