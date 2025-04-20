
import * as React from 'preact'
import { openNewWindow } from 'partic2/pComponentUi/workspace'
import { requirejs } from 'partic2/jsutils1/base';
import { GetJsEntry } from 'partic2/jsutils1/webutils';
import { DomRootComponent, ReactRender } from 'partic2/pComponentUi/domui';

const __name__=requirejs.getLocalRequireModule(require);

//Open from packageManager.
export function *main(args:string){
    if(args=='webui'){
        openNewWindow(<div>WebUI Demo</div>);
    }
}

//Optinal support when module is open from url directly. like http://xxxx/pxseed/index.html?__jsentry=<moduleName>
(async ()=>{
    if(__name__==GetJsEntry()){
        ReactRender(<div>WebUI Demo</div>,DomRootComponent);
    }
})();
