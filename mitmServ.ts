import {Proxy as NodeMitmProxy} from 'http-mitm-proxy'
import {TaskLocalRef} from 'partic2/CodeRunner/jsutils2'
import { GenerateRandomString, future, logger, partial, requirejs, throwIfAbortError } from 'partic2/jsutils1/base';
import { GetPersistentConfig, SavePersistentConfig, defaultHttpClient, getResourceManager } from 'partic2/jsutils1/webutils';
import https from 'https'
import tls from 'tls'
import fs from 'fs/promises'
import forge from 'node-forge'
import path from 'path'
import { dohQuery } from './dns';

const __name__=requirejs.getLocalRequireModule(require);
let resource=getResourceManager(__name__)
let log=logger.getLogger(__name__);


export interface MitmInternalState{
  mitmp:NodeMitmProxy,
}

export interface MitmPlainState{
  name?:string
  sslCaDir?:string,
  host?:string,
  port?:number,
  hideSni?:string[],
  useDoh?:string[],
  running?:boolean,
  displayOrder?:number
}

export let defaultMitmPlainState={
  sslCaDir:resource.getUrl('assets/sslDir'),
  host:'0.0.0.0',
  port:1180,
  name:'default',
  displayOrder:0
}


let plainState:Record<string,MitmPlainState>={};
let internalState:Record<string,MitmInternalState>={};


class MitmHttpsAgent extends https.Agent{
  hideSni:RegExp[]=[]
  useDoh:RegExp[]=[]
  constructor(public id:string){
    super()
    this.hideSni=(plainState[id].hideSni??[]).map(t1=>new RegExp(t1));
    this.useDoh=(plainState[id].useDoh??[]).map(t1=>new RegExp(t1));
  };
  createConnection(port:any, host:any, options:any) {
    if (port !== null && typeof port === 'object') {
      options = port;
    } else if (host !== null && typeof host === 'object') {
      options = { ...host };
    } else if (options === null || typeof options !== 'object') {
      options = {};
    } else {
      options = { ...options };
    }
    if (typeof port === 'number') {
      options.port = port;
    }
    if (typeof host === 'string') {
      options.host = host;
    }
    let opt={...options} as tls.ConnectionOptions;
    for(let tr of this.useDoh){
      if(tr.test(opt.host??'')){
        opt.lookup=(hostname,opt2,cb)=>{
          dohQuery(hostname).then((result)=>{
            cb(null,result,4);
          }).catch((err)=>{
            cb(err,[]);
          })
        }
      }
    }
    if(opt.servername!=undefined){
      for(let tr of this.hideSni){
        if(tr.test(opt.servername)){
          opt.servername='';
          break;
        }
      }
    }
    return (Object.getPrototypeOf(Object.getPrototypeOf(this)).createConnection as (...args:any[])=>any).call(this,opt);
  }
}


export async function startMitmProxy(id:string){
  const cfg=plainState[id];
  const ensureKeyFile=async ()=>{
    try{
      await fs.access(path.join(cfg.sslCaDir!,'keys','ca.public.key'));
    }catch(err:any){
        throwIfAbortError(err);
        let pem=await fs.readFile(path.join(cfg.sslCaDir!,'certs','ca.pem'),{encoding:'utf-8'});
        let cert=forge.pki.certificateFromPem(pem)
        let pubKey=forge.pki.publicKeyToPem(cert.publicKey)
        await fs.writeFile(path.join(cfg.sslCaDir!,'keys','ca.public.key'),pubKey);
    }
  }
  await ensureKeyFile();
  const icfg=internalState[id]={
    mitmp:new NodeMitmProxy(),
  }
  await new Promise<void>((resolve,reject)=>{
    icfg.mitmp.listen({
      sslCaDir:cfg.sslCaDir,
      port:cfg.port,
      host:cfg.host,
      httpsAgent:new MitmHttpsAgent(id)
    },(err)=>{
      if(err==null){
        resolve()
      }else{
        reject(err);
      }
    });
  });
  cfg.running=true;
  sendStateChange({id});
}


export async function stopMitmProxy(id:string){
  const icfg=internalState[id];
  icfg.mitmp.close();
  delete internalState[id];
  const cfg=plainState[id];
  cfg.running=false;
  sendStateChange({id});
}

export async function saveConfig(){
  let allConfig=await GetPersistentConfig(__name__);
  allConfig.mitm=plainState
  await SavePersistentConfig(__name__);
}

let inited=new future<void>();
export async function ensureInited(){
  return inited.get();
}

export async function updateConfig(newCfg:Record<string,MitmPlainState|null>){
  for(let [k1,v1] of Object.entries(newCfg)){
    if(v1==null){
      await deleteConfig([k1]);
    }else{
      if(plainState[k1]==undefined){
        plainState[k1]={}
      }
      Object.assign(plainState[k1],v1);
    }
  }
}

export async function deleteConfig(id:string[]){
  for(let t1 of id){
    if(internalState[t1]!=undefined){
      stopMitmProxy(t1);
    }
    delete plainState[t1];
  }
}

export async function getAllConfigId(){
  return Object.keys(plainState);
}

export async function getConfig(id?:string[]){
  if(id!=undefined){
    return id.map(t1=>plainState[t1]);
  }else{
    return plainState;
  }
}

let stateChangeEvent=new future<any>();

export async function waitStateChange(){
    return await stateChangeEvent.get();
}
export async function sendStateChange(ev:any){
  stateChangeEvent.setResult(ev);
  stateChangeEvent=new future<any>();
}

(async ()=>{
  let allConfig=await GetPersistentConfig(__name__);
  if(allConfig.mitm==undefined || Object.keys(allConfig.mitm).length==0){
    allConfig.mitm={[GenerateRandomString()]:defaultMitmPlainState};
  }
  updateConfig(allConfig.mitm);
  inited.setResult();
})();