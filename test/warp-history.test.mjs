import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
import { mergeWarps, describeWarps, saveWarpHistory, readWarpHistory } from '../src/warp-history.mjs';
import { collectWarps, prepareWarp } from '../src/warp-collection.mjs';
import { syncGameData } from '../src/sync-core.mjs';
import { importAccountArchive } from '../src/account-import.mjs';
import { exportSelectedInventory, getDesktopState, saveWarpPool, clearWarpPool } from '../src/desktop-service.mjs';

const uid='123456789';
const tables={characters:{1003:{name:'히메코',rarity:5},1308:{name:'아케론',rarity:5}},
  light_cones:{23002:{name:'광추',rarity:5},23001:{name:'픽업 광추',rarity:5}}};
const scanner={source:'reliquary_archiver',version:4,metadata:{uid},characters:[{id:'1003'}],light_cones:[],relics:[]};
const event=(code,n,item='1003',rank='5')=>({gacha_type:code,gacha_id:'2001',
  id:String(9007199254740992000n+BigInt(n)),item_id:item,rank_type:rank,
  time:'2026-11-20 12:30:00',count:'1',name:'PRIVATE',url:'PRIVATE'});
const batch=()=>({uid,result:[
  ['11',[event('11',1),event('11',2,'20001','3'),event('11',3,'20001','3')]],
  ['12',[event('12',10,'23001')]], ['1',[]], ['2',[]],
  ['21',[event('21',13,'1308')]], ['22',[event('22',16,'23002')]],
]});
const signal=new AbortController().signal;
async function setup(t){
  const root=await mkdtemp(join(tmpdir(),'워프 기록 '));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}));
  await syncGameData(root,()=>{},async url=>({ok:true,text:async()=>url.endsWith('info.json')?
    '{"version":"4.7.0","folder":"index_min"}':JSON.stringify(tables[url.split('/').pop().split('.')[0]]??{})}));
  const path=join(root,'scan.json');
  await writeFile(path,JSON.stringify(scanner));
  await importAccountArchive(path,root);
  return root;
}

