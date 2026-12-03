
import { Io, Serializer } from "pxprpc/base";
import { WebSocketServerConnection } from "partic2/tjshelper/httpprot";
import { GetUrlQueryVariable2 } from "partic2/jsutils1/webutils";
import { WebSocketIo } from "pxprpc/backend";
import { GenerateRandomString, GetCurrentTime, Task } from "partic2/jsutils1/base";

//wsPipe
export class WebsocketPipe{
    constructor(public wsUrl:string){};
    directlyConnect(id:string):Promise<Io>{
        return new WebSocketIo().connect(this.wsUrl+(this.wsUrl.includes('?')?'&':'?')+`id=${encodeURIComponent(id)}`);
    }
    async clientConnect(serverName:string):Promise<Io>{
        let connectionId=GenerateRandomString();
        let needClose=new Set<Io>();
        try{
            let connIo=await this.directlyConnect('/connection/'+connectionId);
            needClose.add(connIo)
            let servIo=await this.directlyConnect('/server/'+serverName);
            needClose.add(servIo);
            let ser=new Serializer().prepareSerializing(16);
            let connectTime=GetCurrentTime().getTime();
            let connectRequest=ser.putString('connect').putLong(BigInt(connectTime)).putString(connectionId).build();
            await servIo.send([connectRequest]);
            ser=new Serializer().prepareUnserializing(await connIo.receive());
            while(!(ser.getString()=='connect' && ser.getString()==serverName)){
                ser=new Serializer().prepareUnserializing(await connIo.receive());
            }
            needClose.delete(connIo);
            return connIo;
        }finally{
            for(let t1 of needClose){
                t1.close();
            }
        }
    }
    *serverServe(serverName:string,onConnection:(io:Io)=>Generator<Promise<any>,void,any>){
        let servIo:Io=yield* Task.yieldWrap(this.directlyConnect('/server/'+serverName));
        let ser=new Serializer().prepareSerializing(16);
        let serveTime=GetCurrentTime().getTime();
        let serveAnnounce=ser.putString('serve').putLong(BigInt(serveTime)).build();
        servIo.send([serveAnnounce]);
        while(Task.getAbortSignal()!=undefined){
            let msg=yield* Task.yieldWrap(servIo.receive());
            ser=new Serializer().prepareUnserializing(msg);
            let command=ser.getString();
            if(command=='serve'){
                let serveOn=ser.getLong();
                if(serveOn>serveTime){
                    yield servIo.send([serveAnnounce])
                }else{
                    servIo.close()
                    throw new Error('Server name already used.');
                }
            }else if(command=='connect'){
                ser.getLong(); //connect time
                let connectionName=ser.getString();
                let connIo=yield* Task.yieldWrap(this.directlyConnect('/connection/'+connectionName));
                yield connIo.send([new Serializer().prepareSerializing(16).putString('connect').putString(serverName).build()]);
                Task.fork(onConnection(connIo)).run();
            }
        }
    }
}
