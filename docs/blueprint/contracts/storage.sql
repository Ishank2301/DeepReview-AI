-- Proposed local persistence subset, SQLite 3.37+ with JSON and FTS5.
-- One encrypted database per workspace in production. This DDL alone does not
-- enable encryption, configure a key, or guarantee physical data erasure.
PRAGMA foreign_keys = ON;
CREATE TABLE workspace (
  id TEXT PRIMARY KEY, repo_alias TEXT NOT NULL, consent_version INTEGER NOT NULL,
  retention_days INTEGER NOT NULL CHECK (retention_days IN (0,7,30))
) STRICT;
CREATE TABLE session (
  ws TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  id TEXT NOT NULL, launch TEXT NOT NULL, adapter TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active','paused','partial','ended','unknown')),
  started_at TEXT NOT NULL, ended_at TEXT, expires_at TEXT NOT NULL, seal TEXT,
  PRIMARY KEY(ws,id), UNIQUE(ws,id,launch)
) STRICT;
-- Validate against event.schema.json before inserting, including redaction.
CREATE TABLE event (
  ws TEXT NOT NULL, sid TEXT NOT NULL, launch TEXT NOT NULL, id TEXT NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body)),
  digest TEXT NOT NULL, previous_digest TEXT,
  received_at TEXT GENERATED ALWAYS AS (json_extract(body,'$.received_at')) STORED NOT NULL,
  call_id TEXT GENERATED ALWAYS AS (json_extract(body,'$.call')) STORED,
  kind TEXT GENERATED ALWAYS AS (json_extract(body,'$.kind')) STORED NOT NULL,
  phase TEXT GENERATED ALWAYS AS (json_extract(body,'$.phase')) STORED NOT NULL,
  CHECK (ws IS json_extract(body,'$.workspace') AND id IS json_extract(body,'$.id')
    AND sid IS json_extract(body,'$.session') AND launch IS json_extract(body,'$.launch')),
  PRIMARY KEY(ws,sid,id),
  FOREIGN KEY(ws,sid,launch) REFERENCES session(ws,id,launch) ON DELETE CASCADE
) STRICT;
CREATE INDEX event_time ON event(ws,sid,received_at,id);
CREATE INDEX event_filters ON event(ws,kind,phase,sid);
CREATE INDEX event_calls ON event(ws,sid,launch,call_id);
CREATE TABLE review (
  ws TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE, id TEXT NOT NULL,
  sid TEXT, base_digest TEXT, target_digest TEXT NOT NULL, policy_digest TEXT NOT NULL,
  versions_digest TEXT NOT NULL, coverage TEXT NOT NULL, expires_at TEXT NOT NULL,
  PRIMARY KEY(ws,id), FOREIGN KEY(ws,sid) REFERENCES session(ws,id) ON DELETE CASCADE
) STRICT;
CREATE TABLE finding (
  ws TEXT NOT NULL, rid TEXT NOT NULL, id TEXT NOT NULL, rule TEXT NOT NULL,
  file_alias TEXT NOT NULL, start_line INTEGER NOT NULL CHECK(start_line>0),
  impact TEXT NOT NULL, confidence TEXT NOT NULL, state TEXT NOT NULL,
  PRIMARY KEY (ws,rid,id), FOREIGN KEY(ws,rid) REFERENCES review(ws,id) ON DELETE CASCADE
) STRICT;
CREATE TABLE finding_event (
  ws TEXT NOT NULL, rid TEXT NOT NULL, fid TEXT NOT NULL, sid TEXT NOT NULL, eid TEXT NOT NULL,
  PRIMARY KEY(ws,rid,fid,sid,eid),
  FOREIGN KEY(ws,rid,fid) REFERENCES finding(ws,rid,id) ON DELETE CASCADE,
  FOREIGN KEY(ws,sid,eid) REFERENCES event(ws,sid,id) ON DELETE CASCADE
) STRICT;
CREATE TABLE patch (
  ws TEXT NOT NULL, rid TEXT NOT NULL, fid TEXT NOT NULL, id TEXT NOT NULL,
  patch_digest TEXT NOT NULL, before_digest TEXT NOT NULL, after_digest TEXT NOT NULL,
  state TEXT NOT NULL, expires_at TEXT NOT NULL,
  PRIMARY KEY(ws,id), FOREIGN KEY(ws,rid,fid) REFERENCES finding(ws,rid,id) ON DELETE CASCADE
) STRICT;
-- Store only a digest of a single-use approval. Claim the row once in a
-- transaction. The extension must recheck the actual editor state separately.
CREATE TABLE approval (
  ws TEXT NOT NULL, pid TEXT NOT NULL, grant_digest TEXT NOT NULL,
  expires_at TEXT NOT NULL, consumed_at TEXT,
  PRIMARY KEY(ws,grant_digest), FOREIGN KEY(ws,pid) REFERENCES patch(ws,id) ON DELETE CASCADE
) STRICT;
CREATE TABLE validation (
  ws TEXT NOT NULL, pid TEXT NOT NULL, id TEXT NOT NULL, check_id TEXT NOT NULL,
  snapshot_digest TEXT NOT NULL, environment_digest TEXT NOT NULL, duration_ms INTEGER,
  outcome TEXT NOT NULL CHECK(outcome IN ('passed','failed','skipped','unknown')),
  PRIMARY KEY(ws,pid,id), FOREIGN KEY(ws,pid) REFERENCES patch(ws,id) ON DELETE CASCADE
) STRICT;
CREATE TABLE sentence (
  ws TEXT NOT NULL, sid TEXT NOT NULL, id TEXT NOT NULL, safe_text TEXT NOT NULL,
  PRIMARY KEY(ws,sid,id), FOREIGN KEY(ws,sid) REFERENCES session(ws,id) ON DELETE CASCADE
) STRICT;
CREATE TABLE citation (
  ws TEXT NOT NULL, sid TEXT NOT NULL, sentence_id TEXT NOT NULL, eid TEXT NOT NULL,
  PRIMARY KEY(ws,sid,sentence_id,eid),
  FOREIGN KEY(ws,sid,sentence_id) REFERENCES sentence(ws,sid,id) ON DELETE CASCADE,
  FOREIGN KEY(ws,sid,eid) REFERENCES event(ws,sid,id) ON DELETE CASCADE
) STRICT;
CREATE VIRTUAL TABLE library USING fts5(ws UNINDEXED,sid UNINDEXED,id UNINDEXED,safe_text);
CREATE TRIGGER index_sentence AFTER INSERT ON sentence BEGIN
 INSERT INTO library(ws,sid,id,safe_text) VALUES(new.ws,new.sid,new.id,new.safe_text);
END;
CREATE TRIGGER drop_sentence AFTER DELETE ON sentence BEGIN
 DELETE FROM library WHERE ws=old.ws AND sid=old.sid AND id=old.id;
END;
CREATE TRIGGER invalidate_sentence BEFORE DELETE ON event BEGIN
 DELETE FROM sentence WHERE ws=old.ws AND sid=old.sid AND id IN
  (SELECT sentence_id FROM citation WHERE ws=old.ws AND sid=old.sid AND eid=old.id);
END;
CREATE TRIGGER immutable_sentence BEFORE UPDATE ON sentence BEGIN
 SELECT RAISE(ABORT,'replace the sentence and all its citations together');
END;
CREATE TRIGGER immutable_event BEFORE UPDATE ON event BEGIN
 SELECT RAISE(ABORT,'event updates are forbidden');
END;
