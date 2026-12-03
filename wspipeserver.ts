import { Io, Serializer } from "pxprpc/base";
import { WebSocketServerConnection } from "partic2/tjshelper/httpprot";
import { GetUrlQueryVariable2 } from "partic2/jsutils1/webutils";

export let wsPipe=new Map<string,Set<Io>>();
async function wsPipeHandler(ctl:{
        request:Request
        accept:()=>Promise<WebSocketServerConnection> 
    }){
    let url=ctl.request.url;
    if(url==undefined)return;
    let id=GetUrlQueryVariable2(url,'id');
    if(id==undefined)return;
    id=decodeURIComponent(id);
    await serveWsPipe(await ctl.accept() as Io,id);
}

async function serveWsPipe(io:Io,id:string){
    let pipes=wsPipe.get(id);
    if(pipes==undefined){
        pipes=new Set<Io>();
        wsPipe.set(id,pipes);
    }
    pipes.add(io);
    try{
        while(true){
            let msg=await io.receive();
            for(let t1 of pipes){
                if(t1!=io){
                    await t1.send([msg]);
                }
            }
        }
    }catch(e){
        pipes.delete(io);
        if(pipes.size==0){
            wsPipe.delete(id);
        }
    }
}

