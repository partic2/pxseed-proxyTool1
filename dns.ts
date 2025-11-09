import { TaskLocalRef } from "partic2/CodeRunner/jsutils2";
import { defaultHttpClient } from "partic2/jsutils1/webutils";
import { throwIfAbortError } from "partic2/jsutils1/base";



export let dohServer=new TaskLocalRef<Array<string>>([
    'https://45.90.28.28/resolve'
  ]);
  
  let cachedDohResult:Record<string,string>={}
  
  export async function dohQuery(servername:string){
    if(cachedDohResult[servername]!=undefined){
      return cachedDohResult[servername]
    }
    for(let dohUrl of dohServer.get()!){
      try{
        const url = `${dohUrl}?name=${encodeURIComponent(servername)}&type=A`;
        const response = await defaultHttpClient.fetch(url);
        const data = await response.json();
        if(data.Answer!=undefined && data.Answer.length>0){
          cachedDohResult[servername]=data.Answer[0].data;
          break;
        }
      }catch(err:any){
        throwIfAbortError(err);
      }
    }
    if(cachedDohResult[servername]!=undefined){
      return cachedDohResult[servername]
    }
    throw new Error(`server name ${servername} resolved failed`);
  }