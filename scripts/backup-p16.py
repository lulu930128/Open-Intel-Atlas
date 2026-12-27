"""Offline rollback material. Snapshot the WAL via SQLite and extend a verified immutable archive with only missing payloads."""
import argparse
import os
import base64
import datetime
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import sqlite3


def reader(path, sealed=False):
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro" + ("&immutable=1" if sealed else ""), uri=True)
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
    # A checkpoint is immutable. Never treat an existing one as a fresh backup.
    from tempfile import TemporaryDirectory
    if out.exists():
        components(out)
        raise FileExistsError("verified checkpoint exists; select a new destination")
    with TemporaryDirectory(dir=out.parent,prefix=".ola-checkpoint-") as tmp:
        stage = Path(tmp)/"checkpoint"
        report = write_checkpoint(main,base,stage,out)
        stage.rename(out)
    print(json.dumps(report))

def write_checkpoint(main,base,out,final):
    receipt = json.loads((base / "verified.json").read_text())
    seed = (base / receipt.get("seed","raw.db")).resolve()
    check(not Path(str(seed)+"-wal").exists() or not Path(str(seed)+"-wal").stat().st_size)
    check(digest(seed) == receipt["raw.db"][1])
    seed_db = reader(seed,True)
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
    copy = reader(original,True)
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
    report = dict(snapshot=stamp, original=original.name, archive_id=aid, seed=os.path.relpath(seed,final).replace(os.sep,"/"), format=2,
                  version=version, cursor=cursor, payloads=len(required), added=len(required-old),
                  documents=copy.execute("SELECT count(*) FROM documents").fetchone()[0],
                  schema=copy.execute("SELECT max(version) FROM schema_migrations").fetchone()[0])
    copy.close()
    for path in [original, delta, seed]:
        report[path.name] = [path.stat().st_size, digest(path) if path != seed else receipt["raw.db"][1]]
    (out/"verified.json").write_text(json.dumps(report, indent=2))
    return report


def components(out, override=None):
    out = out.resolve()
    r = json.loads((out / "verified.json").read_text(encoding="utf8"))
    check(Path(r["original"]).name == r["original"] and r["original"] == "original.db")
    seed = Path(override) if override else (out / r["seed"])
    delta, original = out / "payloads.jsonl.gz", out / r["original"]
    for path in (seed, delta, original):
        check(path.is_file() and not path.is_symlink())
        if path != delta:
            check(not any(Path(str(path)+s).exists() and Path(str(path)+s).stat().st_size
                          for s in ("-wal","-journal")))
        check([path.stat().st_size,digest(path)] == r["raw.db" if path==seed else path.name])
    return r,seed.resolve(),delta,original


def materialize(out, target, override=None, pair=False):
    # Build privately, then publish only the checked result. No writes to source files.
    from tempfile import TemporaryDirectory
    from contextlib import closing
    target = target.absolute()
    check(not target.exists() and not target.is_symlink() and target.parent.is_dir())
    check(not any(Path(str(target)+s).exists() for s in ("-shm","-wal","-journal")))
    r,seed,delta,original = components(out,override)
    with TemporaryDirectory(dir=target.parent,prefix=".ola-restore-") as stage:
        raw = Path(stage)/"raw.db"
        main = Path(stage)/"original.db"
        shutil.copyfile(seed,raw)
        check(digest(raw)==r["raw.db"][1])
        with closing(sqlite3.connect(raw)) as db:
            db.execute("PRAGMA temp_store=MEMORY")
            db.execute("PRAGMA journal_mode=DELETE")
            db.executemany("INSERT INTO raw_payloads(digest,payload_text) VALUES(?,CAST(? AS TEXT))",delta_rows(delta))
            check(db.total_changes==r["added"])
            check(db.execute("SELECT archive_id FROM raw_archive_identity").fetchall()==[(r["archive_id"],)])
            check(db.execute("PRAGMA quick_check").fetchall()==[("ok",)])
            db.commit()
            available = {x[0] for x in db.execute("SELECT digest FROM raw_payloads")}
        if pair:
            shutil.copyfile(original,main)
            check(digest(main)==r["original.db"][1])
        with closing(sqlite3.connect(main if pair else original.as_uri()+"?mode=ro&immutable=1",uri=True)) as db:
            db.execute("PRAGMA temp_store=MEMORY")
            check(db.execute("SELECT archive_id FROM raw_archive_binding").fetchall()==[(r["archive_id"],)])
            required={x[0] for x in db.execute("SELECT digest FROM raw_payloads")}
            check(len(required)==r["payloads"] and required<=available)
            if pair:
                db.execute("PRAGMA journal_mode=DELETE")
                db.execute("UPDATE raw_archive_binding SET main_path=?,archive_path=?",
                           (str(target/"original.db"),str(target/"raw.db")))
                check(db.execute("PRAGMA quick_check").fetchall()==[("ok",)])
                check(not db.execute("PRAGMA foreign_key_check").fetchone())
                db.commit()
        if pair:
            # The final paths are already bound. No temporary or live dependency.
            Path(stage).rename(target)
        else:
            raw.rename(target)
    return dict(verified=True,seed=str(seed),payloads=len(required),added=r["added"],pair=pair)


def manifest(out,seed=None):
    import os
    r,raw,_,_=components(out,seed)
    return dict(r,seed=os.path.relpath(raw,out).replace(os.sep,"/"),
                format=2,lifecycle="immutable checkpoint; retain until all referencing snapshots retire")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("out", type=Path)
    parser.add_argument("--main", type=Path)
    parser.add_argument("--base", type=Path)
    parser.add_argument("--materialize", type=Path)
    parser.add_argument("--seed",type=Path)
    parser.add_argument("--restore-pair",type=Path)
    parser.add_argument("--manifest",action="store_true")
    args = parser.parse_args()
    if args.manifest:
        print(json.dumps(manifest(args.out,args.seed)))
        raise SystemExit
    if args.restore_pair:
        print(json.dumps(materialize(args.out,args.restore_pair,args.seed,True)))
        raise SystemExit
    if args.materialize:
        print(json.dumps(materialize(args.out, args.materialize,args.seed)))
    elif args.main and args.base:
        snapshot(args.main, args.base, args.out)
    else:
        parser.error("supply --main and --base, or --materialize")
