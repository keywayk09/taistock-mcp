import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getTpexInstitutionalPayload, getTpexMarginPayload } from "../src/v6/tpex-cloudflare-transport.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

function embeddedPython(workflow: string) {
  const match = workflow.match(/python - <<'PY'\n([\s\S]*?)\n\s+PY(?:\n|$)/);
  assert.ok(match, "workflow Python heredoc missing");
  const lines = match[1].split("\n");
  const nonEmpty = lines.filter((line) => line.trim());
  const minIndent = Math.min(...nonEmpty.map((line) => line.match(/^\s*/)?.[0].length ?? 0));
  return lines.map((line) => line.slice(Math.min(minIndent, line.length))).join("\n");
}

function assertPythonCompiles(label: string, workflow: string) {
  const python = embeddedPython(workflow);
  const result = spawnSync("python3", ["-c", "import sys; compile(sys.stdin.read(), '<workflow>', 'exec')"], {
    input: python,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `${label} embedded Python syntax failed:\n${result.stderr}`);
}

assert.equal(fs.existsSync(path.join(root, ".github/workflows/market-data-github-archive.yml")), false);

const store = read("src/v6/github-data-store.ts");
assert.match(store, /keywayk09\/tv-papertrader/);
assert.match(store, /DEFAULT_GITHUB_DATA_BRANCH = "main"/);

const capture = read("scripts/capture-tw-market-data.ts");
assert.match(capture, /https:\/\/www\.tpex\.org\.tw\/openapi\/v1\/tpex_3insti_daily_trading/);
assert.match(capture, /tpex_mainboard_margin_balance/);
assert.match(capture, /tpex_margin_sbl/);
assert.match(capture, /tpex_short_sell/);
assert.match(capture, /source_date_mismatch/);
assert.match(capture, /sha256|sha\(/i);
assert.match(capture, /dueLayerKeys/);
assert.match(capture, /rawCapture/);
assert.match(capture, /validateDate/);

// Daily relay must use the same exact-date modern TPEx contract already proven by History.
// Latest-only OpenAPI is not sufficient because margin/SBL can remain on the prior trade date
// after institutional data has already advanced.
const dailyRelay = read(".github/workflows/tpex-official-relay-v2.yml");
assert.match(dailyRelay, /\/www\/zh-tw\/insti\/dailyTrade\?type=Daily&sect=EW&date=/);
assert.match(dailyRelay, /\/www\/zh-tw\/margin\/balance\?date=/);
assert.match(dailyRelay, /\/www\/zh-tw\/margin\/sbl\?date=/);
assert.match(dailyRelay, /3itrade_hedge_result\.php/);
assert.match(dailyRelay, /margin_bal_result\.php/);
assert.match(dailyRelay, /institutional_openapi/);
assert.match(dailyRelay, /margin_openapi/);
assert.match(dailyRelay, /exact_openapi_rows/);
assert.match(dailyRelay, /TPEX_INSTI_OPENAPI/);
assert.match(dailyRelay, /TPEX_MARGIN_OPENAPI/);
assert.match(dailyRelay, /exact_table/);
assert.match(dailyRelay, /source_date_mismatch/);
assert.match(dailyRelay, /Asia\/Taipei/);
assert.match(dailyRelay, /sbl_balance/);
assert.match(dailyRelay, /sbl_volume/);
assert.match(dailyRelay, /existing_manifest/);
assert.match(dailyRelay, /REQUIRED_DATASETS/);
assert.match(dailyRelay, /warrant_quotes/);
assert.match(dailyRelay, /tpex_warrant_quts/);
assert.match(dailyRelay, /TPEX_WARRANT_OPENAPI/);
const watchdogWarrant = read(".github/workflows/tpex-relay-watchdog-v1.yml");
assert.match(watchdogWarrant, /warrant_quotes/);
assert.match(watchdogWarrant, /tpex_warrant_quts/);
assertPythonCompiles("Watchdog relay", watchdogWarrant);
assert.match(dailyRelay, /21:15/);
assert.match(dailyRelay, /22:15/);
assert.match(dailyRelay, /22:45/);
assert.match(dailyRelay, /group: tpex-official-relay-v2/);
assert.doesNotMatch(dailyRelay, /grouped\.setdefault\(item\[0\]/);
assertPythonCompiles("Daily relay", dailyRelay);
assert.match(dailyRelay, /if: github\.ref == 'refs\/heads\/main'/);
assert.match(dailyRelay, /TPEX_RELAY_BASE_SHA=\$base/);
assert.match(dailyRelay, /RELAY_BASE_CHANGED/);
assert.match(dailyRelay, /RELAY_PUBLICATION_UNVERIFIED/);
assert.match(dailyRelay, /RELAY_GIT_READBACK_VERIFIED/);
assert.match(dailyRelay,/Record automatic Worker roster readback after Git publication\n\s+if: always\(\) && steps.publish.outcome == 'success'/);
assert.match(dailyRelay,/ROSTER_STAGED_RECEIPT: \/tmp\/diamond-roster-staged-receipt\.json/);
assert.match(dailyRelay,/ROSTER_RELAY_SHA: \$\{\{ steps.publish.outputs.relay_sha \}\}/);
assert.ok(dailyRelay.indexOf("cp scripts/verify-published-roster-worker.ts")<dailyRelay.indexOf("git checkout -B market-data-relay"));

assert.match(dailyRelay, /cron: '15 0,2,4 \* \* 1-5'/);
assert.match(dailyRelay, /Capture exact-date official TPEx datasets\n\s+if: steps.mode.outputs.roster_only != 'true'/);
assert.match(dailyRelay, /Enforce report-critical TPEx datasets after publishing\n\s+if: steps.mode.outputs.roster_only != 'true'/);
assert.match(dailyRelay, /ROSTER_PUBLICATION_READBACK_READY identity_metadata_only=true decision_eligible=false/);
assert.match(dailyRelay, /if: always\(\) && steps.publish.outcome == 'success'/);
// Exercise exact mode-selection shell with a fake date command, no network.
{
  const mode=dailyRelay.match(/- name: Select roster recovery or completed chip session[\s\S]*?run: \|\n([\s\S]*?)\n\s+- name: Load existing monotonic relay cache/);
  assert.ok(mode);
  const shell=mode[1].split("\n").map(l=>l.replace(/^ {10}/,"")).join("\n");
  const tmp=fs.mkdtempSync(path.join(process.env.RUNNER_TEMP||"/tmp","relay-mode-"));
  try{
    const output=path.join(tmp,"output");
    for(const [event,schedule,hour,day,expected] of [
      ["schedule","15 0,2,4 * * 1-5","08","4","true"],
      ["schedule","15 0,2,4 * * 1-5","12","4","true"],
      ["schedule","15 9 * * 1-5","17","4","false"],
      ["schedule","15 9 * * 1-5","08","4","false"],
      ["push","","16","4","true"],
      ["workflow_dispatch","","18","4","false"],
      ["schedule","15 0,2,4 * * 1-5","08","6","reject"]
    ]){
      fs.writeFileSync(output,"");
      const r=spawnSync("bash",["-c",'date(){ if [ "$1" = "+%H" ]; then echo "$FIXTURE_HOUR"; else echo "$FIXTURE_DAY"; fi; }\n'+shell],{encoding:"utf8",env:{...process.env,GITHUB_OUTPUT:output,RELAY_EVENT:event,RELAY_SCHEDULE:schedule,FIXTURE_HOUR:hour,FIXTURE_DAY:day}});
      if(expected==="reject"){assert.notEqual(r.status,0);assert.equal(fs.readFileSync(output,"utf8"),"");}
      else{assert.equal(r.status,0,r.stderr);assert.equal(fs.readFileSync(output,"utf8").trim(),"roster_only="+expected);}
    }
    console.log("Existing writer roster-only schedule and completed-chip isolation: PASS");
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
}
// Execute the actual workflow publication shell against an isolated local Git remote.
{
  const sandbox = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || "/tmp", "relay-publish-fixture-"));
  const origin = path.join(sandbox, "origin.git"), work = path.join(sandbox, "work"), stage = path.join(sandbox, "stage");
  const rel = "data/market-data/tpex-relay";
  function git(args: string[], cwd = sandbox) {
    const r = spawnSync("git", args, {cwd, encoding:"utf8"});
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  }
  try {
    git(["init","--bare",origin]);
    git(["init","-b","market-data-relay",work]);
    git(["config","user.name","fixture"],work); git(["config","user.email","fixture@example.invalid"],work);
    fs.mkdirSync(path.join(work,rel),{recursive:true});
    fs.writeFileSync(path.join(work,rel,"old.json"),"old\n");
    git(["add","."],work); git(["commit","-m","seed"],work);
    git(["remote","add","origin",origin],work); git(["push","-u","origin","market-data-relay"],work);
    const base=git(["rev-parse","HEAD"],work);
    fs.mkdirSync(path.join(stage,rel),{recursive:true});
    fs.writeFileSync(path.join(stage,rel,"old.json"),"old\n");
    fs.writeFileSync(path.join(stage,rel,"new.json"),"new\n");
    const block=dailyRelay.match(/- name: Publish relay cache branch\n\s+id: publish\n\s+shell: bash\n\s+run: \|\n([\s\S]*?)\n\s+- name: Enforce report-critical/);
    assert.ok(block);
    const shell=block[1].split("\n").map(l=>l.replace(/^ {10}/,"")).join("\n").replaceAll("/tmp/tpex-relay-build",stage);
    const run=(expected:string)=>spawnSync("bash",["-c",shell],{cwd:work,encoding:"utf8",env:{...process.env,TPEX_RELAY_BASE_SHA:expected,GITHUB_OUTPUT:path.join(sandbox,"publish-output")}});
    const first=run(base); assert.equal(first.status,0,first.stderr); assert.match(first.stdout,/RELAY_GIT_READBACK_VERIFIED/);
    const tip=git(["rev-parse","HEAD"],work); assert.notEqual(tip,base);
    assert.equal(git(["--git-dir",origin,"show",tip+":"+rel+"/new.json"]),"new");
    const noop=run(tip); assert.equal(noop.status,0,noop.stderr); assert.match(noop.stdout,/RELAY_GIT_READBACK_VERIFIED/);
    assert.equal(git(["rev-parse","HEAD"],work),tip);
    const stale=run(base); assert.notEqual(stale.status,0); assert.match(stale.stderr,/RELAY_BASE_CHANGED/);
    assert.equal(git(["--git-dir",origin,"rev-parse","refs/heads/market-data-relay"]),tip);
    console.log("Relay publication actual shell: push/readback, no-op readback and stale-base rejection PASS");
  } finally {fs.rmSync(sandbox,{recursive:true,force:true});}
}


// Cloudflare recovery must not rely only on the retired legacy PHP SBL endpoint.
// The recovery order is direct OpenAPI -> immutable relay -> modern exact-date official JSON
// -> legacy PHP only for transport-level modern failures. Exact-date semantic failures remain
// hard fail-closed and must never be hidden by the legacy endpoint.
const tpexTransport = read("src/v6/tpex-cloudflare-transport.ts");
assert.match(tpexTransport, /\/www\/zh-tw\/margin\/sbl\?date=/);
assert.match(tpexTransport, /TPEX_SBL_MODERN_WEB_JSON/);
assert.match(tpexTransport, /modernExactDateRows/);
assert.match(tpexTransport, /normalizeSblRows/);
assert.match(tpexTransport, /isModernSblSemanticError/);
assert.match(tpexTransport, /source_date_mismatch/);
assert.match(tpexTransport, /table_date_mismatch/);
assert.match(tpexTransport, /root_not_object/);
assert.match(tpexTransport, /tables_missing/);
assert.match(tpexTransport, /exact_date_empty/);
assert.match(tpexTransport, /if \(isModernSblSemanticError\(modernError\)\) throw modernError/);
assert.match(tpexTransport, /getLegacyOfficialWebSblDataset/);
assert.match(tpexTransport, /TPEX_SBL_OFFICIAL_FALLBACK_failed/);
const sblRecoveryStart = tpexTransport.indexOf("async function getOfficialWebSblDataset");
const sblRecoveryEnd = tpexTransport.indexOf("export async function getTpexJson", sblRecoveryStart);
assert.ok(sblRecoveryStart >= 0 && sblRecoveryEnd > sblRecoveryStart, "SBL recovery wrapper missing");
const sblRecoveryBlock = tpexTransport.slice(sblRecoveryStart, sblRecoveryEnd);
const modernPos = sblRecoveryBlock.indexOf("TPEX_SBL_MODERN_WEB_JSON");
const legacyPos = sblRecoveryBlock.indexOf("getLegacyOfficialWebSblDataset");
assert.ok(modernPos >= 0 && legacyPos > modernPos, "modern exact-date SBL recovery must precede legacy PHP fallback");

// The watchdog must share the exact same concurrency group as the official relay writer.
// Its final wake remains 22:40 Taipei, while the Cloudflare DAILY_RECOVERY epoch is now
// intentionally allowed to continue through 23:55. This gives late official/relay data a
// bounded same-day self-heal window without reopening the checkpoint after midnight.
const watchdogRelay = read(".github/workflows/tpex-relay-watchdog-v1.yml");
const marketSchedule = read("src/v6/market-data-schedule.ts");
assert.match(marketSchedule, /inSameDayRecoveryWindow/);
assert.match(marketSchedule, /hour === 23/);
assert.match(marketSchedule, /23:55/);
assert.match(marketSchedule, /checkpointIso\(date, 22, 15\)/);
assert.match(watchdogRelay, /22:40/);
assert.match(watchdogRelay, /cron: '40 14 \* \* 1-5'/);
assert.match(watchdogRelay, /group: tpex-official-relay-v2/);
assert.doesNotMatch(watchdogRelay, /group: tpex-relay-watchdog-v1/);
assert.doesNotMatch(watchdogRelay, /cron: '50 14 \* \* 1-5'/);
assert.doesNotMatch(watchdogRelay, /cron: '0 15 \* \* 1-5'/);

// Transient TPEx transport failures are retryable, but semantic/date validation remains
// fail-closed. Production observed an initial HTTP 520 followed by a clean rerun, so the
// watchdog must absorb only bounded transient transport failures and then give up.
assert.match(watchdogRelay, /urllib\.error/);
assert.match(watchdogRelay, /http\.client/);
assert.match(watchdogRelay, /IncompleteRead/);
assert.match(watchdogRelay, /ConnectionResetError/);
assert.match(watchdogRelay, /time\.sleep/);
assert.match(watchdogRelay, /520/);
assert.match(watchdogRelay, /429/);
assert.match(watchdogRelay, /502/);
assert.match(watchdogRelay, /503/);
assert.match(watchdogRelay, /504/);
assert.match(watchdogRelay, /2\s*,\s*5\s*,\s*10/);
assert.match(watchdogRelay, /source_date_mismatch/);
assertPythonCompiles("TPEx relay watchdog", watchdogRelay);

// Historical exact-date capture may classify an old date as no-trading only when ALL
// independent TPEx datasets are empty. A partial empty remains a hard data error.
const historyRelay = read(".github/workflows/tpex-historical-relay-v1.yml");
assert.match(historyRelay, /ALL_EXACT_DATE_TPEX_DATASETS_EMPTY/);
assert.match(historyRelay, /exact_date_dataset_partial_empty/);
assert.match(historyRelay, /NO_TRADING_DAY/);
assert.match(historyRelay, /skipped_no_trading_dates/);
assert.match(historyRelay, /last_skipped_no_trading_date/);
assert.match(historyRelay, /if\s+all\(/);
assert.match(historyRelay, /if\s+any\(/);
assert.match(historyRelay, /target\s*=\s*anchor\s*-\s*dt\.timedelta\(days=HORIZON_DAYS\s*-\s*1\)/);
assertPythonCompiles("Historical relay", historyRelay);

assert.equal(fs.existsSync(path.join(root, "src/v6/github-canonical-sync.ts")), false);
assert.equal(fs.existsSync(path.join(root, "src/v6/tpex-official-relay.ts")), false);
assert.equal(fs.existsSync(path.join(root, "src/v6/tpex-market-data-backfill.ts")), false);
assert.equal(fs.existsSync(path.join(root, ".github/workflows/tpex-official-relay.yml")), false);


// Exact-date TPEx recovery regression: upstream latest-only OpenAPI redirects
// to /errors while the relay exists but lacks institutional/margin snapshots.
// A modern day-addressable official response can recover only if it proves the
// requested date at both root/table. Undated legacy PHP must never be relabelled.
assert.match(tpexTransport, /TPEX_3INSTI_MODERN_EXACT_DATE/);
assert.match(tpexTransport, /TPEX_MARGIN_MODERN_EXACT_DATE/);
assert.match(tpexTransport, /legacy_exact_date_unverifiable/);
assert.match(tpexTransport, /requireEveryRowRequestedDate/);
assert.match(tpexTransport, /TPEX_RELAY_.*row_date_missing|requireEveryRowRequestedDate\(body, tradeDate, "TPEX_RELAY_"/);

assert.match(dailyRelay, /Enforce report-critical TPEx datasets after publishing/);
assert.match(dailyRelay, /SystemExit\(1\)/);
assert.match(dailyRelay, /23:15 \/ 23:45/);
const originalTpexFetch = globalThis.fetch;
const testDay = "2026-10-08";
let modernMode: "ready" | "stale" | "redirect" = "ready";
let openApiMode: "redirect" | "mixed" | "undated" | "ready" = "redirect";
let legacyCalls = 0;
const instRow = Array(24).fill("0");
instRow[0] = "5347";
instRow[1] = "世界";
instRow[10] = "1200000";
instRow[13] = "100000";
instRow[22] = "5000";
instRow[23] = "1305000";
const marginRow = Array(15).fill("0");
marginRow[0] = "5347";
marginRow[1] = "世界";
marginRow[2] = "12000";
marginRow[6] = "11777";
marginRow[10] = "445";
marginRow[14] = "600";
let nativeInstitutionalCalls=0;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  const json = (body: unknown) => new Response(JSON.stringify(body), {
    status: 200, headers: { "content-type": "application/json" },
  });
  const redirect = () => new Response("", {
    status: 302, headers: { location: "https://www.tpex.org.tw/errors" },
  });
  if (url.includes("/openapi/v1/tpex_")) {
    if(url.includes("tpex_3insti_daily_trading"))nativeInstitutionalCalls++;
    if (openApiMode === "redirect") return redirect();
    if (openApiMode === "mixed") return json([{ Date: testDay }, { Date: "2026-10-07" }]);
    if (openApiMode === "undated") return json([{ Date: testDay }, { "證券代號": "5347" }]);
    return json([{ Date: testDay, "證券代號": "5347" }]);
  }
  if (url.includes("/market-data/tpex-relay/2026-10-08/manifest.json")) {
    return json({ schema: "TPEX_OFFICIAL_RELAY_V2", trade_date: testDay, source_owner: "TPEx", datasets: {} });
  }
  if (url.includes("/www/zh-tw/insti/dailyTrade")) {
    if (modernMode === "redirect") return redirect();
    return json({ date: modernMode === "stale" ? "20261007" : "20261008", tables: [
      { date: modernMode === "stale" ? "115/10/07" : "115/10/08", data: [instRow] },
    ] });
  }
  if (url.includes("/www/zh-tw/margin/balance")) {
    if (modernMode === "redirect") return redirect();
    return json({ date: modernMode === "stale" ? "20261007" : "20261008", tables: [
      { date: modernMode === "stale" ? "115/10/07" : "115/10/08", data: [marginRow] },
    ] });
  }
  if (url.includes("/web/stock/")) {
    legacyCalls += 1;
    return json({ aaData: [instRow] });
  }
  throw new Error("unexpected_tpex_test_url:" + url);
}) as typeof fetch;
const fixtureFetch:typeof fetch=(...args:Parameters<typeof fetch>)=>globalThis.fetch(...args);
try {
  const instRecovered = await getTpexInstitutionalPayload(testDay, fixtureFetch) as any[];
  const marginRecovered = await getTpexMarginPayload(testDay, fixtureFetch) as any[];
  assert.equal(instRecovered.length, 1);
  assert.equal(instRecovered[0].Date, testDay);
  assert.equal(instRecovered[0]["外資及陸資買賣超股數"], "1200000");
  assert.equal(marginRecovered.length, 1);
  assert.equal(marginRecovered[0].Date, testDay);
  assert.equal(marginRecovered[0]["融資今日餘額"], "11777");
  assert.equal(legacyCalls, 0);

  modernMode = "stale";
  await assert.rejects(() => getTpexInstitutionalPayload(testDay, fixtureFetch), /source_date_mismatch/);
  await assert.rejects(() => getTpexMarginPayload(testDay, fixtureFetch), /source_date_mismatch/);
  assert.equal(legacyCalls, 0, "stale verified modern dates must never trigger unverifiable PHP fallback");

  // Latest-only OpenAPI must reject any stale OR undated row, not just
  // inspect the first dated row and silently label the rest as today's data.
  modernMode = "stale";
  openApiMode = "mixed";
  await assert.rejects(() => getTpexInstitutionalPayload(testDay, fixtureFetch), /source_date_mismatch:2026-10-07@1/);
  await assert.rejects(() => getTpexMarginPayload(testDay, fixtureFetch), /source_date_mismatch:2026-10-07@1/);
  openApiMode = "undated";
  await assert.rejects(() => getTpexInstitutionalPayload(testDay, fixtureFetch), /row_date_missing:1/);
  await assert.rejects(() => getTpexMarginPayload(testDay, fixtureFetch), /row_date_missing:1/);
  openApiMode = "ready";
  const confirmedDirect = await getTpexInstitutionalPayload(testDay, fixtureFetch) as any[];
  assert.equal(confirmedDirect.length, 1);
  assert.equal(confirmedDirect[0].Date, testDay);
  openApiMode = "redirect";

  modernMode = "redirect";
  await assert.rejects(() => getTpexInstitutionalPayload(testDay, fixtureFetch), /legacy_exact_date_unverifiable/);
  await assert.rejects(() => getTpexMarginPayload(testDay, fixtureFetch), /legacy_exact_date_unverifiable/);
  assert.equal(legacyCalls, 2, "legacy is attempted but undated old rows must fail closed");

  // Exercise the production wrapper (no injected fetcher); network itself remains a fixture.
  nativeInstitutionalCalls=0;
  openApiMode="redirect";modernMode="ready";
  for(let i=0;i<3;i++){
    const rows=await getTpexInstitutionalPayload(testDay) as any[];
    assert.equal(rows[0].Date,testDay);
  }
  assert.equal(nativeInstitutionalCalls,2,"third call must skip the open direct circuit");
  openApiMode="ready";
  const isolatedMargin=await getTpexMarginPayload(testDay) as any[];
  assert.equal(isolatedMargin[0].Date,testDay);
  const injected=await getTpexInstitutionalPayload(testDay,fixtureFetch) as any[];
  assert.equal(injected[0].Date,testDay);
  assert.equal(nativeInstitutionalCalls,3,"injected transport stays outside native circuit");
  modernMode="stale";
  await assert.rejects(()=>getTpexInstitutionalPayload(testDay),/SOURCE_CIRCUIT_OPEN.*source_date_mismatch/);
  console.log("TPEx native transport wrapper circuit, endpoint isolation and exact-date fail-closed: PASS");
} finally {
  globalThis.fetch = originalTpexFetch;
}

console.log("P19 exact-date monotonic TPEx daily + historical no-trading evidence contracts passed");


{
  const fixture = embeddedPython(watchdogRelay)
    .replace("ROOT=pathlib.Path('/tmp/tpex-watchdog/data/market-data/tpex-relay')", "ROOT=pathlib.Path(os.environ['FIXTURE_ROOT'])")
    .replace("day=target_date(); trade_date=day.isoformat(); base=ROOT/trade_date", [
      "def exact_table(url,label,day):",
      "  if 'SBL' in label: raise RuntimeError('SBL_NOT_YET_PUBLISHED')",
      "  if 'MARGIN' in label and os.environ.get('FIXTURE_PHASE')=='1': raise RuntimeError('MARGIN_PENDING')",
      "  if 'INSTI' in label and os.environ.get('FIXTURE_PHASE')=='2': raise RuntimeError('INSTITUTIONAL_MUST_BE_RETAINED')",
      "  row=['0']*24; row[0]='5347'; row[1]='Fixture'; row[10]='100'; row[13]='20'; row[22]='5'; row[23]='125'",
      "  return [row]",
      "def fetch_bytes_with_retry(url,label): raise RuntimeError('WARRANT_NOT_YET_PUBLISHED')",
      "day=dt.date(2026,12,7); trade_date=day.isoformat(); base=ROOT/trade_date",
    ].join("\n"));
  const dir=fs.mkdtempSync(path.join(root,".relay-fixture-"));
  try {
    const run=(phase:string)=>spawnSync("python3",["-c",fixture],{encoding:"utf8",env:{...process.env,FIXTURE_ROOT:dir,FIXTURE_PHASE:phase}});
    const manifest=()=>JSON.parse(fs.readFileSync(path.join(dir,"2026-12-07","manifest.json"),"utf8"));
    const first=run("1"); assert.equal(first.status,0,first.stderr);
    const m1=manifest(); assert.equal(m1.status,"PARTIAL"); assert.deepEqual(Object.keys(m1.datasets),["institutional"]);
    assert.ok(m1.capture_errors.margin); assert.ok(m1.capture_errors.sbl_balance);
    const second=run("2"); assert.equal(second.status,0,second.stderr);
    const m2=manifest(); assert.equal(m2.status,"PARTIAL"); assert.deepEqual(Object.keys(m2.datasets).sort(),["institutional","margin"]);
    assert.deepEqual(m2.datasets.institutional,m1.datasets.institutional);
    assert.equal(m2.capture_errors.institutional,undefined);
    assert.deepEqual(m2.missing_datasets,["sbl_balance","sbl_volume","warrant_quotes"]);
    assert.ok(m2.capture_errors.warrant_quotes);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir,"latest.json"),"utf8")).trade_date,"2026-12-07");
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
}
console.log("TPEx watchdog partial exact-date publication and monotonic retention: PASS");

