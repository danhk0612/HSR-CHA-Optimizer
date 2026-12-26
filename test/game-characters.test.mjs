import test from 'node:test';
import assert from 'node:assert/strict';
import { convertCharacters } from '../src/game-characters.mjs';
import { buildCharacterReport } from '../src/build-character-report.mjs';
import { calculateStats } from '../src/calculated-stats.mjs';

function fixture() {
  const tables = {};
  const strings = {
    basic:'기본 기술', named:'{RUBY_B#읽기}추가 기술{RUBY_E#}',
    effect:'공격력의 #1[i]%만큼 피해', brief:'효과 #1[f1]%', tag:'단일',
    rank:'첫 성혼', rankDesc:'피해 #1[f1]% 증가, #2[i]턴',
    node:'강화', nodeDesc:'#1[i]% 증가',
  };
  const text = key => key === '' ? '' : strings[key?.Hash ?? key] ?? null;
  const excel = async name => tables[name];
  const value = Value => ({ Value });
  const material = { ItemID:2, ItemNum:50 };
  function skill(SkillID, Level, extra = {}) {
    return {
      SkillID, Level, MaxLevel:2, SkillName:{ Hash:'basic' }, AttackType:'Normal',
      SkillTypeDesc:'basic', SkillTag:'tag', SkillEffect:'SingleAttack', StanceDamageType:'Ice',
      SkillDesc:'effect', SimpleSkillDesc:'brief',
      ParamList:[value(Level === 1 ? 0.234567 : 0.5)], SimpleParamList:[value(0.35)], ...extra,
    };
  }
  function rank(RankID) {
    return {
      RankID, Rank:1, Name:'rank', Desc:'rankDesc', Param:[value(0.15),value(3)],
      UnlockCost:[material], SkillAddLevelList:{ [RankID]:1 },
    };
  }
  for (const [avatar, suffix] of [[7001,''], [7002,'LD']]) {
    const key = avatar * 100 + 1;
    strings[avatar] = suffix ? '새 인물' : '갱신한 인물';
    tables['AvatarConfig' + suffix] = [{
      AvatarID:avatar, Release:true, AvatarName:{ Hash:String(avatar) }, AvatarVOTag:'test',
      AvatarBaseType:'Knight', DamageType:'Ice', Rarity:'CombatPowerAvatarRarityType5',
      MaxPromotion:1, MaxRank:1, SkillList:[key], RankIDList:[key], ...(suffix ? { SPNeed:value(100) } : {}),
    }];
    tables['AvatarSkillConfig' + suffix] = [skill(key, 2), skill(key, 1)];
    tables['AvatarRankConfig' + suffix] = [rank(key)];
    tables['AvatarSkillTreeConfig' + suffix] = [{
      AvatarID:avatar, PointID:avatar * 1000 + 201, PointType:1, Level:1, MaxLevel:1,
      PointName:'node', PointDesc:'nodeDesc', PrePoint:[], LevelUpSkillID:[key], AnchorType:'Point10',
      ParamList:[value(0.05)], StatusAddList:[{ PropertyType:'AttackAddedRatio', Value:value(0.1) }],
      AvatarLevelLimit:2, MaterialList:[material],
    }];
    const growth = {
      AvatarID:avatar, HPBase:value(100), HPAdd:value(3), AttackBase:value(50), AttackAdd:value(2),
      DefenceBase:value(40), DefenceAdd:value(1), SpeedBase:value(99),
      BaseAggro:value(150), CriticalChance:value(0.05), CriticalDamage:value(0.5),
    };
    tables['AvatarPromotionConfig' + suffix] = [
      { ...growth, Promotion:1, AttackBase:value(58), PromotionCostList:[] },
      { ...growth, PromotionCostList:[material] },
    ];
  }
  tables.AvatarConfigEnhanced = [{ AvatarID:7001, EnhancedID:1, RankIDList:[1700101], SkillList:[1700101] }];
  tables.AvatarRankConfig.push(rank(1700101));
  for (const level of [1,2]) {
    tables.AvatarSkillConfig.push(skill(1700101, level, {
      SkillName:'named', AttackType:undefined, SkillCategory:'Passive',
    }));
    tables.AvatarSkillConfig.push(skill(700102, level, {
      HideInUI:true, SkillName:'empty', SkillDesc:undefined, SimpleSkillDesc:undefined,
      SimpleParamList:[], ParamList:[],
    }));
  }
  tables.AvatarServantConfig = [{ ServantID:910, HPSkill:700101, SpeedSkill:700101, SkillIDList:[91001] }];
  tables.AvatarServantSkillConfig = [1,2].map(level => skill(91001, level, { AttackType:'Servant' }));
  const base = {
    characters:{ 7001:{ id:'7001', name:'예전 인물', icon:'prev.png', skills:['700101','700102','1700101','91001'] } },
    character_skills:{
      700101:{ id:'700101', desc:'이전 설명', params:[[0.2],[0.500000001]] },
      700102:{ id:'700102', name:'', desc:'' },
    },
  };
  return { tables, strings, base, excel, text };
}

