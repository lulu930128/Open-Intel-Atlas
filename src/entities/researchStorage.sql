-- Research storage layout 2. Same SQL for empty installs and staged migrations.
-- Transaction and foreign key validation belong to the caller.
ALTER TABLE entity_resolution_runs RENAME TO resolution_record;
CREATE TABLE resolution_scope(scope INTEGER PRIMARY KEY,input_scope TEXT UNIQUE NOT NULL);
INSERT INTO resolution_scope(input_scope) SELECT DISTINCT input_scope FROM resolution_record;
CREATE TABLE resolution_compact(seq INTEGER PRIMARY KEY,id TEXT NOT NULL,
  scope INTEGER NOT NULL REFERENCES resolution_scope(scope), started_at TEXT NOT NULL, finished TEXT,
  method TEXT,version TEXT,resolved_count INTEGER NOT NULL,unresolved_count INTEGER NOT NULL,
  ambiguous_count INTEGER NOT NULL,error_count INTEGER NOT NULL,warnings TEXT);
INSERT INTO resolution_compact SELECT r.rowid,r.id,s.scope,r.started_at,
  CASE WHEN finished_at=started_at THEN '' ELSE finished_at END,
  nullif(method,'structured-identifier-then-exact-name'),nullif(version,'1.0.1'),
  resolved_count,unresolved_count,ambiguous_count,error_count,nullif(warnings_json,'[]')
  FROM resolution_record r CROSS JOIN resolution_scope s ON s.input_scope=r.input_scope;
CREATE UNIQUE INDEX resolution_id ON resolution_compact(id);
-- verify runs
DROP TABLE resolution_record;
ALTER TABLE resolution_compact RENAME TO resolution_record;
CREATE VIEW entity_resolution_runs AS SELECT r.id, coalesce(r.method,'structured-identifier-then-exact-name') method,
              coalesce(r.version,'1.0.1') version,s.input_scope,r.started_at,
              CASE WHEN r.finished='' THEN r.started_at ELSE r.finished END finished_at,
              resolved_count,unresolved_count,ambiguous_count,error_count,coalesce(warnings,'[]') warnings_json
              FROM resolution_record r CROSS JOIN resolution_scope s ON r.scope=s.scope;
CREATE TRIGGER resolution_begin INSTEAD OF INSERT ON entity_resolution_runs BEGIN
              INSERT OR IGNORE INTO resolution_scope(input_scope) VALUES(NEW.input_scope);
              INSERT INTO resolution_record(id,scope,started_at,finished,method,version,resolved_count,unresolved_count,ambiguous_count,error_count,warnings)
              VALUES(NEW.id,(SELECT scope FROM resolution_scope WHERE input_scope=NEW.input_scope),NEW.started_at,NEW.finished_at,
              NEW.method,NEW.version,coalesce(NEW.resolved_count,0),coalesce(NEW.unresolved_count,0),
              coalesce(NEW.ambiguous_count,0),coalesce(NEW.error_count,0),coalesce(NEW.warnings_json,'[]')); END;
CREATE TRIGGER resolution_finish INSTEAD OF UPDATE ON entity_resolution_runs BEGIN
              SELECT CASE WHEN OLD.finished_at IS NOT NULL OR NEW.id IS NOT OLD.id OR NEW.started_at IS NOT OLD.started_at
                OR NEW.input_scope IS NOT OLD.input_scope OR NEW.version IS NOT OLD.version OR NEW.method IS NOT OLD.method
                THEN RAISE(ABORT,'immutable resolution') END;
              UPDATE resolution_record SET finished=NEW.finished_at,resolved_count=NEW.resolved_count,
                unresolved_count=NEW.unresolved_count,ambiguous_count=NEW.ambiguous_count,
                error_count=NEW.error_count,warnings=NEW.warnings_json WHERE id=OLD.id; END;

-- checks
ALTER TABLE ct_check RENAME TO ct_check_record;
DROP TRIGGER ct_check_UPDATE;
UPDATE ct_check_record SET coverage=replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(coverage,'"source_id":',char(1)),'"target_id":',char(2)),'"run_id":',char(3)),'"target_run_id":',char(4)),'"payload_run_id":',char(5)),'"requested_from":',char(6)),'"requested_to":',char(7)),'"effective_runs":',char(8)),'"collection_finished_at":',char(14)),'"observed_from":',char(15)),'"observed_to":',char(16)),'"examined":',char(17)),'"pending":',char(18)),'"evidence_id":',char(19)),'"required_scope_complete":',char(20)),'"history_complete":',char(21)),'"last_success_at":',char(22)),'"reason":',char(23)),'"backoff_until":',char(24));
CREATE TRIGGER ct_check_UPDATE BEFORE UPDATE ON ct_check_record BEGIN SELECT RAISE(ABORT,'immutable research'); END;
CREATE VIEW ct_check AS SELECT seq,item_id,attempt,revision,due_at,started_at,finished_at,result,replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(coverage,char(1),'"source_id":'),char(2),'"target_id":'),char(3),'"run_id":'),char(4),'"target_run_id":'),char(5),'"payload_run_id":'),char(6),'"requested_from":'),char(7),'"requested_to":'),char(8),'"effective_runs":'),char(14),'"collection_finished_at":'),char(15),'"observed_from":'),char(16),'"observed_to":'),char(17),'"examined":'),char(18),'"pending":'),char(19),'"evidence_id":'),char(20),'"required_scope_complete":'),char(21),'"history_complete":'),char(22),'"last_success_at":'),char(23),'"reason":'),char(24),'"backoff_until":') coverage,next_at FROM ct_check_record;
CREATE TRIGGER ct_check_add INSTEAD OF INSERT ON ct_check BEGIN
                SELECT CASE WHEN NOT json_valid(NEW.coverage) THEN RAISE(ABORT,'invalid coverage') END;
                INSERT INTO ct_check_record VALUES(NEW.seq,NEW.item_id,NEW.attempt,NEW.revision,NEW.due_at,NEW.started_at,NEW.finished_at,
                  NEW.result,replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(NEW.coverage,'"source_id":',char(1)),'"target_id":',char(2)),'"run_id":',char(3)),'"target_run_id":',char(4)),'"payload_run_id":',char(5)),'"requested_from":',char(6)),'"requested_to":',char(7)),'"effective_runs":',char(8)),'"collection_finished_at":',char(14)),'"observed_from":',char(15)),'"observed_to":',char(16)),'"examined":',char(17)),'"pending":',char(18)),'"evidence_id":',char(19)),'"required_scope_complete":',char(20)),'"history_complete":',char(21)),'"last_success_at":',char(22)),'"reason":',char(23)),'"backoff_until":',char(24)),NEW.next_at); END;

CREATE TABLE research_storage(layout INTEGER PRIMARY KEY CHECK(layout=2));
INSERT INTO research_storage VALUES(2);
