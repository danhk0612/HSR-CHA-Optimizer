import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateStats } from '../src/calculated-stats.mjs';
import { buildFullAccountReport } from '../src/full-account-export.mjs';
import { exportPurpose } from '../src/purpose-export.mjs';

const growth=(base,step=0)=>({base,step});
const character={id:'1206',raw:{id:'1206',level:11,ascension:1,eidolon:4,
  traces:Object.fromEntries(Array.from({length:10},(_,i)=>['stat_'+(i+1),i===0]))}};
const cone={id:'2001',path:'Rogue',raw:{id:'2001',level:3,ascension:0,superimposition:2}};
const tables={
  characters:{1206:{path:'Rogue',name:'테스트',max_sp:110}},
  character_promotions:{1206:{values:[{},{
    hp:growth(400,2),atk:growth(100,1),def:growth(50),spd:growth(100),
    crit_rate:growth(.05),crit_dmg:growth(.5)}]}},
  light_cone_promotions:{2001:{values:[{hp:growth(20,1),atk:growth(10),def:growth(5)}]}},
  light_cone_ranks:{2001:{desc:'기본 속도 증가, 전투 중 추가 효과',params:[[1],[2]],
    properties:[[{type:'BaseSpeed',value:1}],[{type:'BaseSpeed',value:2}]]}},
  character_skill_trees:{
    1206201:{levels:[{properties:[{type:'AttackAddedRatio',value:.1}]}]},
    11206201:{levels:[{properties:[{type:'FireAddedRatio',value:.2}]}]},
  },
  relic_sets:{102:{properties:[[{type:'AttackAddedRatio',value:.12}],[{type:'SpeedAddedRatio',value:.06}]],
    desc:['공격력 증가','속도 증가, 공격 후 추가 효과']}},
};
const relics=['Head','Hands','Feet','Body'].map((slot,i)=>({
  raw:{slot,rarity:5,substats:[]},setId:'102',
  mainstatDetail:i===2?{property:'SpeedDelta',value:25.03,preciseValue:25.032,unit:'flat'}:
    {property:'HPDelta',value:20,unit:'flat'},
  substats:i===0?[{property:'SpeedDelta',unit:'flat',value:2.3},
    {property:'CriticalChanceBase',unit:'%',value:3.24}]:[],
}));
const close=(x,y)=>assert.ok(Math.abs(x-y)<1e-9,x+' vs '+y);
test('growth, unlocked trace and permanent eidolon work without equipment',()=>{
  const {values:v,baseValues:b}=calculateStats(character,[],[],tables);
  assert.equal(b.hp,420);close(v.atk,121);close(v.break_effect,40);
  assert.equal(v.energy_regen,100);assert.equal(v.spd,100);
});
test('matching cone, set thresholds and unrounded relic values contribute exactly once',()=>{
  const {values:v,equipmentEffects:e}=calculateStats(character,[cone],relics,tables);
  close(v.spd,102*1.06+25.032+2.3);close(v.atk,120*1.22);close(v.hp,502);
  close(v.crit_rate,8.24);assert.equal(e.length,3);assert.deepEqual(e[0].params,[2]);
  close(calculateStats(character,[cone],relics.slice(0,2),tables).values.spd,104.3);
});
test('mismatched path retains cone growth but skips its passive',()=>{
  const sheet=calculateStats(character,[{...cone,path:'Knight'}],[],tables);
  close(sheet.values.hp,442);close(sheet.values.spd,100);assert.deepEqual(sheet.equipmentEffects,[]);
});
test('enhanced character uses its active trace tree only',()=>{
  const {values}=calculateStats({...character,raw:{...character.raw,ability_version:1}},[],[],tables);
  close(values.atk,110);close(values.fire_dmg,20);
});
test('missing growth, conflicting equipment and unsupported stat are never treated as zero',()=>{
  for (const sheet of [
    calculateStats(character,[],[],{}),calculateStats(character,[cone,cone],[],tables),
    calculateStats(character,[],[relics[0],relics[0]],tables),
    calculateStats(character,[],[{...relics[0],mainstatDetail:null}],tables),
    calculateStats(character,[],[{...relics[0],substats:[{property:'future',value:2}]}],tables),
  ]) {
    assert.equal(sheet.status,'incomplete');assert.equal(sheet.values,null);assert.ok(sheet.missingEffects.length);
  }
});
test('selected calculated data coexists with manual records and respects direct opt-out',()=>{
  const report=buildFullAccountReport({source:'reliquary_archiver',version:4,characters:[character.raw],
    light_cones:[],relics:[]},tables,{version:'4.7.0'},{characterStats:{characters:{1206:{manual:{values:{spd:99}}}}}});
  const request={purpose:'direct',keys:['character:0'],format:'compact'};
  const out=on=>JSON.parse(exportPurpose(report,tables,{...request,includeSupplemental:on}).text);
  assert.equal(out(true).characters[0].calculatedStats.values.spd,100);
  assert.equal(out(true).supplemental.characterStats['1206'].manual.values.spd,99);
  assert.equal(out(false).characters[0].calculatedStats,undefined);
  assert.deepEqual(out(true).coverage.missingStats,[]);
});
