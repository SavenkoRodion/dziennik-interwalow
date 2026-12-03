import {createHash} from 'node:crypto';
import {readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join, relative, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = new URL('../', import.meta.url);
const checkOnly = process.argv.includes('--check');
const jsDir = fileURLToPath(new URL('js/', root));
const modules = readdirSync(jsDir, {recursive: true, withFileTypes: true})
  .filter(entry => entry.isFile() && entry.name.endsWith('.js'));

// Use paths relative to js/ so sorting and hashing agree on Windows and Linux.
const moduleNames = modules.map(entry =>
  'js/' + relative(jsDir, join(entry.parentPath, entry.name)).split(sep).join('/')
).sort();
const names = [
  'index.html', 'manifest.webmanifest', 'styles.css',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png',
  ...moduleNames,
];
const htmlMarker = /(<meta name="app-release" content=")[^"]*(">)/g;
const workerRelease = /^const RELEASE = '[^']*';/gm;
const workerIntegrity = /^const OFFLINE_INTEGRITY = .*;/gm;
const read = name => readFileSync(new URL(name, root));
const sha256 = bytes => createHash('sha256').update(bytes).digest();
// Keep every byte except CRLF pairs, including non-ASCII text.
const normalized = bytes => bytes.toString('latin1').replaceAll('\r\n', '\n');
const toBytes = text => Buffer.from(text, 'latin1');

function replaceMarker(text, pattern, replacement) {
  if ([...text.matchAll(pattern)].length !== 1) {
    throw new Error(`Oczekiwano dokładnie jednego znacznika ${pattern}`);
  }
  return text.replace(pattern, replacement);
}

const raw = new Map([...names, 'sw.js'].map(name => [name, read(name)]));
const files = new Map(names.map(name => [
  name, name.endsWith('.png') ? raw.get(name) : toBytes(normalized(raw.get(name))),
]));
const html = replaceMarker(normalized(raw.get('index.html')), htmlMarker, '$1unstamped$2');
files.set('index.html', toBytes(html));
let worker = replaceMarker(normalized(raw.get('sw.js')), workerRelease, "const RELEASE = 'unstamped';");
worker = replaceMarker(worker, workerIntegrity, 'const OFFLINE_INTEGRITY = {};');

const digest = createHash('sha256');
for (const [name, bytes] of [...files, ['sw.js', toBytes(worker)]]) {
  digest.update(name + '\0').update(sha256(bytes));
}
const release = digest.digest('hex').slice(0, 16);
files.set('index.html', toBytes(replaceMarker(html, htmlMarker, (_, start, end) => start + release + end)));

// Preserve the worker's existing manifest serialization.
const integrity = [...files].map(([name, bytes]) =>
  `${JSON.stringify(name)}: "sha256-${sha256(bytes).toString('base64')}"`
).join(', ');
worker = replaceMarker(worker, workerRelease, `const RELEASE = '${release}';`);
worker = replaceMarker(worker, workerIntegrity, `const OFFLINE_INTEGRITY = {${integrity}};`);
files.set('sw.js', toBytes(worker));

const changed = [...files].filter(([name, bytes]) => !bytes.equals(raw.get(name)));
if (checkOnly && changed.length) {
  console.error(`Nieaktualny stempel lub zakończenia linii: ${changed.map(([name]) => name).join(', ')}. Uruchom node tools/check.mjs.`);
  process.exitCode = 1;
} else {
  for (const [name, bytes] of changed) writeFileSync(new URL(name, root), bytes);
  console.log(release);
}
