// Keep the shipped example as a single offline file. The allowlist below is
// the entire module graph, in dependency order. Only import paths change.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { posix } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
const hash = code => createHash('sha256').update(code).digest('base64');
const assets = [
  'src/data/localDataCore.mjs',
  'src/features/memory/memoryCore.mjs',
  'examples/project-memory.mjs',
  'examples/ranked-recall.mjs',
  'evaluation/ranked-window-cases.mjs',
  'evaluation/ranked-window-snapshot.mjs',
  'examples/visual/playback.mjs',
  'examples/visual/rank.mjs',
  'examples/visual/rank-view.mjs',
  'examples/visual/replay.mjs',
  'examples/visual/view.mjs',
];
const modules = new Map();
for (const file of assets) {
  const body = read(file).replace(/\bfrom '([^']+)'/g, (_, specifier) => {
    const dependency = posix.join(posix.dirname(file), specifier);
    if (!modules.has(dependency)) throw new Error(`Unlisted import: ${specifier} in ${file}`);
    return `from '${modules.get(dependency)}'`;
  });
  const script = body + `\n//# sourceURL=kairos/${file}\n`;
  modules.set(file, 'data:text/javascript;base64,' + Buffer.from(script).toString('base64'));
}

const styles = read('examples/visual/style.css');
const policy = `default-src 'none'; base-uri 'none'; form-action 'none'; img-src data:; script-src data:; style-src 'sha256-${hash(styles)}'`;
const page = read('examples/visual/index.html')
  .replace('<link rel="stylesheet" href="./style.css">',
    `<meta http-equiv="Content-Security-Policy" content="${policy}">\n  <style>${styles}</style>`)
  .replace('src="./view.mjs"', `src="${modules.get('examples/visual/view.mjs')}"`);
const notice = ['Built by examples/visual/build.mjs', ...assets, '', read('LICENSE')].join('\n');
const directory = new URL('dist/', root);
const target = new URL('kairos.html', directory);
mkdirSync(directory, { recursive: true });
writeFileSync(target, page + `<!--\n${notice}-->\n`);
console.log(fileURLToPath(target));
