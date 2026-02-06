import assert from "assert";
import { ExtendStreamReader, utf8conv } from "partic2/CodeRunner/jsutils2";


export class HttpProxyClient{
    stream:[ExtendStreamReader, WritableStreamDefaultWriter<Uint8Array>];
    options:{
        user?:string,
        password?:string
    }={
    }
    connected=false;
    constructor(stream: [ExtendStreamReader, WritableStreamDefaultWriter<Uint8Array>]) {
        this.stream = stream;
    }
    public async connect(destination: string, port: number): Promise<void> {
        assert(!this.connected);
        await this.stream[1].write(utf8conv(`CONNECT ${destination}:${port} HTTP/1.1\r\n` +
        `Host: ${destination}:${port}\r\n`))
        await this.stream[1].write(utf8conv('\r\n'));
        let linebreak=utf8conv('\r\n');
        let line=utf8conv(await this.stream[0].readUntil(linebreak));
        assert(line.startsWith('200 '),'Connect failed with status line '+line);
        for(let t1=0;t1<10000;t1++){
            line=utf8conv(await this.stream[0].readUntil(linebreak));
            if(line=='\r\n'){
                break;
            }
        }
        this.connected=true;
    }

    public async getConnectedTunnel(){
        assert(this.connected);
        return this.stream;
    }
}

export class HttpProxyServer{
    
}