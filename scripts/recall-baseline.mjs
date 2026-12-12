// Compare the two lexical lookup strategies on exactly the same synthetic
// strings. The native Rust benchmark separately includes evidence validation.
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';

const root = mkdtempSync(join(tmpdir(), 'chat-recall-baseline-'));
const file = join(root, 'synthetic.sqlite');
const db = new DatabaseSync(file);
try {
  db.exec(readFileSync(new URL('../src-tauri/src/recall.sql', import.meta.url), 'utf8'));
  const insert = db.prepare('INSERT INTO words(rowid,body) VALUES(?,?)');
  const corpus = Array.from({ length: 100000 }, (_, i) =>
    JSON.stringify({
      text: `Previous discussion of database migration and changelog for repository Atlas ticket${i}`,
    }),
  );
  const start = performance.now();
  db.exec('BEGIN');
  for (const [i, line] of corpus.entries()) insert.run(i + 1, JSON.parse(line).text);
  db.exec('COMMIT');
  const indexMs = performance.now() - start;
  const query = db.prepare('SELECT rowid FROM words WHERE words MATCH ? ORDER BY rank LIMIT 5');
  for (const [name, lookup] of [
    ['parse-scan', (term) => corpus.findIndex((line) => JSON.parse(line).text.includes(term))],
    ['fts5', (term) => query.get(term).rowid - 1],
  ]) {
    const samples = [];
    for (let i = 99000; i < 99050; i++) {
      const term = `ticket${i}`;
      const t = performance.now();
      if (lookup(term) !== i) throw Error(`Unexpected search result for ${term}`);
      samples.push(performance.now() - t);
    }
    console.log({
      name,
      p95ms: samples.sort((a, b) => a - b)[47],
      indexMs,
      bytes: statSync(file).size,
    });
  }
} finally {
  db.close();
  rmSync(root, { recursive: true, force: true });
}
