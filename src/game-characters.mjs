// ExcelOutput stores one row per level. Build fresh indexes so that a partial
// download cannot silently borrow a missing row from the last working version.
function check(ok, label) {
  if (!ok) throw Error('캐릭터 자료 누락 또는 불일치 (' + label + ')');
}

function idOf(value, label) {
  check(Number.isSafeInteger(value) && value > 0, label);
  return String(value);
}

function list(values, label) {
  check(Array.isArray(values), label);
  return values;
}

function ids(values, label) {
  const result = list(values, label).map(value => idOf(value, label));
  check(new Set(result).size === result.length, label);
  return result;
}

function group(rows, key) {
  const result = {};
  for (const row of list(rows, key)) {
    const id = idOf(row?.[key], key);
    (result[id] ??= []).push(row);
  }
  return result;
}

function levels(rows, id, key = 'Level', max = rows[0].MaxLevel) {
  const first = key === 'Promotion' ? 0 : 1;
  // Promotion zero is omitted from the source. Sort numerically even for 1,10,11,...,2.
  const index = row => row[key] ?? 0;
  rows.sort((a,b) => index(a) - index(b));
  check(Number.isSafeInteger(max) && rows.length === max + 1 - first &&
    rows.every((row, i) => index(row) === i + first && (!first || row.MaxLevel === max)), key + ' ' + id);
  return rows[0];
}

function number(value, label, previous) {
  check(Number.isFinite(value), label);
  // Avoid reporting float serialization noise as a balance change.
  return Number.isFinite(previous) && Math.abs(value - previous) <= 1e-8 ? previous : value;
}

function materials(values, label) {
  return list(values, label).map(item => {
    const id = idOf(item.ItemID, label);
    check(Number.isSafeInteger(item.ItemNum) && item.ItemNum > 0, label);
    return { id, num:item.ItemNum };
  });
}

