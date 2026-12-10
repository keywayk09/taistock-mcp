"""Same-date public TPEx company metadata only. Existing relay writer owns publication."""
import csv
import datetime as dt
import hashlib
import io
import json
import pathlib
import re
import sys
import urllib.request
from zoneinfo import ZoneInfo

JSON_URL = "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O"
CSV_URL = "https://mopsfin.twse.com.tw/opendata/t187ap03_O.csv"
MINIMUM = 881
SCHEMA = "TPEX_COMPANY_MASTER_RELAY_V1"

def ordinary(code, name):
    return bool(re.fullmatch(r"[1-9][0-9]{3}", code)) and not re.search(r"ETF|ETN|指數|債券|債|權證|正2|反1|槓桿|特別股", name, re.I)

def normalize(raw, day):
    expected = f"{day.year-1911}{day.month:02d}{day.day:02d}"
    if not isinstance(raw, list) or not raw:
        raise ValueError("MASTER_SCHEMA")
    rows = {}
    for row in raw:
        if str(row.get("Date", "")).strip() != expected:
            raise ValueError("MASTER_DATE")
        code = str(row.get("SecuritiesCompanyCode", "")).strip()
        name = str(row.get("CompanyAbbreviation", "")).strip()
        if not code or not name:
            raise ValueError("MASTER_IDENTITY")
        if not ordinary(code, name):
            continue
        if code in rows:
            raise ValueError("MASTER_DUPLICATE")
        rows[code] = {"Date": expected, "SecuritiesCompanyCode": code, "CompanyAbbreviation": name,
                      "SecuritiesIndustryCode": str(row.get("SecuritiesIndustryCode", "")).strip()}
    return rows

def make_envelope(raw, csv_rows, day, minimum=MINIMUM):
    rows = normalize(raw, day)
    expected = f"{day.year-1911}{day.month:02d}{day.day:02d}"
    if not csv_rows or any(str(r.get("出表日期", "")).strip() != expected for r in csv_rows):
        raise ValueError("MASTER_CSV_DATE")
    ids = [str(r["公司代號"]).strip() for r in csv_rows if ordinary(str(r["公司代號"]).strip(), str(r["公司簡稱"]).strip())]
    if len(ids) != len(set(ids)) or set(ids) != set(rows) or len(rows) < minimum:
        raise ValueError("MASTER_ID_SET_MISMATCH")
    payload = json.dumps([rows[k] for k in sorted(rows)], ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    return {"schema": SCHEMA, "source_owner": "TPEx", "source_date": day.isoformat(),
            "endpoint": JSON_URL, "row_count": len(rows), "csv_count": len(ids),
            "intersection_count": len(rows), "sha256": hashlib.sha256(payload.encode()).hexdigest(), "payload": payload}

def valid(envelope, day):
    try:
        payload = envelope["payload"]
        rows = normalize(json.loads(payload), day)
        count = len(rows)
        return (envelope["schema"] == SCHEMA and envelope["source_owner"] == "TPEx"
                and envelope["source_date"] == day.isoformat() and envelope["endpoint"] == JSON_URL
                and hashlib.sha256(payload.encode()).hexdigest() == envelope["sha256"]
                and count >= MINIMUM and len(json.loads(payload)) == count
                and envelope["row_count"] == envelope["csv_count"] == envelope["intersection_count"] == count)
    except Exception:
        return False

def read(url):
    req = urllib.request.Request(url, headers={"User-Agent": "taistock-mcp-read-only-preflight/1.0", "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=12) as r:
        if r.status != 200 or "/errors" in r.geturl():
            raise ValueError("MASTER_HTTP")
        return r.read().decode("utf-8-sig")

def capture(root, day):
    path = root / day.isoformat() / "company-master-v1.json"
    if path.exists():
        try:
            if valid(json.loads(path.read_text(encoding="utf-8")), day):
                print("TPEx company master relay retained", day)
                return
        except Exception:
            pass
    envelope = make_envelope(json.loads(read(JSON_URL)), list(csv.DictReader(io.StringIO(read(CSV_URL)))), day)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(envelope, ensure_ascii=False, separators=(",", ":"))+"\n", encoding="utf-8")
    tmp.replace(path)
    print("TPEx company master relay verified", day, envelope["row_count"], envelope["sha256"])

def master_publication_day(now=None):
    now = now if now is not None else dt.datetime.now(ZoneInfo("Asia/Taipei"))
    day = now.astimezone(ZoneInfo("Asia/Taipei")).date()
    while day.weekday() >= 5:
        day -= dt.timedelta(days=1)
    return day

def self_test():
    day = dt.date(2026, 12, 7)
    raw = [{"Date":"1151207","SecuritiesCompanyCode":"5347","CompanyAbbreviation":"世界","SecuritiesIndustryCode":"24"}]
    csv_rows = [{"出表日期":"1151207","公司代號":"5347","公司簡稱":"世界"}]
    e = make_envelope(raw,csv_rows,day,1)
    assert e["row_count"] == 1 and e["csv_count"] == 1 and e["intersection_count"] == 1
    assert hashlib.sha256(e["payload"].encode()).hexdigest() == e["sha256"]
    for bad, c in [(raw+raw,csv_rows),([dict(raw[0],Date="1151204")],csv_rows),(raw,[{"出表日期":"1151207","公司代號":"5348","公司簡稱":"錯"}]),(raw,[dict(csv_rows[0],出表日期="1151204")]),(raw,[{"公司代號":"5347","公司簡稱":"世界"}]),(raw,csv_rows+[dict(csv_rows[0],出表日期="1151206")])]:
        try:
            make_envelope(bad,c,day,1)
        except ValueError:
            continue
        raise AssertionError("invalid master accepted")
    tz = ZoneInfo("Asia/Taipei")
    for timestamp, expected in [("2026-12-10T08:00:00","2026-12-10"),("2026-12-10T16:59:00","2026-12-10"),("2026-12-10T17:00:00","2026-12-10"),("2026-12-14T00:05:00","2026-12-14"),("2026-12-12T08:00:00","2026-12-11"),("2026-12-13T23:59:00","2026-12-11")]:
        assert master_publication_day(dt.datetime.fromisoformat(timestamp).replace(tzinfo=tz)).isoformat() == expected
    assert master_publication_day(dt.datetime.fromisoformat("2026-12-09T16:05:00+00:00")).isoformat() == "2026-12-10"
    print("TPEx company master writer fixture PASS; publication date independent of completed chip session")

if __name__ == "__main__":
    if sys.argv[1] == "--self-test":
        self_test()
    else:
        if len(sys.argv) > 2:
            day = dt.date.fromisoformat(sys.argv[2])
            if day.weekday() >= 5:
                raise ValueError("MASTER_PINNED_DATE_NOT_WEEKDAY")
        else:
            day = master_publication_day()
        try:
            capture(pathlib.Path(sys.argv[1]), day)
        except Exception as exc:
            # Never prevent publication of already verified chip datasets.
            print("::warning::TPEx company master relay unavailable: " + str(exc))
