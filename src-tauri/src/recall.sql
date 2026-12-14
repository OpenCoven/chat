BEGIN IMMEDIATE;
CREATE TABLE source(session TEXT PRIMARY KEY, hash TEXT NOT NULL, verified TEXT, stamp TEXT);
CREATE TABLE passage(id INTEGER PRIMARY KEY, session TEXT NOT NULL, first INTEGER, last INTEGER, role TEXT, day TEXT, suggestion TEXT);
CREATE INDEX by_source ON passage(session);
CREATE INDEX by_time ON passage(day DESC,id DESC);
CREATE VIRTUAL TABLE words USING fts5(body, content='', contentless_delete=1);
CREATE TABLE label(passage INTEGER, axis TEXT, name TEXT, PRIMARY KEY(passage,axis,name));
CREATE INDEX by_label ON label(axis,name,passage);
CREATE TABLE refinement(axis TEXT, original TEXT, replacement TEXT, PRIMARY KEY(axis,original));
CREATE VIEW groups_view AS SELECT passage, l.axis, coalesce(replacement,l.name) AS name FROM label l LEFT JOIN refinement r ON r.axis=l.axis AND r.original=l.name;
CREATE TRIGGER remove_tokens AFTER DELETE ON passage BEGIN
  DELETE FROM label WHERE passage=old.id;
  DELETE FROM words WHERE rowid=old.id;
END;
CREATE TABLE progress(head TEXT PRIMARY KEY, generation TEXT, cursor TEXT, partial INTEGER DEFAULT 0);
CREATE TABLE knowledge(session TEXT, hash TEXT, first INTEGER, kind TEXT, body TEXT, state TEXT, changed TEXT, version INTEGER DEFAULT 1, PRIMARY KEY(session,hash,first));
PRAGMA user_version=1;
COMMIT;
