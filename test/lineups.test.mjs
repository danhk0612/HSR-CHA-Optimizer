import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFullAccountReport } from '../src/full-account-export.mjs';
import { exportPurpose } from '../src/purpose-export.mjs';
import { normalizeLineups } from '../src/lineups.mjs';

const characters = [{id:'1001',level:80},{id:'1002',level:70}];
const tables = {characters:{1001:{name:'가'},1002:{name:'나'}},items:{}};
const roster = characters.map((c,i)=>({...c,key:'character:'+i}));
const team = {index:0, name:'가상 "파티" <img onerror=x>', leaderSlot:2, members:[
  {slot:2,characterId:'1002',status:'owned',uid:7654321},
  {slot:0,characterId:'1001',status:'owned'},
  {slot:1,status:'empty'}, {slot:3,status:'guest',characterId:'9999'}
]};
const raw = {coverage:{teams:'complete',presets:'unknown'},activeIndex:0,
  teams:[team,{...team,index:1}],capturedAt:'2026-01-01T01:00:00Z'};
const normalize = data=>normalizeLineups(data,roster);
const report = lineups=>buildFullAccountReport({source:'reliquary_archiver',version:4,
  characters,light_cones:[{id:'21001',location:'1002'}],relics:[],materials:[],lineups},tables,{version:'4.7.0'});

test('legacy scan, current only, absent vs explicitly empty presets',()=>{
  const old=JSON.parse(exportPurpose(report(),tables,{purpose:'party',format:'compact'}).text);
  assert.equal(old.schemaVersion,2);
  assert.equal(old.lineups.teams,null);
  assert.equal(old.lineups.coverage.teams,'unknown');
  const current=normalize({...raw,teams:[team],coverage:{teams:'partial',presets:'complete'},presets:[]});
  assert.deepEqual(current.presets,[]);
  assert.equal(current.coverage.teams,'partial');
  assert.equal(current.activeIndex,0);
  assert.equal(normalize(raw).presets,null);
  assert.equal(normalize({...raw,activeIndex:7}).activeIndex,null);
});

test('source slots, duplicate names, guest, unresolved path and unique ownership',()=>{
  const l=normalize(raw);
  assert.deepEqual(l.teams.map(t=>t.index),[0,1]);
  assert.equal(l.teams[0].leaderSlot,2);
  assert.deepEqual(l.teams[0].members.map(m=>m.status),['owned','empty','owned','guest']);
  assert.equal(l.teams[0].members[2].key,'character:1');
  assert.equal(normalizeLineups(raw,[...roster,...roster]).teams[0].members[0].status,'unresolved');
  const multi=normalize({...raw,teams:[{...team,members:[{slot:2,status:'owned',characterId:'8001'}]}]});
  assert.equal(multi.teams[0].members[0].status,'unresolved');
  assert.equal(multi.teams[0].members.length,1);
  assert.doesNotMatch(JSON.stringify(l),/7654321/);
});

test('invalid leader, duplicate slots or indices never corrupt inventory',()=>{
  for (const teams of [[team,team],[null],[{...team,members:[...team.members,...team.members]}],
    [{...team,leaderSlot:1}],[{...team,leaderSlot:9}]]){
    const r=report({...raw,teams});
    assert.equal(r.characters.length,2);
    assert.equal(r.lineups.coverage.teams,'partial');
    assert.ok(!r.lineups.teams.length || r.lineups.teams[0].leaderSlot===null);
  }
  assert.equal(report({coverage:{teams:'complete'},teams:{}}).lineups.teams,null);
});

test('party and all share filtered members across compact, detailed, Markdown and HTML',()=>{
  const r=report({...raw,coverage:{teams:'complete',presets:'complete'},presets:[team]});
  for (const purpose of ['party','all']){
    const render=format=>exportPurpose(r,tables,{purpose,format,quick:{characters:{max:true}}}).text;
    const compact=JSON.parse(render('compact')), detail=JSON.parse(render('json'));
    assert.deepEqual(detail.lineups,compact.lineups);
    assert.equal(compact.characters.length,1);
    if(purpose==='party')assert.equal(compact.lightCones.length,0);
    for(const kind of ['teams','presets']){
      assert.deepEqual(compact.lineups[kind][0].members[2],{slot:2,characterId:null,status:'excluded',key:null});
    }
    assert.ok(render('markdown').includes(JSON.stringify(compact.lineups,null,2)));
    const html=render('html');
    assert.match(html,/&lt;img onerror=x&gt;/);
    assert.doesNotMatch(html,/<img onerror/);
    assert.match(html,/excluded/);
  }
  const filtered=JSON.parse(exportPurpose(r,tables,{purpose:'party',format:'compact',limited:true,
    keys:['character:0','character:1'],quick:{characters:{max:true}}}).text);
  assert.deepEqual(filtered.selection.explicitKeys,['character:0']);
  assert.equal(r.lineups.teams[0].members[2].status,'owned');
  for (const purpose of ['detail','gacha','compare','cones','direct']){
    const out=exportPurpose(r,tables,{purpose,format:'compact',keys:['character:0']});
    assert.equal(JSON.parse(out.text).lineups,undefined);
  }
});
