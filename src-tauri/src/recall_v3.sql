BEGIN IMMEDIATE;
-- Aggregate only verified labels, once per exchange. A new authorization
-- generation replaces these rows without touching memory or refinements.
CREATE TABLE group_count(
  generation TEXT, axis TEXT, name TEXT, sessions INTEGER, latest TEXT,
  PRIMARY KEY(generation,axis,name)
) WITHOUT ROWID;
CREATE INDEX group_order ON group_count(generation,axis,sessions DESC,latest DESC,name);
DELETE FROM progress;
UPDATE source SET verified=NULL, stamp=NULL;
PRAGMA user_version=3;
COMMIT;