{
 const result=spawnSync("python3",["scripts/capture-tpex-company-master-relay.py","--self-test"],{cwd:root,encoding:"utf8"});
 assert.equal(result.status,0,result.stderr);
 assert.match(result.stdout,/writer fixture PASS/);
 assert.match(dailyRelay,/python3 scripts\/capture-tpex-company-master-relay\.py \/tmp\/tpex-relay-build\/data\/market-data\/tpex-relay/);
 assert.ok(dailyRelay.indexOf("Capture verified same-date company master envelope")<dailyRelay.indexOf("Publish relay cache branch"));
 console.log("TPEx company master relay writer fixture and existing writer ordering: PASS");
}


{
  // Execute the actual workflow date resolver, extracted as an AST node.
  // No network, filesystem publication, or dependence on the current clock.
  const driver = [
    "import ast, datetime as dt, sys",
    "from zoneinfo import ZoneInfo",
    "TAIPEI=ZoneInfo('Asia/Taipei')",
    "tree=ast.parse(sys.stdin.read())",
    "node=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='target_weekday')",
    "exec(compile(ast.Module(body=[node],type_ignores=[]),'<date-resolver>','exec'))",
    "cases=[('2026-12-09T07:29:00','2026-12-08'),('2026-12-09T08:04:00','2026-12-08'),('2026-12-09T08:43:00','2026-12-08'),('2026-12-09T16:59:59','2026-12-08'),('2026-12-09T17:00:00','2026-12-09'),('2026-12-09T22:42:00','2026-12-09'),('2026-12-10T00:01:00','2026-12-09'),('2026-12-12T12:00:00','2026-12-11'),('2026-12-13T22:00:00','2026-12-11'),('2026-12-14T08:00:00','2026-12-11'),('2026-12-14T17:00:00','2026-12-14')]",
    "for raw,expected in cases:",
    "  actual=target_weekday(dt.datetime.fromisoformat(raw).replace(tzinfo=TAIPEI)).isoformat()",
    "  assert actual==expected,(raw,actual,expected)",
    "print('date resolver 11/11 PASS')",
  ].join("\n");
  const result=spawnSync("python3",["-c",driver],{input:embeddedPython(dailyRelay),encoding:"utf8"});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/11\/11 PASS/);
  assert.match(dailyRelay,/TPEX_RELAY_TRADE_DATE=' \+ trade_date/);
  assert.doesNotMatch(dailyRelay,/capture-tpex-company-master-relay\.py .*"\$TPEX_RELAY_TRADE_DATE"/);
  assert.match(dailyRelay,/python3 scripts\/capture-tpex-company-master-relay\.py \/tmp\/tpex-relay-build\/data\/market-data\/tpex-relay\s*\n/);
  assert.match(read("scripts/capture-tpex-company-master-relay.py"),/day = master_publication_day\(\)/);
  assert.match(dailyRelay,/day = dt\.date\.fromisoformat\(os\.environ\['TPEX_RELAY_TRADE_DATE'\]\)/);
  assert.match(read("scripts/capture-tpex-company-master-relay.py"),/day = dt\.date\.fromisoformat\(sys\.argv\[2\]\)/);
  console.log("TPEx delayed relay completed-weekday resolver 11/11; independent master date and chip report date: PASS");
}

import "./official-isin-roster-release.test.ts";
import "./official-isin-mis.test.ts";
