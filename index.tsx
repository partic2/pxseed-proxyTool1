
import * as React from 'preact'
import { openNewWindow } from 'partic2/pComponentUi/workspace'
import { GenerateRandomString, Task, future, requirejs } from 'partic2/jsutils1/base';
import { GetJsEntry } from 'partic2/jsutils1/webutils';
import { DomRootComponent, ReactRefEx, ReactRender, css } from 'partic2/pComponentUi/domui';
import { JsonForm } from 'partic2/pComponentUi/input';
import {} from 'partic2/CodeRunner/RemoteCodeContext'
import { getPersistentRegistered, importRemoteModule, ServerHostWorker1RpcName } from 'partic2/pxprpcClient/registry';
import { Singleton } from 'partic2/CodeRunner/jsutils2';
import type { MitmPlainState } from 'partic2/proxyTool1/mitmServ';
const __name__=requirejs.getLocalRequireModule(require);


let mitmServ=new Singleton(async ()=>{
    return await importRemoteModule(
        await (await getPersistentRegistered(ServerHostWorker1RpcName))!.ensureConnected(),'partic2/proxyTool1/mitmServ') as typeof import('partic2/proxyTool1/mitmServ');
});

class MitmServerManager extends React.Component<{},{mitmList:MitmPlainState[]}>{
    rref={
        jsonForm:new ReactRefEx<JsonForm>()
    }
    async loadRemoteData(){
        let mitmServMod=await mitmServ.get();
        await mitmServMod.ensureInited();
        let mitmList=await mitmServMod.getAllConfig();
        this.setState({mitmList:mitmList})
    }
    async saveRemoteData(){
        let mitmServMod=await mitmServ.get();       
        await mitmServMod.updateAllConfig(this.state.mitmList);
        await mitmServMod.saveConfig();
    }
    async startMitmProxy(id:string){
        let mitm=await mitmServ.get();
        mitm.startMitmProxy(id)
    }
    async stopMitmProxy(id:string){
        let mitm=await mitmServ.get();
        mitm.stopMitmProxy(id);
    }
    eventLoop:Task<never>|null=null;
    componentDidMount() {
        this.loadRemoteData();
        let that=this;
        if(this.eventLoop==null){
            this.eventLoop=Task.fork(function*(){
                let mitm=yield* Task.yieldWrap(mitmServ.get());
                while(true){
                    yield mitm.waitStateChange();
                    that.loadRemoteData();
                }
            }).run();
        }
        
    }
    componentWillUnmount(): void {
        if(this.eventLoop!=null){
            this.eventLoop.abort();
            this.eventLoop=null;
        }
    }
    render(props?: Readonly<React.Attributes & { children?: React.ComponentChildren; ref?: React.Ref<any> | undefined; }> | undefined, state?: Readonly<{}> | undefined, context?: any): React.ComponentChild {
        return <div>
            <JsonForm ref={this.rref.jsonForm} type={{
                type:'array',element:{type:'object',fields:[
                    ['name',{type:'string'}],
                    ['sslCaDir',{type:'string'}],
                    ['host',{type:'string'}],
                    ['port',{type:'number'}],
                    ['hideSni',{type:'array',element:{type:'string'}}],
                    ['useDoh',{type:'array',element:{type:'string'}}],
                    ['running',{type:'boolean'}],
                    ['oper1',{type:'button',subbtn:['start','stop'],onClick:async (parent,btn)=>{
                        if(btn=='start'){
                            await this.startMitmProxy((parent as any).id);
                        }else if(btn=='stop'){
                            await this.stopMitmProxy((parent as any).id);
                        }
                    }}],
                ]}
            }} value={this.state.mitmList} onChange={(newValue)=>{this.setState({mitmList:newValue})}}/>
            <div className={css.flexRow}>
                <a href="javascript:;" style={{textAlign:'center',flexGrow:'1'}} onClick={()=>this.saveRemoteData()}>Save</a>
                <a href="javascript:;" style={{textAlign:'center',flexGrow:'1'}} onClick={()=>this.loadRemoteData()}>Reload</a>
            </div>
        </div>
    }

}

//Open from packageManager.
export function *main(args:string){
    if(args=='webui'){
        openNewWindow(<div><MitmServerManager/></div>,{title:'proxyTool1'});
    }
}

//Optinal support when module is open from url directly. like http://xxxx/pxseed/index.html?__jsentry=<moduleName>
(async ()=>{
    if(__name__==GetJsEntry()){
        ReactRender(<div>WebUI Demo</div>,DomRootComponent);
    }
})();
