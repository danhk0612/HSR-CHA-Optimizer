// StarRailRes stores percentage modifiers as fractions. Scanner substats are percentage points.
const elements = ['Physical','Fire','Ice','Thunder','Wind','Quantum','Imaginary'];
const bonuses = {
  crit_rate:'CriticalChanceBase', crit_dmg:'CriticalDamageBase', break_effect:'BreakDamageAddedRatioBase',
  effect_hit:'StatusProbabilityBase', effect_res:'StatusResistanceBase', energy_regen:'SPRatioBase',
  healing:'HealRatioBase', elation:'ElationDamageAddedRatioBase', healing_received:'HealTakenRatio',
};
const supported = new Set([...Object.values(bonuses), ...elements.map(e=>e+'AddedRatio'),
  'AllDamageTypeAddedRatio','HPDelta','HPAddedRatio','AttackDelta','AttackAddedRatio',
  'DefenceDelta','DefenceAddedRatio','BaseSpeed','SpeedDelta','SpeedAddedRatio']);
const growthStats = {hp:'HP',atk:'Attack',def:'Defence',spd:'Speed'};

export function calculateStats(character, cones, relics, tables) {
  const {id,raw} = character;
  const missing = new Set(), effects = [], mods = new Map();
  const mod = key => mods.get(key) ?? 0;
  function add(type, value) {
    if (!supported.has(type) || !Number.isFinite(value)) missing.add('미확인 속성 '+String(type));
    else mods.set(type,mod(type)+value);
  }
  function apply(properties, label) {
    if (!Array.isArray(properties)) { missing.add(label); return; }
    for (const p of properties) add(p.type,p.value);
  }
  function growth(item, table, fields, label) {
    const row = table?.[item.id]?.values?.[item.ascension];
    const result = {};
    for (const key of fields) {
      const stat = row?.[key];
      if (!Number.isInteger(item.level) || item.level<1 || !Number.isFinite(stat?.base) || !Number.isFinite(stat.step)) {
        missing.add(label+' 성장표 '+key);
        continue;
      }
      result[key] = stat.base + stat.step*(item.level-1);
    }
    return result;
  }
  const base = growth(raw,tables.character_promotions,['hp','atk','def','spd','crit_rate','crit_dmg'],'캐릭터');
  const def = tables.characters?.[id];
  if (!def?.path) missing.add('캐릭터 운명의 길');
  const prefix = String(raw.ability_version || '')+id;
  for (let i=1;i<=10;i++) {
    const unlocked=raw.traces?.['stat_'+i];
    const key=prefix+(200+i);
    if (unlocked===true) apply(tables.character_skill_trees?.[key]?.levels?.[0]?.properties,'행적 '+key);
    else if (unlocked!==false) missing.add('행적 개방 정보 '+i);
  }
  // Permanent sheet modifiers not included in the trace tables.
  if (id==='1206' && raw.eidolon>=4) add('BreakDamageAddedRatioBase',0.4);
  if (id==='1301' && raw.eidolon>=6) add('BreakDamageAddedRatioBase',0.2);
  if (!Number.isInteger(raw.eidolon)) missing.add('성혼 단계');
  if (cones.length>1) missing.add('광추 중복 장착');
  if (cones.length===1) {
    const cone=cones[0], item=cone.raw;
    const stats=growth(item,tables.light_cone_promotions,['hp','atk','def'],'광추');
    for (const key of ['hp','atk','def']) base[key]+=stats[key];
    if (!cone.path) missing.add('광추 운명의 길');
    else if (cone.path===def?.path) {
      const rank=tables.light_cone_ranks?.[cone.id], index=item.superimposition-1;
      const properties=rank?.properties?.[index];
      apply(properties,'광추 중첩 효과');
      if (rank) effects.push({source:'lightCone',id:cone.id,description:rank.desc,
        params:rank.params?.[index],applied:properties});
    }
  }
  const sets=new Map(), slots=new Set();
  for (const relic of relics) {
    const {raw:item,mainstatDetail:main,setId}=relic;
    if (slots.has(item.slot)) missing.add('유물 부위 중복 '+item.slot);
    slots.add(item.slot);
    sets.set(setId,(sets.get(setId)??0)+1);
    if (!main) missing.add('주옵션 '+relic.key);
    else add(main.property,(main.preciseValue??main.value)/(main.unit==='%'?100:1));
    if (!Array.isArray(item.substats)) missing.add('부옵션 '+relic.key);
    for (const sub of relic.substats) {
      const scale=sub.unit==='%'?100:1;
      const rule=Object.values(tables.relic_sub_affixes?.[item.rarity]?.affixes??{})
        .find(a=>a.property===sub.property);
      if (rule && Number.isInteger(sub.count) && Number.isInteger(sub.step)) {
        const expected=(rule.base*sub.count+rule.step*sub.step)*scale;
        if (Math.abs(expected-sub.value)>0.0001) missing.add('강화 수치 불일치 '+relic.key);
      }
      if (!Number.isFinite(sub.value)) missing.add('부옵션 수치 '+relic.key);
      else add(sub.property,sub.value/scale);
    }
  }
  for (const [setId,count] of sets) {
    const set=tables.relic_sets?.[setId];
    for (let pieces=2;pieces<=count;pieces+=2) {
      const index=pieces/2-1, properties=set?.properties?.[index];
      apply(properties,'세트 효과 '+setId+' '+pieces+'개');
      if (set) effects.push({source:'relicSet',id:setId,pieces,description:set.desc?.[index],applied:properties});
    }
  }
  // Base speed from light cones is affected by percentage speed bonuses.
  base.spd+=mod('BaseSpeed');
  const values={}, baseValues={};
  for (const [key,type] of Object.entries(growthStats)) {
    baseValues[key]=base[key];
    values[key]=base[key]*(1+mod(type+'AddedRatio'))+mod(type+'Delta');
  }
  for (const [key,type] of Object.entries(bonuses))
    values[key]=100*((key==='energy_regen'?1:base[key]??0)+mod(type));
  for (const e of elements) values[e.toLowerCase()+'_dmg']=100*(mod(e+'AddedRatio')+mod('AllDamageTypeAddedRatio'));
  return { source:'local_calculation',context:'out_of_combat',status:missing.size?'incomplete':'complete',
    units:'hp, atk, def, spd = flat; others = %', values:missing.size?null:values,
    baseValues:missing.size?null:baseValues, maxSp:def?.max_sp??null,
    equipmentEffects:effects, missingEffects:[...missing] };
}
