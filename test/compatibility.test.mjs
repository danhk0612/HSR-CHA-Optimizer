import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compatibility, chooseGame, detectGame } from '../src/game-compatibility.mjs';
import { collectorManager, verifiedCatalog } from '../src/collector-updates.mjs';
import { collect } from '../src/collection.mjs';
import { syncGameData } from '../src/sync-core.mjs';
import { updateService } from '../src/update-service.mjs';

async function setup(t){
  const root=await mkdtemp(join(tmpdir(),'버전 확인 '));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}));
  return root;
}
test('installed game version, manual selection, invalid folder and mismatches',async t=>{
  const root=await setup(t);
  assert.equal(compatibility('4.7.0','4.7.0').requiresForce,false);
  for(const pair of [[null,'4.7.0'],['4.8.0','4.7.0'],['4.8.0','4.8.0'],['4.7.0','4.6.0']])
    assert.equal(compatibility(...pair).requiresForce,true);
  assert.equal(compatibility('4.8.0',null).canTry,false);
  await assert.rejects(chooseGame(root,root),/config/);
  await writeFile(join(root,'StarRail.exe'),'');
  await writeFile(join(root,'config.ini'),'[General]\r\ngame_version=4.8.0\r\n');
  assert.equal((await detectGame(root,async()=>root)).installed,'4.8.0');
  await chooseGame(root,root);
  assert.equal((await detectGame(root,async()=>null)).installed,'4.8.0');
  await chooseGame(root,null);
  assert.equal((await detectGame(root,async()=>root)).source,'실행 중인 게임');
});
test('explicit force allows only a version mismatch, not a modified executable',async t=>{
  const root=await setup(t);
  await syncGameData(root,()=>{},async url=>({ok:true,text:async()=>url.endsWith('info.json')?
    '{"version":"4.8.0","folder":"index_min"}':'{}'}));
  const attempt=options=>collect(root,()=>{},new AbortController().signal,{
    prepare:async()=>{throw Error('mock prepared');},run(){throw Error('never');},...options});
  await assert.rejects(attempt({}),/강제 갱신/);
  await assert.rejects(attempt({force:true}),/mock prepared/);
  const path=join(root,'dummy');
  await writeFile(path,'dummy');
  await assert.rejects(attempt({force:true,active:{path,sha256:'0'.repeat(64),supportedGameVersions:['4.7']}}),/SHA-256/);
});
const bytes=Buffer.from('unit fixture only');
const item={version:'1.0.0',build:'1.0.0',lineups:true,supportedGameVersions:['4.8'],accountSchemaVersion:4,
  sha256:createHash('sha256').update(bytes).digest('hex')};
const vault={isEncryptionAvailable:()=>true,encryptString:t=>Buffer.from(t),decryptString:b=>b.toString()};
const head={sha:'a'.repeat(40),author:{id:10498064},committer:{login:'web-flow'},commit:{verification:{verified:true,reason:'valid'}}};
const request=(commit=head,record=item,body=bytes,final)=>async url=>{
  if(url.startsWith('https://api.github.com'))return {ok:true,json:async()=>url.includes('updates/automatic.json')?[]:[commit]};
  if(url.startsWith('https://raw.githubusercontent.com')){
    assert.ok(url.includes(head.sha));
    return {ok:true,json:async()=>({schemaVersion:1,collectors:[record]})};
  }
  return {ok:true,url:final||url,arrayBuffer:async()=>body};
};
test('unsigned, wrong publisher, unknown schemas and unsafe version names are rejected',async()=>{
  await assert.rejects(verifiedCatalog(request({...head,author:null})),/서명/);
  await assert.rejects(verifiedCatalog(request({...head,commit:{}})),/서명/);
  for(const patch of [{accountSchemaVersion:5},{version:'../other'},{lineups:false}])
    await assert.rejects(verifiedCatalog(request(head,{...item,...patch})),/형식/);
});
test('verified update, offline use, rollback and failed update leave a working selection',async t=>{
  const root=await setup(t);
  const tools=collectorManager(root,vault,request());
  assert.equal(await tools.active(),null);
  await tools.check('4.7.0');
  assert.equal((await tools.status()).offer,null);
  await tools.check('4.8.0');
  await assert.rejects(tools.install('wrong'),/다시 확인/);
  await tools.install(item.sha256);
  const offline=collectorManager(root,vault,()=>{throw Error('offline');});
  await assert.rejects(offline.check('4.8.0'),/offline/);
  assert.equal((await offline.active()).build,'1.0.0');
  await offline.rollback();
  assert.equal(await offline.active(),null);
  await offline.rollback();
  for(const final of [undefined,'https://example.org/file']){
    const bad=collectorManager(root,vault,request(head,{...item,version:'1.0.1',sha256:'b'.repeat(64)},bytes,final));
    await bad.check('4.8.0');
    await assert.rejects(bad.install('b'.repeat(64)),/다운로드|SHA-256/);
    assert.equal((await bad.active()).version,'1.0.0');
  }
  await writeFile((await tools.active()).path,'tampered');
  await assert.rejects(tools.active(),/SHA-256/);
  await tools.reset();
  assert.equal(await tools.active(),null);
});
test('empty state and offline screen do not require game data or an update key',async t=>{
  const root=await setup(t);
  const service=updateService(root,vault,true);
  assert.equal((await service.status(true)).canTry,false);
  await mkdir(join(root,'.local-data','tools','collectors'),{recursive:true});
  await writeFile(join(root,'.local-data','tools','collectors','active.bin'),'invalid');
  assert.equal((await service.status()).broken,true);
  assert.equal((await service.change('reset')).current.lineups,true);
});
