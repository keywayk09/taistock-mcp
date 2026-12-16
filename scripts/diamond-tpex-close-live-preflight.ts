import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {taipeiSnapshotDate} from "../src/v6/market-snapshot-date.ts";
import {isTpexCloseWindow,decodeTpexOfficialClose,parseTpexOfficialClose,TPEX_OFFICIAL_CLOSE_URL} from "../src/v6/tpex-official-close.ts";
const date=taipeiSnapshotDate();
if(!isTpexCloseWindow(date)){console.log("TPEX_CLOSE_DIAGNOSTIC_OUTSIDE_AFTER_CLOSE_WINDOW");process.exit(0);}
const symbols=readFileSync("scripts/diamond-mis-missing-live-preflight.ts","utf8").match(/const symbols="([0-9 ]+)"\.split/)?.[1].split(" ")??[];
if(symbols.length!==100||new Set(symbols).size!==100)throw Error("SAMPLE_IDENTITY");
const {stdout}=await promisify(execFile)("curl",["--silent","--show-error","--fail","--max-time","10","--max-filesize","4000000","--header","Accept: text/csv,*/*","--user-agent","taistock-mcp-stable-market/1.0","--write-out","\n%{http_code}",TPEX_OFFICIAL_CLOSE_URL],{encoding:"buffer",maxBuffer:4_100_000,timeout:11_000});
const end=stdout.lastIndexOf(10);
if(end<0||stdout.subarray(end+1).toString()!=="200")throw Error("TPEX_CLOSE_HTTP");
const raw=stdout.subarray(0,end);
const evidence=parseTpexOfficialClose(decodeTpexOfficialClose(raw),date,symbols);
const {rows,...summary}=evidence;
console.log("TPEX_OFFICIAL_CLOSE_CANDIDATE",JSON.stringify({...summary,sha256:createHash("sha256").update(raw).digest("hex"),sample:rows.filter(r=>["1815","3105","6274","3115","5601"].includes(r.symbol)),diagnostic_only:true}));
if(!evidence.after_close_candidate_eligible)process.exitCode=1;
