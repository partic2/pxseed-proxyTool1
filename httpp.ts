import assert from "assert";
import { ExtendStreamReader, utf8conv } from "partic2/CodeRunner/jsutils2";
import { createReadableStreamFromReader, ProxyClient, ProxyConnectTarget, ProxyServer, Tunnel } from "./base";
import { Task } from "partic2/jsutils1/base";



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
            assert(line.startsWith('200 '),'Connect failed with status line '+line);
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

export class HttpProxyServer extends ProxyServer{
    async handleClient(tunnel: Tunnel) {
        let reader=new ExtendStreamReader(tunnel[0].getReader());
        let writer=tunnel[1].getWriter();
        try{
            let linebreak=utf8conv('\r\n');
            let line1=utf8conv(await reader.readUntil(linebreak));
            if(line1.startsWith('CONNECT')){
                for(let t1=0;t1<10000;t1++){
                    let line2=utf8conv(await reader.readUntil(linebreak));
                    if(line2==='\r\n'){
                        break;
                    }
                }
                let matched=line1.match(/^CONNECT\s+(\S+)/);
                assert(matched!=null);
                let targetString=matched[1];
                let sep=targetString.lastIndexOf(':');
                let host=targetString.substring(0,sep);
                let port=Number.parseInt(targetString.substring(sep+1));
                let serverConn=await this.makeConnection.connect({host,port});
                writer.releaseLock();
                Promise.race([serverConn[0].pipeTo(tunnel[1],{signal:Task.getAbortSignal()}),
                    createReadableStreamFromReader(reader).pipeTo(serverConn[1],{signal:Task.getAbortSignal()})])
                .then(()=>{
                    tunnel[1].close().catch(()=>{});
                });
            }else{
                await writer.write(utf8conv('HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\n\r\n'));
                writer.releaseLock();
                reader.releaseLock();
                await tunnel[1].close().catch(()=>{});
            }
        }catch(err){
            reader.releaseLock();
            writer.releaseLock();
            await tunnel[1].close().catch(()=>{});
            throw err;
        }
    }
}