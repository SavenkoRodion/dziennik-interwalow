import {createServer} from 'node:http';
import {readFile, readdir} from 'node:fs/promises';
import {extname} from 'node:path';

const root = new URL('../', import.meta.url);
const prefix = '/dziennik-interwalow/';
const files = [
  'index.html', 'sw.js', 'styles.css', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png',
  ...(await readdir(new URL('js/', root), {recursive: true}))
    .filter(name => name.endsWith('.js')).map(name => 'js/' + name.replaceAll('\\', '/')),
];
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
};
const assets = new Map(await Promise.all(files.map(async name => [
  prefix + name,
  {body: await readFile(new URL(name, root)), type: types[extname(name)]},
])));
assets.set(prefix, assets.get(prefix + 'index.html'));

createServer((request, response) => {
  const asset = assets.get(request.url.split('?')[0]);
  if (!asset || !['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {'Content-Type': asset.type, 'Cache-Control': 'no-store'});
  response.end(request.method === 'HEAD' ? undefined : asset.body);
}).listen(4173, '127.0.0.1');
