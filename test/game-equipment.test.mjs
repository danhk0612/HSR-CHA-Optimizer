import test from 'node:test';
import assert from 'node:assert/strict';
import { convertEquipment } from '../src/game-equipment.mjs';
import { buildLightConeReport, buildRelicSetReport } from '../src/equipment-report.mjs';
import { createRelicIndex, resolveMainStat } from '../src/relic-stats.mjs';

const box = Value => ({ Value });
const ref = Hash => ({ Hash });

function fixture() {
  const words = {
    1:'예시 광추', 2:'첫 문단\n\n두 번째 문단', 3:'예시 스킬', 4:'공격력 #1[f1]% 증가, #2[i]턴 유지',
    5:'기본 세트', 6:'기본 부위', 7:'장신구 세트', 8:'장신구 부위', 9:'미완성 세트',
    first:'효과 #1[i]%', second:'#2[i]턴 동안 #1[f1]%', planar:'효과 #1[f2]%',
  };
  const rows = {
    EquipmentConfig:[{ EquipmentID:71, SkillID:73, Release:true, EquipmentName:ref(1),
      MaxPromotion:6, MaxRank:5, AvatarBaseType:'Shaman', Rarity:'CombatPowerLightconeRarity5' }],
    ItemConfigEquipment:[{ ID:71, ItemName:ref(1), ItemBGDesc:ref(2) }],
    EquipmentPromotionConfig:Array.from({ length:7 }, (_, i) => ({
      EquipmentID:71, ...(i ? { Promotion:i } : {}),
      BaseHP:box(15 + i), BaseHPAdd:box(2.5), BaseAttack:box(8 + i), BaseAttackAdd:box(1.25),
      BaseDefence:box(4 + i), BaseDefenceAdd:box(0.8),
      PromotionCostList:i === 6 ? [] : [{ ItemID:50, ItemNum:100 + i }],
    })).reverse(),
    EquipmentSkillConfig:[5,4,3,2,1].map(Level => ({
      SkillID:73, Level, SkillName:ref(3), SkillDesc:ref(4),
      ParamList:[box(Level / 10), box(2)],
      AbilityProperty:[{ PropertyType:'AttackAddedRatio', Value:box(Level / 10) }],
    })),
    RelicSetConfig:[
      { SetID:11, Release:true, SetName:ref(5), SetSkillList:[2,4] },
      { SetID:12, Release:true, SetName:ref(7), IsPlanarSuit:true, SetSkillList:[2] },
      { SetID:135, Release:true, SetName:ref(9), SetSkillList:[2,4] },
    ],
    RelicSetSkillConfig:[
      { SetID:11, RequireNum:4, SkillDesc:'second', AbilityName:'Conditional',
        AbilityParamList:[box(0.125), box(3)], PropertyList:[] },
      { SetID:11, RequireNum:2, SkillDesc:'first', AbilityName:'',
        AbilityParamList:[box(0.1)], PropertyList:[{ valueKey:box(0.1), nameKey:'HPAddedRatio' }] },
      { SetID:12, RequireNum:2, SkillDesc:'planar', AbilityName:'Conditional',
        AbilityParamList:[box(0.0225)], PropertyList:[] },
      ...[2,4].map(RequireNum => ({ SetID:135, RequireNum, SkillDesc:'untranslated' + RequireNum,
        AbilityName:'', AbilityParamList:[], PropertyList:[] })),
    ],
    RelicConfig:[[90,11,'HEAD'], [91,12,'OBJECT'], [92,135,'HAND']].map(([ID,SetID,Type]) => ({
      ID, SetID, Type, Rarity:'CombatPowerRelicRarity5', MaxLevel:15, MainAffixGroup:51, SubAffixGroup:5,
    })),
    ItemConfigRelic:[{ ID:90, ItemName:ref(6) }, { ID:91, ItemName:ref(8) }, { ID:92, ItemName:ref(9) }],
    RelicMainAffixConfig:[{ GroupID:51, AffixID:1, Property:'HPDelta', BaseValue:box(12.3456789), LevelAdd:box(4) }],
    RelicSubAffixConfig:[{ GroupID:5, AffixID:9, Property:'SpeedDelta', BaseValue:box(2),
      StepValue:box(0.3), StepNum:2 }],
  };
  const context = { excel:async key => rows[key], text:key => words[key?.Hash ?? key] ?? null,
    base:{}, excludedSets:[] };
  return { context, rows, words };
}

