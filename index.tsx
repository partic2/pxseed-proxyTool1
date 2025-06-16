
import * as React from 'preact'
import { openNewWindow } from 'partic2/pComponentUi/workspace'
import { future, requirejs } from 'partic2/jsutils1/base';
import { GetJsEntry } from 'partic2/jsutils1/webutils';
import { DomRootComponent, ReactRefEx, ReactRender, css } from 'partic2/pComponentUi/domui';
import { JsonForm } from 'partic2/pComponentUi/input';
import { CodeContextShell,RunCodeContextExtend } from 'partic2/CodeRunner/CodeContext'
import {createExtendRemoteFrom, importRemoteModule} from 'partic2/CodeRunner/RemoteCodeContext'
import {} from 'partic2/CodeRunner/RemoteCodeContext'
import { ServerHostWorker1RpcName } from '../pxprpcClient/registry';
const __name__=requirejs.getLocalRequireModule(require);

let serverContext=createExtendRemoteFrom({rpcName:ServerHostWorker1RpcName});
let mitmServ=importRemoteModule<typeof import('./mitmServ')>(serverContext,'partic2/proxyTool1/mitmServ','mitmServ');

class MitmServerManager extends React.Component<{},{started:boolean}>{
    rref={
        jsonForm:new ReactRefEx<JsonForm>()
    }
    async loadRemoteData(){
        let mitmServMod=await mitmServ.get();
        await mitmServMod.ensureInited();
        let mitmList=await mitmServMod.getConfig();
        (await this.rref.jsonForm.waitValid()).value=mitmList;
    }
    async saveRemoteData(){
        let mitm=await mitmServ.get();
        let mitmCfgList=(await this.rref.jsonForm.waitValid()).value;
        await mitm.saveConfig(mitmCfgList);
    }
    async startMitmProxy(name:string){
        let mitm=await mitmServ.get();
        mitm.startMitmProxy(name)
    }
    async stopMitmProxy(name:string){
        let mitm=await mitmServ.get();
        mitm.stopMitmProxy(name);
    }
    componentDidMount() {
        this.loadRemoteData();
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
                    ['oper1',{type:'button',subbtn:['start','stop'],onClick:(parent,btn)=>{
                        if(btn=='start'){
                            this.startMitmProxy((parent as any).name);
                        }else if(btn=='stop'){
                            this.stopMitmProxy((parent as any).name);
                        }
                    }}],
                ]}
            }}/>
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
        openNewWindow(<div><MitmServerManager/></div>);
    }
}

//Optinal support when module is open from url directly. like http://xxxx/pxseed/index.html?__jsentry=<moduleName>
(async ()=>{
    if(__name__==GetJsEntry()){
        ReactRender(<div>WebUI Demo</div>,DomRootComponent);
    }
})();
