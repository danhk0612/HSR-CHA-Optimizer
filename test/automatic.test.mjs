import test from 'node:test';
import { gameSource, gameTables } from './game-fixture.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { chooseGame } from '../src/game-compatibility.mjs';
import { updateService } from '../src/update-service.mjs';

const vault={isEncryptionAvailable:()=>true,encryptString:t=>Buffer.from(t),decryptString:b=>b.toString()};
const bytes=Buffer.from('inert test data');
const item={version:'0.21.0-lineups.1',build:'0.21.0-lineups.1',lineups:true,supportedGameVersions:['4.8'],
  accountSchemaVersion:4,sha256:createHash('sha256').update(bytes).digest('hex')};
const head={sha:'a'.repeat(40),author:{id:10498064},committer:{login:'web-flow'},
  commit:{verification:{verified:true,reason:'valid'}}};

async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'자동 확인-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}));
  await writeFile(join(root,'StarRail.exe'),'');
  await writeFile(join(root,'config.ini'),'game_version=4.8.0\n');
  await chooseGame(root,root);
  const input={db:'4.8.0',timestamp:10,record:item,bytes,requests:[]};
  async function request(url){
    input.requests.push(url);
    if(input.offline) throw Error('fetch failed');
    if(url.includes('StarRailRes/')){
      if(input.brokenDB && url.endsWith('/items.json')) throw Error('offline');
      const data=gameTables();
      data.items[1]={id:'1',name:input.db+'-'+input.timestamp};
      return gameSource(input.db,{timestamp:input.timestamp,data})(url);
    }
    if(url.startsWith('https://api.github.com/')) return {ok:true,json:async()=>url.includes('updates/collectors.json')?[head]:[]};
    if(url.startsWith('https://raw.githubusercontent.com/')) return {ok:true,json:async()=>({schemaVersion:1,collectors:[input.record]})};
    if(url.endsWith('/lineups.exe')) return {ok:true,url,arrayBuffer:async()=>input.bytes};
    throw Error('unknown URL');
  }
  const service=(smoke=false)=>updateService(root,vault,smoke,request);
  return {root,input,service};
}

test('automatic settings persist, invalid settings fail closed, smoke never checks online',async t=>{
  const {root,input,service}=await fixture(t);
  const app=service();
  const defaults=(await app.status()).settings;
  assert.deepEqual(defaults,{startup:true,beforeCollect:true,gameData:true,collector:true,experimental:false});
  await service(true).automatic('startup');
  await service(true).status(true);
  await assert.rejects(app.change('settings',{...defaults,collector:'true'}),/설정/);
  await assert.rejects(app.automatic('unknown'),/시점/);
  const off={...defaults,startup:false,beforeCollect:false};
  await app.change('settings',off);
  assert.deepEqual((await service().automatic('startup')).settings,off);
  await service().automatic('beforeCollect');
  await writeFile(join(root,'.local-data','update-settings.json'),'{');
  assert.equal((await app.automatic('startup')).settings.startup,false);
  assert.equal(input.requests.length,0);
});
test('startup installs selected verified files, unchanged revisions do not re-download',async t=>{
  const {input,service}=await fixture(t);
  const app=service();
  const current=await app.automatic('startup');
  assert.ok(current.changedDB && current.changedTool);
  assert.equal(current.db,'4.8.0');
  assert.equal(current.current.version,item.version);
  assert.deepEqual(current.warnings,[]);
  assert.equal((await app.options(false)).active.sha256,item.sha256);
  input.requests.length=0;
  const again=await service().automatic('beforeCollect');
  assert.equal(again.changedDB,false);
  assert.equal(again.changedTool,false);
  assert.ok(!input.requests.some(url=>url.endsWith('/items.json')||url.endsWith('/lineups.exe')));
  input.timestamp++;
  assert.ok((await app.automatic('beforeCollect')).changedDB);
  input.db='4.7.0';
  assert.equal((await app.automatic('beforeCollect')).db,'4.8.0');
});
test('restore persists per-component pause without disabling the other component',async t=>{
  const {input,service}=await fixture(t);
  const app=service();
  input.db='4.7.0';
  await app.automatic('startup');
  input.db='4.8.0';
  await app.automatic('beforeCollect');
  const restored=await app.change('restoreDB');
  assert.equal(restored.db,'4.7.0');
  assert.ok(!restored.settings.gameData && restored.settings.collector);
  await app.change('rollback');
  const after=await service().automatic('startup');
  assert.ok(!after.settings.gameData && !after.settings.collector);
  assert.equal(after.db,'4.7.0');
  assert.notEqual(after.current.version,item.version);
  assert.equal(after.offer.version,item.version);
});
test('failed downloads, mismatched SHA and offline checks preserve installed data',async t=>{
  const {input,service}=await fixture(t);
  const app=service();
  input.db='4.7.0';
  const first=await app.automatic('startup');
  input.db='4.8.0';
  input.brokenDB=true;
  input.record={...item,version:'0.22.0-lineups.1',sha256:'e'.repeat(64)};
  const failed=await app.automatic('beforeCollect');
  assert.equal(failed.db,first.db);
  assert.equal(failed.current.version,first.current.version);
  assert.match(failed.summary,/게임 DB.*실패.*수집기.*실패/);
  input.offline=true;
  const offline=await app.automatic('startup');
  assert.equal(offline.db,first.db);
  assert.equal(offline.offer,null);
  const active=(await app.options(false)).active;
  assert.deepEqual(await readFile(active.path),bytes);
});
test('experimental is opt-in and manual checks do not install',async t=>{
  const {input,service}=await fixture(t);
  input.record={...item,experimental:true};
  const app=service();
  const first=await app.automatic('startup');
  assert.equal(first.changedTool,false);
  assert.equal(first.offer,null);
  await app.change('settings',{...first.settings,experimental:true});
  assert.equal((await app.status(true)).offer.sha256,item.sha256);
  assert.equal((await app.options(false)).active,null);
  assert.ok((await app.automatic('beforeCollect')).changedTool);
});

test('check-only preferences do not suppress notices or interfere with a failed restore',async t=>{
  const {input,service}=await fixture(t);
  const app=service();
  await assert.rejects(app.change('restoreDB'));
  const {settings}=await app.status();
  assert.equal(settings.gameData,true);
  await app.change('settings',{...settings,gameData:false,collector:false});
  const checked=await app.automatic('beforeCollect');
  assert.equal(checked.online,'4.8.0');
  assert.equal(checked.db,null);
  assert.equal(checked.offer.version,item.version);
  assert.ok(!input.requests.some(url=>url.endsWith('/items.json')||url.endsWith('/lineups.exe')));
});
