import {Proxy as NodeMitm} from 'http-mitm-proxy'
import {TaskLocalRef} from 'partic2/CodeRunner/jsutils2'
import { future, logger, partial, requirejs, throwIfAbortError } from 'partic2/jsutils1/base';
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

export interface MitmPlainConfig{
  name?:string
  sslCaDir?:string,
  host?:string,
  port?:number,
  hideSni?:string[],
  useDoh?:string[]
}

export class MitmConfig{
  name:string='default'
  sslCaDir:string=resource.getUrl('assets/sslDir')
  host:string='0.0.0.0'
  port:number=1180
  hideSni:RegExp[]=[]
  useDoh:RegExp[]=[]
  loadFromPlain(c:MitmPlainConfig){
    for(let [k1,v1] of Object.entries(partial(c,['sslCaDir','host','port','name']))){
      (this as any)[k1]=v1;
    }
    if(c.hideSni!=undefined){
      this.hideSni=(c.hideSni as string[]).map(t1=>new RegExp(t1));
    }
    if(c.useDoh!=undefined){
      this.useDoh=(c.useDoh as string[]).map(t1=>new RegExp(t1));
    }
  }
  saveToPlain():MitmPlainConfig{
    return {
      name:this.name,
      sslCaDir:this.sslCaDir,
      host:this.host,
      port:this.port,
      hideSni:this.hideSni.map(t1=>t1.source),
      useDoh:this.useDoh.map(t1=>t1.source)
    }
  }
}


class MitmHttpsAgent extends https.Agent{
  constructor(public cfg:MitmConfig){super()};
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
    for(let tr of this.cfg.hideSni){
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
      for(let tr of this.cfg.hideSni){
        if(tr.test(opt.servername)){
          opt.servername='';
          break;
        }
      }
    }
    return (Object.getPrototypeOf(Object.getPrototypeOf(this)).createConnection as (...args:any[])=>any).call(this,opt);
  }
}


export class MitmProxy2{
  cfg:MitmConfig=new MitmConfig();
  prx:NodeMitm=new NodeMitm();
  async ensureKeyFile(){
      try{
        await fs.access(path.join(this.cfg.sslCaDir,'keys','ca.public.key'));
    }catch(err:any){
        throwIfAbortError(err);
        let pem=await fs.readFile(path.join(this.cfg.sslCaDir,'certs','ca.pem'),{encoding:'utf-8'});
        let cert=forge.pki.certificateFromPem(pem)
        let pubKey=forge.pki.publicKeyToPem(cert.publicKey)
        await fs.writeFile(path.join(this.cfg.sslCaDir,'keys','ca.public.key'),pubKey);
    }
  }
  applyConfig(plainConfig:MitmPlainConfig){
    this.cfg.loadFromPlain(plainConfig)
  }
  async start(){
    await this.ensureKeyFile();
    await new Promise<void>((resolve,reject)=>{
      this.prx.listen({
        sslCaDir:this.cfg.sslCaDir,
        port:this.cfg.port,
        host:this.cfg.host,
        httpsAgent:new MitmHttpsAgent(this.cfg)
      },(err)=>{
        if(err==null){
          resolve()
        }else{
          reject(err);
        }
      });
    });
  }
  stop(){
    try{
      this.prx.close();
    }catch(err:any){
      throwIfAbortError(err);
    };
  }
}

export let registered:Array<MitmProxy2>=[]


export async function saveConfig(configs:MitmPlainConfig[]){
  for(let t1=configs.length;t1<registered.length;t1++){
    registered[t1].stop();
  }
  registered.splice(configs.length,registered.length-configs.length);
  for(let t1=0;t1<configs.length;t1++){
    if(t1<registered.length){
      registered[t1].applyConfig(configs[t1]);
    }else{
      let mitm=new MitmProxy2();
      mitm.applyConfig(configs[t1]);
      registered.push(mitm);
    }
  }
  let allConfig=await GetPersistentConfig(__name__);
  allConfig.mitm=await getConfig();
  await SavePersistentConfig(__name__);
}

export async function getConfig(){
  return registered.map((v1)=>v1.cfg.saveToPlain());
}

export async function startMitmProxy(name:string){
  for(let t1 of registered){
    if(t1.cfg.name===name){
      t1.start();
      break;
    }
  }
}

export async function stopMitmProxy(name:string){
  for(let t1 of registered){
    if(t1.cfg.name===name){
      t1.stop();
      break;
    }
  }
}

let inited=new future<void>();
export async function ensureInited(){
  return inited.get();
}
(async ()=>{
  let allConfig=await GetPersistentConfig(__name__);
  if(allConfig.mitm==undefined){
    allConfig.mitm=[new MitmConfig().saveToPlain()];
  }
  await saveConfig(allConfig.mitm);
  inited.setResult();
})();