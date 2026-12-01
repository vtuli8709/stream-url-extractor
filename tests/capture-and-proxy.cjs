'use strict';
const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),http=require('http');
const root=require('node:path').resolve(__dirname, '..') + '/';
async function captureTest(paused, delayStartup=false) {
 const events={};let release;const gate=delayStartup?new Promise(r=>release=r):Promise.resolve();
 const data={settings:{captureEnabled:!paused},streams:[]};const event=n=>({addListener:f=>events[n]=f});
 const chrome={storage:{local:{get:async k=>{if(k==='settings')await gate;return structuredClone(typeof k==='string'?{[k]:data[k]}:{...k,...data});},set:async v=>Object.assign(data,structuredClone(v))},onChanged:event('changed')},action:{setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}},webRequest:{onBeforeRequest:event('before'),onBeforeSendHeaders:event('headers'),onHeadersReceived:event('response')},runtime:{onMessage:event('message'),onInstalled:event('installed')}};
 const c=vm.createContext({chrome,URL});vm.runInContext(fs.readFileSync(root+'background.js','utf8'),c);
 events.message({type:'MEDIA_FOUND',urls:['https://example.com/dom.mp4']},{tab:{id:5}});
 events.before({url:'https://example.com/network.mp4',requestId:'r',tabId:5});
 if(release)release();await vm.runInContext('writeQueue',c);
 assert.equal(data.streams.length,paused?0:2);
 if(!paused){let unblock;vm.runInContext('writeQueue = new Promise(resolve => globalThis.unblock = resolve)',c);events.before({url:'https://example.com/queued.mp4',requestId:'q'});data.settings.captureEnabled=false;events.changed({settings:{newValue:data.settings}},'local');c.unblock();await vm.runInContext('writeQueue',c);assert.equal(data.streams.length,2);}
}
(async()=> {
 await captureTest(true,true);await captureTest(false,true);console.log('PASS paused startup, DOM/network capture, queued pause, enabled capture');
 const popup=fs.readFileSync(root+'popup.js','utf8');const c=vm.createContext({URL});vm.runInContext(popup.slice(popup.indexOf('function dquote'),popup.indexOf('function toast')),c);
 const evil="https://example.com/a?x=$(Write-Output hacked);'`\"";c.item={url:evil,headers:{Authorization:'[redacted]',Referer:'https://example.com','X-Test':'bad\r\nInjected: yes'}};
 const command=vm.runInContext('mpvCommand(item)',c);assert(command.includes("''"));assert(!command.includes('Injected'));assert.throws(()=>vm.runInContext('dquote("bad\\nvalue")',c));console.log('PASS PowerShell quoting and header control-character rejection');
 const proxy=require(root+'tools/stream-proxy.js');
 for(const ip of ['127.0.0.1','10.0.0.1','169.254.169.254','192.168.1.1','172.16.0.1','100.64.0.1','::1','::ffff:8.8.8.8'])assert.equal(proxy.publicAddress(ip),false,ip);
 assert.equal(proxy.publicAddress('8.8.8.8'),true);
 for(const url of ['http://127.0.0.1/a','http://10.0.0.1','file:///etc/passwd','https://user:pass@example.com','http://127.0.0.1:7060', 'http://8.8.8.8:0'])await assert.rejects(proxy.destination(url));
 for (const port of [80,443,7060,8080,65535]) assert.equal((await proxy.destination(`https://8.8.8.8:${port}/hls/test.m3u8`)).url.port, port===443?'':String(port));
 console.log('PASS public nonstandard ports, private nonstandard port rejection');
 const session=await proxy.startSession('http://8.8.8.8/test.m3u8');const base=new URL(session.url);
 async function request(path,headers={}) {return new Promise((resolve,reject)=>http.get({hostname:'127.0.0.1',port:base.port,path,headers},r=>{r.resume();r.on('end',()=>resolve(r.statusCode));}).on('error',reject));}
 assert.equal(await request('/fetch?src=http://127.0.0.1'),404);assert.equal(await request(base.pathname,{Origin:'https://example.com'}),403);assert.equal(await request(base.pathname,{Host:'evil.example'}),403);assert.equal(await request('/'+ '0'.repeat(64)+'/'+ '0'.repeat(32)),404);await new Promise(r=>session.server.close(r));console.log('PASS private destination restrictions, session token, Host/Origin checks, legacy endpoint rejection');
 for(const file of ['background.js','content.js','popup.js','options.js','native-host/host.js','tools/stream-proxy.js'])new vm.Script(fs.readFileSync(root+file,'utf8'));
 console.log('PASS six JavaScript syntax checks');
})().catch(e=>{console.error(e);process.exitCode=1});
