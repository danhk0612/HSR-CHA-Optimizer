import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STAR, RAW, ENKA, discoverGameSources, rawFile, primaryInfo, pinPrimary } from '../src/game-sources.mjs';
import { currentGameManifest, previousGameVersion, syncIfNewer, syncGameData } from '../src/sync-core.mjs';
import { parseExcel, textKey, createTextLookup } from '../src/game-text.mjs';
import { validateTables } from '../src/game-validation.mjs';
import { feed, gameSource, gameTables, response } from './game-fixture.mjs';

const sha = digit => digit.repeat(40);
const prod = version => 'OSPRODWin' + version + '_D1_A2_L3';

function published({primary='4.7.0',raw=[],enka=[]}={}) {
  const star = gameSource(primary);
  const calls = [];
  const request = async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    if (url.includes(STAR)) return star(url);
    if (url.endsWith('.atom') && url.includes(RAW)) return response(feed(RAW,raw));
    if (url.endsWith('.atom') && url.includes(ENKA)) return response(feed(ENKA,enka));
    return {ok:false,status:503};
  };
  return {calls, request};
}

test('the latest common production version is bounded by the client and sorted numerically',async()=>{
  const {request,calls}=published({
    raw:[['OSBETAWin8.0.0_D1_A2_L3',sha('a')],[prod('8.0.0')+' preview',sha('b')],
      [prod('5.0.0'),sha('c')],[prod('4.9.0'),sha('d')],[prod('4.10.0'),sha('e')],
      [prod('4.10.0'),sha('f')],[prod('4.8.0'),sha('1')]],
    enka:[['HSR 8.0.0',sha('2')],['HSR v4.10.0',sha('3')],['HSR 4.8.0',sha('4')]],
  });
  const common=await discoverGameSources(request);
  assert.equal(common.version,'4.10.0');
  assert.equal(common.raw.commit,sha('e'));
  assert.equal(common.enka.commit,sha('3'));
  assert.match(common.notice,/5\.0\.0.*Enka/);
  const bounded=await discoverGameSources(request,'4.9.0');
  assert.equal(bounded.version,'4.8.0');
  assert.match(bounded.notice,/4\.9\.0.*Enka/);
  assert.equal((await discoverGameSources(request,'4.7.0')).version,'4.7.0');
  assert.equal(calls.length,7);
  assert.ok(calls.every(x=>x.endsWith('.atom')||x.endsWith('/info.json')));
});

test('a primary ahead of the installed game uses the independently read compatible revision',async()=>{
  const {request}=published({primary:'5.0.0'});
  const previous={version:'4.10.0',folder:'index_new',timestamp:4};
  const source=async(url,options)=>{
    if(url.endsWith('/info.json.atom'))return response(feed(STAR,[
      ['✨ Update to version 5.0',sha('5')],['✨ Update to version 4.10',sha('4')],
    ]));
    if(url.endsWith('/'+sha('4')+'/info.json'))return response(previous);
    return request(url,options);
  };
  const plan=await discoverGameSources(source,'4.10.0');
  assert.equal(plan.version,'4.10.0');
  assert.deepEqual(plan.primary,{...previous,commit:sha('4')});
  assert.deepEqual(await pinPrimary(plan.primary,()=>assert.fail('historical commit already pinned')),plan.primary);
  previous.version='5.0.0';
  await assert.rejects(discoverGameSources(source,'4.10.0'),/설치된 게임/);
});

test('REST metadata can replace a blocked Atom feed without allowing an unverified revision', async()=>{
  const versions=async (url,options)=>{
    if(url.includes(STAR))return gameSource('4.7.0')(url);
    if(url.endsWith('.atom'))return {ok:false,status:403};
    assert.ok(url.startsWith('https://api.github.com/repos/'));
    assert.equal(options.redirect,'error');
    const entry=title=>({sha:sha('a'),commit:{message:title,committer:{date:'2026-12-23T00:00:00Z'}}});
    if(url.includes(RAW))return response([entry(prod('4.8.0'))]);
    assert.ok(url.includes('path=store/hsr'));
    return response([entry('HSR 4.8.0')]);
  };
  const found=await discoverGameSources(versions);
  assert.equal(found.raw.version,'4.8.0');
  assert.equal(found.enka.version,found.raw.version);
  const onlyStar=await discoverGameSources(gameSource('4.7.0'),'4.8.0');
  assert.equal(onlyStar.version,'4.7.0');
  assert.ok(onlyStar.notice);
});

