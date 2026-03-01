import { Client, Io } from "pxprpc/base";
import { ProxyClient, ProxyConnectTarget, TjsProxyClient, Tunnel } from "./base";
import { HttpProxyServer } from "./httpp";

import {} from 'partic2/pxprpcClient/bus'
import { RpcExtendClient1, RpcExtendClientObject } from "pxprpc/extend";
import { assert } from "partic2/jsutils1/base";
import { tjsFrom } from "partic2/tjshelper/tjsonjserpc";



export class ProxyClientOverPxprpcJseIo extends ProxyClient<()=>Promise<Io>>{
    rpc:RpcExtendClient1|null=null;
    tjsi:typeof tjs|null=null;
    tjspc:TjsProxyClient|null=null;
    async connect(target: ProxyConnectTarget): Promise<Tunnel> {
        assert(this.proxyServer!=null);
        if(this.rpc==null || !this.rpc.baseClient.isRunning()){
            this.rpc=await new RpcExtendClient1(new Client(await this.proxyServer())).init();
            this.tjsi=await tjsFrom(this.rpc);
            this.tjspc=new TjsProxyClient();
            await this.tjspc.setServer(this.tjsi);
        }
        return await this.tjspc!.connect(target);
    }
}

