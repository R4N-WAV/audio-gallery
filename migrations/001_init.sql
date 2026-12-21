-- Audio Gallery schema v1. Connection pragmas (foreign_keys, WAL, synchronous, busy_timeout)
-- are applied by the opener on every connection, not here.

CREATE TABLE track(
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 240),
  title_key TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'unclassified'
    CHECK(kind IN ('unclassified','beat','demo','other')),
  gallery_ms INTEGER NOT NULL,
  added_ms INTEGER NOT NULL,
  current_rev TEXT,
  edit_seq INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY(id,current_rev) REFERENCES revision(track_id,id)
    DEFERRABLE INITIALLY DEFERRED
) STRICT;

CREATE TABLE revision(
  id TEXT PRIMARY KEY NOT NULL,
  track_id TEXT NOT NULL REFERENCES track(id) DEFERRABLE INITIALLY DEFERRED,
  source_name TEXT NOT NULL,
  format TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK(bytes>0),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  created_ms INTEGER NOT NULL,
  phase TEXT NOT NULL CHECK(phase IN
    ('received','verified','encoding','ready','rejected','preview_failed','conflict')),
  sample_rate INTEGER, channels INTEGER, frames INTEGER, duration_ms INTEGER,
  preview_bytes INTEGER, preview_sha256 TEXT, recipe TEXT,
  -- 1 while this revision is a replacement candidate not yet published or dismissed
  candidate INTEGER NOT NULL DEFAULT 0 CHECK(candidate IN (0,1)),
  warnings TEXT NOT NULL DEFAULT '[]',
  error_code TEXT, error_message TEXT,
  UNIQUE(track_id,id)
) STRICT;
-- At most one candidate per track (unfinished or awaiting a decision).
CREATE UNIQUE INDEX one_candidate ON revision(track_id) WHERE candidate=1;

CREATE TABLE note(
  id TEXT PRIMARY KEY NOT NULL,
  track_id TEXT NOT NULL REFERENCES track(id),
  revision_id TEXT,
  body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 8000),
  created_ms INTEGER NOT NULL,
  FOREIGN KEY(track_id,revision_id) REFERENCES revision(track_id,id)
) STRICT;

CREATE TABLE transfer(
  id TEXT PRIMARY KEY NOT NULL, request_key TEXT UNIQUE NOT NULL,
  intent_json TEXT NOT NULL, expected_bytes INTEGER NOT NULL CHECK(expected_bytes>0),
  offset_bytes INTEGER NOT NULL DEFAULT 0 CHECK(offset_bytes BETWEEN 0 AND expected_bytes),
  state TEXT NOT NULL CHECK(state IN ('open','assembling','committed','rejected','cancelled','expired')),
  expires_ms INTEGER NOT NULL,
  result_rev TEXT UNIQUE REFERENCES revision(id) DEFERRABLE INITIALLY DEFERRED,
  filename TEXT NOT NULL,
  chunk_bytes INTEGER NOT NULL,
  last_modified_ms INTEGER,
  source_digest TEXT,
  reserved_rev TEXT NOT NULL UNIQUE,
  reserved_bytes INTEGER NOT NULL DEFAULT 0,
  created_ms INTEGER NOT NULL,
  error_code TEXT, error_message TEXT
) STRICT;

CREATE TABLE chunk(
  transfer_id TEXT NOT NULL REFERENCES transfer(id),
  idx INTEGER NOT NULL CHECK(idx>=0),
  bytes INTEGER NOT NULL CHECK(bytes>0),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  PRIMARY KEY(transfer_id,idx)
) STRICT;

CREATE TABLE job(
  rev_id TEXT PRIMARY KEY NOT NULL REFERENCES revision(id) DEFERRABLE INITIALLY DEFERRED,
  state TEXT NOT NULL CHECK(state IN ('queued','running','done','failed','dismissed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_ms INTEGER NOT NULL, lease_until_ms INTEGER, lease_id TEXT,
  expected_seq INTEGER, patch_json TEXT, error_code TEXT
) STRICT;

-- When a revision became current, and why (initial, replace, restore, reapply).
CREATE TABLE publication(
  track_id TEXT NOT NULL REFERENCES track(id),
  rev_id TEXT NOT NULL REFERENCES revision(id),
  at_ms INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK(reason IN ('initial','replace','restore','reapply'))
) STRICT;

CREATE TABLE changes(singleton INTEGER PRIMARY KEY CHECK(singleton=1), seq INTEGER NOT NULL) STRICT;
INSERT INTO changes VALUES(1,0);

CREATE INDEX by_date ON track(gallery_ms DESC,added_ms DESC,id DESC);
CREATE INDEX by_added ON track(added_ms DESC,id DESC);
CREATE INDEX by_title ON track(title_key,id);
CREATE INDEX by_thread ON note(track_id,created_ms,id);
CREATE INDEX by_history ON revision(track_id,created_ms DESC,id);
CREATE INDEX runnable ON job(state,next_ms);
CREATE INDEX by_publication ON publication(track_id,at_ms);
CREATE INDEX transfer_state ON transfer(state,expires_ms);
