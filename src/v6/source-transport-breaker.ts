// Isolate transport failures per official endpoint and runtime isolate.
// Never store payloads, never weaken exact-date or integrity gates.
type State={failures:number;openUntil:number;probe:boolean};
export class SourceTransportBreaker {
  private readonly states=new Map<string,State>();
  constructor(private readonly threshold=2,private readonly cooldownMs=60_000,private readonly now:()=>number=Date.now){}
  async read<T>(key:string,load:()=>Promise<T>,transportFailure:(error:unknown)=>boolean):Promise<T>{
    let state=this.states.get(key);
    if(!state){state={failures:0,openUntil:0,probe:false};this.states.set(key,state);}
    const s=state;
    if(s.openUntil>this.now()||s.probe)throw Error("SOURCE_CIRCUIT_OPEN:"+key);
    const halfOpen=s.openUntil>0;
    if(halfOpen)s.probe=true;
    try{
      const value=await load();
      s.failures=0;s.openUntil=0;
      return value;
    }catch(error){
      if(transportFailure(error)){
        s.failures++;
        if(halfOpen||s.failures>=this.threshold)s.openUntil=this.now()+this.cooldownMs;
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
