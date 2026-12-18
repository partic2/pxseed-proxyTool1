import { Io } from "pxprpc/base";
import { WebSocketIo } from "pxprpc/backend";
import { ExtendStreamReader } from "partic2/CodeRunner/jsutils2";
import { HttpServer, WebSocketServerConnection } from "partic2/tjshelper/httpprot";
import { GetUrlQueryVariable2 } from "partic2/jsutils1/webutils";
import { assert, logger, requirejs, Task } from "partic2/jsutils1/base";
import { ProxyClient, ProxyConnectTarget, ProxyServer, Tunnel } from "./base";

let __name__ = requirejs.getLocalRequireModule(require);
let log = logger.getLogger(__name__);

const encode = TextEncoder.prototype.encode.bind(new TextEncoder());

function closeTunnel(tunnel: Tunnel) {
    try { Promise.resolve(tunnel[1].close()).catch(() => { }) } catch (err) { }
    try { Promise.resolve(tunnel[0].cancel()).catch(() => { }) } catch (err) { }
}

function safeClose(target: { close: () => any }) {
    try { Promise.resolve(target.close()).catch(() => { }) } catch (err) { }
}

//Io (and WebSocket) is message oriented while a tunnel is byte oriented, each message is
//relayed as one write to the tunnel and every tunnel chunk is sent as one message.
export function createTunnelFromIo(io: Io): Tunnel {
    let readable = new ReadableStream<Uint8Array>({
        pull: async (controller) => {
            try {
                controller.enqueue(await io.receive());
            } catch (err) {
                controller.error(err);
            }
        },
        cancel: () => {
            io.close();
        }
    });
    let writable = new WritableStream<Uint8Array>({
        write: async (chunk) => {
            await io.send([chunk]);
        },
        close: () => {
            io.close();
        },
        abort: () => {
            io.close();
        }
    });
    return [readable, writable];
}

//Client side. The target is carried in the websocket url query, because a browser websocket
//can not send a custom handshake header or an early data frame.
export class WebSocketProxyClient extends ProxyClient<string> {
    //Shared secret required by the server, sent to the server in url query 'key'.
    key: string | null = null;
    constructor(key?: string) {
        super();
        if (key != undefined) this.key = key;
    }
    async connect(target: ProxyConnectTarget): Promise<Tunnel> {
        assert(this.proxyServer != null, 'WebSocketProxyClient server url is not set');
        assert(target.host != undefined && target.host !== '', 'ProxyConnectTarget.host is required');
        assert(target.port != undefined, 'ProxyConnectTarget.port is required');
        let url = new URL(this.proxyServer);
        url.searchParams.set('host', target.host);
        url.searchParams.set('port', String(target.port));
        if (this.key != null) url.searchParams.set('key', this.key);
        let io = await new WebSocketIo().connect(url.toString());
        return createTunnelFromIo(io);
    }
}

async function relayWebSocketTunnel(ws: WebSocketServerConnection, tunnel: Tunnel, abortSignal?: AbortSignal) {
    let upstreamReader = tunnel[0].getReader();
    let upstreamWriter = tunnel[1].getWriter();
    let stopped = false;
    const teardown = () => {
        if (stopped) return;
        stopped = true;
        safeClose(ws);
        //Wake up a pending read, then discard the remaining upstream data.
        upstreamReader.cancel().catch(() => { });
        upstreamWriter.close().catch(() => { });
    };
    const onAbort = () => teardown();
    if (abortSignal != undefined) {
        if (abortSignal.aborted) {
            onAbort();
        } else {
            abortSignal.addEventListener('abort', onAbort, { once: true });
        }
    }
    const pumpClientToUpstream = async () => {
        try {
            while (!stopped) {
                let msg = await ws.receive();
                let data = typeof msg === 'string' ? encode(msg) : msg;
                if (data.byteLength > 0) await upstreamWriter.write(data);
            }
        } catch (err: any) {
            if (!stopped && err?.name !== 'AbortError') log.debug('WebSocket receive end:', err?.message);
        } finally {
            teardown();
        }
    };
    const pumpUpstreamToClient = async () => {
        try {
            while (!stopped) {
                let next = await upstreamReader.read();
                if (next.done) break;
                await ws.send(next.value);
            }
        } catch (err: any) {
            if (!stopped && err?.name !== 'AbortError') log.debug('Tunnel read end:', err?.message);
        } finally {
            teardown();
        }
    };
    try {
        await Promise.allSettled([pumpClientToUpstream(), pumpUpstreamToClient()]);
    } finally {
        if (abortSignal != undefined) abortSignal.removeEventListener('abort', onAbort);
        teardown();
    }
}

