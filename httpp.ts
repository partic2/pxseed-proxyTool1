import assert from "assert";
import { ExtendStreamReader, utf8conv } from "partic2/CodeRunner/jsutils2";
import { createReadableStreamFromReader, ProxyClient, ProxyConnectTarget, ProxyServer, Tunnel } from "./base";
import { logger, requirejs, Task, throwIfAbortError } from "partic2/jsutils1/base";
import { HttpClient, HttpServer } from "partic2/tjshelper/httpprot";


let __name__=requirejs.getLocalRequireModule(require);

let log=logger.getLogger(__name__)

export class HttpProxyClient extends ProxyClient<()=>Promise<Tunnel>>{
    async connect(target: ProxyConnectTarget): Promise<Tunnel> {
        assert(this.proxyServer!=null);
        let ptun=await this.proxyServer();
        let reader=new ExtendStreamReader(ptun[0].getReader());
        let writer=ptun[1].getWriter();
        try{
            await writer.write(utf8conv(`CONNECT ${target.host}:${target.port} HTTP/1.1\r\n` +
            `Host: ${target.host}:${target.port}\r\n`))
            await writer.write(utf8conv('\r\n'));
            let linebreak=utf8conv('\r\n');
            let line=utf8conv(await reader.readUntil(linebreak));
            assert(line.includes(' 200 '),'Connect failed with status line '+line);
            for(let t1=0;t1<10000;t1++){
                line=utf8conv(await reader.readUntil(linebreak));
                if(line=='\r\n'){
                    break;
                }
            }
        }catch(err){
            reader.releaseLock();
            writer.releaseLock();
            throw err;
        }
        writer.releaseLock();
        return [createReadableStreamFromReader(reader),ptun[1]];
    }
    
}

export let debugStore:Record<string,Uint8Array>={};

export class HttpProxyServer extends ProxyServer{
    plainHttpServer=new HttpServer();
    plainHttpClient=new HttpClient();
    constructor(){
        super();
        this.plainHttpServer.onfetch=async (req)=>{
            try{
                return await this.plainHttpClient.fetch(req)
            }catch(err:any){
                return new Response(err.message+err.stack,{status:502});
            }
        }
        this.plainHttpServer.onwebsocket=async (wsc)=>{
            let sc=await this.plainHttpClient.websocket(wsc.request);
            let cc=await wsc.accept();
            try{
                await Promise.race([(async ()=>{
                    while(true){await sc.send(await cc.receive())}
                })(),(async ()=>{
                    while(true){await cc.send(await sc.receive())}
                })()])
            }catch(err:any){
                throwIfAbortError(err);
                sc.close();
                cc.close();
            }
        }
        this.plainHttpClient.setConnector(async (url)=>{
            let port=url.port;
            if(port===''){
                port='80';
            }
            let tunnel=await this.makeConnection.connect({host:url.hostname,port:Number(port)})
            return {r:new ExtendStreamReader(tunnel[0].getReader()),w:tunnel[1].getWriter()}
        })
    }
    async handleClient(tunnel: Tunnel) {
        let reader=new ExtendStreamReader(tunnel[0].getReader());
        let writer=tunnel[1].getWriter();
        let serverTunnel:Tunnel|null=null;
        try{
            let linebreak=utf8conv('\r\n');
            let line1=utf8conv(await reader.readUntil(linebreak));
            let matched=line1.match(/^(\S+)\s+(\S+)/);
            assert(matched!=null);
            if(matched[1]=='CONNECT'){
                for(let t1=0;t1<10000;t1++){
                    let line2=utf8conv(await reader.readUntil(linebreak));
                    if(line2==='\r\n'){
                        log.debug('Reach the end of handshake.');
                        break;
                    }
                }
                let targetString=matched[2];
                let sep=targetString.lastIndexOf(':');
                let host=targetString.substring(0,sep);
                let port=Number.parseInt(targetString.substring(sep+1));
                serverTunnel=await this.makeConnection.connect({host,port});
                await writer.write(utf8conv(`HTTP/1.1 200 Connection Established\r\nProxy-Connection:keep-alive\r\n\r\n`))
                writer.releaseLock();
                
                Promise.race([serverTunnel[0].pipeTo(tunnel[1],{signal:Task.getAbortSignal()}).then(()=>1),
                    createReadableStreamFromReader(reader).pipeTo(serverTunnel[1],{signal:Task.getAbortSignal()}).then(()=>2)])
                .then((arg0)=>{
                    tunnel[1].close().catch(()=>{});
                    serverTunnel![1].close().catch(()=>{});
                }).catch((err)=>{
                    log.warning(err.message,err.stack);
                });
            }else{
                reader.unshiftBuffer(utf8conv(line1));
                this.plainHttpServer.serve({r:reader,w:writer}).catch((err)=>log.warning(err,err.stack));
            }
        }catch(err:any){
            throwIfAbortError(err);
            log.warning(err.message,err.stack);
            let errorMessage=utf8conv(err.string+err.stack);
            try{
                await writer.write(utf8conv(`HTTP/1.1 502 Proxy Error\r\nContent-Length:${errorMessage.length}\r\n\r\n`));
                await writer.write(errorMessage);
            }catch(err){}
        }
        
        
    }
}