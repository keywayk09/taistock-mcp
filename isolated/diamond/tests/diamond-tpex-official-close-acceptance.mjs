import {mkdir,writeFile} from "node:fs/promises";
import {runTpexOfficialCloseConsumer} from "../src/v6/tpex-official-close-consumer.ts";

const repository="keywayk09/taistock-mcp";
const branch="codex/diamond-r12-isolated-remote-e2e-20261215";
const artifactPath="artifacts/tpex-completed-session-diagnostics.json";
const env={GITHUB_DATA_REPO:repository,GITHUB_DATA_BRANCH:branch,GITHUB_DATA_TOKEN:process.env.GITHUB_TOKEN};
const failureClass=(message)=>/DATE|SESSION_DATE|ROLLOVER/i.test(message)?"SOURCE_DATE_MISMATCH":
  /HTTP_\d{3}/i.test(message)?"SOURCE_HTTP_ERROR":/TIMEOUT|timed out|AbortError/i.test(message)?"SOURCE_TIMEOUT":
  /HEADER|SCHEMA|IDENTITY|ROW|BODY_LIMIT/i.test(message)?"SOURCE_SCHEMA_ERROR":/EMPTY|BODY/i.test(message)?"SOURCE_EMPTY_RESPONSE":"RUN_ERROR";
const save=async value=>{await mkdir("artifacts",{recursive:true});await writeFile(artifactPath,JSON.stringify(value,null,2)+"\n","utf8");};
let artifact;
try{
  const result=await runTpexOfficialCloseConsumer(env,{repository,branch},"2330");
  artifact={schema:"diamond-tpex-completed-session-diagnostics/v1",run_id:process.env.GITHUB_RUN_ID??null,
    run_attempt:process.env.GITHUB_RUN_ATTEMPT??null,commit:process.env.GITHUB_SHA??null,
    status:result.price_eligible?"PRICE_GATE_PASSED":"PRICE_GATE_FAILED",date:result.date,
    master_content_hash:result.master_content_hash,price_source:result.price_source,
    source_receipts:result.source_receipts,source_diagnostics:result.source_diagnostics,
    verified_price:result.verified_price,threshold:result.threshold,price_eligible:result.price_eligible,
    ohlc_status:result.ohlc_status,canonical_write_allowed:false};
  await save(artifact);
  console.log(JSON.stringify({status:artifact.status,date:artifact.date,source_receipts:artifact.source_receipts,
    source_coverage:artifact.source_diagnostics?.source_coverage,verified_price:artifact.verified_price,
    threshold:artifact.threshold,price_eligible:artifact.price_eligible,ohlc_status:artifact.ohlc_status,
    artifact:artifactPath,canonical_write_allowed:false}));
  if(result.status!=="ISOLATED_CYCLE"||result.price_source!=="TPEX_OFFICIAL_CLOSE"
    ||result.price_eligible!==true||result.canonical_write_allowed!==false)process.exitCode=1;
}catch(error){
  const message=String(error);
  artifact={schema:"diamond-tpex-completed-session-diagnostics/v1",run_id:process.env.GITHUB_RUN_ID??null,
    run_attempt:process.env.GITHUB_RUN_ATTEMPT??null,commit:process.env.GITHUB_SHA??null,
    status:"RUN_FAILED",failure_class:failureClass(message),error:message,canonical_write_allowed:false};
  await save(artifact);
  console.log(JSON.stringify({status:artifact.status,failure_class:artifact.failure_class,error:artifact.error,
    artifact:artifactPath,canonical_write_allowed:false}));
  process.exitCode=1;
}
