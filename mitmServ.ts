import {Proxy as NodeMitm} from 'http-mitm-proxy'
import {TaskLocalRef} from 'partic2/CodeRunner/jsutils2'
import { requirejs } from 'partic2/jsutils1/base';
import { getResourceManager } from 'partic2/jsutils1/webutils';
import https from 'https'
import tls from 'tls'

const __name__=requirejs.getLocalRequireModule(require);
let resource=getResourceManager(__name__)

export let sslCaDir=new TaskLocalRef<string>(resource.getUrl('sslDir'));
export let host=new TaskLocalRef<string>('0.0.0.0');
//Set instead of get().push
export let hideSni=new TaskLocalRef<Array<RegExp>>([]);
export let useDoh=new TaskLocalRef<Array<RegExp>>([]);
export let dohServer=new TaskLocalRef<Array<string>>([
  'https://185.222.222.222/dns-query',
  'https://185.184.222.222/dns-query',
  'https://46.101.66.244/dns-query',
  'https://45.90.28.0/dns-query',
  'https://5.2.75.75/dns-query',
  'https://45.67.219.208/dns-query',
  'https://45.76.113.31/dns-query',
  'https://45.90.28.1/dns-query',
  'https://45.90.28.2/dns-query',
  'https://45.90.28.3/dns-query',
  'https://45.90.28.5/dns-query'
]);


class HttpsAgent extends https.Agent{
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
    if(opt.servername!=undefined){
      for(let tr of hideSni.get()){
        if(tr.test(opt.servername)){
          opt.servername='';
          break;
        }
      }
    }
    return (Object.getPrototypeOf(Object.getPrototypeOf(this)).createConnection as (...args:any[])=>any).call(this,port,host,opt);
  }
}

class MitmProxy{
    prx:NodeMitm=new NodeMitm();
    start(port:number){
      this.prx.httpsAgent=new HttpsAgent();
      this.prx.listen({sslCaDir:sslCaDir.get(),port:port,host:host.get()});
    }
}
