
import * as React from 'preact'
import { openNewWindow } from 'partic2/pComponentUi/workspace'
import { requirejs } from 'partic2/jsutils1/base';
import { GetJsEntry } from 'partic2/jsutils1/webutils';
import { DomRootComponent, ReactRender, css } from 'partic2/pComponentUi/domui';
import { JsonForm } from 'partic2/pComponentUi/input';
import { CodeContextShell } from 'partic2/CodeRunner/CodeContext'
import {} from 'partic2/CodeRunner/RemoteCodeContext'
const __name__=requirejs.getLocalRequireModule(require);

let serverApi=new CodeContextShell()

class MitmServerManager extends React.Component<{},{started:boolean}>{
    render(props?: Readonly<React.Attributes & { children?: React.ComponentChildren; ref?: React.Ref<any> | undefined; }> | undefined, state?: Readonly<{}> | undefined, context?: any): React.ComponentChild {
        return <JsonForm type={{
            type:'array',element:{type:'object',fields:[
                ['sslCaDir',{type:'string'}],
                ['host',{type:'string'}],
                ['port',{type:'number'}],
                ['hideSni',{type:'array',element:{type:'string'}}],
                ['useDoh',{type:'array',element:{type:'string'}}],
                ['oper2',{type:'button',subbtn:['save']}],
                ['running',{type:'boolean'}],
                ['oper1',{type:'button',subbtn:['start','stop']}],
            ]}
        }}/>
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
