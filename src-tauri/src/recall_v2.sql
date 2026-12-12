BEGIN IMMEDIATE;
ALTER TABLE knowledge ADD COLUMN subject TEXT NOT NULL DEFAULT '';
ALTER TABLE knowledge ADD COLUMN expires TEXT NOT NULL DEFAULT '';
CREATE INDEX knowledge_scope ON knowledge(kind, subject, state);
-- Project membership now applies to every passage in an exchange.
DELETE FROM passage;
DELETE FROM source;
DELETE FROM progress;
PRAGMA user_version=2;
COMMIT;
