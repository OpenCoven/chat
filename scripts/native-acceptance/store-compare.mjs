// Reads Coven's local database and says what one Coven version did to another
// version's rows (#1046). It opens the database read-only and never repairs it.

import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

/** Columns that identify a conversation or carry its content. A change here loses history. */
export const KEPT = {
  sessions: [
    'id',
    'project_root',
    'harness',
    'title',
    'created_at',
    'conversation_id',
    'familiar_id',
  ],
  events: ['id', 'session_id', 'kind', 'payload_json', 'created_at'],
};

const quoted = (name) => `"${name.replaceAll('"', '""')}"`;
const plain = (value) => {
  if (typeof value === 'bigint') return value.toString();
  if (ArrayBuffer.isView(value))
    return `sha256:${createHash('sha256').update(value).digest('hex')}`;
  return value;
};

/** Every ordinary table's columns, key and rows, with SQLite's own health checks. */
export function readStore(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const all = (sql) => {
      const statement = db.prepare(sql);
      statement.setReadBigInts(true);
      return statement
        .all()
        .map((row) =>
          Object.fromEntries(Object.entries(row).map(([key, value]) => [key, plain(value)])),
        );
    };
    const listed = all("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name");
    // A full-text index keeps its data in ordinary tables named after it. They are
    // rebuilt from `events`, so they are not history of their own.
    const indexes = listed
      .filter(({ sql }) => /^\s*CREATE VIRTUAL TABLE/i.test(sql ?? ''))
      .map(({ name }) => name);
    const tables = {};
    for (const { name } of listed) {
      if (name.startsWith('sqlite_')) continue;
      if (indexes.some((index) => name === index || name.startsWith(`${index}_`))) continue;
      const info = all(`PRAGMA table_info(${quoted(name)})`);
      tables[name] = {
        columns: info.map((column) => column.name),
        key: info.filter((column) => column.pk !== '0').map((column) => column.name),
        rows: all(`SELECT * FROM ${quoted(name)}`),
      };
    }
    return {
      integrity: all('PRAGMA integrity_check').map((row) => row.integrity_check),
      foreignKeys: all('PRAGMA foreign_key_check').length,
      userVersion: all('PRAGMA user_version')[0].user_version,
      triggers: all("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name").map(
        (row) => row.name,
      ),
      tables,
    };
  } finally {
    db.close();
  }
}

/** Row counts by table, leaving empty tables out. */
export function countRows(store) {
  return Object.fromEntries(
    Object.entries(store.tables)
      .filter(([, table]) => table.rows.length)
      .map(([name, table]) => [name, table.rows.length]),
  );
}

/**
 * What `after` no longer has, or has changed, of `before`. `lost` lists history
 * that is gone or altered. `updated` lists other rows that changed, such as a
 * finished session's status. `added` is new schema and new rows.
 */
export function compareStores(before, after) {
  const lost = [];
  const updated = [];
  const added = { tables: [], columns: [], triggers: [], rows: {} };
  for (const [name, table] of Object.entries(before.tables)) {
    const next = after.tables[name];
    if (!next) {
      lost.push(`table ${name} (${table.rows.length} rows)`);
      continue;
    }
    for (const column of table.columns)
      if (!next.columns.includes(column)) lost.push(`column ${name}.${column}`);
    const columns = table.columns.filter((column) => next.columns.includes(column));
    const key = table.key.length ? table.key : columns;
    const identity = (row) => JSON.stringify(key.map((column) => row[column]));
    const rows = new Map(next.rows.map((row) => [identity(row), row]));
    for (const row of table.rows) {
      const match = rows.get(identity(row));
      if (!match) {
        lost.push(`row ${name} ${identity(row)}`);
        continue;
      }
      const changed = columns.filter((column) => row[column] !== match[column]);
      const kept = changed.filter((column) => KEPT[name]?.includes(column));
      if (kept.length) lost.push(`${name} ${identity(row)} changed ${kept.join(', ')}`);
      else if (changed.length) updated.push(`${name} ${identity(row)}: ${changed.join(', ')}`);
    }
    const more = next.rows.length - table.rows.length;
    if (more > 0) added.rows[name] = more;
    for (const column of next.columns)
      if (!table.columns.includes(column)) added.columns.push(`${name}.${column}`);
  }
  for (const [name, table] of Object.entries(after.tables)) {
    if (before.tables[name]) continue;
    added.tables.push(name);
    if (table.rows.length) added.rows[name] = table.rows.length;
  }
  for (const name of after.triggers) if (!before.triggers.includes(name)) added.triggers.push(name);
  for (const name of before.triggers)
    if (!after.triggers.includes(name)) updated.push(`trigger ${name} removed`);
  return { lost, updated, added };
}
