import assert from "assert";
import { ExtendStreamReader, utf8conv } from "partic2/CodeRunner/jsutils2";
import { createReadableStreamFromReader, ProxyClient, ProxyConnectTarget, ProxyServer, Tunnel } from "./base";
import { logger, requirejs, Task, throwIfAbortError } from "partic2/jsutils1/base";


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

export class HttpProxyServer extends ProxyServer{
    async handleClient(tunnel: Tunnel) {
        log.debug('Handle new client.');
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
                log.debug(`connect to target `,host,port)
                serverTunnel=await this.makeConnection.connect({host,port});
                await writer.write(utf8conv(`HTTP/1.1 200 Connection Established\r\nProxy-Connection:keep-alive\r\n\r\n`))
            }else{
                let {hostname,port,pathname,search}=new URL(matched[2])
                if(port=='')port='80';
                serverTunnel=await this.makeConnection.connect({host:hostname,port:Number.parseInt(port)});
                let w1=serverTunnel[1].getWriter();
                try{
                    log.info('#2'+matched[1]+' '+pathname+search+' HTTP/1.1\r\n'))
                    await w1.write(utf8conv(matched[1]+' '+pathname+search+' HTTP/1.1\r\n'))
                }finally{
                    w1.releaseLock();
                }
            }
            if(serverTunnel!=null){
                log.debug('Tunnel established, streaming...');
                writer.releaseLock();
                
                Promise.race([serverTunnel[0].pipeTo(tunnel[1],{signal:Task.getAbortSignal()}).then(()=>1),
                    createReadableStreamFromReader(reader).pipeTo(serverTunnel[1],{signal:Task.getAbortSignal()}).then(()=>2)])
                .then((arg0)=>{
                    log.debug('Tunnel closed. closed argument',arg0);
                    tunnel[1].close().catch(()=>{});
                    serverTunnel![1].close().catch(()=>{});
                }).catch((err)=>{
                    log.warning(err.message,err.stack);
                });
                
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