// Convert ExcelOutput rows into the seven StarRailRes equipment tables.
const slots = new Set(['HEAD','HAND','BODY','FOOT','NECK','OBJECT']);

function check(ok, label) {
  if (!ok) throw Error('게임 장비 자료 누락 또는 형식 오류 · ' + label);
}

function positive(n, label) {
  check(Number.isSafeInteger(n) && n > 0, label);
  return n;
}

function value(field, label) {
  check(Number.isFinite(field?.Value), label);
  return field.Value;
}

function required(text, label) {
  check(typeof text === 'string' && text.trim(), label);
  return text.replace(/\n+/g, '\n');
}

// Index by original IDs, never by file order or translated name.
function index(rows, key, level) {
  check(Array.isArray(rows) && rows.length, key);
  const entries = {};
  for (const row of rows) {
    const id = positive(row?.[key], key);
    const target = level ? (entries[id] ??= {}) : entries;
    let k = level ? row[level] : id;
    // ExcelOutput omits Promotion on the unascended row only.
    if (level === 'Promotion' && k === undefined) k = 0;
    check(Number.isSafeInteger(k) && k >= (level === 'Promotion' ? 0 : 1) &&
      !Object.hasOwn(target, k), key + ' ' + id + ' ' + (level ?? '') + ' ' + k);
    target[k] = row;
  }
  return entries;
}

function ordered(group, keys, label) {
  check(group && Object.keys(group).length === keys.length && keys.every(k => group[k]), label);
  return keys.map(k => group[k]);
}

function properties(list, label) {
  check(Array.isArray(list), label);
  return list.map(entry => {
    // Relic property field names vary by revision. Accept exactly one type
    // and one boxed value, independent of their order and field names.
    const fields = Object.values(entry ?? {});
    const type = fields.find(v => typeof v === 'string');
    const amount = fields.find(v => Number.isFinite(v?.Value));
    check(!Array.isArray(entry) && fields.length === 2 && type && /^[A-Za-z]\w*$/.test(type), label);
    return { type, value:value(amount, label) };
  });
}

function description(template, params, label, render) {
  return required(template, label).replace(/#(\d+)(?:\[([^\]]*)\])?(%?)/g,
    (token, index, format, percent) => {
      const n = params[Number(index) - 1];
      check(Number.isFinite(n) && /^(i|f\d)$/.test(format), label + ' ' + token);
      // Light cones retain their template plus five parameter arrays.
      if (!render) return token;
      return (n * (percent ? 100 : 1)).toFixed(format === 'i' ? 0 : Number(format[1])) + percent;
    });
}

function ranks(id, rows, text, previous) {
  const label = '광추 ' + id + ' 중첩';
  const skill = required(text(rows[0].SkillName), label);
  const params = rows.map((row, i) => {
    check(required(text(row.SkillName), label) === skill && Array.isArray(row.ParamList) &&
      row.ParamList.length === rows[0].ParamList.length, label);
    return row.ParamList.map((p, j) => {
      const n = value(p, label);
      const old = previous?.params?.[i]?.[j];
      // Preserve the established decimal only for float serialization noise.
      return Number.isFinite(old) && Math.abs(old - n) <= 1e-8 ? old : n;
    });
  });
  const descriptions = rows.map((row, i) => description(text(row.SkillDesc), params[i], label, false));
  check(descriptions.every(s => s === descriptions[0]), label + ' 설명 불일치');
  return { id, skill, desc:descriptions[0], params,
    properties:rows.map(row => properties(row.AbilityProperty, label)) };
}

function promotions(id, rows) {
  const label = '광추 ' + id + ' 승급';
  const values = [], materials = [];
  for (const [i, row] of rows.entries()) {
    function stat(key) {
      const base = value(row[key], label), step = value(row[key + 'Add'], label);
      check(base > 0 && step > 0, label + ' ' + key);
      return { base, step };
    }
    values.push({ hp:stat('BaseHP'), atk:stat('BaseAttack'), def:stat('BaseDefence') });
    check(Array.isArray(row.PromotionCostList) && (row.PromotionCostList.length > 0) === (i < rows.length - 1), label);
    materials.push(row.PromotionCostList.map(item => ({
      id:String(positive(item?.ItemID, label)), num:positive(item.ItemNum, label),
    })));
  }
  return { id, values, materials };
}

async function cones({ excel, text, base }) {
  const config = index(await excel('EquipmentConfig'), 'EquipmentID');
  const items = index(await excel('ItemConfigEquipment'), 'ID');
  const growth = index(await excel('EquipmentPromotionConfig'), 'EquipmentID', 'Promotion');
  const skills = index(await excel('EquipmentSkillConfig'), 'SkillID', 'Level');
  const light_cones = {}, light_cone_promotions = {}, light_cone_ranks = {};
  for (const [id, row] of Object.entries(config)) {
    if (row.Release === false) continue;
    const label = '광추 ' + id;
    const rarity = /^CombatPowerLightconeRarity([345])$/.exec(row.Rarity);
    const path = row.AvatarBaseType;
    check(row.Release === true && rarity && typeof path === 'string' && path &&
      row.MaxPromotion === 6 && row.MaxRank === 5, label);
    const name = required(text(row.EquipmentName), label);
    check(required(text(items[id]?.ItemName), label) === name, label + ' 이름 불일치');
    const previous = base.light_cones?.[id];
    light_cones[id] = {
      id, name, rarity:Number(rarity[1]), path,
      desc:required(text(items[id]?.ItemBGDesc), label + ' 설명'),
      icon:previous?.icon ?? '', preview:previous?.preview ?? '', portrait:previous?.portrait ?? '',
    };
    light_cone_promotions[id] = promotions(id, ordered(growth[id], [0,1,2,3,4,5,6], label + ' 승급'));
    const levels = ordered(skills[positive(row.SkillID, label)], [1,2,3,4,5], label + ' 중첩');
    light_cone_ranks[id] = ranks(id, levels, text, base.light_cone_ranks?.[id]);
  }
  return { light_cones, light_cone_promotions, light_cone_ranks };
}