test('equipment joins by ID, sorts rank and promotion levels and keeps the light cone template', async () => {
  const { context, rows } = fixture();
  const original = structuredClone(rows);
  const tables = await convertEquipment(context);
  const report = buildLightConeReport(tables.light_cones['71'], tables);
  assert.equal(report.lightCone.name, '예시 광추');
  assert.equal(tables.light_cones[71].icon, '');
  assert.equal(report.lightCone.desc, '첫 문단\n두 번째 문단');
  assert.equal(report.lightCone.path, 'Shaman');
  assert.equal(report.lightCone.rarity, 5);
  assert.equal(report.superimpositions.skill, '예시 스킬');
  assert.equal(report.superimpositions.desc, '공격력 #1[f1]% 증가, #2[i]턴 유지');
  assert.deepEqual(report.superimpositions.params, [[0.1,2],[0.2,2],[0.3,2],[0.4,2],[0.5,2]]);
  assert.deepEqual(report.superimpositions.properties[4], [{ type:'AttackAddedRatio', value:0.5 }]);
  assert.deepEqual(report.promotions.values[0].hp, { base:15, step:2.5 });
  assert.deepEqual(report.promotions.values[6].atk, { base:14, step:1.25 });
  assert.deepEqual(report.promotions.materials[1], [{ id:'50', num:101 }]);
  assert.deepEqual(report.promotions.materials[6], []);
  assert.deepEqual(rows, original);
});

test('relic tables render set bonuses, preserve affix precision and omit only entirely empty new sets', async () => {
  const { context } = fixture();
  context.base.relics = { 91:{ icon:'icon/relic/12_1.png' } };
  const tables = await convertEquipment(context);
  assert.deepEqual(context.excludedSets, ['135']);
  assert.deepEqual(Object.keys(tables.relic_sets), ['11','12']);
  assert.deepEqual(Object.keys(tables.relics), ['90','91']);
  assert.deepEqual(tables.relic_sets['11'].desc, ['효과 10%', '3턴 동안 12.5%']);
  assert.deepEqual(tables.relic_sets['11'].properties, [[{ type:'HPAddedRatio', value:0.1 }], []]);
  assert.deepEqual(tables.relic_sets['12'].desc, ['효과 2.25%']);
  assert.equal(tables.relics['91'].icon, 'icon/relic/12_1.png');
  assert.equal(tables.relics['90'].icon, '');
  const report = buildRelicSetReport(tables.relic_sets['11'], tables);
  assert.equal(report.pieces[0].mainAffixes.affixes['1'].base, 12.3456789);
  assert.deepEqual(report.pieces[0].subAffixes.affixes['9'],
    { affix_id:'9', property:'SpeedDelta', base:2, step:0.3, step_num:2 });
  const item = { set_id:'11', rarity:5, slot:'Head', level:1, mainstat:'HP' };
  const properties = { HPDelta:{ name:'HP', percent:false } };
  const stat = resolveMainStat(item, { ...tables, properties }, createRelicIndex(tables.relics));
  assert.equal(stat.preciseValue, 12.3456789 + 4);
});

test('equipment keeps equivalent decimal parameters and applies genuine upstream changes without mutating the base', async () => {
  const { context, rows } = fixture();
  delete context.excludedSets;
  context.base.light_cone_ranks = { 71:{ params:[[0.1,2],[0.2,2]] } };
  const original = structuredClone(context.base);
  rows.EquipmentSkillConfig[4].ParamList[0].Value = 0.099999999;
  rows.EquipmentSkillConfig[3].ParamList[0].Value = 0.200000125;
  const { light_cone_ranks } = await convertEquipment(context);
  assert.deepEqual(light_cone_ranks['71'].params.slice(0,2), [[0.1,2],[0.200000125,2]]);
  assert.deepEqual(context.base, original);
});

test('missing, ambiguous or inconsistent light cone data stops conversion', async () => {
  for (const damage of [
    ({ rows }) => rows.EquipmentPromotionConfig.pop(),
    ({ rows }) => { rows.EquipmentPromotionConfig[0].BaseAttackAdd.Value = NaN; },
    ({ rows }) => { rows.EquipmentPromotionConfig[2].PromotionCostList = []; },
    ({ rows }) => rows.EquipmentSkillConfig.pop(),
    ({ rows }) => { rows.EquipmentSkillConfig[1].Level = 5; },
    ({ rows }) => { rows.EquipmentSkillConfig[0].AbilityProperty[0].Value = {}; },
    ({ words }) => { words[4] = '#3[i]%'; },
    ({ words }) => { delete words[1]; },
  ]) {
    const input = fixture();
    damage(input);
    await assert.rejects(convertEquipment(input.context), /장비 자료/);
  }
});

test('missing set effects, broken relic links and dropped affix entries cannot overwrite good data', async () => {
  for (const damage of [
    ({ context }) => { context.base.relic_sets = { 135:{} }; },
    ({ context }) => { context.base.relic_main_affixes = { 51:{ affixes:{ 1:{}, 2:{} } } }; },
    ({ context }) => { context.base.relics = { 999:{} }; },
    ({ rows }) => { rows.RelicConfig[0].MainAffixGroup = 777; },
    ({ rows }) => { rows.RelicSetSkillConfig[1].PropertyList[0].extraKey = box(0.9); },
    ({ rows }) => { rows.RelicSubAffixConfig[0].StepValue = {}; },
    ({ words }) => { delete words.first; },
    ({ words }) => { words.untranslated2 = '한쪽만 존재'; },
    ({ words }) => { words.second = '잘못된 #1[x]%'; },
  ]) {
    const input = fixture();
    damage(input);
    await assert.rejects(convertEquipment(input.context), /장비 자료/);
    assert.deepEqual(input.context.excludedSets, []);
  }
});