test('pinning refuses a changed revision, unsafe source paths, and oversized downloads',async()=>{
  const info=await primaryInfo(gameSource('4.7.0'));
  await assert.rejects(pinPrimary(info,gameSource('4.7.0',{timestamp:2})),/변경/);
  await assert.rejects(primaryInfo(async()=>response({...info,folder:'../etc'})),/folder/);
  for (const [repo,commit,path] of [['unknown/repo',sha('a'),'good.json'],[STAR,'master','info.json'],
    [RAW,sha('b'),'../data.json'],[ENKA,sha('c'),'index.js']]) {
    assert.throws(()=>rawFile(repo,commit,path,()=>assert.fail('must not fetch')),/경로/);
  }
  await assert.rejects(rawFile(STAR,sha('d'),'info.json',async()=>({
    ok:true,headers:{get:()=>10**8},text:()=>assert.fail('oversized body'),
  })),/너무 큽니다/);
});

test('64-bit text references keep all digits and strings are resolved without key collisions',()=>{
  assert.equal(textKey(''),'17241709254077376921');
  assert.equal(textKey('abc'),'4952883123889572249');
  const [a,b]=parseExcel('[{"Hash":18446744073709551615},{"Hash":18446744073709551614}]');
  const lookup=createTextLookup([{'18446744073709551615':'첫째','18446744073709551614':'둘째'},
    {'4952883123889572249':'<b>이름</b>\\n부연\u00a0설명'}]);
  assert.equal(lookup(a),'첫째');
  assert.equal(lookup(b),'둘째');
  assert.equal(lookup('abc'),'이름\n부연 설명');
  assert.equal(lookup({Hash:Number(a.Hash)}),null);
  assert.throws(()=>createTextLookup([{'1':'다름'},{'1':'충돌'}])('1'),/동일 키/);
  assert.throws(()=>parseExcel('{}'),/형식/);
});

test('null modifiers, unknown properties and dangling skill links never enter the DB',()=>{
  for(const damage of [
    d=>d.light_cone_ranks[9201].properties[0].push(null),
    d=>d.relic_sets[4].properties[0].push({type:'HPDelta',value:'1'}),
    d=>d.character_skill_trees[9101].levels[0].properties.push({type:'bad',value:1}),
    d=>d.character_ranks[9101].level_up_skills.push({id:'missing',num:1}),
    d=>d.characters[9101].skills.push('missing'),
    d=>delete d.items[101],
    d=>{d.simulated_blessings={};},
  ]){
    const data=gameTables();
    damage(data);
    assert.throws(()=>validateTables(data),/검증 실패/);
  }
});

async function temporary(t) {
  const root=await mkdtemp(join(tmpdir(),'hsr-sources-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}));
  return root;
}

test('a failed supplemental download can still advance to a fully checked newer primary', async t=>{
  const root=await temporary(t);
  await syncGameData(root,undefined,gameSource('4.7.0'),'4.7.0');
  const source=published({primary:'4.8.0',raw:[[prod('4.9.0'),sha('b')]],enka:[['HSR 4.9.0',sha('d')]]});
  const result=await syncIfNewer(root,source.request,'4.9.0');
  assert.equal(result.online,'4.9.0');
  assert.equal(result.version,'4.8.0');
  assert.ok(result.changed);
  assert.match(result.notice,/StarRailRes 4\.8/);
  assert.equal((await currentGameManifest(root)).provider,'StarRailRes');
  assert.equal(await previousGameVersion(root),'4.7.0');
  source.calls.length=0;
  await assert.rejects(syncIfNewer(root,source.request,'4.9.0'),/503/);
  assert.ok(!source.calls.some(x=>x.includes('/index_min/')));
  assert.equal((await currentGameManifest(root)).version,'4.8.0');
});

test('future versions advance automatically, reject mass deletions and cannot downgrade manually',async t=>{
  const root=await temporary(t);
  const data=gameTables({characters:{9101:{name:'기존'},9102:{name:'추가'}}});
  for(const version of ['4.9.0','4.10.0','5.0.0']){
    const result=await syncIfNewer(root,gameSource(version,{data}),version);
    assert.equal(result.version,version);
    assert.ok(result.changed);
  }
  const file=join(root,'.local-data','game','current.json');
  const original=await readFile(file,'utf8');
  await assert.rejects(syncGameData(root,undefined,gameSource('4.10.0'),'4.10.0'),/오래/);
  await assert.rejects(syncIfNewer(root,gameSource('5.1.0'),'5.1.0'),/누락.*characters/);
  assert.equal(await readFile(file,'utf8'),original);
  assert.equal(await previousGameVersion(root),'4.10.0');
});
