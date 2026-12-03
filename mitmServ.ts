//NODE.JS Only. 自实现 HTTP/HTTPS MITM 代理，不再依赖 http-mitm-proxy 预编译包。
import { GenerateRandomString, logger, requirejs, throwIfAbortError } from 'partic2/jsutils1/base';
import { getResourceManager } from 'partic2/jsutils1/webutils';
import https from 'https'
import http from 'http'
import net from 'net'
import tls from 'tls'
import fs from 'fs/promises'
import * as forge from './assets/prebuilt/node-forge'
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
            if(opt2.all){
              cb(null,[{address:result,family:4}]);
            }else{
              cb(null,result,4);
            }
          }).catch((err)=>{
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

/**
 * CA 证书加载 + 动态签发伪造服务器证书（node-forge）。
 * 与原 http-mitm-proxy 的 CA 目录结构兼容：
 *   sslCaDir/certs/ca.pem          — CA 根证书
 *   sslCaDir/keys/ca.private.key   — CA 私钥
 *   sslCaDir/certs/<host>.pem      — 动态签发的服务器证书
 *   sslCaDir/keys/<host>.key       — 动态签发的服务器私钥
 */
class MitmCertManager{
  loaded=false;
  caPem: string='';
  caCert!: forge.pki.Certificate;
  caPrivateKey!: forge.pki.PrivateKey;

  constructor(public sslCaDir:string){}

  async ensureLoaded(){
    if(this.loaded)return;
    try{
      this.caPem=await fs.readFile(path.join(this.sslCaDir,'certs','ca.pem'),{encoding:'utf-8'});
      let caPrivatePem=await fs.readFile(path.join(this.sslCaDir,'keys','ca.private.key'),{encoding:'utf-8'});
      this.caCert=forge.pki.certificateFromPem(this.caPem);
      this.caPrivateKey=forge.pki.privateKeyFromPem(caPrivatePem);
      this.loaded=true;
    }catch(err:any){
      throwIfAbortError(err);
      throw new Error(`MitmCertManager: failed to load CA from ${this.sslCaDir}: ${err?.message??err}`);
    }
  }

  async ensureKeyFile(){
    try{
      await fs.access(path.join(this.sslCaDir,'keys','ca.public.key'));
    }catch(err:any){
      throwIfAbortError(err);
      await this.ensureLoaded();
      let pubKey=forge.pki.publicKeyToPem(this.caCert.publicKey);
      await fs.writeFile(path.join(this.sslCaDir,'keys','ca.public.key'),pubKey);
    }
  }

  /**
   * 获取或签发指定主机的伪造证书。返回 { keyPem, certPem }。
   */
  async getOrCreateServerCert(hostname:string):Promise<{keyPem:string;certPem:string}>{
    await this.ensureLoaded();
    // 先查缓存
    const safeName=hostname.replace(/\*/g,'_');
    const certPath=path.join(this.sslCaDir,'certs',`${safeName}.pem`);
    const keyPath=path.join(this.sslCaDir,'keys',`${safeName}.key`);
    try{
      let [certPem,keyPem]=await Promise.all([
        fs.readFile(certPath,{encoding:'utf-8'}),
        fs.readFile(keyPath,{encoding:'utf-8'})
      ]);
      return {keyPem, certPem};
    }catch{
      // 缓存缺失，动态签发
    }
    return await this.generateServerCert(hostname,certPath,keyPath);
  }

  private async generateServerCert(hostname:string,certPath:string,keyPath:string){
    const attrs=[
      {name:'commonName', value:hostname},
      {name:'countryName', value:'Internet'},
      {shortName:'ST', value:'Internet'},
      {name:'localityName', value:'Internet'},
      {name:'organizationName', value:'Node MITM Proxy CA'},
      {shortName:'OU', value:'Node MITM Proxy Server Certificate'},
    ];
    const extensions:any[]=[
      {name:'basicConstraints', cA:false},
      {name:'keyUsage', keyCertSign:false, digitalSignature:true, nonRepudiation:false, keyEncipherment:true, dataEncipherment:true},
      {name:'extKeyUsage', serverAuth:true, clientAuth:true, codeSigning:false, emailProtection:false, timeStamping:false},
      {name:'subjectKeyIdentifier'},
      {name:'subjectAltName', altNames:[{type:2,value:hostname}]}
    ];
    // 尝试异步 keyPair 生成
    let keys:any;
    try{
      keys=await new Promise<{privateKey:any;publicKey:any}>((resolve,reject)=>{
        forge.pki.rsa.generateKeyPair({bits:2048},(err,k)=>{
          if(err)reject(err);else resolve(k);
        });
      });
    }catch{
      // 同步兜底
      keys=forge.pki.rsa.generateKeyPair(2048);
    }
    const cert=forge.pki.createCertificate();
    cert.publicKey=keys.publicKey;
    cert.serialNumber=randomSerialNumber();
    const now=new Date();
    cert.validity.notBefore=new Date(now.getTime()-86400000);
    cert.validity.notAfter=new Date(now.getTime()+365*86400000);
    cert.setSubject(attrs);
    cert.setIssuer(this.caCert.issuer.attributes);
    cert.setExtensions(extensions);
    cert.sign(this.caPrivateKey as any,forge.md.sha256.create());
    const certPem=forge.pki.certificateToPem(cert);
    const keyPem=forge.pki.privateKeyToPem(keys.privateKey);
    // 落盘（不阻塞返回）
    fs.writeFile(certPath,certPem).catch(err=>log.warn('save cert failed',certPath,err?.message));
    fs.writeFile(keyPath,keyPem).catch(err=>log.warn('save key failed',keyPath,err?.message));
    return {keyPem, certPem};
  }
}

function randomSerialNumber(){
  let sn='';
  for(let i=0;i<4;i++){
    sn+=('00000000'+Math.floor(Math.random()*256**4).toString(16)).slice(-8);
  }
  return sn;
}

/**
 * 从 TLS ClientHello 记录中提取 SNI (server_name extension, type=0x0000)。
 * 仅解析必要字段，返回主机名字符串或 null。
 */
function extractSniFromTlsClientHello(buf:Buffer):string|null{
  if(buf.length<5)return null;
  // TLS record layer: ContentType(1) + Version(2) + Length(2)
  if(buf[0]!==0x16)return null; // handshake
  // Handshake: Type(1) + Length(3) + ClientHello...
  if(buf.length<11)return null;
  if(buf[5]!==0x01)return null; // client_hello
  let offset=9; // after handshake header
  // Version: 2 bytes
  offset+=2;
  // Random: 32 bytes
  offset+=32;
  if(offset>=buf.length)return null;
  // Session ID: 1 byte length + data
  const sidLen=buf[offset]; offset+=1+sidLen;
  if(offset+2>buf.length)return null;
  // Cipher Suites: 2 bytes length + data
  const csLen=buf.readUInt16BE(offset); offset+=2+csLen;
  if(offset+1>buf.length)return null;
  // Compression Methods: 1 byte length + data
  const cmLen=buf[offset]; offset+=1+cmLen;
  if(offset+2>buf.length)return null;
  // Extensions length
  const extTotalLen=buf.readUInt16BE(offset); offset+=2;
  const extEnd=offset+extTotalLen;
  while(offset+4<=extEnd && offset+4<=buf.length){
    const extType=buf.readUInt16BE(offset); offset+=2;
    const extLen=buf.readUInt16BE(offset); offset+=2;
    if(extType===0x0000){ // server_name
      // SNI list: 2 bytes list length + entries
      if(offset+2>buf.length)return null;
      buf.readUInt16BE(offset); offset+=2;
      if(offset+3>buf.length)return null;
      const nameType=buf[offset]; offset+=1;
      const nameLen=buf.readUInt16BE(offset); offset+=2;
      if(nameType===0 && offset+nameLen<=buf.length){
        return buf.toString('utf-8',offset,offset+nameLen);
      }
      return null;
    }
    offset+=extLen;
  }
  return null;
}

/**
 * 双向 relay 两个 Node socket/Duplex。关闭任一端会触发另一端关闭。
 */
function relayBiDirectional(a:any, b:any){
  let aClosed=false,bClosed=false;
  const closeA=()=>{if(!aClosed){aClosed=true;try{a.destroy()}catch(err){}}};
  const closeB=()=>{if(!bClosed){bClosed=true;try{b.destroy()}catch(err){}}};
  a.on('data',(chunk:Buffer)=>{try{b.write(chunk)}catch(err){closeB();closeA()}});
  b.on('data',(chunk:Buffer)=>{try{a.write(chunk)}catch(err){closeA();closeB()}});
  a.on('close',()=>closeB());
  b.on('close',()=>closeA());
  a.on('error',()=>closeB());
  b.on('error',()=>closeA());
}


// Hop-by-hop headers — 不应由代理转发。
const hopByHopRequestHeaders=['proxy-authorization','proxy-authenticate','proxy-connection','connection','keep-alive','te','trailer','transfer-encoding','upgrade'];

function filterHopByHopHeaders(headers:http.IncomingHttpHeaders):http.IncomingHttpHeaders{
  const out:http.IncomingHttpHeaders={...headers};
  const connectionHeader=(out['connection'] as string|undefined)??'';
  const hopNames=new Set(connectionHeader.toLowerCase().split(',').map(s=>s.trim()).filter(Boolean));
  for(const name of Object.keys(out)){
    const lower=name.toLowerCase();
    if(hopByHopRequestHeaders.includes(lower)){
      delete out[name];
    }else if(hopNames.has(lower) && lower!=='transfer-encoding' && lower!=='content-length'){
      delete out[name];
    }
  }
  return out;
}

function buildAbsoluteUrl(req:http.IncomingMessage):string{
  if(req.url!.startsWith('http://')||req.url!.startsWith('https://'))return req.url!;
  const host=req.headers.host??'0.0.0.0';
  return `http://${host}${req.url}`;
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

  certManager!:MitmCertManager;
  httpsAgent!:MitmHttpsAgent;
  proxyServer:http.Server|null=null;
  /** 每个主机名对应一个监听在 0 端口的临时 TLS/HTTPS Server，供 CONNECT MITM 使用 */
  mitmHttpsServers=new Map<string,https.Server>();
  running=false;
  listenOn={
    host:'127.0.0.1',
    port:1180
  }

  async ensureKeyFile(){
    try{
      await fs.access(path.join(this.sslCaDir!,'keys','ca.public.key'));
    }catch(err:any){
      throwIfAbortError(err);
      this.certManager=this.certManager??new MitmCertManager(this.sslCaDir);
      await this.certManager.ensureLoaded();
      let pubKey=forge.pki.publicKeyToPem(this.certManager.caCert.publicKey)
      await fs.writeFile(path.join(this.sslCaDir!,'keys','ca.public.key'),pubKey);
    }
  }

  async start(){
    this.httpsAgent=new MitmHttpsAgent({useDohFilter:this.useDohFilter,hideSniFilter:this.hideSniFilter});
    this.certManager=new MitmCertManager(this.sslCaDir);
    await this.certManager.ensureLoaded();
    await this.ensureKeyFile();

    const server=http.createServer();

    server.on('request',(req,res)=>{
      this.handlePlainHttpRequest(req,res).catch((err)=>{
        log.warn('plain http proxy error',err?.message,err?.stack);
        try{res.writeHead(502);res.end(String(err?.message??err))}catch{}
      });
    });

    server.on('connect',(req,clientSocket,head)=>{
      this.handleConnectRequest(req,clientSocket,head).catch((err)=>{
        log.warn('connect proxy error',err?.message,err?.stack);
        try{clientSocket.destroy()}catch{}
      });
    });

    server.on('error',(err)=>{
      log.warn('proxy server error',err?.message,err?.stack);
    });

    await new Promise<void>((resolve,reject)=>{
      server.listen(this.listenOn.port,this.listenOn.host,()=>resolve());
      server.once('error',reject);
    });

    this.proxyServer=server;
    this.running=true;
  }

  async stop(){
    this.running=false;
    if(this.proxyServer!=null){
      try{await new Promise<void>((res)=>this.proxyServer!.close(()=>res()))}catch{}
      this.proxyServer=null;
    }
    for(const srv of this.mitmHttpsServers.values()){
      try{await new Promise<void>((res)=>srv.close(()=>res()))}catch{}
    }
    this.mitmHttpsServers.clear();
  }

  close(){
    return this.stop();
  }

  /**
   * 普通 HTTP 请求转发（绝对 URI 形式）。
   */
  private async handlePlainHttpRequest(req:http.IncomingMessage,res:http.ServerResponse){
    const purl=new URL(buildAbsoluteUrl(req));
    // 只处理 http://，https:// 应走 CONNECT 流程
    if(purl.protocol!=='http:'){
      res.writeHead(400);res.end('Unsupported protocol, use CONNECT for HTTPS.');
      return;
    }
    const upstreamHeaders=filterHopByHopHeaders(req.headers);
    upstreamHeaders['host']=purl.host;
    const upstreamReq=http.request({
      method:req.method,
      hostname:purl.hostname,
      port:purl.port||80,
      path:purl.pathname+purl.search,
      headers:upstreamHeaders
    },(upstreamRes)=>{
      const headers=filterHopByHopHeaders(upstreamRes.headers);
      if(req.headers['connection']==='close')headers['connection']='close';
      res.writeHead(upstreamRes.statusCode!,upstreamRes.statusMessage,headers);
      upstreamRes.pipe(res);
    });
    upstreamReq.on('error',(err)=>{
      log.warn('upstream http error',err?.message);
      try{res.writeHead(502);res.end(String(err?.message??err))}catch{}
    });
    req.pipe(upstreamReq);
  }

  /**
   * CONNECT 隧道处理：
   *   1. 回 200 Connection Established
   *   2. 读 ClientHello 取 SNI（没有就用 CONNECT 请求的 host）
   *   3. 取/签伪造证书
   *   4. 创建/复用该 host 对应的 https.Server（监听在 0 端口）
   *   5. 把客户端 socket pipe 到这个 https.Server 的监听端口
   */
  private async handleConnectRequest(req:http.IncomingMessage, clientSocket:any, head:Buffer){
    const targetHost=req.headers.host??'';
    // 立即回 200 OK
    try{
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    }catch(err){
      clientSocket.destroy();
      return;
    }
    clientSocket.on('error',(err:any)=>log.warn('client socket error',err?.message));

    let bufferedHead:Buffer=head??Buffer.alloc(0);

    // 等客户端 TLS ClientHello 拿到 SNI
    let sni:string|null=null;
    const promise=new Promise<void>((resolve,reject)=>{
      let timeout:any=null;
      const firstChunk=(chunk:Buffer)=>{
        bufferedHead=Buffer.concat([bufferedHead,chunk]);
        sni=extractSniFromTlsClientHello(bufferedHead);
        if(sni!=null){
          clientSocket.removeListener('data',firstChunk);
          clientSocket.removeListener('error',reject);
          if(timeout)clearTimeout(timeout);
          resolve();
          return;
        }
        // 没解析出来，继续下一块
      };
      clientSocket.on('data',firstChunk);
      clientSocket.once('error',reject);
      timeout=setTimeout(()=>{
        clientSocket.removeListener('data',firstChunk);
        clientSocket.removeListener('error',reject);
        resolve(); // 允许无 SNI 继续
      },3000);
    });
    try{await promise}catch(err:any){
      log.warn('read clienthello error',err?.message);
      clientSocket.destroy();
      return;
    }

    const hostname=sni??targetHost.split(':')[0];
    if(!hostname){
      clientSocket.destroy();
      return;
    }

    // 取/签证书
    let certInfo;
    try{
      certInfo=await this.certManager!.getOrCreateServerCert(hostname);
    }catch(err:any){
      log.warn('cert gen failed for',hostname,err?.message);
      clientSocket.destroy();
      return;
    }

    // 创建或复用 HTTPS Server
    let mitmServer=this.mitmHttpsServers.get(hostname);
    if(!mitmServer){
      mitmServer=https.createServer({
        key:certInfo.keyPem,
        cert:certInfo.certPem,
        ALPNProtocols:['http/1.1']
      });
      mitmServer.on('request',(innerReq,innerRes)=>{
        this.handleMitmRequest(hostname,innerReq,innerRes).catch((err)=>{
          log.warn('mitm inner request error',hostname,err?.message);
          try{innerRes.writeHead(502);innerRes.end(String(err?.message??err))}catch{}
        });
      });
      mitmServer.on('error',(err)=>log.warn('mitm https server error',hostname,err?.message));
      mitmServer.on('tlsClientError',(err)=>log.warn('mitm tls error',hostname,err?.message));

      await new Promise<void>((resolve)=>mitmServer!.listen(0,'127.0.0.1',()=>resolve()));
      this.mitmHttpsServers.set(hostname,mitmServer);
    }
    mitmServer = this.mitmHttpsServers.get(hostname)!;

    // 连到临时 https.Server 的端口，做双向 relay
    const mitmAddr=mitmServer.address();
    if(!mitmAddr || typeof mitmAddr==='string'){
      clientSocket.destroy();
      return;
    }
    const mitmPort=(mitmAddr as net.AddressInfo).port;

    // 先把之前读到的 ClientHello 字节 unshift 回 clientSocket 内部缓冲
    // 但 Node net.Socket 没有 unshift 方法 —— 我们需要用另一种方式：
    // 创建一个中间连接，把 bufferedHead 先发过去，再 relay 剩余数据
    const bridge=net.connect({port:mitmPort,host:'127.0.0.1'},()=>{
      // 先把已经读到的 head 送过去
      if(bufferedHead.length>0){
        bridge.write(bufferedHead);
      }
      relayBiDirectional(clientSocket,bridge);
    });
    bridge.on('error',(err)=>{
      log.warn('mitm bridge connect error',hostname,err?.message);
      clientSocket.destroy();
    });
  }

  /**
   * MITM HTTPS Server 收到的明文 HTTP 请求 —— 转发到真实上游。
   */
  private async handleMitmRequest(serverHost:string, req:http.IncomingMessage, res:http.ServerResponse){
    // req.url 是相对路径（如 /foo?bar）
    const path=req.url||'/';
    const hostHeader=req.headers.host??serverHost;
    const upstreamHeaders=filterHopByHopHeaders(req.headers);
    upstreamHeaders['host']=hostHeader;

    const hostPort=hostHeader.split(':');
    const hostname=hostPort[0];
    const port=hostPort[1]?Number(hostPort[1]):443;

    const upstreamReq=https.request({
      method:req.method,
      hostname,
      port,
      path,
      headers:upstreamHeaders,
      agent:this.httpsAgent,
      rejectUnauthorized:false
    },(upstreamRes)=>{
      const headers=filterHopByHopHeaders(upstreamRes.headers);
      if(req.headers['connection']==='close')headers['connection']='close';
      res.writeHead(upstreamRes.statusCode!,upstreamRes.statusMessage,headers);
      upstreamRes.pipe(res);
    });
    upstreamReq.on('error',(err)=>{
      log.warn('mitm upstream error',serverHost,path,err?.message);
      try{res.writeHead(502);res.end(String(err?.message??err))}catch{}
    });
    req.pipe(upstreamReq);
  }
}



export async function initNotebookEnviron(env?:any){
  if(env==undefined)env=TaskLocalEnv.get();
  Object.assign(env,{MitmHttpProxy});
}
