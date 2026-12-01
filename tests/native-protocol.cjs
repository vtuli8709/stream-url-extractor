'use strict';
const {spawnSync}=require('node:child_process');const assert=require('node:assert/strict'),path=require('node:path');
const body=Buffer.from(JSON.stringify({type:'invalid'}));const header=Buffer.alloc(4);header.writeUInt32LE(body.length);
const result=spawnSync(process.execPath,[path.join(__dirname,'../native-host/host.js')],{input:Buffer.concat([header,body]),timeout:10000});
assert.equal(result.status,0);const size=result.stdout.readUInt32LE(0);const reply=JSON.parse(result.stdout.subarray(4,4+size).toString());assert.equal(reply.ok,false);assert.equal(reply.error,'Invalid request');assert.equal(result.stdout.length,size+4);
console.log('PASS native messaging framing and invalid-request error without spawning VLC');
