'use strict';
const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),path=require('path');
const root=path.resolve(__dirname,'..');
const events={};const data={settings:{captureEnabled:true,redactSensitive:true},streams:[]};
const event=n=>({addListener:f=>events[n]=f});
const chrome={storage:{local:{get:async k=>structuredClone(typeof k==='string'?{[k]:data[k]}:{...k,...data}),set:async v=>Object.assign(data,structuredClone(v))},onChanged:event('changed')},action:{setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}},webRequest:{onBeforeRequest:event('before'),onBeforeSendHeaders:event('headers'),onHeadersReceived:event('response'),onCompleted:event('completed'),onErrorOccurred:event('error')},runtime:{onMessage:event('message'),onInstalled:event('installed')}};
const ctx=vm.createContext({chrome,URL});vm.runInContext(fs.readFileSync(path.join(root,'background.js'),'utf8'),ctx);
const flush=()=>vm.runInContext('writeQueue',ctx);
const pending=()=>vm.runInContext('pendingHeaders.size',ctx);
const send=(id,url,token='secret')=>events.headers({requestId:id,url,requestHeaders:[{name:'Referer',value:'https://example.com/player'},{name:'Authorization',value:token}]});
const response=(id,url,type='video/mp4')=>events.response({requestId:id,url,tabId:1,statusCode:200,responseHeaders:[{name:'Content-Type',value:type}]});
function settings(next){data.settings={...data.settings,...next};events.changed({settings:{newValue:data.settings}},'local');}
(async()=>{
 await vm.runInContext('settingsReady',ctx);
 for(const [id,type] of [['a','video/mp4'],['b','application/vnd.apple.mpegurl'],['c','application/dash+xml']]){const url='https://example.com/opaque/'+id;send(id,url);response(id,url,type);events.completed({requestId:id});}
 await flush();assert.equal(data.streams.length,3);for(const s of data.streams){assert.equal(s.headers.Referer,'https://example.com/player');assert.equal(s.headers.Authorization,'[redacted]');}assert.equal(pending(),0);console.log('PASS extensionless MP4/HLS/DASH headers and completion ordering');
 send('normal','https://example.com/document');response('normal','https://example.com/document','text/html');events.completed({requestId:'normal'});await flush();assert.equal(pending(),0);assert.equal(data.streams.length,3);
 send('failed','https://example.com/failed');events.error({requestId:'failed'});await flush();assert.equal(pending(),0);console.log('PASS non-media and failed-request cleanup');
 settings({redactSensitive:false});send('switch','https://example.com/switch');await flush();settings({redactSensitive:true});response('switch','https://example.com/switch');await flush();assert.equal(data.streams[0].headers.Authorization,'[redacted]');
 send('paused','https://example.com/paused');await flush();settings({captureEnabled:false});assert.equal(pending(),0);response('paused','https://example.com/paused');await flush();assert(!data.streams.some(s=>s.url.endsWith('/paused')));console.log('PASS redaction changes and pause cleanup');
 settings({captureEnabled:true});for(let i=0;i<510;i++)send('limit'+i,'https://example.com/'+i);await flush();assert.equal(pending(),500);vm.runInContext('for (const item of pendingHeaders.values()) item.time = 0',ctx);send('fresh','https://example.com/fresh');await flush();assert.equal(pending(),1);console.log('PASS bounded cache and stale metadata expiration');
 // Same request ID across redirect hops must never reuse another URL’s headers.
 response('fresh','https://example.com/redirected');await flush();assert.equal(Object.keys(data.streams[0].headers).length,0);console.log('PASS redirect URL isolation');
})().catch(e=>{console.error(e);process.exitCode=1;});
