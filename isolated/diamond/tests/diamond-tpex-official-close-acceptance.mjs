import {runTpexOfficialCloseConsumer} from "../src/v6/tpex-official-close-consumer.ts";

const repository="keywayk09/taistock-mcp";
const branch="codex/diamond-r12-isolated-remote-e2e-20261215";
const env={GITHUB_DATA_REPO:repository,GITHUB_DATA_BRANCH:branch,GITHUB_DATA_TOKEN:process.env.GITHUB_TOKEN};
const result=await runTpexOfficialCloseConsumer(env,{repository,branch},"2330");
const summary={status:result.status,date:result.date,master_content_hash:result.master_content_hash,
  price_source:result.price_source,source_receipts:result.source_receipts,price_status:result.price_status,verified_price:result.verified_price,
  threshold:result.threshold,price_eligible:result.price_eligible,ohlc_status:result.ohlc_status,
  canonical_write_allowed:false};
console.log(JSON.stringify(summary));
if(result.status!=="ISOLATED_CYCLE"||result.price_source!=="TPEX_OFFICIAL_CLOSE"
  ||result.price_status!=="EXACT_DATE"||result.verified_price<882||result.canonical_write_allowed!==false){
  process.exitCode=1;
}
