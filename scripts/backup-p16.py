"""Offline rollback material. Snapshot the WAL via SQLite and extend a verified immutable archive with only missing payloads."""
import argparse
import base64
import datetime
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import sqlite3


def reader(path):
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    db.execute("PRAGMA query_only=ON")
    db.execute("PRAGMA temp_store=MEMORY")
    db.execute("BEGIN")
    return db


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def delta_rows(path):
    with gzip.open(path, "rt", encoding="ascii") as f:
        for line in f:
            key, text = json.loads(line)
            data = base64.b64decode(text, validate=True)
            if hashlib.sha256(data).hexdigest() != key:
                raise ValueError("payload mismatch")
            yield key, data


def check(condition):
    if not condition:
        raise ValueError("inconsistent backup, do not use")


def snapshot(main, base, out):
    receipt = json.loads((base / "verified.json").read_text())
    seed = base / "raw.db"
    check(digest(seed) == receipt["raw.db"][1])
    seed_db = reader(seed)
    old = {row[0] for row in seed_db.execute("SELECT digest FROM raw_payloads")}
    seed_db.close()
    out.mkdir(exist_ok=False)
    db = reader(main)
    aid, mp, ap = db.execute("SELECT archive_id,main_path,archive_path FROM raw_archive_binding").fetchone()
    check(main.resolve() == Path(mp) and aid == receipt["archive_id"])
    stamp = datetime.datetime.now(datetime.timezone.utc).isoformat()
    original = out / "original.db"
    with sqlite3.connect(original) as dest:
        db.backup(dest, pages=4096)
    db.close()
    dest.close()
    copy = reader(original)
    check(copy.execute("PRAGMA quick_check").fetchall() == [("ok",)])
    check(not copy.execute("PRAGMA foreign_key_check").fetchone())
    required = {r[0] for r in copy.execute("SELECT digest FROM raw_payloads")}
    raw = reader(Path(ap))
    check(raw.execute("SELECT archive_id FROM raw_archive_identity").fetchone() == (aid,))
    delta = out / "payloads.jsonl.gz"
    with gzip.open(delta, "xt", encoding="ascii", compresslevel=2) as f:
        for key in sorted(required - old):
            data, = raw.execute("SELECT CAST(payload_text AS BLOB) FROM raw_payloads WHERE digest=?", (key,)).fetchone()
            f.write(json.dumps([key, base64.b64encode(data).decode("ascii")]) + "\n")
    raw.close()
    check({k for k, _ in delta_rows(delta)} == required - old)
    version, cursor = copy.execute("SELECT version,cursor FROM topic_build WHERE active=1").fetchone()
    report = dict(snapshot=stamp, original=original.name, archive_id=aid, seed=str(seed.resolve()),
                  version=version, cursor=cursor, payloads=len(required), added=len(required-old),
                  documents=copy.execute("SELECT count(*) FROM documents").fetchone()[0],
                  schema=copy.execute("SELECT max(version) FROM schema_migrations").fetchone()[0])
    copy.close()
    for path in [original, delta, seed]:
        report[path.name] = [path.stat().st_size, digest(path) if path != seed else receipt["raw.db"][1]]
    (out/"verified.json").write_text(json.dumps(report, indent=2))
    print(report)


def materialize(out, target):
    # A new offline archive only. Never replace or rebind a live file.
    report = json.loads((out/"verified.json").read_text())
    seed = Path(report["seed"])
    delta = out / "payloads.jsonl.gz"
    for path in (seed, delta, out / report["original"]):
        check(digest(path) == report[path.name][1])
    with seed.open("rb") as src, target.open("xb") as dst:
        shutil.copyfileobj(src, dst)
    with sqlite3.connect(target) as db:
        db.executemany("INSERT INTO raw_payloads(digest,payload_text) VALUES(?,CAST(? AS TEXT))", delta_rows(delta))
        check(db.execute("SELECT archive_id FROM raw_archive_identity").fetchone() == (report["archive_id"],))
        check(db.execute("PRAGMA quick_check").fetchall() == [("ok",)])
    db.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("out", type=Path)
    parser.add_argument("--main", type=Path)
    parser.add_argument("--base", type=Path)
    parser.add_argument("--materialize", type=Path)
    args = parser.parse_args()
    if args.materialize:
        materialize(args.out, args.materialize)
    elif args.main and args.base:
        snapshot(args.main, args.base, args.out)
    else:
        parser.error("supply --main and --base, or --materialize")