test('six independent pools, exact large IDs, same-second order and duplicate refresh',()=>{
  const first=mergeWarps(null,batch(),uid,'a');
  assert.equal(first.added,6);
  const next=batch();
  next.result[0][1].reverse();
  next.result[0][1].push(event('11',1));
  const second=mergeWarps(first,next,uid,'b');
  assert.equal(second.added,0);
  const summary=describeWarps(second,tables);
  assert.equal(summary.pools.character.pity,2);
  assert.equal(summary.pools.character.guarantee,'yes');
  assert.equal(summary.pools.lightCone.pity,0);
  assert.equal(summary.pools.lightCone.guarantee,'no');
  assert.equal(summary.pools.collaborationCharacter.guarantee,'no');
  assert.equal(summary.pools.collaborationLightCone.guarantee,'yes');
  assert.equal(summary.pools.standard.pity,null);
  assert.equal(summary.pools.departure.pity,null);
  assert.doesNotMatch(JSON.stringify(summary),/PRIVATE|123456789|900719925/);
});
test('expired history remains archived but cannot supply a missing five-star baseline',()=>{
  const first=mergeWarps(null,batch(),uid,'a');
  const next=batch();
  next.result[0][1]=[event('11',20,'20001','3')];
  const summary=describeWarps(mergeWarps(first,next,uid,'b'),tables).pools.character;
  assert.equal(summary.count,4);
  assert.equal(summary.latestQueryCount,1);
  assert.equal(summary.possibleGap,true);
  assert.equal(summary.pity,null);
  assert.equal(summary.guarantee,'unknown');
});
test('unknown item and out-of-range banner rules never imply a guarantee',()=>{
  const data=batch();
  data.result[0][1][0].item_id='99999';
  data.result[1][1][0].time='2027-01-01 00:00:00';
  const {pools}=describeWarps(mergeWarps(null,data,uid,'a'),tables);
  assert.equal(pools.character.guarantee,'unknown');
  assert.equal(pools.lightCone.guarantee,'unknown');
});
test('reject mismatched accounts, truncated results, gaps and conflicting records',()=>{
  const first=mergeWarps(null,batch(),uid,'a');
  for(const change of [x=>x.uid='123',x=>x.result.pop(),x=>x.result[0][1].splice(1,1),
    x=>x.result[0][1][0].item_id='1308',x=>x.result[0][1][0].id=Number.MAX_SAFE_INTEGER,
    x=>x.result[0][1][0].gacha_type='21',x=>x.result.forEach(pair=>pair[1]=[])]){
    const data=batch();change(data);
    assert.throws(()=>mergeWarps(first,data,uid,'b'));
  }
});
test('manual and automatic records coexist across restart, all formats, opt-out and cancellation',async t=>{
  const root=await setup(t);
  await saveWarpPool(root,'character',{pity:0,guarantee:'unknown'});
  await saveWarpHistory(root,scanner,batch(),signal);
  const state=await getDesktopState(root);
  assert.equal(state.warpHistory.pools.character.pity,2);
  assert.equal(state.warpState.pools.character.pity,0);
  assert.equal(state.warpHistory.pools.character.records,undefined);
  const another={scanner:{metadata:{uid:'999'}},tables};
  assert.equal(await readWarpHistory(root,another),null);
  for(const format of ['compact','json','markdown','html']){
    const {text}=await exportSelectedInventory(root,{purpose:'gacha',format});
    assert.match(text,/collaborationLightCone/);
    assert.doesNotMatch(text,/PRIVATE|123456789|900719925/);
    if(format==='compact'){
      const {resources}=JSON.parse(text);
      assert.equal(resources.warpHistory.pools.character.records.length,3);
      assert.equal(resources.manualWarpPity.character.pity,0);
    }
  }
  const direct=await exportSelectedInventory(root,{purpose:'direct',keys:['character:0'],format:'compact'});
  assert.doesNotMatch(direct.text,/warpHistory|manualWarpPity/);
  await clearWarpPool(root,'character');
  const folder=join(root,'.local-data','account');
  const path=join(folder,(await readdir(folder)).find(name=>name.startsWith('warp-history-')));
  const before=await readFile(path,'utf8');
  assert.doesNotMatch(before,/PRIVATE|123456789/);
  await assert.rejects(saveWarpHistory(root,scanner,batch(),AbortSignal.abort()));
  assert.equal(await readFile(path,'utf8'),before);
  assert.equal((await getDesktopState(root)).warpHistory.count,6);
});
test('fresh tool directory, delayed write, fallback button and cleanup',async t=>{
  const root=await setup(t);
  let output,stopped=false;
  const messages=[];
  const result=await collectWarps(root,msg=>messages.push(msg),signal,{
    prepare:async(_,dir)=>{output=join(dir,'userData');await mkdir(output);},
    run:()=>{const proc=new EventEmitter();proc.kill=()=>{stopped=true;proc.emit('close');};return proc;},
    load:async()=>{
      const path=join(output,'gacha-list-'+uid+'.json');
      await writeFile(path,'{');
      setTimeout(()=>writeFile(path,JSON.stringify(batch())),450);
      throw Error('unavailable');
    },
  });
  assert.equal(result.added,6);
  assert.ok(messages.some(s=>s.includes('데이터 로드')));
  assert.ok(stopped);
  await assert.rejects(readdir(output),{code:'ENOENT'});
});
test('modified download and cancellation never start a real exporter',async t=>{
  const root=await setup(t);
  await assert.rejects(prepareWarp(root,root,signal,async url=>({ok:true,url,arrayBuffer:async()=>Buffer.from('bad')})),/SHA-256/);
  const controller=new AbortController();
  await assert.rejects(collectWarps(root,()=>{},controller.signal,{
    prepare:async()=>controller.abort(),run:()=>assert.fail('started')
  }),/취소/);
  assert.equal((await getDesktopState(root)).warpHistory,null);
});
