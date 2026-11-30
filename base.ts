
import { buildTjs } from "partic2/tjshelper/tjsbuilder";
import { TjsReaderDataSource, TjsWriterDataSink } from "../tjshelper/tjsutil";
import { future, logger, requirejs, Task } from "partic2/jsutils1/base";

let __name__=requirejs.getLocalRequireModule(require)

export type Tunnel=[ReadableStream<Uint8Array>,WritableStream<Uint8Array>]

export interface ProxyConnectTarget{
    host?:string,port?:number
}


export function createReadableStreamFromReader<T>(reader:ReadableStreamDefaultReader<T>){
    return new ReadableStream({
        pull:async (ctl)=>{
            let chunk=await reader.read();
            if(!chunk.done){
                ctl.enqueue(chunk.value)
            }else{
                ctl.close();
            }
        }
    });
}

export async function createTcpTunnelDirectly(target:{host:string,port:number}):Promise<Tunnel>{
    let tjs=await buildTjs();
    let conn = await tjs.connect('tcp',target.host,target.port) as tjs.Connection;
    let r=new ReadableStream(new TjsReaderDataSource(conn));
    let w=new WritableStream(new TjsWriterDataSink(conn));
    return [r,w]
} 

let log1=logger.getLogger(__name__);

export async function serveTunnelOnPort(config:{
    port:number,tunnelFactory:()=>Promise<Tunnel>
}){
    let {port,tunnelFactory}=config;
    let tjs=await buildTjs();
    let serv=await tjs.listen('tcp','0.0.0.0',port) as tjs.Listener;
    let abortSignal=Task.getAbortSignal();
    const onAbort=()=>serv.close();
    if(abortSignal!=undefined){
        abortSignal.addEventListener('abort',onAbort);
    }
    try{
        while(true){
            let newConn=await serv.accept();
            (async ()=>{
                let finalCb=new Array<()=>void>();
                try{
                    let rstream=new ReadableStream(new TjsReaderDataSource(newConn));
                    let wstream=new WritableStream(new TjsWriterDataSink(newConn));
                    finalCb.push(()=>wstream.close());
                    let tunnel=await tunnelFactory();
                    finalCb.push(()=>tunnel[1].close())
                    await Promise.race([rstream.pipeTo(tunnel[1],{signal:Task.getAbortSignal()}),
                        tunnel[0].pipeTo(wstream,{signal:Task.getAbortSignal()})]).catch(()=>{});
                }catch(err){
                }finally{
                    finalCb.forEach(t1=>t1());
                }
            })();
            
        }
    }finally{
        log1.info('accept loop exited.');
        if(abortSignal!=undefined){
            abortSignal.removeEventListener('abort',onAbort);
        }
        try{serv.close();}catch(err){};
        log1.info('cleanup done.');
    }
}


export abstract class ProxyClient<ServerType=any>{
    protected proxyServer:ServerType|null=null;
    async setServer(proxyServer:ServerType){
        this.proxyServer=proxyServer;
    }
    //To create a tunnel connected to target through the proxy.
    abstract connect(target:ProxyConnectTarget):Promise<Tunnel>;
    
}

export class TjsProxyClient extends ProxyClient<typeof tjs>{
    async connect(target:ProxyConnectTarget):Promise<Tunnel>{
        if(this.proxyServer==null){
            this.proxyServer=await buildTjs();
        }
        let con=await this.proxyServer.connect('tcp',target.host!,target.port!) as tjs.Connection;
        return [new ReadableStream(new TjsReaderDataSource(con)),new WritableStream(new TjsWriterDataSink(con))];
    }
}

export abstract class ProxyServer{
    abstract handleClient(tunnel:Tunnel,abortSignal?:AbortSignal):Promise<void>;
    makeConnection:{connect(target:ProxyConnectTarget):Promise<Tunnel>}=new TjsProxyClient();
    async serveOnPort(config:{port:number,host?:string}){
        let tjs=await buildTjs();
        let serv=await tjs.listen('tcp',config.host??'127.0.0.1',config.port) as tjs.Listener
        let abortSignal=Task.getAbortSignal();
        const onAbort=()=>serv.close();
        if(abortSignal!=undefined)abortSignal.addEventListener('abort',onAbort);
        try{
            while(!(abortSignal?.aborted??false)){
                let newConn=await serv.accept();
                let rstream=new ReadableStream(new TjsReaderDataSource(newConn));
                let wstream=new WritableStream(new TjsWriterDataSink(newConn));
                //Handle each connection concurrently, a slow or idle client must not block the accept loop.
                (async ()=>{
                    try{
                        await this.handleClient([rstream,wstream],abortSignal);
                    }catch(err:any){
                        if(err?.name!=='AbortError')log1.warn('handleClient error:',err?.message,err?.stack);
                    }
                })();
            }
        }finally{
            log1.info('accept loop exited.');
            if(abortSignal!=undefined)abortSignal.removeEventListener('abort',onAbort);
            try{serv.close();}catch(err){};
            log1.info('cleanup done.');
        }
    }
}

