// Read-only recovery, never retry successful or semantically invalid batches.
export const MIS_FIRST_TIMEOUT_MS=5_000;
export const MIS_RETRY_TIMEOUT_MS=6_000;
export const MIS_MAX_RECOVERY_BATCHES=3;
export const MIS_MAX_SPLIT_RECOVERY_BATCHES=5;
export const MIS_SPLIT_RECOVERY_CONCURRENCY=3;
export const MIS_SPLIT_TIMEOUT_MS=4_000;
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
  const partialRows:T[]=[];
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
  // Partial transport failure with known working batches: reduce payload and
  // connection pressure. At most ten additional calls, no nested retries.
  // Preserve successful halves even when their sibling fails, but retain the
  // parent error so the full-market completeness gate cannot be bypassed.
  if(failed.length>MIS_MAX_RECOVERY_BATCHES &&
     failed.length<=MIS_MAX_SPLIT_RECOVERY_BATCHES &&
     failed.length<batches.length){
    const eligible=failed.filter(index=>{
      const r=results[index];return r.status==="rejected"&&transient(r.reason);
    });
    const jobs=eligible.flatMap(index=>{
      const batch=batches[index];
      const mid=Math.ceil(batch.length/2);
      return [batch.slice(0,mid),batch.slice(mid)].filter(part=>part.length).map(symbols=>({index,symbols}));
    });
    const attempts=new Map<number,PromiseSettledResult<T[]>[]>();
    let next=0;
    await Promise.all(Array.from({length:Math.min(concurrency,MIS_SPLIT_RECOVERY_CONCURRENCY,jobs.length)},async()=>{
      while(true){
        const pos=next++;if(pos>=jobs.length)return;
        const {index,symbols}=jobs[pos];
        let result:PromiseSettledResult<T[]>;
        try{result={status:"fulfilled",value:await load(symbols,MIS_SPLIT_TIMEOUT_MS)};}
        catch(reason){result={status:"rejected",reason};}
        const list=attempts.get(index)??[];list.push(result);attempts.set(index,list);
      }
    }));
    for(const index of eligible){
      const first=results[index];if(first.status!=="rejected")continue;
      const parts=attempts.get(index)??[];
      const rows=parts.flatMap(r=>r.status==="fulfilled"?r.value:[]);
      const errors=parts.flatMap(r=>r.status==="rejected"?[message(r.reason)]:[]);
      if(parts.length>0&&!errors.length){
        results[index]={status:"fulfilled",value:rows};
        recovered.push("MIS batch "+(index+1)+"/"+batches.length+" split recovered: "+message(first.reason));
      }else{
        partialRows.push(...rows);
        results[index]={status:"rejected",reason:Error("initial: "+message(first.reason)+"; split: "+(errors.join("; ")||"no result"))};
      }
    }
  }
  return {results,recovered:recovered.sort(),partialRows};
}

