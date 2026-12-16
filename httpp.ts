import { ExtendStreamReader, utf8conv } from "partic2/CodeRunner/jsutils2";
import { createReadableStreamFromReader, ProxyClient, ProxyConnectTarget, ProxyServer, Tunnel } from "./base";
import { assert, logger, requirejs, Task } from "partic2/jsutils1/base";
import { ExtendHttpResponse, HttpClient, HttpServer, WebSocketClientStreamHandler, WebSocketServerConnection } from "partic2/tjshelper/httpprot";


let __name__=requirejs.getLocalRequireModule(require);

let log=logger.getLogger(__name__)

export class HttpProxyClient extends ProxyClient<()=>Promise<Tunnel>>{
    //Optional value of 'Proxy-Authorization' request header, e.g. 'Basic xxxx'.
    proxyAuthorization:string|null=null;
    async connect(target: ProxyConnectTarget): Promise<Tunnel> {
        assert(this.proxyServer!=null);
        let ptun=await this.proxyServer();
        let reader=new ExtendStreamReader(ptun[0].getReader());
        let writer=ptun[1].getWriter();
        let host=target.host??'';
        if(host.startsWith('[') && host.endsWith(']')){
            host=host.substring(1,host.length-1);
        }
        if(host.includes(':')){
            //IPv6 literal must be wrapped in brackets in request line.
            host=`[${host}]`;
        }
        try{
            await writer.write(utf8conv(`CONNECT ${host}:${target.port} HTTP/1.1\r\n` +
            `Host: ${host}:${target.port}\r\n` +
            (this.proxyAuthorization!=null?`Proxy-Authorization: ${this.proxyAuthorization}\r\n`:'')))
            await writer.write(utf8conv('\r\n'));
            let linebreak=utf8conv('\r\n');
            let line=utf8conv(await reader.readUntil(linebreak));
            assert(/^HTTP\/\S+\s+200(\s|$)/.test(line),'Connect failed with status line '+line.trim());
            for(let t1=0;t1<10000;t1++){
                line=utf8conv(await reader.readUntil(linebreak));
                if(line==='\r\n'){
                    break;
                }
            }
        }catch(err){
            //Don't leak the upstream tunnel if handshake failed.
            try{await writer.close()}catch(err){}
            reader.cancel().catch(()=>{});
            throw err;
        }
        writer.releaseLock();
        return [createReadableStreamFromReader(reader),ptun[1]];
    }
    
}

export let debugStore:Record<string,Uint8Array>={};

//Hop-by-hop headers are meaningful for a single connection only, must not be relayed.
let hopByHopResponseHeaders=['proxy-connection','keep-alive','proxy-authenticate','upgrade','te','trailer'];

function filterHopByHopResponseHeaders(headers:Headers){
    //Copy rather than iterate+set, so duplicated headers like set-cookie are preserved.
    let result=new Headers(headers);
    let connectionHeader=result.get('connection');
    result.delete('connection');
    if(connectionHeader!=undefined){
        for(let name of connectionHeader.split(',')){
            name=name.trim();
            //transfer-encoding/content-length are still needed by HttpServer.pWriteResponse to frame body.
            if(name!=='' && name!=='transfer-encoding' && name!=='content-length'){
                result.delete(name);
            }
        }
    }
    for(let name of hopByHopResponseHeaders)result.delete(name);
    return result;
}

function parseConnectTarget(target:string){
    let host:string;
    let portString:string;
    if(target.startsWith('[')){
        let endAt=target.indexOf(']');
        assert(endAt>0,'Invalid CONNECT target '+target);
        host=target.substring(1,endAt);
        portString=target.substring(endAt+1).replace(/^:/,'');
    }else{
        let sep=target.lastIndexOf(':');
        assert(sep>=0,'Invalid CONNECT target '+target);
        host=target.substring(0,sep);
        portString=target.substring(sep+1);
    }
    let port=Number.parseInt(portString);
    assert(host!=='' && Number.isInteger(port) && port>0 && port<65536,'Invalid CONNECT target '+target);
    return {host,port};
}

function safeClose(c:{close:()=>void}){
    try{Promise.resolve(c.close()).catch(()=>{})}catch(err){}
}

