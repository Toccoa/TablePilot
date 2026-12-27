import assert from 'node:assert/strict'
import fs from 'node:fs'
import { crc32 } from 'node:zlib'
const version=JSON.parse(fs.readFileSync('frontend/package.json','utf8')).version
const setup=fs.readFileSync('build/TablePilot-'+version+'-Windows-x64-Setup.exe')
const app=fs.readFileSync('build/windows/TablePilot.exe')
for(const pe of [app,setup]){
 assert.equal(pe.toString('ascii',0,2),'MZ')
 const offset=pe.readUInt32LE(60)
 assert.equal(pe.readUInt32LE(offset),0x4550)
 assert.equal(pe.readUInt16LE(offset+24+68),2,'expected Windows GUI subsystem')
 if(pe===app){
  assert.equal(pe.readUInt16LE(offset+4),0x8664,'expected x64 application')
  assert.ok(pe.includes(Buffer.from('TablePilot.Desktop')))
  assert.ok(pe.includes(Buffer.from('asInvoker')))
  for (const flag of ['longPathAware','PerMonitorV2','8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a',version+'.0']) assert.ok(pe.includes(Buffer.from(flag)),flag)
  assert.ok(pe.includes(Buffer.from([137,80,78,71,13,10,26,10])))
 }
}
assert.ok(setup.includes(Buffer.from('NullsoftInst')))
assert.equal(crc32(setup.subarray(512,-4)),setup.readUInt32LE(setup.length-4),'NSIS CRC mismatch')
console.log('Verified Windows x64 GUI, manifest and NSIS installer CRC')
