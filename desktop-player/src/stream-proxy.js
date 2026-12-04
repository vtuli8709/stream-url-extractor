'use strict';
// One authenticated playback session per process. No arbitrary-target HTTP API.
const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns').promises;
const net = require('node:net');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
function publicAddress(address) {
  // Conservatively support only globally routable IPv4. Reject IPv6 (including mapped IPv4).
  if (net.isIP(address) !== 4) return false;
  const [a,b] = address.split('.').map(Number);
  return !(a===0 || a===10 || a===127 || a>=224 || (a===100 && b>=64 && b<=127) ||
    (a===169 && b===254) || (a===172 && b>=16 && b<=31) || (a===192 && (b===168 || b===0 || b===2)) ||
    (a===198 && (b===18 || b===19 || b===51)) || (a===203 && b===0));
}
async function destination(value) {
  const url = new URL(value);
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.port === '0') throw Error('Unsupported destination');
  const addresses = await dns.lookup(url.hostname, {all:true, family:4});
  if (!addresses.length || addresses.some(x=>!publicAddress(x.address))) throw Error('Non-public destination blocked');
  return {url, address:addresses[0].address};
}
async function upstream(value, referer, range, redirects=0, userAgent='') {
  const {url,address} = await destination(value);
  const response = await new Promise((resolve,reject)=> {
    const request = (url.protocol==='https:'?https:http).get(url, {
      agent:false,
      family: 4,
      lookup: (_host,options,callback)=>options.all ? callback(null,[{address,family:4}]) : callback(null,address,4),
      headers: {Accept:'*/*','User-Agent':userAgent||'NooksteadPlayer/1.3.1', ...(referer?{Referer:referer}:{}), ...(range?{Range:range}:{})}
    }, resolve);
    request.on('error',reject);
    request.setTimeout(20000,()=>request.destroy(Error('Upstream timeout')));
  });
  if ([301,302,303,307,308].includes(response.statusCode)) {
    response.resume();
    if (redirects>=5 || !response.headers.location) throw Error('Redirect limit');
    return upstream(new URL(response.headers.location,url).href,referer,range,redirects+1,userAgent);
  }
  return {response,url};
}
async function startSession(target, referer='', userAgent='') {
  await destination(target);
  if (referer) { const u=new URL(referer); if(!['http:','https:'].includes(u.protocol)||/[\r\n\0]/.test(referer)) throw Error('Invalid Referer'); }
  const secret=randomBytes(32).toString('hex');
  const resources=new Map(); const ids=new Map(); const dirs=new Map(); let port, active=0, lastUsed=Date.now();
  function resource(value) {
    const u=new URL(value); if(!['http:','https:'].includes(u.protocol)) throw Error('Unsupported playlist URI');
    let id=ids.get(u.href);
    if(!id) { if(resources.size>=20000) throw Error('Resource limit'); id=randomBytes(16).toString('hex'); resources.set(id,u.href); ids.set(u.href,id); }
    return `http://127.0.0.1:${port}/${secret}/${id}`;
  }
  function rewrite(text,base) {
    if(!text.trimStart().startsWith('#EXTM3U')) throw Error('Not an HLS playlist');
    return text.split(/\r?\n/).map(line=> {
      const t=line.trim(); if(!t) return line;
      if(t.startsWith('#')) return line.replace(/URI="([^"]+)"/g,(_,uri)=>`URI="${resource(new URL(uri,base).href)}"`);
      return resource(new URL(t,base).href);
    }).join('\n');
  }
  function resourceDirectory(base){ const u=new URL(base); if(!['http:','https:'].includes(u.protocol)) throw Error('Unsupported playlist URI'); let id=ids.get('dir:'+u.href); if(!id){ id=randomBytes(16).toString('hex'); dirs.set(id,u.href); ids.set('dir:'+u.href,id); } return `http://127.0.0.1:${port}/${secret}/d/${id}/`; }
  function rewriteMpd(text,base){
    // DASH MVP: rewrite <BaseURL> to a proxied directory; relative SegmentTemplate/segments resolve under it.
    const dir=resourceDirectory(base);
    const hasBase=/<BaseURL[\s>]/i.test(text);
    text=text.replace(/(<BaseURL\b[^>]*>\s*)([^<]*)(\s*<\/BaseURL>)/gi,(m,a,u,b)=>a+resourceDirectory(new URL(u.trim()||'./',base).href)+b);
    if(!hasBase){ text=text.replace(/(<MPD\b[^>]*>)/i,'$1<BaseURL>'+dir+'</BaseURL>'); }
    return text;
  }
  const server=http.createServer(async(req,res)=> {
    if(req.headers.host!==`127.0.0.1:${port}` || req.method!=='GET') {res.writeHead(403);return res.end();}
    res.setHeader('Access-Control-Allow-Origin','*');
    const match=/^\/([a-f0-9]{64})\/(?:d\/([a-f0-9]{32})(?:\/(.*))?|([a-f0-9]{32}))$/.exec(req.url);
    if(!match||match[1]!==secret) {res.writeHead(404);return res.end();}
    let target;
    if(match[2]){ if(!dirs.has(match[2])) {res.writeHead(404);return res.end();} target=new URL(decodeURIComponent(match[3]||''),dirs.get(match[2])).href; }
    else { if(!match[4]||!resources.has(match[4])) {res.writeHead(404);return res.end();} target=resources.get(match[4]); }
    if(active>=12) {res.writeHead(429);return res.end();}
    const range=req.headers.range;
    if(range&&!/^bytes=\d*-\d*$/.test(range)) {res.writeHead(400);return res.end();}
    active++;lastUsed=Date.now(); let response;
    try {
      const result=await upstream(target,referer,range,0,userAgent); response=result.response;
      res.on('close',()=>response.destroy());
      const ct=response.headers['content-type']||'application/octet-stream';
      const headers={'Content-Type':ct,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
      const dash=/dash\+xml/i.test(ct)||/\.mpd$/i.test(result.url.pathname);
      const hls=/mpegurl/i.test(ct)||/\.m3u8?$/i.test(result.url.pathname);
      if(dash) {
        let size=0; const chunks=[];
        for await(const chunk of response) {size+=chunk.length;if(size>8*1024*1024) throw Error('MPD size limit'); chunks.push(chunk);}
        const body=rewriteMpd(Buffer.concat(chunks).toString('utf8'),result.url);
        res.writeHead(response.statusCode,headers);res.end(body);
      } else if(hls) {
        let size=0; const chunks=[];
        for await(const chunk of response) {size+=chunk.length;if(size>2*1024*1024) throw Error('Playlist size limit'); chunks.push(chunk);}
        const body=rewrite(Buffer.concat(chunks).toString('utf8'),result.url);
        res.writeHead(response.statusCode,headers);res.end(body);
      } else {
        for(const name of ['content-range','accept-ranges','content-length']) if(response.headers[name]) headers[name]=response.headers[name];
        res.writeHead(response.statusCode,headers);
        for await(const chunk of response) { if(!res.write(chunk)) await once(res,'drain'); }
        res.end();
      }
    } catch(error) { response?.destroy(); if(!res.headersSent) {res.writeHead(502,{'Content-Type':'text/plain'});res.end('Playback request failed');}else res.destroy(); }
    finally {active--;lastUsed=Date.now();}
  });
  server.maxConnections=16;server.requestTimeout=30000;server.headersTimeout=10000;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  port=server.address().port;
  const idle=setInterval(()=>{if(!active&&Date.now()-lastUsed>600000) {clearInterval(idle);server.close();}},30000);idle.unref();
  return {url:resource(target), server};
}
module.exports={publicAddress,destination,startSession};
if(require.main===module) {
  process.once('message',async message=> {
    try {const session=await startSession(message.url,message.referer,message.userAgent);process.send({ok:true,url:session.url});process.disconnect();}
    catch(error) {process.send({ok:false,error:error.message},()=>process.exit(1));}
  });
}
