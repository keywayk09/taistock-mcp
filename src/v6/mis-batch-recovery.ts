// Read-only recovery, never retry successful or semantically invalid batches.
export const MIS_FIRST_TIMEOUT_MS=5_000;
export const MIS_RETRY_TIMEOUT_MS=6_000;
export const MIS_MAX_RECOVERY_BATCHES=3;
function transient(error:unknown){
  const name=error instanceof Error?error.name:"";
  const message=error instanceof Error?error.message:String(error);
  return /^(AbortError|TimeoutError|TypeError)$/.test(name)||/TWSE MIS OTC HTTP (?:429|5\d\d):/.test(message);
}
function message(error:unknown){return error instanceof Error?error.message:String(error);}
export async function loadMisBatchesWithRecovery<T>(
  batches:string[][],concurrency:number,load:(symbols:string[],timeoutMs:number)=>Promise<T[]>,
){
  const results:PromiseSettledResult<T[]>[]=new Array(batches.length);
  let cursor=0;
  const workers=Array.from({length:Math.min(concurrency,batches.length)},async()=>{
    while(true){
      const index=cursor++;
      if(index>=batches.length)return;
      try{results[index]={status:"fulfilled",value:await load(batches[index],MIS_FIRST_TIMEOUT_MS)};}
      catch(reason){results[index]={status:"rejected",reason};}
    }
  });
  await Promise.all(workers);
  const failed=results.flatMap((r,index)=>r.status==="rejected"?[index]:[]);
  const recovered:string[]=[];
  // A broad outage is not a reason to repeat the entire market request.
  if(failed.length>0&&failed.length<=MIS_MAX_RECOVERY_BATCHES){
    const eligible=failed.filter(index=>{
      const r=results[index];return r.status==="rejected"&&transient(r.reason);
    });
    let next=0;
    await Promise.all(Array.from({length:Math.min(concurrency,eligible.length)},async()=>{
      while(true){
        const pos=next++;if(pos>=eligible.length)return;
        const index=eligible[pos],first=results[index];
        if(first.status!=="rejected")continue;
        try{
          results[index]={status:"fulfilled",value:await load(batches[index],MIS_RETRY_TIMEOUT_MS)};
          recovered.push("MIS batch "+(index+1)+"/"+batches.length+" recovered: "+message(first.reason));
        }catch(reason){
          results[index]={status:"rejected",reason:Error("initial: "+message(first.reason)+"; retry: "+message(reason))};
        }
      }
    }));
  }
  return {results,recovered:recovered.sort()};
}
