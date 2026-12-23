import { PassThrough } from 'node:stream';
import { monitorState, lastLog, diagnostics } from '../src/collection-diagnostics.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareLineupTool, prepareTool, collect } from '../src/collection.mjs';
import { importAccountArchive } from '../src/account-import.mjs';
import { syncGameData } from '../src/sync-core.mjs';
import { getDesktopState, saveWarpPool, saveManualSheet, saveAccountAnalysisPreferences } from '../src/desktop-service.mjs';

const snapshot = { source:'reliquary_archiver', version:4, build:'0.20.0', metadata:{uid:111},
  gacha:{ stellar_jade:0, oneric_shards:0 }, materials:[], characters:[], light_cones:[], relics:[] };
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(),'한글 수집-'));
  t.after(()=>rm(root,{ recursive:true, force:true, maxRetries:3 }));
  await syncGameData(root,()=>{},async url=>({ ok:true, text:async()=>url.endsWith('info.json')?
    '{"version":"4.7.0","folder":"index_min"}':'{}' }));
  return root;
}
test('download fails closed, rejects modified bytes and reuses verified tool', async t=>{
  const root=await setup(t), signal=new AbortController().signal;
  const hash=createHash('sha256').update('mock').digest('hex');
  const download=async url=>({ url, ok:true, arrayBuffer:async()=>Buffer.from('mock') });
  const fail=()=>{throw Error('offline');};
  await assert.rejects(prepareTool(root,'pcap',signal,fail),/offline/);
  await assert.rejects(prepareTool(root,'pcap',signal,download),/SHA-256/);
  const path=await prepareTool(root,'pcap',signal,download,hash);
  assert.equal(await prepareTool(root,'pcap',signal,fail,hash),path);
  await assert.rejects(prepareTool(root,'pcap',signal,download),/SHA-256/);
  assert.equal(await readFile(path,'utf8'),'mock');
});
test('collector progress distinguishes process, missing file and launch failures', async t=>{
  const root=await setup(t), messages=[];
  const attempt=(events,timeout=3000)=>collect(root,text=>messages.push(text),new AbortController().signal,{
    prepare:async()=>'mock', timeout,
    run(){
      const child=Object.assign(new EventEmitter(),{kill(){}});
      queueMicrotask(()=>events(child));
      return child;
    }
  });
  await assert.rejects(attempt(child=>child.emit('spawn'),1400),/시간 초과.*결과 파일 대기/);
  assert.ok(messages.some(text=>/1초 경과.*프로세스 실행 중/s.test(text)));
  await assert.rejects(attempt(child=>child.emit('close',0),700),/시간 초과.*실행기 종료.*결과 파일 대기/);
  assert.ok(messages.some(text=>text.includes('별도 수집 프로세스')));
  await assert.rejects(attempt(child=>child.emit('close',7)),/종료 코드 7/);
  await assert.rejects(attempt(child=>{
    child.emit('error',{code:'EACCES'});
    child.emit('close',-1);
  }),/실행 실패.*EACCES/);
});
test('late files, partial writes, old results, invalid accounts, cancellation and zero counts', async t=>{
  const root=await setup(t);
  const file=join(root,'old.json');
  await writeFile(file,JSON.stringify(snapshot));
  const prepare=async()=> 'mock';
  const controller=new AbortController();
  const capture=(run,timeout=4000)=>collect(root,()=>{},controller.signal,{ prepare, run, timeout });
  const fake=()=>Object.assign(new EventEmitter(),{ kill(){} });
  await assert.rejects(capture(fake,400),/시간 초과/);
  const result=await capture((_,path)=>{
    const proc=fake();
    setTimeout(()=>proc.emit('close',0),5);
    setTimeout(()=>writeFile(path,'{'),50);
    setTimeout(()=>writeFile(path,JSON.stringify(snapshot)),350);
    return proc;
  });
  assert.equal(result.characters,0);
  const pair=async()=>Promise.all(['scanner','import'].map(k=>readFile(join(result.directory,k+'.json'),'utf8')));
  const before=await pair();
  for(const patch of [{metadata:{uid:222}},{gacha:{}},{materials:undefined},{light_cones:undefined},
    {characters:[null]},{materials:[{id:1,count:-1}]},{filters:{level:10}},{source:'HSR-Scanner'},{version:3}]){
    await writeFile(file,JSON.stringify({...snapshot,...patch}));
    await assert.rejects(importAccountArchive(file,root,{automatic:true}));
    assert.deepEqual(await pair(),before);
  }
  await writeFile(file,JSON.stringify({...snapshot,light_cones:undefined}));
  await assert.rejects(importAccountArchive(file,root),/광추/);
  await writeFile(file,'{');
  await assert.rejects(importAccountArchive(file,root));
  await assert.rejects(capture((_,path)=>{
    setTimeout(()=>controller.abort(),40);
    setTimeout(()=>writeFile(path,JSON.stringify(snapshot)).catch(()=>{}),70);
    return fake();
  }),/취소/);
  await new Promise(r=>setTimeout(r,100));
  assert.deepEqual(await pair(),before);
});
test('rollback between replacements, account switch and missing identity isolate settings', async t=>{
  const root=await setup(t),file=join(root,'계정.json');
  const swap=async(uid,signal)=>{
    await writeFile(file,JSON.stringify({...snapshot,metadata:{uid},characters:[{id:1001,level:1}]}));
    return importAccountArchive(file,root,{signal});
  };
  const {directory}=await swap(111);
  await saveManualSheet(root,'1001',{hp:400});
  await saveWarpPool(root,'character',{pity:0,guarantee:'unknown'});
  await saveAccountAnalysisPreferences(root,'조건');
  const original=await readFile(join(directory,'import.json'),'utf8');
  let calls=0;
  await assert.rejects(swap(222,{throwIfAborted(){if(++calls===2)throw Error('cancel');}}),/cancel/);
  assert.equal(await readFile(join(directory,'import.json'),'utf8'),original);
  assert.equal((await getDesktopState(root)).warpState.pools.character.pity,0);
  for(const uid of [222,undefined]){
    await swap(uid);
    const state=await getDesktopState(root);
    assert.equal(state.analysisPreferences.text,'');
    assert.deepEqual(state.characterStats,{});
    assert.deepEqual(state.warpState.pools,{});
  }
  await swap(111);
  assert.equal((await getDesktopState(root)).characterStats['1001'].manual.values.hp,400);
  await writeFile(file,JSON.stringify({...snapshot,characters:[{id:1001}],light_cones:[{id:2001,location:'1001'}]}));
  await importAccountArchive(file,root);
  const manual=(await getDesktopState(root)).characterStats['1001'].manual;
  assert.equal(manual.sameEquipmentAsLocalScanAtEntry,false);
  assert.equal(manual.equipmentHash,undefined);
});