function affixes(rows, sub, previous) {
  const result = {};
  for (const [id, group] of Object.entries(index(rows, 'GroupID', 'AffixID'))) {
    const affixes = {};
    for (const [affix_id, row] of Object.entries(group)) {
      const label = '유물 옵션 ' + id + '/' + affix_id;
      const property = required(row.Property, label);
      affixes[affix_id] = { affix_id, property, base:value(row.BaseValue, label),
        step:value(sub ? row.StepValue : row.LevelAdd, label) };
      if (sub) affixes[affix_id].step_num = positive(row.StepNum, label);
    }
    for (const key of Object.keys(previous?.[id]?.affixes ?? {}))
      check(affixes[key], '유물 옵션 ' + id + '/' + key);
    result[id] = { id, affixes };
  }
  return result;
}

async function sets({ excel, text, base }, excluded) {
  const config = index(await excel('RelicSetConfig'), 'SetID');
  const skills = index(await excel('RelicSetSkillConfig'), 'SetID', 'RequireNum');
  const result = {};
  for (const [id, row] of Object.entries(config)) {
    if (row.Release === false) { excluded.add(id); continue; }
    const label = '유물 세트 ' + id;
    const pieces = row.IsPlanarSuit ? [2] : [2,4];
    check(row.Release === true && Array.isArray(row.SetSkillList) &&
      row.SetSkillList.length === pieces.length && pieces.every(n => row.SetSkillList.includes(n)), label);
    const levels = ordered(skills[id], pieces, label);
    // Some new sets have item rows but only empty effect placeholders.
    // A missing translation or a broken existing set must still reject the update.
    if (!base.relic_sets?.[id] && levels.every(s => s.SkillDesc && !text(s.SkillDesc) && s.AbilityName === '' &&
        Array.isArray(s.AbilityParamList) && !s.AbilityParamList.length &&
        Array.isArray(s.PropertyList) && !s.PropertyList.length)) {
      excluded.add(id);
      continue;
    }
    const desc = levels.map(s => {
      check(Array.isArray(s.AbilityParamList), label);
      return description(text(s.SkillDesc), s.AbilityParamList.map(p => value(p, label)), label, true);
    });
    result[id] = { id, name:required(text(row.SetName), label), desc,
      properties:levels.map(s => properties(s.PropertyList, label)), icon:base.relic_sets?.[id]?.icon ?? '' };
  }
  return result;
}

export async function convertEquipment(context) {
  const { excel, text, base, excludedSets } = context;
  const tables = await cones(context);
  const excluded = new Set();
  const relic_sets = await sets(context, excluded);
  const relic_main_affixes = affixes(await excel('RelicMainAffixConfig'), false, base.relic_main_affixes);
  const relic_sub_affixes = affixes(await excel('RelicSubAffixConfig'), true, base.relic_sub_affixes);
  const config = index(await excel('RelicConfig'), 'ID');
  const items = index(await excel('ItemConfigRelic'), 'ID');
  const relics = {};
  for (const [id, row] of Object.entries(config)) {
    const label = '유물 ' + id;
    const set_id = String(positive(row.SetID, label));
    if (excluded.has(set_id)) continue;
    const main_affix_id = String(positive(row.MainAffixGroup, label));
    const sub_affix_id = String(positive(row.SubAffixGroup, label));
    const rarity = /^CombatPowerRelicRarity([2345])$/.exec(row.Rarity);
    const type = row.Type;
    check(relic_sets[set_id] && slots.has(type) && rarity &&
      (relic_sets[set_id].desc.length === 1) === (type === 'NECK' || type === 'OBJECT') &&
      relic_main_affixes[main_affix_id] && relic_sub_affixes[sub_affix_id] && rarity[1] === sub_affix_id, label);
    relics[id] = { id, set_id, name:required(text(items[id]?.ItemName), label), rarity:Number(rarity[1]),
      type, max_level:positive(row.MaxLevel, label), main_affix_id, sub_affix_id,
      icon:base.relics?.[id]?.icon ?? '' };
  }
  Object.assign(tables, { relic_sets, relics, relic_main_affixes, relic_sub_affixes });
  for (const [key, table] of Object.entries(tables)) {
    for (const id of Object.keys(base[key] ?? {})) check(table[id], key + ' ' + id);
  }
  excludedSets?.push(...excluded);
  return tables;
}