function parameters(rows, id, previous, template) {
  const params = rows.map((row, i) => list(row.ParamList, id)
    .map((p, j) => number(p.Value, id, previous?.[i]?.[j])));
  const count = params[0].length;
  check(params.every(p => p.length === count), '레벨별 계수 ' + id);
  for (const [,index] of template.matchAll(/#(\d+)\[/g))
    check(Number(index) > 0 && Number(index) <= count, '효과 계수 ' + id);
  return count ? params : [];
}

function requiredText(text, ref, label) {
  const value = text(ref);
  check(typeof value === 'string' && value.trim(), label);
  return value;
}

// Detailed skills and traces keep their level-specific templates. Ranks and
// short summaries have no separately exported coefficient table.
function substitute(value, params, id, optional = false) {
  return value.replace(/#(\d+)\[(i|f\d)\](%?)/g, (token, index, format, percent) => {
    const raw = params[index - 1]?.Value;
    if (optional && raw === undefined) return token;
    const scaled = number(raw, id) * (percent ? 100 : 1);
    return scaled.toFixed(format === 'i' ? 0 : Number(format[1])) + percent;
  });
}

function skill(id, rows, old, text) {
  const r = levels(rows, id);
  // A few hidden skill IDs have no localized strings even in the complete source.
  const anonymous = r.HideInUI === true && old?.name === '' && old?.desc === '';
  const plain = value => value.replace(/\{RUBY_[BE]#[^}]*\}/g, '');
  const name = plain(anonymous ? text(r.SkillName) ?? '' : requiredText(text, r.SkillName, id));
  const details = r.SkillDesc ? plain(requiredText(text, r.SkillDesc, id)) : '';
  const simple = r.SimpleSkillDesc && !anonymous ? plain(requiredText(text, r.SimpleSkillDesc, id)) : '';
  check(details || (r.HideInUI === true && (simple || !old?.desc)), '스킬 설명 ' + id);
  const type_text = text(r.SkillTypeDesc) ?? '';
  // Releases before SkillCategory identified passive skills by their type label.
  const category = r.SkillCategory ?? (type_text === '기억 정령 특성' ? 'ServantPassive' :
    ['특성','고유 행적'].includes(type_text) ? 'Passive' : null);
  const type = r.AttackType === 'Servant' ? 'MemospriteSkill' :
    category === 'ServantPassive' ? 'MemospriteTalent' :
    r.AttackType ?? (['Passive','SeriesElation','Aeon'].includes(category) ? 'Talent' : null);
  const effect_text = text(r.SkillTag) ?? '';
  check(type && r.SkillEffect && (type_text || type === 'MazeNormal') &&
    (effect_text || r.SkillEffect === 'MazeAttack'), '스킬 분류 ' + id);
  return {
    icon:'', ...old, id, name, max_level:r.MaxLevel, element:r.StanceDamageType ?? '',
    type, type_text, effect:r.SkillEffect, effect_text,
    simple_desc:substitute(simple || details, list(r.SimpleParamList, id), id, true),
    desc:details || simple, params:parameters(rows, id, old?.params, details),
  };
}

function rank(id, rows, old, text, skills) {
  const [r] = rows;
  check(rows.length === 1 && Number.isSafeInteger(r.Rank) && r.Rank > 0, '성혼 ' + id);
  const bonuses = r.SkillAddLevelList;
  check(bonuses && typeof bonuses === 'object' && !Array.isArray(bonuses), '성혼 스킬 ' + id);
  const upgrades = Object.entries(bonuses).map(([key, num]) => {
    check(Object.hasOwn(skills, key) && Number.isSafeInteger(num) && num > 0, '성혼 스킬 ' + id);
    return { id:key, num };
  });
  // JSON object keys have no stable order. Preserve the order in older reports.
  const before = old?.level_up_skills;
  const same = before?.length === upgrades.length && before.every(x => bonuses[x.id] === x.num);
  return {
    icon:'', ...old, id, name:requiredText(text, r.Name, id), rank:r.Rank,
    desc:substitute(requiredText(text, r.Desc, id), list(r.Param, id), id),
    materials:materials(r.UnlockCost, id), level_up_skills:same ? before.map(x => ({ ...x })) : upgrades,
  };
}

function trace(id, rows, old, text, skills, trees) {
  const r = levels(rows, id);
  const pre_points = ids(r.PrePoint, id);
  const upgrades = ids(r.LevelUpSkillID, id);
  check(r.AnchorType && rows.every(row => row.AvatarID === r.AvatarID) &&
    pre_points.every(key => key !== id && trees[key]?.[0].AvatarID === r.AvatarID) &&
    upgrades.every(key => skills[key]), '행적 참조 ' + id);
  const desc = r.PointDesc === '' ? '' : requiredText(text, r.PointDesc, id);
  check(r.PointType === 2 ? upgrades.length : r.PointName !== '', '행적 정의 ' + id);
  check(desc || (r.PointType !== 3 && !old?.desc), '행적 설명 ' + id);
  return {
    icon:'', ...old, id, name:r.PointName === '' ? '' : requiredText(text, r.PointName, id),
    max_level:r.MaxLevel, desc,
    params:parameters(rows, id, old?.params, desc), anchor:r.AnchorType, pre_points,
    level_up_skills:upgrades.map(key => ({ id:key, num:1 })),
    levels:rows.map((row, i) => ({
      promotion:number(row.AvatarPromotionLimit ?? 0, id), level:number(row.AvatarLevelLimit ?? 0, id),
      properties:list(row.StatusAddList, id).map((p, j) => {
        check(p.PropertyType, '행적 속성 ' + id);
        const prev = old?.levels?.[i]?.properties?.[j];
        return { type:p.PropertyType, value:number(p.Value?.Value, id,
          prev?.type === p.PropertyType ? prev.value : undefined) };
      }),
      materials:materials(row.MaterialList, id),
    })),
  };
}

function promotion(id, rows, max, old) {
  check(rows?.length && Number.isSafeInteger(max) && max >= 0, '승급 ' + id);
  levels(rows, id, 'Promotion', max);
  const values = rows.map((row, i) => {
    function stat(key, base, step) {
      const prev = old?.values?.[i]?.[key];
      return { base:number(row[base]?.Value, id, prev?.base),
        step:step ? number(row[step]?.Value, id, prev?.step) : 0 };
    }
    return {
      hp:stat('hp','HPBase','HPAdd'), atk:stat('atk','AttackBase','AttackAdd'),
      def:stat('def','DefenceBase','DefenceAdd'), spd:stat('spd','SpeedBase'),
      taunt:stat('taunt','BaseAggro'), crit_rate:stat('crit_rate','CriticalChance'),
      crit_dmg:stat('crit_dmg','CriticalDamage'),
    };
  });
  return { ...old, id, values, materials:rows.map(r => materials(r.PromotionCostList, id)) };
}

export async function convertCharacters({ excel, text, base }) {
  // LD contains collaboration characters. Their ranks, traces, skills and
  // promotions are in separate tables as well.
  async function both(name) {
    const [regular, collaboration] = await Promise.all([excel(name), excel(name + 'LD')]);
    return [...list(regular, name), ...list(collaboration, name + 'LD')];
  }
  const avatars = group(await both('AvatarConfig'), 'AvatarID');
  const promotions = group(await both('AvatarPromotionConfig'), 'AvatarID');
  const ranks = group(await both('AvatarRankConfig'), 'RankID');
  const skills = group([...await both('AvatarSkillConfig'), ...list(await excel('AvatarServantSkillConfig'), '정령 스킬')], 'SkillID');
  const trees = group(await both('AvatarSkillTreeConfig'), 'PointID');
  const enhanced = group(await excel('AvatarConfigEnhanced'), 'AvatarID');
  const servants = list(await excel('AvatarServantConfig'), '기억 정령');
  const result = {
    characters:{}, character_promotions:{}, character_skills:{}, character_ranks:{}, character_skill_trees:{},
  };
  const treeIds = {};
  for (const [id, rows] of Object.entries(skills))
    result.character_skills[id] = skill(id, rows, base.character_skills?.[id], text);
  for (const [id, rows] of Object.entries(ranks))
    result.character_ranks[id] = rank(id, rows, base.character_ranks?.[id], text, skills);
  for (const [id, rows] of Object.entries(trees)) {
    const owner = idOf(rows[0].AvatarID, '행적 ' + id);
    check(avatars[owner], '행적 소유자 ' + id);
    (treeIds[owner] ??= []).push(id);
    result.character_skill_trees[id] = trace(id, rows, base.character_skill_trees?.[id], text, skills, trees);
  }

  const skillOwners = new Map();
  const rankIds = new Set();
  function addSkills(owner, values) {
    const keys = ids(values, '스킬 ' + owner);
    check(keys.length, '스킬 ' + owner);
    for (const key of keys) {
      check(skills[key] && !skillOwners.has(key), '스킬 참조 ' + key);
      skillOwners.set(key, owner);
    }
    return keys;
  }
  function checkRanks(owner, values, count) {
    const keys = ids(values, '성혼 ' + owner);
    check(keys.length && keys.length === count, '성혼 개수 ' + owner);
    for (const [i,key] of keys.entries()) {
      check(result.character_ranks[key]?.rank === i + 1 && !rankIds.has(key), '성혼 참조 ' + key);
      rankIds.add(key);
    }
    return keys;
  }

  for (const [id, rows] of Object.entries(avatars)) {
    const old = base.characters?.[id];
    const [r] = rows;
    const rarity = /^CombatPowerAvatarRarityType(\d+)$/.exec(r.Rarity);
    check(rows.length === 1 && r.Release === true && rarity && r.AvatarBaseType && r.DamageType &&
      r.AvatarVOTag && treeIds[id]?.length, '캐릭터 ' + id);
    const owned = addSkills(id, r.SkillList);
    const ordinary = checkRanks(id, r.RankIDList, r.MaxRank);
    for (const variant of enhanced[id] ?? []) {
      owned.push(...addSkills(id, variant.SkillList));
      // Enhanced ranks remain addressable without counting a second set of eidolons.
      checkRanks(id, variant.RankIDList, r.MaxRank);
    }
    result.characters[id] = {
      icon:'', preview:'', portrait:'', ...old, id, name:requiredText(text, r.AvatarName, id),
      tag:r.AvatarVOTag, rarity:Number(rarity[1]), path:r.AvatarBaseType, element:r.DamageType,
      max_sp:r.SPNeed === undefined ? null : number(r.SPNeed?.Value, id),
      ranks:ordinary, skills:owned, skill_trees:treeIds[id],
    };
    result.character_promotions[id] = promotion(id, promotions[id], r.MaxPromotion, base.character_promotions?.[id]);
  }

  // Memosprite IDs can be shared across forms. Follow explicit source links,
  // not a name match or an assumed character ID prefix.
  for (const servant of servants) {
    const refs = [servant.HPSkill, servant.SpeedSkill].filter(key => key != null);
    const owner = skillOwners.get(String(refs[0]));
    check(owner && refs.every(key => skillOwners.get(String(key)) === owner), '기억 정령 ' + servant.ServantID);
    result.characters[owner].skills.push(...addSkills(owner, servant.SkillIDList));
  }
  for (const [id, character] of Object.entries(result.characters)) {
    const old = base.characters?.[id];
    for (const [index,key] of (old?.skills ?? []).entries()) {
      // Hidden, unnamed variants are not listed in AvatarConfig. Keep only
      // existing links whose live skill record was independently recovered.
      if (!skillOwners.has(key) && skills[key]?.[0].HideInUI === true && result.character_skills[key]?.name === '') {
        skillOwners.set(key, id);
        character.skills.splice(index, 0, key);
      }
      check(skillOwners.get(key) === id, '기존 스킬 참조 ' + key);
    }
  }
  check(Object.keys(avatars).length && Object.keys(promotions).length === Object.keys(avatars).length &&
    Object.keys(enhanced).every(id => avatars[id]) &&
    skillOwners.size === Object.keys(skills).length && rankIds.size === Object.keys(ranks).length, '연결되지 않은 캐릭터 자료');
  for (const [name, table] of Object.entries(result)) {
    for (const key of Object.keys(base[name] ?? {}))
      check(Object.hasOwn(table, key), name + ' ' + key);
  }
  return result;
}