export class HttpProxyServer extends ProxyServer{
    plainHttpServer=new HttpServer();
    plainHttpClient=new HttpClient();
    constructor(){
        super();
        this.plainHttpServer.onfetch=async (req)=>{
            try{
                let purl=new URL(req.url);
                if(purl.protocol!=='http:'){
                    //Https absolute-form is not supported without TLS here, use CONNECT instead of hanging.
                    return new ExtendHttpResponse(`Unsupported protocol ${purl.protocol} for plain request, use CONNECT.`,{status:400});
                }
                //Proxy credentials are for this hop only, it should not reach the origin server.
                req.headers.delete('proxy-authorization');
                req.headers.delete('proxy-connection');
                let resp=await this.plainHttpClient.fetch(req);
                let headers=filterHopByHopResponseHeaders(resp.headers);
                //Keep response connection semantic consistent with HttpServer.serve's keep-alive loop.
                if(req.headers.get('connection')?.toLowerCase().includes('close')??false){
                    headers.set('connection','close');
                }
                return new ExtendHttpResponse(resp.body,{
                    status:resp.status,
                    statusText:resp.statusText,
                    headers
                });
            }catch(err:any){
                return new ExtendHttpResponse(String(err?.message??err)+'\n'+String(err?.stack??''),{status:502});
            }
        }
        this.plainHttpServer.onwebsocket=async (wsc)=>{
            let sc:WebSocketClientStreamHandler;
            try{
                sc=await this.plainHttpClient.websocket(wsc.request);
            }catch(err:any){
                if(err?.name!=='AbortError'){
                    log.warn('WebSocket upstream connect failed:',err?.message,err?.stack);
                }
                //Return without accept() makes HttpServer reply 426, instead of leaving client waiting forever.
                return;
            }
            let cc:WebSocketServerConnection;
            try{
                cc=await wsc.accept();
            }catch(err:any){
                safeClose(sc);
                if(err?.name!=='AbortError'){
                    log.warn('WebSocket client accept failed:',err?.message,err?.stack);
                }
                return;
            }
            try{
                await Promise.race([(async ()=>{
                    while(true){await sc.send(await cc.receive())}
                })(),(async ()=>{
                    while(true){await cc.send(await sc.receive())}
                })()])
            }catch(err:any){
                if(err?.name!=='AbortError'){
                    log.warn('WebSocket relay error:',err?.message,err?.stack);
                }
            }finally{
                safeClose(sc);
                safeClose(cc);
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
    //Relay both direction of a CONNECT tunnel. Closing one direction only shuts down that direction
    //so that data still in flight on the other one is not truncated.
    protected async relayTunnel(clientReader:ExtendStreamReader,
        clientWriter:WritableStreamDefaultWriter<Uint8Array>,
        serverTunnel:Tunnel,abortSignal?:AbortSignal){
        let serverReader=serverTunnel[0].getReader();
        let serverWriter=serverTunnel[1].getWriter();
        let cancelClient=()=>{
            clientReader.cancel().catch(()=>{});
            //ExtendStreamReader.read() waits on an internal queue, cancel() alone doesn't wake it.
            clientReader.cancelWaiting();
        };
        let cancelServer=()=>{serverReader.cancel().catch(()=>{})};
        let onAbort=()=>{cancelClient();cancelServer()};
        if(abortSignal!=undefined){
            if(abortSignal.aborted){
                onAbort();
            }else{
                abortSignal.addEventListener('abort',onAbort,{once:true});
            }
        }
        const pump=async (r:ReadableStreamDefaultReader<Uint8Array>,w:WritableStreamDefaultWriter<Uint8Array>,
            cancelPeer:()=>void)=>{
            try{
                while(true){
                    let next=await r.read();
                    if(next.done)break;
                    await w.write(next.value!);
                }
            }catch(err){
                cancelPeer();
            }finally{
                try{await w.close()}catch(err){}
            }
        }
        try{
            await Promise.allSettled([
                pump(serverReader,clientWriter,cancelClient),
                pump(clientReader,serverWriter,cancelServer)
            ]);
        }finally{
            if(abortSignal!=undefined)abortSignal.removeEventListener('abort',onAbort);
            cancelClient();
            cancelServer();
            try{await clientWriter.close()}catch(err){}
            try{await serverWriter.close()}catch(err){}
        }
    }
    async handleClient(tunnel: Tunnel,abortSignal?:AbortSignal) {
        abortSignal=abortSignal??Task.getAbortSignal();
        let reader=new ExtendStreamReader(tunnel[0].getReader());
        let writer=tunnel[1].getWriter();
        try{
            let linebreak=utf8conv('\r\n');
            let line1=utf8conv(await reader.readUntil(linebreak));
            let matched=line1.match(/^(\S+)\s+(\S+)/);
            assert(matched!=null,'Invalid request line '+line1.trim());
            if(matched[1].toUpperCase()=='CONNECT'){
                for(let t1=0;t1<10000;t1++){
                    let line2=utf8conv(await reader.readUntil(linebreak));
                    if(line2==='\r\n'){
                        log.debug('Reach the end of handshake.');
                        break;
                    }
                }
                let {host,port}=parseConnectTarget(matched[2]);
                let serverTunnel=await this.makeConnection.connect({host,port});
                await writer.write(utf8conv(`HTTP/1.1 200 Connection Established\r\nProxy-Connection:keep-alive\r\n\r\n`))
                await this.relayTunnel(reader,writer,serverTunnel,abortSignal);
            }else{
                reader.unshiftBuffer(utf8conv(line1));
                await this.plainHttpServer.serve({r:reader,w:writer});
            }
        }catch(err:any){
            if(err?.name==='AbortError')throw err;
            log.warn(err?.message,err?.stack);
            let errorMessage=utf8conv(String(err?.message??err)+'\n'+String(err?.stack??''));
            try{
                await writer.write(utf8conv(`HTTP/1.1 502 Proxy Error\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\nContent-Length: ${errorMessage.length}\r\n\r\n`));
                await writer.write(errorMessage);
            }catch(err){}
        }finally{
            //Always close client side connection, otherwise socket leaks after serve() returns.
            try{await writer.close()}catch(err){}
            reader.cancel().catch(()=>{});
        }
    }
}
