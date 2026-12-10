"""Independent public TDCC roster discovery only; never production eligibility."""
import csv, datetime as dt, hashlib, io, json, re, urllib.request
from collections import Counter, defaultdict
from zoneinfo import ZoneInfo
URL="https://opendata.tdcc.com.tw/getOD.ashx?id=1-1"
LIMIT=16_000_000
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        return None
def normalize(s):
    s=s.strip()
    m=re.fullmatch(r"(\d{3,4})[-/.]?(\d{2})[-/.]?(\d{2})",s)
    if not m:return None
    try:return dt.date(int(m[1])+(1911 if len(m[1])==3 else 0),int(m[2]),int(m[3])).isoformat()
    except ValueError:return None
def inspect(raw,expected):
    if len(raw)>LIMIT:raise ValueError("BODY_LIMIT")
    try: text=raw.decode("utf-8-sig",errors="strict")
    except UnicodeDecodeError:text=raw.decode("cp950",errors="strict")
    reader=csv.DictReader(io.StringIO(text))
    fields=reader.fieldnames or []
    clean=lambda s: re.sub(r"[\s\ufeff]+","",s or "")
    aliases=[("證券代號",),("證券名稱",),("市場別",),("更新日期",)]
    hits=[[f for f in fields if clean(f) in a] for a in aliases]
    if any(len(x)!=1 for x in hits):raise ValueError("HEADER_UNVERIFIED:"+str(fields)[:500])
    code,name,market,date=[x[0] for x in hits]
    group=defaultdict(list)
    all_markets=Counter()
    total=0
    for r in reader:
        if None in r or any(r.get(f) is None for f in (code,name,market,date)):raise ValueError("ROW_SCHEMA")
        total+=1
        m=clean(r[market]);all_markets[m]+=1
        c=clean(r[code]);n=clean(r[name])
        if not re.fullmatch(r"[1-9]\d{3}",c) or not n or re.search(r"ETF|ETN|指數|債|權證|正2|反1|槓桿|特別股",n,re.I):continue
        group[m].append((c,n,normalize(clean(r[date]))))
    groups={}
    for m,rows in sorted(group.items()):
        counts=Counter(d or "UNVERIFIED" for _,_,d in rows)
        ids=Counter(c for c,_,_ in rows)
        groups[m]={"rows":len(rows),"unique":len(ids),"duplicate_count":sum(v-1 for v in ids.values()),"row_update_dates_top":counts.most_common(8),"date_exact_rows":counts[expected],"date_unverified_rows":counts["UNVERIFIED"],"all_row_dates_exact":counts[expected]==len(rows),"sample":[{"symbol":c,"name":n,"row_update_date":d} for c,n,d in rows[:3]]}
    return {"expected_date":expected,"fields":fields,"raw_rows":total,"all_market_labels":dict(all_markets),"four_digit_candidates":groups,"sha256":hashlib.sha256(raw).hexdigest(),"bytes":len(raw),"source":URL,"row_update_date_not_assumed_publication_date":True,"production_eligible":False}
def selftest():
    raw="證券代號,證券名稱,市場別,更新日期\n1815,富喬,上櫃,115/12/10\n3115,富榮綱,上櫃,115/12/09\n0050,ETF,上市,115/12/10\n".encode()
    x=inspect(raw,"2026-12-10")
    assert x["four_digit_candidates"]["上櫃"]["rows"]==2
    assert x["four_digit_candidates"]["上櫃"]["date_exact_rows"]==1
    assert not x["four_digit_candidates"]["上櫃"]["all_row_dates_exact"]
    assert not x["production_eligible"]
    print("TDCC discovery fixture PASS")
if __name__=="__main__":
    selftest()
    expected=dt.datetime.now(ZoneInfo("Asia/Taipei")).date().isoformat()
    try:
        req=urllib.request.Request(URL,headers={"Accept":"text/csv,*/*","User-Agent":"taistock-mcp-stable-market/1.0"})
        with urllib.request.build_opener(NoRedirect()).open(req,timeout=12) as resp:
            if resp.status!=200 or resp.geturl()!=URL:raise ValueError("SOURCE_IDENTITY")
            raw=resp.read(LIMIT+1)
        print("TDCC_ROSTER_DISCOVERY",json.dumps(inspect(raw,expected),ensure_ascii=False))
    except Exception as e:
        print("TDCC_ROSTER_UNOBSERVABLE",type(e).__name__,str(e)[:500])
