// Isolate transport failures per official endpoint and runtime isolate.
// Never store payloads, never weaken exact-date or integrity gates.
type State={failures:number;openUntil:number;probe:boolean;epoch:number};
export class SourceTransportBreaker {
  private readonly states=new Map<string,State>();
  private readonly threshold:number;
  private readonly cooldownMs:number;
  private readonly now:()=>number;
  constructor(threshold=2,cooldownMs=60_000,now:()=>number=Date.now){
    this.threshold=threshold;this.cooldownMs=cooldownMs;this.now=now;
  }
  async read<T>(key:string,load:()=>Promise<T>,transportFailure:(error:unknown)=>boolean):Promise<T>{
    let state=this.states.get(key);
    if(!state){state={failures:0,openUntil:0,probe:false,epoch:0};this.states.set(key,state);}
    const s=state;
    if(s.openUntil>this.now()||s.probe)throw Error("SOURCE_CIRCUIT_OPEN:"+key);
    const halfOpen=s.openUntil>0;
    if(halfOpen)s.probe=true;
    const epoch=s.epoch;
    try{
      const value=await load();
      if(s.epoch===epoch){s.failures=0;s.openUntil=0;}
      return value;
    }catch(error){
      // A response from before the circuit opened must not change its new state.
      if(s.epoch!==epoch)throw error;
      if(transportFailure(error)){
        s.failures++;
        if(halfOpen||s.failures>=this.threshold){s.openUntil=this.now()+this.cooldownMs;s.epoch++;}
      }else{s.failures=0;s.openUntil=0;}
      throw error;
    }finally{if(halfOpen)s.probe=false;}
  }
}
export function isSourceTransportFailure(error:unknown){
  const message=error instanceof Error?error.message:String(error);
  const name=error instanceof Error?error.name:"";
  return /^(AbortError|TimeoutError|TypeError)$/.test(name)
    || /_redirect_30[12378]:[^\s]*\/errors(?:[/?#]|$)|_http_(?:429|5\d\d):/.test(message);
}
