if (process.env.GITHUB_ACTIONS !== 'true' || process.platform !== 'win32') throw Error('Run only on an isolated GitHub-hosted Windows runner');
process.env.PLAYWRIGHT_BROWSERS_PATH=require('path').resolve('work/browsers');
const {chromium}=require('../work/node_modules/playwright');const fs=require('fs'),path=require('path'),http=require('http'),assert=require('node:assert/strict'),{execFileSync}=require('child_process');
const helper=path.resolve('work/helper-integration'),ext=path.resolve('work/fresh-extension'),host='com.streamurl.player';
const sample='https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4';
let context,installed=false,ownedPid;const results=[]; results.push = function(...items) { for(const item of items)console.log(item); return Array.prototype.push.apply(this,items); };
const ps=(file,args=[])=>execFileSync('pwsh',['-NoProfile','-File',path.join(helper,file),...args],{encoding:'utf8',timeout:30000,windowsHide:true});
function status(state){return new Promise((resolve,reject)=>{const request=http.get(`http://127.0.0.1:${state.port}/requests/status.json`,{headers:{Authorization:'Basic '+Buffer.from(':'+state.password).toString('base64')}},res=>{let body='';res.on('data',x=>body+=x);res.on('end',()=>{try{resolve(JSON.parse(body))}catch(e){reject(e)}})}).on('error',reject);request.setTimeout(4000,()=>request.destroy(Error('VLC status timeout')));});}
const delay=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{try{
context=await chromium.launchPersistentContext(path.resolve('work/native-chrome-profile'),{channel:'chromium',headless:true,args:[`--disable-extensions-except=${ext}`,`--load-extension=${ext}`]});
const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker');const id=new URL(worker.url()).host;
const before=worker.evaluate(async host=>{try{await chrome.runtime.sendNativeMessage(host,{type:'invalid'});return false}catch{return true}},host);assert.equal(await before,true,'Runner already has a registered production native helper');
ps('setup-native-host.ps1',['-ExtensionId',id]);installed=true;results.push('PASS fresh-VM production helper installation with detected Node/VLC and isolated extension ID');
const native=(mode,url=sample)=>Promise.race([new Promise((_,reject)=>setTimeout(()=>reject(Error('Native call timeout')),20000)),worker.evaluate(async({host,url,mode})=>{try{return await chrome.runtime.sendNativeMessage(host,{type:'play',url,referer:'https://developer.mozilla.org/',mode})}catch(e){return {ok:false,error:e.message}}},{host,url,mode})]);
let reply=await native('new');assert.equal(reply.ok,true,JSON.stringify(reply));
let state=JSON.parse(fs.readFileSync(path.join(helper,'native-host/state.json')));ownedPid=state.pid;
let playing;
for(let i=0;i<35;i++){playing=await status(state);if((playing.stats?.decodedvideo||0)>0)break;await delay(1000);}
assert((playing.stats?.decodedvideo||0)>0,'VLC launched but decoded no video: '+JSON.stringify({state:playing.state,stats:playing.stats}));results.push('PASS Chrome native messaging -> packaged helper -> proxy -> VLC; decoded video frames verified');
reply=await native('same');assert.equal(reply.ok,true,JSON.stringify(reply));assert.equal(reply.reused,true);const state2=JSON.parse(fs.readFileSync(path.join(helper,'native-host/state.json')));assert.equal(state2.pid,ownedPid);results.push('PASS Same window reuses the managed VLC process');
reply=await native('new','https://example.com/test.mpd');assert.equal(reply.ok,false);assert.match(reply.error,/DASH/);results.push('PASS unsupported DASH produces a native error');
reply=await native('new','http://127.0.0.1:7060/test.mp4');assert.equal(reply.ok,false);assert.match(reply.error,/Non-public/);results.push('PASS private-network playback rejection');
ps('setup-native-host.ps1',['-ExtensionId',id]);results.push('PASS repeat setup/update');
if(ownedPid){process.kill(ownedPid);ownedPid=null;}
ps('uninstall-native-host.ps1');installed=false;
assert(!fs.existsSync(path.join(helper,'native-host/host-manifest.json')));assert(!fs.existsSync(path.join(helper,'native-host/config.json')));assert(!fs.existsSync(path.join(helper,'native-host/state.json')));
reply=await native('new');assert.equal(reply.ok,false);assert.match(reply.error,/not found|not registered|host/i);results.push('PASS uninstall removes registration/config/state and native messaging fails cleanly');
ps('setup-native-host.ps1',['-ExtensionId',id]);installed=true;reply=await worker.evaluate(async host=>{try{return await chrome.runtime.sendNativeMessage(host,{type:'invalid'})}catch(e){return{error:e.message}}},host);assert.equal(reply.error,'Invalid request');results.push('PASS reinstall restores native communication');
}finally{
 if(ownedPid){try{process.kill(ownedPid)}catch{}}
 if(installed){try{ps('uninstall-native-host.ps1')}catch(e){results.push('CLEANUP FAILURE: '+e.message)}}
 await Promise.race([context?.close(),delay(5000)]);
 console.log(results.join('\n'));
 fs.writeFileSync(path.resolve('artifacts/fresh-windows-integration.txt'),results.join('\n')+'\n\nGitHub-hosted fresh Windows VM. Original packaged production host name and installer/uninstaller were used. This automated server/admin runner is not a consumer standard-user desktop test.\nMedia: MDN interactive-examples CC0 flower.mp4 test sample; https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/video\n');
}})().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
