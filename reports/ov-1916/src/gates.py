import json,os,glob,datetime,re,collections
R=os.path.expanduser('~/.local/share/farcoolercanary/workflow/receipts')
start=datetime.datetime(2026,12,3).timestamp()
out=[]
for e in os.scandir(R):
    if not e.name.endswith('.json') or e.name.count('.')!=1: continue
    if e.stat().st_mtime<start: continue
    try: j=json.load(open(e.path))
    except Exception: continue
    if not isinstance(j,dict): continue
    eff=(j.get('binding') or {}).get('effect') or {}
    if not isinstance(eff,dict): continue
    if 'gate' not in str(eff.get('operation',{}).get('adapter_version','')): continue
    oc=j.get('outcome',{})
    kind=next(iter(oc)) if isinstance(oc,dict) and oc else str(oc)
    det=oc.get(kind,{}) if isinstance(oc,dict) else {}
    first=(det.get('failure') or {}).get('firstLine','') if isinstance(det,dict) else ''
    brief=det.get('brief','') if isinstance(det,dict) else ''
    m=re.search(r'output-wf1-[0-9a-f]+',first+brief)
    members=[x['item'] for x in eff.get('members',[])] or [eff.get('item')]
    out.append(dict(t=datetime.datetime.fromtimestamp(e.stat().st_mtime).isoformat()[:16],receipt=e.name,kind=kind,item=eff.get('item'),members=members,candidate=eff.get('candidate'),base=j['binding'].get('base'),out=m[0] if m else None,first=first[:400],brief=brief[:1500]))
json.dump(out,open('gates.json','w'),indent=0)
print(len(out),collections.Counter(o['kind'] for o in out))
