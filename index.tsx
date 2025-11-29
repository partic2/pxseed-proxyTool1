
import * as React from 'preact'
import { GenerateRandomString, Task, assert, future, requirejs } from 'partic2/jsutils1/base';
import { GetJsEntry,path } from 'partic2/jsutils1/webutils';
import { DomRootComponent, ReactRefEx, ReactRender, css } from 'partic2/pComponentUi/domui';
import { JsonForm } from 'partic2/pComponentUi/input';
import {} from 'partic2/CodeRunner/RemoteCodeContext'
import { getPersistentRegistered, importRemoteModule, ServerHostWorker1RpcName } from 'partic2/pxprpcClient/registry';
import {openWorkspaceWithProfile} from 'partic2/JsNotebook/workspace'
import { utf8conv } from 'partic2/CodeRunner/jsutils2';
const __name__=requirejs.getLocalRequireModule(require);


//Open from packageManager.
export async function main(args:string){
    if(args=='webui'){
        let workspace=await openWorkspaceWithProfile.openJSNotebookFirstProfileWorkspace({
            defaultRpc:ServerHostWorker1RpcName,
            defaultStartupScript:`await (await import('partic2/proxyTool1/mitmServ')).initNotebookEnviron(_ENV)`,
            notebookDirectory:path.join(__name__,'..','notebook'),
            sampleCode:[`p1=new MitmHttpProxy()
p1.useDohFor(/^.*\.?github\.com$/)
p1.hideSniFor(/.*/)
p1.start()
autoClosable.mitmProxy=p1`,`p1.running`,`p1.stop()`]
        });
        workspace.title='proxyTool1'
        await workspace.start();
    }
}

//Optinal support when module is open from url directly. like http://xxxx/pxseed/index.html?__jsentry=<moduleName>
(async ()=>{
    if(__name__==GetJsEntry()){
        ReactRender(<div>WebUI Demo</div>,DomRootComponent);
    }
})();