test('older production tables use explicit Korean type labels for talent skills without a category', async () => {
  const input = fixture();
  const { tables, strings } = input;
  for (const row of tables.AvatarSkillConfig.filter(x => x.SkillID === 1700101)) {
    delete row.SkillCategory;
    row.SkillTypeDesc = 'passive';
  }
  for (const row of tables.AvatarServantSkillConfig) {
    delete row.AttackType;
    row.SkillTypeDesc = 'servant';
  }
  strings.passive = '고유 행적';
  strings.servant = '기억 정령 특성';
  const result = await convertCharacters(input);
  assert.equal(result.character_skills[1700101].type, 'Talent');
  assert.equal(result.character_skills[91001].type, 'MemospriteTalent');
  strings.passive = '알 수 없는 분류';
  await assert.rejects(convertCharacters(input), /스킬 분류/);
});

test('regular and LD rows refresh the same report schema without modifying the fallback tables', async () => {
  const input = fixture();
  const before = structuredClone([input.base, input.tables]);
  const result = await convertCharacters(input);
  assert.deepEqual([input.base, input.tables], before);
  const current = result.characters[7001];
  assert.equal(current.name, '갱신한 인물');
  assert.equal(current.icon, 'prev.png');
  assert.equal(current.max_sp, null);
  assert.equal(result.character_skills[700101].desc, '공격력의 #1[i]%만큼 피해');
  assert.deepEqual(result.character_skills[700101].params, [[0.234567],[0.500000001]]);
  const added = buildCharacterReport(result.characters[7002], result, {});
  assert.equal(added.character.name, '새 인물');
  assert.equal(added.character.max_sp, 100);
  assert.deepEqual(added.skills[0].params, [[0.234567],[0.5]]);
  assert.equal(added.skills[0].simple_desc, '효과 35.0%');
  assert.equal(added.eidolons[0].desc, '피해 15.0% 증가, 3턴');
  assert.deepEqual(added.eidolons[0].level_up_skills, [{ id:'700201', num:1 }]);
  assert.deepEqual(added.traces[0].params, [[0.05]]);
  assert.deepEqual(added.traces[0].levels[0].properties, [{ type:'AttackAddedRatio', value:0.1 }]);
  assert.deepEqual(added.promotions.materials, [[{ id:'2', num:50 }],[]]);
  assert.deepEqual(added.promotions.values[1].atk, { base:58, step:2 });
  const traces = Object.fromEntries(Array.from({ length:10 }, (_, i) => ['stat_' + (i+1), i === 0]));
  const raw = { id:'7002', level:2, ascension:1, eidolon:0, traces };
  const stats = calculateStats({ id:'7002', raw }, [], [], result);
  assert.equal(stats.status, 'complete');
  assert.equal(stats.values.atk, 66);
});

test('enhanced and memosprite variants retain source IDs and do not double count ranks', async () => {
  const result = await convertCharacters(fixture());
  const main = result.characters[7001];
  assert.deepEqual(main.ranks, ['700101']);
  assert.equal(result.character_ranks[1700101].rank, 1);
  assert.deepEqual(new Set(main.skills), new Set(['700101','700102','1700101','91001']));
  assert.equal(result.character_skills[1700101].type, 'Talent');
  assert.equal(result.character_skills[1700101].name, '추가 기술');
  assert.equal(result.character_skills[91001].type, 'MemospriteSkill');
  assert.equal(result.character_skills[700102].name, '');
  assert.deepEqual(result.character_skills[700102].params, []);
});

test('partial levels, missing translations, and dangling references fail before replacement', async t => {
  const cases = {
    'missing existing character': d => { d.tables.AvatarConfig = []; },
    'duplicate LD row': d => { d.tables.AvatarConfigLD.push(d.tables.AvatarConfigLD[0]); },
    'missing skill level': d => { d.tables.AvatarSkillConfigLD.pop(); },
    'duplicate skill level': d => { d.tables.AvatarSkillConfigLD[0].Level = 1; },
    'missing skill coefficient': d => { d.tables.AvatarSkillConfigLD[0].ParamList = []; },
    'missing name': d => { delete d.strings[7002]; },
    'missing description': d => { delete d.strings.effect; },
    'short summary cannot replace a missing active skill description': d => { delete d.tables.AvatarSkillConfigLD[1].SkillDesc; },
    'missing translated skill type': d => { delete d.tables.AvatarSkillConfigLD[1].SkillTypeDesc; },
    'missing named trace': d => { d.tables.AvatarSkillTreeConfigLD[0].PointName = ''; },
    'missing rank coefficient': d => { d.tables.AvatarRankConfigLD[0].Param.pop(); },
    'missing enhancement': d => { d.tables.AvatarConfigEnhanced = []; },
    'missing memosprite': d => { d.tables.AvatarServantSkillConfig = []; },
    'missing promotion': d => { d.tables.AvatarPromotionConfigLD.pop(); },
    'invalid growth': d => { d.tables.AvatarPromotionConfigLD[0].HPAdd.Value = NaN; },
    'missing trace prerequisite': d => { d.tables.AvatarSkillTreeConfigLD[0].PrePoint = [111]; },
    'unresolved skill ID': d => { d.tables.AvatarRankConfigLD[0].SkillAddLevelList = { 111:1 }; },
    'missing baseline entry': d => { d.base.characters[7003] = { id:'7003' }; },
  };
  for (const [name, corrupt] of Object.entries(cases)) {
    await t.test(name, async () => {
      const input = fixture();
      corrupt(input);
      const before = structuredClone(input.base);
      await assert.rejects(convertCharacters(input), /캐릭터 자료 누락 또는 불일치/);
      assert.deepEqual(input.base, before);
    });
  }
});
