import {Proxy as NodeMitmProxy,OnRequestParams,OnRequestDataParams} from 'http-mitm-proxy'
import {TaskLocalRef} from 'partic2/CodeRunner/jsutils2'
import { ArrayBufferToBase64, ArrayWrap2, FormatDate, GenerateRandomString, GetCurrentTime, future, logger, partial, requirejs, throwIfAbortError } from 'partic2/jsutils1/base';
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
  log?:MitmLogMiddleware
}

export interface MitmPlainState{
  id:string
  name:string
  sslCaDir?:string,
  host?:string,
  port?:number,
  hideSni?:string[],
  useDoh?:string[],
  running?:boolean,
  displayOrder?:number
}

export let defaultMitmPlainState:MitmPlainState={
  id:GenerateRandomString(),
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
  createConnection(port:any, host:any, options?:any) {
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
            log.info(`dns result for ${hostname}:${result}`)
            if(opt2.all){
              cb(null,[{address:result,family:4}]);
            }else{
              cb(null,result,4);
            }
          }).catch((err)=>{
            log.warning(`dns failed for ${hostname}`);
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

class MitmLogMiddleware{
  reqs:Record<string,{
    request?:{url?:string,headers:string[],body:string[]},
    response?:{status:[number,string],headers:string[],body:string[]},
    beginTime?:number,
    endTime?:number
    sent:boolean,
    received:boolean
  }>={};
  onRequest:OnRequestParams=(param,callback)=>{
    this.reqs[param.uuid]={
      request:{url:param.clientToProxyRequest.url,headers:param.clientToProxyRequest.rawHeaders,body:[]},
      beginTime:GetCurrentTime().getTime(),
      sent:false,received:false
    }
    callback(null);
  }
  onRequestData:OnRequestDataParams=(param,chunk,callback)=>{
    let req=this.reqs[param.uuid].request!
    req.body.push(ArrayBufferToBase64(chunk));
    callback(null,chunk);
  }
  onRequestEnd:OnRequestParams=(param,callback)=>{
    this.reqs[param.uuid].sent=true;
    callback(null);
  }
  onResponse:OnRequestParams=(param,callback)=>{
    this.reqs[param.uuid].response={
      status:[param.serverToProxyResponse!.statusCode??0,param.serverToProxyResponse!.statusMessage??''],
      headers:param.serverToProxyResponse!.rawHeaders,
      body:[]
    }
    callback(null);
  }
  onResponseData:OnRequestDataParams=(param,chunk,callback)=>{
    let req=this.reqs[param.uuid].response!
    req.body.push(ArrayBufferToBase64(chunk));
    callback(null,chunk);
  }
  onResponseEnd:OnRequestParams=(param,callback)=>{
    this.reqs[param.uuid].received=true;
    this.reqs[param.uuid].endTime=GetCurrentTime().getTime();
    callback(null)
  }
}
export async function setupMitmLogMiddleware(id:string){
  if(internalState[id].log==undefined){
    internalState[id].log=new MitmLogMiddleware();
  }
}
export async function getMitmLog(id:string){
  internalState[id].log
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

export async function getAllConfig(){
  let t2=Object.entries(plainState).map(t1=>{
      t1[1].id=t1[0];
      return t1[1]
  });
  t2.sort((t1,t2)=>t1.name.localeCompare(t2.name));
  return t2;
}

export async function updateAllConfig(config:MitmPlainState[]|Record<string,MitmPlainState>){
  if(config instanceof Array){
    plainState=Object.fromEntries(config.map(t1=>[t1.id,t1]));
  }else{
    plainState={...config}
    for(let t1 in plainState){
      plainState[t1].id=t1;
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

let stateChangeEvent=new future<any>();

export async function waitStateChange(){
    return await stateChangeEvent.get();
}
export async function sendStateChange(ev:any){
  stateChangeEvent.setResult(ev);
  stateChangeEvent=new future<any>();
}

(async ()=>{
  try{
    let allConfig=await GetPersistentConfig(__name__);
    if(allConfig.mitm==undefined || Object.keys(allConfig.mitm).length==0){
      await updateAllConfig([defaultMitmPlainState]);
    }else{
      await updateAllConfig(allConfig.mitm);
    }
    inited.setResult();
  }catch(err:any){
    inited.setException(err);
  }
  
})();