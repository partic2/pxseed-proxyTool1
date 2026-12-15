import { Client, Io } from "pxprpc/base";
import { ProxyClient, ProxyConnectTarget, TjsProxyClient, Tunnel } from "./base";

import {} from 'partic2/pxprpcClient/bus'
import { RpcExtendClient1, RpcExtendClientObject } from "pxprpc/extend";
import { assert, future, Task } from "partic2/jsutils1/base";
import { tjsFrom } from "partic2/tjshelper/tjsonjserpc";
import { TjsReaderDataSource, TjsWriterDataSink } from "partic2/tjshelper/tjsutil";



export class ProxyClientOverPxprpcJseIo extends ProxyClient<()=>Promise<Io>>{
    rpc:RpcExtendClient1|null=null;
    tjsi:typeof tjs|null=null;
    tjspc:TjsProxyClient|null=null;
    protected async ensureRemote(){
        assert(this.proxyServer!=null);
        if(this.rpc==null || !this.rpc.baseClient.isRunning()){
            this.rpc=await new RpcExtendClient1(new Client(await this.proxyServer())).init();
            this.tjsi=await tjsFrom(this.rpc);
            this.tjspc=new TjsProxyClient();
            await this.tjspc.setServer(this.tjsi);
        }
        return this.tjsi!;
    }
    async connect(target: ProxyConnectTarget): Promise<Tunnel> {
        await this.ensureRemote();
        return await this.tjspc!.connect(target);
    }
}

//Remote RPC version of serveTunnelOnPort in ./base. The listening port is created on the
//RPC target host while tunnels are created on the local side by tunnelFactory.
export async function serveTunnelOnRemotePort(source:{remoteTjs?:typeof tjs,rpc?:future<RpcExtendClient1>|RpcExtendClient1},
    config:{
    port:number
    host?:string
    tunnelFactory:()=>Promise<Tunnel>
    abortSignal?:AbortSignal
}){
    let remoteTjs:typeof tjs;
    if(source.remoteTjs!=undefined){
        remoteTjs=source.remoteTjs;
    }else if(source.rpc instanceof future){
        remoteTjs=await tjsFrom(await source.rpc.get());
    }else if(source.rpc!=undefined){
        remoteTjs=await tjsFrom(source.rpc);
    }else{
        throw new Error('remoteTjs or rpc must be specified');
    }
    let {port,host,tunnelFactory}=config;
    let abortSignal=config.abortSignal??Task.getAbortSignal();
    let serv=await remoteTjs.listen('tcp',host??'0.0.0.0',port) as tjs.Listener;
    const onAbort=()=>{
        try{serv.close()}catch(err){}
    }
    if(abortSignal!=undefined){
        if(abortSignal.aborted){
            onAbort();
        }else{
            abortSignal.addEventListener('abort',onAbort,{once:true});
        }
    }
    try{
        while(!(abortSignal?.aborted??false)){
            let newConn:tjs.Connection;
            try{
                newConn=await serv.accept();
            }catch(err){
                //Listener closed or the rpc connection is broken.
                break;
            }
            (async ()=>{
                let finalCb=new Array<()=>void>();
                const safeClose=(c:{close:()=>any})=>{
                    try{Promise.resolve(c.close()).catch(()=>{})}catch(err){}
                }
                try{
                    let rstream=new ReadableStream(new TjsReaderDataSource(newConn));
                    let wstream=new WritableStream(new TjsWriterDataSink(newConn));
                    finalCb.push(()=>safeClose(wstream));
                    let tunnel=await tunnelFactory();
                    finalCb.push(()=>safeClose(tunnel[1]));
                    let pipeOptions=abortSignal!=undefined?{signal:abortSignal}:undefined;
                    //A slow or idle connection must not block the accept loop.
                    await Promise.race([
                        rstream.pipeTo(tunnel[1],pipeOptions),
                        tunnel[0].pipeTo(wstream,pipeOptions)
                    ]).catch(()=>{});
                }catch(err){
                }finally{
                    finalCb.forEach(t1=>t1());
                }
            })();
        }
    }finally{
        if(abortSignal!=undefined)abortSignal.removeEventListener('abort',onAbort);
        try{serv.close();}catch(err){};
    }
}
