import {createServer} from 'node:http';
import {execFileSync} from 'node:child_process';
import {readFile, readdir} from 'node:fs/promises';
import {extname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = new URL('../', import.meta.url);
export const prefix = '/dziennik-interwalow/';
const fixedAssets = [
  'index.html', 'sw.js', 'styles.css', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png',
];
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
};
const isModule = name => /^js\/(?:[\w-]+\/)*[\w-]+\.js$/.test(name);

export async function workingAssets() {
  const modules = (await readdir(new URL('js/', root), {recursive: true}))
    .map(name => 'js/' + name.replaceAll('\\', '/')).filter(isModule);
  return new Map(await Promise.all([...fixedAssets, ...modules].map(async name =>
    [name, await readFile(new URL(name, root))])));
}

export function gitAssets(commit) {
  const git = (...args) => execFileSync('git', args, {cwd: fileURLToPath(root)});
  const modules = git('ls-tree', '-r', '-z', '--name-only', commit, '--', 'js/')
    .toString('utf8').split('\0').filter(isModule);
  return new Map([...fixedAssets, ...modules].map(name => [name, git('show', commit + ':' + name)]));
}

export async function serveE2E(initialAssets, port = 0) {
  let assets = initialAssets;
  const server = createServer((request, response) => {
    const path = request.url.split('?')[0];
    const name = path === prefix ? 'index.html' : path.slice(prefix.length);
    const body = path.startsWith(prefix) && assets.get(name);
    if (!body || !['GET', 'HEAD'].includes(request.method)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {'Content-Type': types[extname(name)], 'Cache-Control': 'no-store'});
    response.end(request.method === 'HEAD' ? undefined : body);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    url: 'http://127.0.0.1:' + server.address().port + prefix,
    publish(releaseAssets) { assets = releaseAssets; },
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await serveE2E(await workingAssets(), 4173);
}
