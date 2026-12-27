"""Read-only OLA inventory. A closed file is never evidence of permission to delete it."""
import os, json, stat, re, datetime, sys
from pathlib import Path
import psutil
root=Path(__file__).resolve().parents[1]
work=Path("C:/work/engineering/Open Intel Atlas/verification")
external=Path("E:/data/Open Intel Atlas")
areas={"verification":work,"temp":root/"temp","local":root/"data/db","history":external/"archive","backup":external/"backups","live":external/"database"}
blocked=[]
def walk(directory):
    try:
        if directory.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            blocked.append(str(directory))
            return
        for p in directory.iterdir():
            s=p.lstat()
            if s.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                blocked.append(str(p))
            elif stat.S_ISDIR(s.st_mode):
                yield from walk(p)
            elif stat.S_ISREG(s.st_mode):
                yield p,s.st_size
    except OSError:
        blocked.append(str(directory))
opened={}
unreadable=0
for proc in psutil.process_iter(['name']):
    if proc.info['name'] not in ('node.exe','python.exe','pythonw.exe','sqlite3.exe','powershell.exe','pwsh.exe'):continue
    try:
        for f in proc.open_files():
            if 'open intel atlas' in f.path.lower():opened.setdefault(f.path.lower(),[]).append(proc.pid)
    except (psutil.Error,OSError):unreadable+=1
roles={"verification":"retained engineering evidence or rollback","temp":"test artifacts, ownership and lock verification required","local":"production or paired backup","history":"historical evidence","backup":"disaster recovery","live":"production external archive"}
report={"at":datetime.datetime.now().astimezone().isoformat(),"blocked":blocked,"process_access_errors":unreadable,"scope":"OLA database file references, open handles sampled for node/python/sqlite/powershell only; no removal allowed"}
receipts=[]
for area,base in areas.items():
    section=report[area]={"path":str(base),"bytes":0,"files":[],"directories":{}}
    for p,size in walk(base):
        k=p.relative_to(base).parts[0]
        section["directories"][k]=section["directories"].get(k,0)+size
        section["bytes"]+=size
        if area in ("verification","backup","local","history") and p.suffix.lower() in (".json",".md",".txt") and size<=1048576:
            try:receipts.append((p,p.read_text("utf-8-sig").replace("\\\\","/").replace("\\","/").lower()))
            except (UnicodeError,OSError):pass
        if re.search(r'\.(sqlite3?|db|bak)(?:-shm|-wal|-journal)?$',p.name,re.I) or size>=100*1024**2 or p.name in ('verified.json','payloads.jsonl.gz'):
            section["files"].append(dict(path=str(p),bytes=size,pids=opened.get(str(p).lower(),[]),retain=roles[area]))
    print(area,section['bytes'],len(section['files']),flush=True)
for area in areas:
    for item in report[area]["files"]:
        p=Path(item["path"])
        item['references']=[str(f) for f,text in receipts if f!=p and (p.as_posix().lower() in text or (p.parent==f.parent and p.name.lower() in text))]
Path(sys.argv[1]).open("x",encoding="utf8").write(json.dumps(report,ensure_ascii=False,indent=2))
