// Builds dist/: the card bundle (Three.js included) plus its models, fonts, audio and licences.
// Everything the card loads is served by Home Assistant from /local/netsec-defender/.
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, 'dist');
const assets = join(here, 'assets');   // Edge-Defender's ambient track and licence, kept beside the source
rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, 'models'), { recursive: true });
mkdirSync(join(dist, 'fonts'), { recursive: true });
mkdirSync(join(dist, 'audio'), { recursive: true });

await build({
  entryPoints: [join(here, 'src', 'card.js')],
  outfile: join(dist, 'netsec-defender.js'),
  bundle: true, format: 'esm', minify: true, target: 'es2021',
  legalComments: 'eof', logLevel: 'info',
});

// A compressed copy beside the bundle. Home Assistant hands out netsec-defender.js.gz in place
// of the .js file to every browser that accepts gzip (all of them), about a quarter of the size.
// The two must always be deployed together: an old .gz left beside a new .js would be the one served.
writeFileSync(join(dist, 'netsec-defender.js.gz'), gzipSync(readFileSync(join(dist, 'netsec-defender.js')), { level: 9 }));

// The Flow tab's card: flat drawing on a canvas, no 3D library in it, so it is its own small file.
await build({
  entryPoints: [join(here, 'src', 'flow', 'card.js')],
  outfile: join(dist, 'netsec-flow.js'),
  bundle: true, format: 'esm', minify: true, target: 'es2021',
  legalComments: 'eof', logLevel: 'info',
});
writeFileSync(join(dist, 'netsec-flow.js.gz'), gzipSync(readFileSync(join(dist, 'netsec-flow.js')), { level: 9 }));

for (const m of ['gate', 'courier']) cpSync(join(here, 'models', `${m}.glb`), join(dist, 'models', `${m}.glb`));
const fonts = [['orbitron', ['500', '700']], ['rajdhani', ['400', '500', '600']]];
for (const [fam, weights] of fonts) for (const w of weights) {
  cpSync(join(here, 'node_modules', '@fontsource', fam, 'files', `${fam}-latin-${w}-normal.woff2`), join(dist, 'fonts', `${fam}-latin-${w}-normal.woff2`));
}
cpSync(join(assets, 'ambient.mp3'), join(dist, 'audio', 'ambient.mp3'));

const lic = [
  'netsec-defender bundles or adapts the following works.',
  '',
  '== Edge-Defender (scene code, syslog parsing, gate and courier models, ambient track) ==',
  'https://github.com/cchamp-msft/Edge-Defender',
  readFileSync(join(assets, 'EDGE-DEFENDER-LICENSE'), 'utf8'),
  '== three.js ==',
  readFileSync(join(here, 'node_modules', 'three', 'LICENSE'), 'utf8'),
  '== Orbitron (fonts/orbitron-*) ==',
  readFileSync(join(here, 'node_modules', '@fontsource', 'orbitron', 'LICENSE'), 'utf8'),
  '== Rajdhani (fonts/rajdhani-*) ==',
  readFileSync(join(here, 'node_modules', '@fontsource', 'rajdhani', 'LICENSE'), 'utf8'),
  '== ws (bundled into listener-dist/listener.cjs) ==',
  readFileSync(join(here, 'node_modules', 'ws', 'LICENSE'), 'utf8'),
].join('\n');
writeFileSync(join(dist, 'LICENSES.txt'), lic);
writeFileSync(join(here, 'LICENSES.txt'), lic);   // the same notices at the top of the repository
// The versions, for the "?v=" hint that install.sh prints.
const ver = (file, re) => (readFileSync(join(here, file), 'utf8').match(re) || [])[1] || '';
writeFileSync(join(dist, 'VERSIONS'), [
  `defender=${ver('src/card.js', /const VERSION = '([^']+)'/)}`,
  `flow=${ver('src/flow/card.js', /const VERSION = '([^']+)'/)}`,
  `listener=${ver('listener/listener.mjs', /const VERSION = '([^']+)'/)}`,
].join('\n') + '\n');
console.log('dist ready');
