import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
const types = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.md': 'text/plain',
  '.txt': 'text/plain',
  '.json': 'application/json',
};
export const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const name = path.endsWith('/') ? path + 'index.html' : path;
  try {
    if (!/^\/[a-z0-9./_-]+$/i.test(name) || name.includes('..') || !types[extname(name)])
      throw Error();
    const data = await readFile('manual/dist' + name);
    res.writeHead(200, {
      'Content-Type': types[extname(name)] + '; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(await readFile('manual/dist/404.html').catch(() => 'Build the manual first.'));
  }
});
if (import.meta.main) server.listen(4380, '127.0.0.1', () => console.log('http://127.0.0.1:4380/'));
