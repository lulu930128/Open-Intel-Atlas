"""Stage a dual SQLite pair from a checkpointed offline schema-13/14/15/16 snapshot.

Outputs stay in a private work directory. Reuse it only with the same immutable
snapshot and final paths. Copy and verify the staged files before publication.
"""
import argparse
import hashlib
import json
import sqlite3
import uuid
from contextlib import closing
from pathlib import Path
from shutil import copyfile


def emit(**event):
    print(json.dumps(event), flush=True)


def check(db):
    # The schema-13 parent key shares its WITHOUT ROWID tree with overflow
    # payloads. Keep index and overflow pages warm for the full FK walk.
    db.execute("PRAGMA cache_size=-1048576")
    db.execute("PRAGMA mmap_size=17179869184")
    assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "integrity_check"
    emit(phase="integrity_check", result="ok")
    assert not db.execute("PRAGMA foreign_key_check").fetchone(), "foreign_key_check"
    emit(phase="foreign_key_check", violations=0)


def counts(db):
    names = [r[0] for r in db.execute("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
    return {name: db.execute('SELECT count(*) FROM "' + name.replace('"', '""') + '"').fetchone()[0] for name in names}


def stage(source, work, main_path, archive_path):
    if not __debug__:
        raise RuntimeError("Validation requires Python without -O")
    work.mkdir(exist_ok=True, parents=True)
    if not source.is_file() or Path(str(source) + "-wal").exists():
        raise ValueError("Expected a checkpointed standalone snapshot")
    identity_file = work / "stage.json"
    spec = dict(source=str(source.resolve()), size=source.stat().st_size,
                mtime=source.stat().st_mtime_ns, main_path=str(main_path.resolve()), archive_path=str(archive_path.resolve()))
    if identity_file.exists():
        identity = json.loads(identity_file.read_text())
        if identity["spec"] != spec:
            raise ValueError("Staging inputs changed")
    else:
        if any(work.iterdir()):
            raise ValueError("Expected an empty private work directory")
        identity = dict(spec=spec, archive_id=str(uuid.uuid4()))
        with identity_file.open("x") as out:
            json.dump(identity, out)
    archive_id = identity["archive_id"]
    raw_path = work / "raw_payloads.sqlite"
    with closing(sqlite3.connect(source.as_uri() + "?immutable=1", uri=True)) as old, closing(sqlite3.connect(raw_path)) as raw:
        assert old.execute("SELECT max(version) FROM schema_migrations").fetchone() in ((13,), (14,), (15,), (16,))
        assert not old.execute("SELECT 1 FROM raw_fetch_records WHERE payload_text IS NOT NULL LIMIT 1").fetchone(), "undrained inline payloads"
        check(old)
        original_counts = counts(old)
        emit(phase="source_verified", counts=original_counts)
        raw.execute("PRAGMA cache_size=-65536")
        raw.executescript("""
            CREATE TABLE IF NOT EXISTS raw_archive_identity(singleton INTEGER PRIMARY KEY CHECK(singleton=1), archive_id TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS raw_payloads(digest TEXT PRIMARY KEY, payload_text TEXT NOT NULL);
        """)
        raw.execute("INSERT OR IGNORE INTO raw_archive_identity VALUES(1,?)", (archive_id,))
        assert raw.execute("SELECT archive_id FROM raw_archive_identity").fetchall() == [(archive_id,)]
        raw.commit()
        last = raw.execute("SELECT max(digest) FROM raw_payloads").fetchone()[0] or ""
        rows = old.execute("SELECT digest,CAST(payload_text AS BLOB) FROM raw_payloads WHERE digest>? ORDER BY digest", (last,))
        inserted = 0
        for digest, data in rows:
            assert hashlib.sha256(data).hexdigest() == digest, digest
            raw.execute("INSERT INTO raw_payloads VALUES(?,CAST(? AS TEXT))", (digest, data))
            inserted += 1
            if inserted % 2048 == 0:
                raw.commit()
                if inserted % 16384 == 0:
                    emit(phase="raw_copy", inserted=inserted)
        raw.commit()
        # Compare every ordered member including the actual bytes on both sides.
        before = old.execute("SELECT digest,CAST(payload_text AS BLOB) FROM raw_payloads ORDER BY digest")
        after = raw.execute("SELECT digest,CAST(payload_text AS BLOB) FROM raw_payloads ORDER BY digest")
        members = size = 0
        digest_set = hashlib.sha256()
        for digest, data in before:
            assert after.fetchone() == (digest, data) and hashlib.sha256(data).hexdigest() == digest, digest
            digest_set.update(bytes.fromhex(digest))
            members += 1
            size += len(data)
        assert after.fetchone() is None
        check(raw)
        raw.execute("PRAGMA journal_mode=WAL")
        emit(phase="payload_parity", members=members, bytes=size, set_sha256=digest_set.hexdigest(), missing=0, extra=0)
        view_sql = old.execute("SELECT sql FROM sqlite_schema WHERE name='raw_fetches'").fetchone()[0]
    stage_main = work / "transform.sqlite"
    # Rebuild only from the frozen source if a previous run interrupted copyfile.
    # Completed stage files have a separate durable marker.
    if not (work / "transform.ready").is_file():
        # A torn private transform can have a hot rollback journal.
        for suffix in ("", "-journal", "-wal", "-shm"):
            Path(str(stage_main) + suffix).unlink(missing_ok=True)
        copyfile(source, stage_main)
        with closing(sqlite3.connect(stage_main)) as main:
            main.execute("PRAGMA journal_mode=DELETE")
            main.execute("PRAGMA foreign_keys=OFF")
            main.execute("PRAGMA secure_delete=OFF")
            main.execute("BEGIN IMMEDIATE")
            main.execute("DROP VIEW raw_fetches")
            main.execute("CREATE TABLE raw_index(digest TEXT PRIMARY KEY) WITHOUT ROWID")
            main.execute("INSERT INTO raw_index SELECT digest FROM raw_payloads")
            main.execute("DROP TABLE raw_payloads")
            main.execute("ALTER TABLE raw_index RENAME TO raw_payloads")
            main.execute("""CREATE TABLE raw_archive_binding(singleton INTEGER PRIMARY KEY CHECK(singleton=1),
                         archive_id TEXT NOT NULL, main_path TEXT NOT NULL, archive_path TEXT NOT NULL)""")
            main.execute("INSERT INTO raw_archive_binding VALUES(1,?,?,?)", (archive_id, spec["main_path"], spec["archive_path"]))
            expression = "coalesce(p.payload_text,r.payload_text)"
            join = " LEFT JOIN raw_payloads p ON p.digest=r.payload_digest"
            assert expression in view_sql and join in view_sql
            main.execute(view_sql.replace(expression, "coalesce(r.payload_text,CAST(atlas_raw_bytes(r.payload_digest) AS TEXT))").replace(join, ""))
            main.commit()
        (work / "transform.ready").touch()
    compact = work / "atlas.sqlite"
    if not (work / "compact.ready").is_file():
        if compact.exists():
            compact.unlink()  # private partial VACUUM output
        with closing(sqlite3.connect(stage_main)) as main:
            main.create_function("atlas_raw_bytes", 1, lambda _: None)
            main.execute("VACUUM INTO ?", (str(compact),))
        (work / "compact.ready").touch()
    with closing(sqlite3.connect(compact.as_uri() + "?immutable=1", uri=True)) as main:
        main.create_function("atlas_raw_bytes", 1, lambda _: None)
        check(main)
        final_counts = counts(main)
        assert final_counts.pop("raw_archive_binding") == 1 and final_counts == original_counts
        main.execute("ATTACH DATABASE ? AS original", (source.as_uri()+"?immutable=1",))
        main.execute("PRAGMA original.mmap_size=17179869184")
        # The compatibility view exposes fetch rowid. VACUUM must retain its identity.
        assert not main.execute("""SELECT 1 FROM main.raw_fetch_records r JOIN original.raw_fetch_records o
            ON o.id=r.id WHERE r.rowid!=o.rowid OR r.payload_digest IS NOT o.payload_digest LIMIT 1""").fetchone()
        main.execute("ATTACH DATABASE ? AS raw", (raw_path.as_uri()+"?immutable=1",))
        for left, right in [("main","raw"),("raw","main")]:
            assert not main.execute(f"SELECT digest FROM {left}.raw_payloads EXCEPT SELECT digest FROM {right}.raw_payloads LIMIT 1").fetchone()
        orphan = main.execute("SELECT count(*) FROM (SELECT digest FROM main.raw_payloads EXCEPT SELECT payload_digest FROM raw_fetch_records)").fetchone()[0]
        emit(phase="pair_verified", archive_id=archive_id, tables=len(final_counts), integrity="ok", fk=0, missing=0, external_extra=0, unreferenced_digests=orphan, main_bytes=compact.stat().st_size, raw_bytes=raw_path.stat().st_size)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("source", "work", "main_path", "archive_path"):
        parser.add_argument(arg, type=lambda p: Path(p).resolve())
    stage(**vars(parser.parse_args()))
