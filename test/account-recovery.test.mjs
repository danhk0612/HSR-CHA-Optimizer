import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importAccountArchive } from '../src/account-import.mjs';
import { getAccountRecovery, restoreAccountBackup } from '../src/account-recovery.mjs';
import { syncGameData } from '../src/sync-core.mjs';

async function setup(t) {
  const root=await mkdtemp(join(tmpdir(),'hsr-recovery-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}));
  await syncGameData(root,()=>{},async url=>({ok:true,text:async()=>url.endsWith('info.json')?
    '{"version":"4.8.0","folder":"index_min"}':'{}'}));
  const save=async (patch,options={automatic:true})=>{
    const file=join(root,'fixture.json');
    await writeFile(file,JSON.stringify({source:'reliquary_archiver',version:4,build:'0.20.0',
      metadata:{uid:123456789},gacha:{stellar_jade:0,oneric_shards:0},
      characters:[],light_cones:[],relics:[],materials:[],...patch}));
    return importAccountArchive(file,root,options);
  };
  const current=async()=>JSON.parse(await readFile(join(root,'.local-data/account/scanner.json'),'utf8'));
  return {root,save,current};
}

test('recovery swaps the last accepted pair and excludes private details from summaries',async t=>{
  const {root,save,current}=await setup(t);
  assert.deepEqual(await getAccountRecovery(root),{backup:null,partial:null,gameVersion:null});
  const first=await save({materials:[{id:1,count:8}]});
  assert.equal(first.gameVersion,'4.8.0');
  await save({materials:[{id:1,count:9},{id:2,count:3}]});
  const state=await getAccountRecovery(root);
  assert.equal(state.backup.counts.materials,1);
  assert.equal(state.backup.importedAt,first.importedAt);
  assert.equal((await restoreAccountBackup(root)).counts.materials,1);
  assert.equal((await current()).materials[0].count,8);
  assert.equal((await restoreAccountBackup(root)).counts.materials,2);
  assert.equal((await current()).materials[0].count,9);
  assert.doesNotMatch(JSON.stringify(state),/123456789|uid/);
});

test('rejected partial and large drops never replace active or backup files',async t=>{
  const {root,save,current}=await setup(t);
  await save({});
  await save({materials:[{id:1,count:1},{id:2,count:2}]});
  const before=await current(), backup=(await getAccountRecovery(root)).backup;
  for (const patch of [{characters:undefined},{materials:[]},{partial:true},{filters:{level:10}}]) {
    await assert.rejects(save(patch),/부분 자료|수량 급감/);
    const summary=await getAccountRecovery(root);
    assert.ok(summary.partial.reason);
    assert.equal(summary.partial.counts.characters,'characters' in patch ? null : 0);
    assert.doesNotMatch(JSON.stringify(summary),/123456789|uid/);
    assert.deepEqual(summary.backup,backup);
    assert.deepEqual(await current(),before);
  }
});

test('backup rollback, damaged recovery and exact approved build handling',async t=>{
  const {root,save,current}=await setup(t);
  await assert.rejects(save({build:'new'}),/전체 수집/);
  await assert.rejects(save({build:'new'},{automatic:true,acceptedBuild:'other'}),/전체 수집/);
  await save({build:'new'},{automatic:true,acceptedBuild:'new'});
  await save({});
  const backup=(await getAccountRecovery(root)).backup;
  let n=0;
  await assert.rejects(save({materials:[{id:3,count:4}]},{automatic:true,signal:{
    throwIfAborted(){if (++n===3) throw Error('cancel');}
  }}),/cancel/);
  assert.deepEqual((await getAccountRecovery(root)).backup,backup);
  await restoreAccountBackup(root);
  assert.equal((await current()).build,'new');
  await writeFile(join(root,'.local-data/backups/account/latest.json'),'{}');
  await assert.rejects(restoreAccountBackup(root));
  assert.equal((await current()).build,'new');
});