test('bundled lineup binary is verified before use and a damaged cache is repaired',async t=>{
  const root=await setup(t), file=join(root,'local.bin'), signal=new AbortController().signal;
  const hash=createHash('sha256').update('local').digest('hex');
  await writeFile(file,'bad');
  await assert.rejects(prepareLineupTool(root,signal,hash,file),/SHA-256/);
  await writeFile(file,'local');
  const cached=await prepareLineupTool(root,signal,hash,file);
  await writeFile(cached,'corrupt');
  await prepareLineupTool(root,signal,hash,file);
  assert.equal(await readFile(cached,'utf8'),'local');
});

test('lineups belong only to the accepted snapshot, including upgrades and cancellation',async t=>{
  const root=await setup(t), file=join(root,'input.json');
  const save=async(d,signal)=>{
    await writeFile(file,JSON.stringify(d));
    return importAccountArchive(file,root,{automatic:true,signal});
  };
  const data={...snapshot,build:'0.20.0-lineups.1',lineups:{
    activeIndex:0,coverage:{teams:'complete'},teams:[{index:0,name:'가상',members:[]}]
  }};
  const {directory}=await save(data);
  const current=async()=>JSON.parse(await readFile(join(directory,'scanner.json'),'utf8')).lineups;
  await assert.rejects(save({...data,metadata:{uid:222}}),/계정/);
  await assert.rejects(save(snapshot,AbortSignal.abort()));
  assert.deepEqual(await current(),data.lineups);
  await save({...snapshot,lineups:{teams:false}});
  assert.deepEqual(await current(),{teams:false});
  await save(snapshot);
  assert.equal(await current(),undefined);
});

test('Windows status requires recognizable evidence, including localized stopped state',()=>{
  assert.equal(monitorState('패킷 모니터가 실행되고 있지 않습니다.'),'중지됨');
  assert.equal(monitorState('Packet Monitor is not running.'),'중지됨');
  assert.equal(monitorState('    패킷 카운터, 패킷 캡처\n로깅 모드: 실시간'),'패킷 캡처 실행 중');
  assert.match(monitorState('Logging mode: Real-Time'),/캡처 여부 미확인/);
  assert.equal(monitorState('Access is denied.'),'조회 권한 없음');
  assert.equal(monitorState('unknown'),'상태 확인 불가');
});
test('collector streams are filtered, including fragmented errors despite zero exit',async t=>{
  const root=await setup(t);
  const run=()=>{
    const proc=Object.assign(new EventEmitter(),{kill(){},stdout:new PassThrough(),stderr:new PassThrough()});
    setImmediate(()=>{
      proc.emit('spawn');
      proc.stdout.end('INFO listening with a timeout of 120 seconds...\nuid=123456789 secret\n');
      proc.stderr.write('Failed to start pack');
      proc.stderr.end('et capture: os error 5 private-path\n');
      setImmediate(()=>proc.emit('close',0));
    });
    return proc;
  };
  await assert.rejects(collect(root,()=>{},new AbortController().signal,{
    run,prepare:async()=>'mock',timeout:3000,probe:async()=>'중지됨'
  }),/종료 코드 0.*패킷 캡처 시작 실패/s);
  const text=await lastLog(root);
  assert.match(text,/수집 대기 시작/);
  assert.match(text,/접근 권한 거부/);
  assert.doesNotMatch(text,/123456789|secret|private-path/);
  const next=diagnostics(root,'pktmon',async()=>{throw Error('private-path');});
  next.poll();
  await next.finish();
  assert.match(await lastLog(root),/조회 실패/);
  assert.doesNotMatch(await lastLog(root),/수집 대기 시작|private-path/);
});
