//NODE.JS Only.
import {Proxy as NodeMitmProxy,OnRequestParams,OnRequestDataParams} from './assets/prebuilt/http-mitm-proxy'
import {TaskLocalRef} from 'partic2/CodeRunner/jsutils2'
import { ArrayBufferToBase64, ArrayWrap2, FormatDate, GenerateRandomString, GetCurrentTime, clone, future, logger, requirejs, throwIfAbortError } from 'partic2/jsutils1/base';
import { GetPersistentConfig, SavePersistentConfig, defaultHttpClient, getResourceManager, getWWWRoot } from 'partic2/jsutils1/webutils';
import https from 'https'
import tls from 'tls'
import fs from 'fs/promises'
import forge from 'node-forge'
import path from 'path'
import { dohQuery } from './dns';
import { TaskLocalEnv } from 'partic2/CodeRunner/CodeContext';

const __name__=requirejs.getLocalRequireModule(require);
let resource=getResourceManager(__name__)
let log=logger.getLogger(__name__);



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


class MitmHttpsAgent extends https.Agent{
  hideSniFilter:RegExp[]
  useDohFilter:RegExp[]
  constructor(p:{useDohFilter:RegExp[],hideSniFilter:RegExp[]}){
    super()
    this.hideSniFilter=p.hideSniFilter
    this.useDohFilter=p.useDohFilter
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
    for(let tr of this.useDohFilter){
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
      for(let tr of this.hideSniFilter){
        if(tr.test(opt.servername)){
          opt.servername='';
          break;
        }
      }
    }
    return (Object.getPrototypeOf(Object.getPrototypeOf(this)).createConnection as (...args:any[])=>any).call(this,opt);
  }
}

export class MitmHttpProxy{
  useDohFilter=new Array<RegExp>();
  useDohFor(regex:RegExp){
    if(this.useDohFilter.find((t1:any)=>t1.source==regex.source)==undefined){
      this.useDohFilter.push(regex);
    }
  }
  hideSniFilter=new Array<RegExp>();
  sslCaDir=resource.getUrl('assets/sslDir')
  hideSniFor(regex:RegExp){
    if(this.hideSniFilter.find((t1:any)=>t1.source==regex.source)==undefined){
      this.hideSniFilter.push(regex);
    }
  }
  async ensureKeyFile(){
    try{
      await fs.access(path.join(this.sslCaDir!,'keys','ca.public.key'));
    }catch(err:any){
        throwIfAbortError(err);
        let pem=await fs.readFile(path.join(this.sslCaDir!,'certs','ca.pem'),{encoding:'utf-8'});
        let cert=forge.pki.certificateFromPem(pem)
        let pubKey=forge.pki.publicKeyToPem(cert.publicKey)
        await fs.writeFile(path.join(this.sslCaDir!,'keys','ca.public.key'),pubKey);
    }
  }
  listenOn={
    host:'127.0.0.1',
    port:1180
  }
  running=false;
  mitmp:NodeMitmProxy|null=null;
  async start(){
    await this.ensureKeyFile();
    this.mitmp=new NodeMitmProxy();
    await new Promise<void>((resolve,reject)=>this.mitmp!.listen({
      sslCaDir:this.sslCaDir,
      port:this.listenOn.port,
      host:this.listenOn.host,
      httpsAgent:new MitmHttpsAgent(this)
    },(err)=>{
      if(err==null){
        resolve()
      }else{
        reject(err);
      }
    }));
    this.running=true;
  }
  async stop(){
    this.running=false;
    if(this.mitmp!=null){
      this.mitmp!.close();
      this.mitmp=null;
    }
  }
  close(){
    return this.stop();
  }
}



export async function initNotebookEnviron(env?:any){
  if(env==undefined)env=TaskLocalEnv.get();
  Object.assign(env,{MitmHttpProxy});
}