
import { logger, requirejs, Task } from 'partic2/jsutils1/base';
import { buildTjs } from 'partic2/tjshelper/tjsbuilder';
import { ExtendStreamReader } from 'partic2/CodeRunner/jsutils2';
import { TjsReaderDataSource, TjsWriterDataSink } from 'partic2/tjshelper/tjsutil';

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


let __name__=requirejs.getLocalRequireModule(require);
let log=logger.getLogger(__name__);

function utf8(b:Uint8Array):string
function utf8(s:string):Uint8Array
function utf8(input:string|Uint8Array){
    if(typeof input=='string'){
        return new TextEncoder().encode(input);
    }else{
        return new TextDecoder().decode(input);
    }
}

export async function createTunnelThroughHttpProxy(target:{host:string,port:number},proxy:{host:string,port:number}):Promise<[ReadableStream<Uint8Array>,WritableStream<Uint8Array>]> {
    let tjs=await buildTjs();
    let conn = await tjs.connect('tcp',proxy.host,proxy.port) as tjs.Connection;
    log.debug('proxy connected');
    let r=new ExtendStreamReader(new ReadableStream<Uint8Array>(new TjsReaderDataSource(conn)).getReader());
    let wstream=new WritableStream(new TjsWriterDataSink(conn));
    let w=wstream.getWriter();
    await w.write(utf8(`CONNECT ${target.host}:${target.port} HTTP/1.1\r\nHost: ${target.host}:${target.port}\r\n\r\n`))
    let header=utf8(await r.readUntil(utf8('\r\n\r\n')));
    log.debug('receive proxy response:'+header);
    if(header.includes('HTTP/1.1 200')){
        log.debug(`new connection target to ${target.host}:${target.port} established.`)
        w.close=async ()=>{
            conn.close()
        }
        w.releaseLock();
        return [createReadableStreamFromReader(r),wstream];
    }else{
        log.debug('connect proxy failed.');
        conn.close();
        let err=new Error('Connect proxy failed');
        throw err;
    }
}

export function* serveTunnelPort(port:number,tunnelFactory:()=>Promise<[ReadableStream<Uint8Array>,WritableStream<Uint8Array>]>){
    let tjs=yield* Task.yieldWrap(buildTjs());
    let serv=(yield* Task.yieldWrap(tjs.listen('tcp','0.0.0.0',port))) as tjs.Listener
    try{
        while(true){
            let newConn=yield* Task.yieldWrap(serv.accept());
            let rstream=new ReadableStream(new TjsReaderDataSource(newConn));
            let wstream=new WritableStream(new TjsWriterDataSink(newConn));
            let tunnel=yield* Task.yieldWrap(tunnelFactory())
            Promise.any([rstream.pipeTo(tunnel[1],{preventClose:false}),tunnel[0].pipeTo(wstream)]).catch();
        }
    }finally{
        serv.close();
    }
}


