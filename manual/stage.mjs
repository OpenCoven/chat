import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

// Run only after the builder has replaced dist. Never stage the checkout or evidence directory.
const dist = 'manual/dist';
const pages = JSON.parse(readFileSync(join(dist, 'index.json'), 'utf8'));
const files = new Set([
  '404.html',
  'index.html',
  'index.json',
  'reader.js',
  'style.css',
  'icon.svg',
  'window.png',
  'inter.woff2',
  'inter-LICENSE',
  'jetbrains-mono.woff2',
  'jetbrains-mono-LICENSE',
  'llms.txt',
  'llms-full.txt',
  'feature-map.json',
  'glossary.json',
  'requirements.json',
  'search.json',
  'verification.json',
]);
for (const { id } of pages) {
  if (!/^[a-z0-9-]+$/.test(id)) throw Error('Invalid page name');
  files.add(id + '.md');
  if (id !== 'welcome') files.add(join(id, 'index.html'));
}
for (const name of readdirSync(dist, { recursive: true })) {
  const stat = lstatSync(join(dist, name));
  if (stat.isDirectory() && files.has(join(name, 'index.html'))) continue;
  if (!stat.isFile() || !files.has(name)) throw Error('Unexpected build output ' + name);
}
const stage = mkdtempSync(join(tmpdir(), 'coven-chat-docs-'));
for (const name of files) {
  const path = join(stage, name);
  mkdirSync(dirname(path), { recursive: true });
  copyFileSync(join(dist, name), path);
}
const config = {
  framework: null,
  trailingSlash: true,
  headers: [
    {
      source: '/(.*)',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      ],
    },
  ],
};
writeFileSync(join(stage, 'vercel.json'), JSON.stringify(config, null, 2) + '\n');
console.log('Staged', files.size, 'public files and vercel.json in', stage);
