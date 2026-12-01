const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),{execFileSync}=require('child_process');
const r=require('node:path').resolve(__dirname, '..') + '/';
const s=fs.readFileSync(r+'popup.js','utf8');const c=vm.createContext({URL});vm.runInContext(s.slice(s.indexOf('function dquote'),s.indexOf('function toast')),c);
c.item={url:'https://example.com/?x=$(throw "injected");\'`"&y=1',headers:{Referer:'https://example.com/?x=\'"$(throw "injected")'}};
for(const name of ['mpv','ffmpeg']) {
 const cmd=vm.runInContext(name+'Command(item)',c);
 const out=execFileSync('pwsh',['-NoProfile','-Command',`function ${name} { ConvertTo-Json -InputObject @($args) -Compress }; ${cmd}`],{encoding:'utf8'});
 const args=JSON.parse(out);assert(args.includes(c.item.url));assert(args.some(x=>x.includes(c.item.headers.Referer)));console.log('PASS actual PowerShell parser roundtrip: '+name);
}
const {EventEmitter}=require('events');let calls=[];
const fakeHttp={get:(url,opts,cb)=>{calls.push(url.href);opts.lookup(url.hostname,{},(err,address)=>assert.equal(address,'8.8.8.8'));const req=new EventEmitter();req.setTimeout=()=>{};req.destroy=()=>{};queueMicrotask(()=>cb({statusCode:302,headers:{location:'http://127.0.0.1/private'},resume(){}}));return req;}};
const context=vm.createContext({require:n=>(n==='node:http'||n==='node:https')?fakeHttp:n==='node:dns'?{promises:{lookup:async host=>[{address:host==='127.0.0.1'?'127.0.0.1':'8.8.8.8'}]}}:require(n),module:{exports:{}},URL,Buffer,setInterval,clearInterval,process});
vm.runInContext(fs.readFileSync(r+'tools/stream-proxy.js','utf8'),context);
(async()=>{await assert.rejects(vm.runInContext('upstream("https://example.com/a", "", null)',context),/Non-public/);assert.equal(calls.length,1);console.log('PASS pinned DNS lookup and redirect-to-private rejection');})();