export class WebSocketProxyServer extends ProxyServer {
    //When not null, a client must provide the same value in url query 'key'.
    key: string | null = null;
    protected httpServer?:HttpServer
    constructor(key?: string) {
        super();
        if (key != undefined) this.key = key;
    }
    protected checkKey(url: string) {
        if (this.key === null) return true;
        return (GetUrlQueryVariable2(url, 'key') ?? '') === this.key;
    }
    //Mount this to HttpServer.onwebsocket, or SimpleHttpServerRouter.setHandler(path,{websocket:server.onwebsocket}).
    async websocket(ctl: {
        request: Request
        accept: () => Promise<WebSocketServerConnection>
    }){
        if (!this.checkKey(ctl.request.url)) {
            log.warn('WebSocket proxy request rejected: invalid key');
            //Return without accept() so the client gets a handshake error instead of a hanging connection.
            return;
        }
        let host = GetUrlQueryVariable2(ctl.request.url, 'host') ?? '';
        let portString = GetUrlQueryVariable2(ctl.request.url, 'port') ?? '';
        let port = Number.parseInt(portString);
        if (host === '' || !Number.isInteger(port) || port <= 0 || port > 65535) {
            log.warn('WebSocket proxy request with invalid target:', host, portString);
            //Return without accept() so the client gets a handshake error instead of a hanging connection.
            return;
        }
        let tunnel: Tunnel;
        try {
            tunnel = await this.makeConnection.connect({ host, port });
        } catch (err: any) {
            log.warn('WebSocket proxy upstream connect failed:', host, port, err?.message);
            return;
        }
        let ws: WebSocketServerConnection;
        try {
            ws = await ctl.accept();
        } catch (err: any) {
            closeTunnel(tunnel);
            if (err?.name !== 'AbortError') log.warn('WebSocket proxy accept failed:', err?.message);
            return;
        }
        await relayWebSocketTunnel(ws, tunnel, Task.getAbortSignal());
    }
    //Let ProxyServer.serveOnPort expose this proxy on a dedicated http port.
    async handleClient(tunnel: Tunnel, abortSignal?: AbortSignal): Promise<void> {
        if(this.httpServer==undefined){
            this.httpServer=new HttpServer();
            this.httpServer.onwebsocket=(ctl)=>this.websocket(ctl);
        }
        let reader = new ExtendStreamReader(tunnel[0].getReader());
        let writer = tunnel[1].getWriter();
        const onAbort = () => {
            reader.cancel().catch(() => { });
            //ExtendStreamReader.read() waits on an internal queue, cancel() alone doesn't wake it.
            reader.cancelWaiting();
        };
        if (abortSignal != undefined) {
            if (abortSignal.aborted) {
                onAbort();
            } else {
                abortSignal.addEventListener('abort', onAbort, { once: true });
            }
        }
        try {
            await this.httpServer.serve({ r: reader, w: writer });
        } finally {
            if (abortSignal != undefined) abortSignal.removeEventListener('abort', onAbort);
            try { await writer.close() } catch (err) { }
            reader.cancel().catch(() => { });
        }
    }
}
