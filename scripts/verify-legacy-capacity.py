"""Preserve superseded verification artifacts as byte-identical deltas, never delete.
For legacy DBs only. New checkpoints use backup-p16 with logical payload deltas.
"""
import argparse,hashlib,json,os,sqlite3,struct,gzip,shutil,runpy
from contextlib import closing,nullcontext
from pathlib import Path
from tempfile import TemporaryDirectory

backup=runpy.run_path(str(Path(__file__).with_name("backup-p16.py")))
digest,check=backup["digest"],backup["check"]
base=Path("C:/work/engineering/Open Intel Atlas/verification")
root=base/"OLA-CAP-20261226"
seed=base/"OLA-20261226-P16-r2-111/pre111/raw.db"
main=base/"OLA-20261226-P16-r3/pre112/original.db"
folders=["p34-1224/snapshot","p4b-1224/pre15","p4b-1224/before-r2","OLA-20261226-P16-r1/pre16",
         "OLA-20261226-P16-r1/preHotfix","OLA-20261226-P16-r2/pre110"]
def guard(p):
    check(p.is_file() and p.stat().st_nlink==1 and not p.is_symlink() and p.absolute()==p.resolve())
    check(not any(Path(str(p)+s).exists() and Path(str(p)+s).stat().st_size for s in ("-wal","-journal")))
def validate(p):
    guard(p)
    v=p.parent/"verified.json"
    return json.loads(v.read_text())[p.name][1] if v.exists() else None
def identity(p,raw):
    with closing(sqlite3.connect(p.as_uri()+"?mode=ro&immutable=1",uri=True)) as db:
        db.execute("pragma temp_store=memory")
        table="raw_archive_identity" if raw else "raw_archive_binding"
        aid=db.execute("select archive_id from "+table).fetchone()[0]
        n=db.execute("select count(*) from "+("raw_payloads" if raw else "documents")).fetchone()[0]
        return [aid,n]
def encode(p,ref,delta):
    original=hashlib.sha256()
    with p.open("rb",buffering=2**20) as a,ref.open("rb",buffering=2**20) as b,gzip.open(delta,"xb",compresslevel=1) as z:
        i=0
        while data:=a.read(16384):
            original.update(data)
            if data!=b.read(len(data)):
                z.write(struct.pack("<QI",i,len(data))+data)
            i+=len(data)
    return original.hexdigest()
def decode(ref,delta,target,spec):
    with ref.open("rb",buffering=2**20) as b,gzip.open(delta,"rb") as z,(target.open("xb") if target else nullcontext()) as f:
        pos=0
        h=hashlib.sha256()
        def write(data):
            nonlocal pos
            h.update(data)
            pos+=len(data)
            if f:f.write(data)
        def copy_to(end):
            check(pos<=end<=spec["size"])
            while end>pos:
                chunk=b.read(min(2**20,end-pos))
                check(chunk)
                write(chunk)
        while header:=z.read(12):
            offset,size=struct.unpack("<QI",header)
            copy_to(offset)
            check(0<size<=16384)
            data=z.read(size)
            check(len(data)==size)
            write(data)
            b.seek(pos)
        copy_to(spec["size"])
        check(h.hexdigest()==spec["sha256"])
def restore(spec_path,destination):
    spec=json.loads(spec_path.read_text())
    ref=(spec_path.parent/spec["seed"]).resolve()
    delta=spec_path.with_suffix(".gz")
    check(digest(ref)==spec["seed_sha256"] and digest(delta)==spec["delta_sha256"])
    check(not destination.exists())
    with TemporaryDirectory(dir=destination.parent) as d:
        file=Path(d)/"restored.db"
        decode(ref,delta,file,spec)
        file.rename(destination)
def run():
    temp=Path(os.environ["PROJECT_TEST_TEMP"]).resolve()
    check(temp.parent==Path(__file__).resolve().parents[1]/"temp")
    dest=root/"legacy"
    dest.mkdir(exist_ok=True)
    for ref in (seed,main):
        check(digest(ref)==validate(ref))
        raw=ref==seed
        aid,limit=identity(ref,raw)
        for folder in folders:
            area=base/folder
            stem=dest/(area.name+"-"+("raw" if raw else "main"))
            info=stem.with_suffix(".json")
            if info.exists():
                spec=json.loads(info.read_text())
                check(spec["restored"] and (dest/spec["seed"]).resolve()==ref.resolve())
                check(spec["seed_sha256"]==validate(ref) and digest(info.with_suffix(".gz"))==spec["delta_sha256"])
                continue
            [p]=area.glob("raw.db" if raw else "original*.db")
            expected=validate(p)
            key,n=identity(p,raw)
            check(aid==key and n<=limit)
            print("verify",p,n,flush=True)
            with TemporaryDirectory(dir=temp) as d:
                delta=Path(d)/"pages.gz"
                sha=encode(p,ref,delta)
                check(not expected or expected==sha)
                spec=dict(path=str(p),size=p.stat().st_size,sha256=sha,seed=os.path.relpath(ref,dest),
                    seed_sha256=validate(ref),delta_sha256=digest(delta),bytes=delta.stat().st_size,
                    archive_id=aid,rows=n,seed_rows=limit,prior_hash_verified=bool(expected))
                # Reassemble the whole file as a stream. Compare every byte by
                # original digest without writing yet another full DB to C.
                decode(ref,delta,None,spec)
                spec["restore_mode"]="stream-sha256"
                spec["restored"]=True
                delta.rename(stem.with_suffix(".gz"))
                info.write_text(json.dumps(spec,indent=2))
                print("verified",p,spec["size"],spec["bytes"],flush=True)
if __name__=="__main__":
    cli=argparse.ArgumentParser()
    cli.add_argument("--restore",nargs=2,type=Path)
    args=cli.parse_args()
    if args.restore:restore(*args.restore)
    else:run()
