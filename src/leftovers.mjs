// After an undo, other code may still use something that has just been removed.
// This looks for such names. It reads text, so it can miss some and it can be wrong.
import path from 'node:path';

const DEFINES = /(?:^|[\s;{(])(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:local\s+)?(?:function\*?|class|const|let|var|def|fn|func|struct|enum|trait|interface|type|module)\s+([A-Za-z_$][\w$]*)/gm;
const CODE = /\.(m?[jt]sx?|cjs|cts|mts|vue|svelte|py|rb|go|rs|java|kt|swift|cs|php|lua|luau|c|h|cc|cpp|hpp|dart|scala|ex|exs)$/i;

const names = (text) => new Set([...text.matchAll(DEFINES)].map((match) => match[1]).filter((name) => name.length > 3));
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export async function leftovers(store, changed, bytes) {
  const gone = new Map();
  const removedFiles = [];
  for (const [file, { now, next }] of changed) {
    if (!now || !CODE.test(file) || now.mode === '120000') continue;
    const before = names(bytes(now).toString('utf8'));
    const after = next ? names(bytes(next).toString('utf8')) : new Set();
    for (const name of before) if (!after.has(name)) gone.set(name, file);
    if (!next) removedFiles.push(file);
  }
  const found = [];
  const search = async (pattern, args) => (await store.git(
    ['grep', '--cached', '-n', '-I', '-z', '--no-color', ...args, '-e', pattern], { okCodes: [0, 1], timeout: 10_000 },
  )).toString('utf8').split('\n').filter(Boolean).map((line) => {
    const [file, number, text] = line.split('\0');
    return { file, line: Number(number), text: text ?? '' };
  }).filter((hit) => CODE.test(hit.file));

  for (const [name, from] of [...gone].slice(0, 40)) {
    const hits = await search(name, ['-w', '-F']);
    const defined = hits.some((hit) => names(hit.text).has(name));
    if (!defined && hits.length) found.push({ name, from, uses: hits.slice(0, 5).map(({ file, line }) => ({ file, line })) });
  }
  for (const file of removedFiles.slice(0, 40)) {
    const base = path.posix.basename(file).replace(CODE, '');
    if (base.length < 3 || base === 'index') continue;
    const hits = await search(`["'][^"']*/${escape(base)}(\\.[a-z]+)?["']`, ['-E']);
    if (hits.length) found.push({ name: file, from: file, uses: hits.slice(0, 5).map(({ file: name, line }) => ({ file: name, line })) });
  }
  return found;
}
