import { TaskLocalEnv } from "partic2/CodeRunner/CodeContext";
import { requirejs } from "partic2/jsutils1/base";




export async function initNotebookEnviron(env?:any){
  if(env==undefined)env=TaskLocalEnv.get();
  Object.assign(env,await import('partic2/jsutils1/base'));
  Object.assign(env,await import('partic2/jsutils1/webutils'));
  Object.assign(env,await import('partic2/CodeRunner/jsutils2'));
  let base=await import('./base');
  let dns=await import('./dns');
  let httpp=await import('./httpp');
  let socks5=await import('./socks5');
  let wsproxy=await import('./wsproxy');
  let tjseasyapi=await import('partic2/JsNotebook/tjseasyapi');
  let mitmServ4Node=undefined;
  try{
    mitmServ4Node=await import('./mitmServ')
  }catch(err){
    requirejs.undef('partic2/proxyTool1/mitmServ');
  }
  Object.assign(env,{base,dns,httpp,socks5,wsproxy,tjseasyapi,mitmServ4Node})
}