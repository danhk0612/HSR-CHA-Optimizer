import { cleanText } from './game-text.mjs';

export const tables = [
  'paths', 'elements', 'properties', 'characters', 'character_ranks', 'character_skills',
  'character_skill_trees', 'character_promotions', 'light_cones', 'light_cone_ranks',
  'light_cone_promotions', 'relics', 'relic_sets', 'relic_main_affixes', 'relic_sub_affixes',
  'items', 'simulated_blessings', 'simulated_curios', 'simulated_events', 'simulated_blocks',
];

const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const named = x => typeof x === 'string' && x.trim().length > 0;
const has = (table, id) => Object.hasOwn(table, id);
function requireRow(ok, table, id = '') {
  if (!ok) throw Error('게임 자료 검증 실패 · ' + table + (id ? ' #' + id : ''));
}

function growth(values, character) {
  const keys = character ? ['hp','atk','def','spd','crit_rate','crit_dmg'] : ['hp','atk','def'];
  return Array.isArray(values) && values.length === 7 && values.every(row =>
    keys.every(k => Number.isFinite(row?.[k]?.base) && Number.isFinite(row[k].step)));
}

// Validate the joined representation, including tables not opened by the current account.
export function validateTables(data) {
  for (const key of tables) {
    const table = data[key];
    requireRow(record(table) && Object.keys(table).length, key);
    for (const [id, row] of Object.entries(table)) {
      requireRow(record(row) && !['__proto__','constructor','prototype'].includes(id) &&
        String(key === 'properties' ? row.type : row.id) === id, key, id);
    }
  }
  const properties = values => Array.isArray(values) && values.every(p =>
    named(p?.type) && has(data.properties, p.type) && Number.isFinite(p.value));
  for (const type of ['character_ranks','character_skill_trees']) {
    for (const [id, row] of Object.entries(data[type]))
      requireRow(Array.isArray(row.level_up_skills) && row.level_up_skills.every(s =>
        has(data.character_skills, s?.id) && Number.isFinite(s.num)), type, id);
  }
  for (const id of ['101','102']) requireRow(named(data.items[id]?.name), 'items', id);
  for (const [id, row] of Object.entries(data.characters)) {
    requireRow(named(row.name) && Number.isInteger(row.rarity) &&
      has(data.paths, row.path) && has(data.elements, row.element), 'characters', id);
    for (const type of ['skills','ranks','skill_trees']) {
      const refs = row[type];
      requireRow(Array.isArray(refs) && refs.length &&
        refs.every(k => has(data['character_' + type], k)), 'character_' + type, id);
    }
    requireRow(growth(data.character_promotions[id]?.values, true), 'character_promotions', id);
  }
  for (const [id, row] of Object.entries(data.character_skills))
    requireRow(Array.isArray(row.params) && row.params.every(p => Array.isArray(p) && p.every(Number.isFinite)),
      'character_skills', id);
  for (const [id, row] of Object.entries(data.character_skill_trees))
    requireRow(Array.isArray(row.levels) && row.levels.length &&
      row.levels.every(level => properties(level?.properties)), 'character_skill_trees', id);
  for (const [id, row] of Object.entries(data.light_cones)) {
    requireRow(named(row.name) && Number.isInteger(row.rarity) && has(data.paths,row.path), 'light_cones', id);
    requireRow(growth(data.light_cone_promotions[id]?.values, false), 'light_cone_promotions', id);
    const rank = data.light_cone_ranks[id];
    requireRow(named(rank?.desc) && Array.isArray(rank.params) && rank.params.length === 5 &&
      rank.params.every(p => Array.isArray(p) && p.every(Number.isFinite)) &&
      Array.isArray(rank.properties) && rank.properties.length === 5 &&
      rank.properties.every(properties), 'light_cone_ranks', id);
  }
  for (const [id, row] of Object.entries(data.relic_sets)) {
    requireRow(named(row.name) && Array.isArray(row.desc) && row.desc.length && row.desc.every(named) &&
      Array.isArray(row.properties) && row.properties.length === row.desc.length &&
      row.properties.every(properties), 'relic_sets', id);
  }
  for (const [id, row] of Object.entries(data.relics)) {
    requireRow(has(data.relic_sets,row.set_id) && has(data.relic_main_affixes,row.main_affix_id) &&
      has(data.relic_sub_affixes,row.sub_affix_id), 'relics', id);
  }
  for (const key of ['relic_main_affixes','relic_sub_affixes']) {
    for (const [id, row] of Object.entries(data[key])) {
      requireRow(record(row.affixes) && Object.keys(row.affixes).length &&
        Object.values(row.affixes).every(a => has(data.properties,a.property) &&
          Number.isFinite(a.base) && Number.isFinite(a.step)), key, id);
    }
  }
}

export function verifyChanges(changes) {
  for (const file of changes.tables) {
    if (file.removed && (['characters.json','light_cones.json','relic_sets.json','relics.json'].includes(file.filename)
        || file.removed > file.previousCount * 0.1)) {
      throw Error('기존 게임 자료 누락 · ' + file.filename + ' ' + file.removed + '건');
    }
  }
}

function sameIds(local, remote, type, skip = () => false) {
  if (!record(remote) || Object.keys(local).some(id => !has(remote,id)) ||
      Object.entries(remote).some(([id,row]) => !has(local,id) && !skip(id,row)))
    throw Error('Enka ID 불일치 · ' + type);
}

// When Enka omitted a version label, check the entire roster before requesting
// large text maps. The full stat, name and equipment checks are still required.
export function checkEnkaRoster(avatars, cones, reference) {
  const index = (rows, field) => Object.fromEntries(rows.filter(row => row.Release !== false)
    .map(row => [row[field], true]));
  sameIds(index(avatars, 'AvatarID'), reference.avatars, 'characters');
  sameIds(index(cones, 'EquipmentID'), reference.weapons, 'light_cones');
}

// Enka is an independent static index. Never query an account or use a UID.
// Its skill lists omit some enhanced forms and summons, so don't replace ours.
export function checkEnka(data, {avatars, weapons, relics, hsr}, excluded = []) {
  const ko = hsr?.ko;
  requireRow(record(ko), 'Enka 한국어');
  const name = hash => typeof ko[hash] === 'string' ? cleanText(ko[hash]) : null;
  const close = (n, m) => Number.isFinite(m) && Math.abs(n - m) < 0.0001;
  for (const [kind, reference] of [['characters',avatars], ['light_cones',weapons]]) {
    const character = kind === 'characters';
    const promotions = character ? data.character_promotions : data.light_cone_promotions;
    sameIds(data[kind], reference, kind);
    for (const [id, row] of Object.entries(data[kind])) {
      const entry = reference[id];
      const label = name((character ? entry.AvatarName : entry.EquipmentName)?.Hash);
      const expected = row.name === '{NICKNAME}' ? '개척자' : row.name;
      requireRow(label === expected && row.path === entry.AvatarBaseType && row.rarity === entry.Rarity &&
        (!character || row.element === entry.Element), 'Enka ' + kind, id);
      for (const [level, local] of promotions[id].values.entries()) {
        const remote = entry.Promotion?.[level];
        for (const [key, field] of [['hp','HP'],['atk','Attack'],['def','Defence']]) {
          requireRow(close(local[key].base, remote?.[character ? field + 'Base' : 'Base' + field]) &&
            close(local[key].step, remote?.[character ? field + 'Add' : 'Base' + field + 'Add']),
            'Enka ' + kind + ' 성장표', id);
        }
        if (character) requireRow(close(local.spd.base, remote.SpeedBase), 'Enka 속도', id);
      }
    }
  }
  sameIds(data.relic_sets, relics?.Sets, 'relic_sets', id => excluded.includes(id));
  sameIds(data.relics, relics?.Items, 'relics', (_, x) => excluded.includes(String(x.SetID)));
  for (const [id, row] of Object.entries(data.relic_sets))
    requireRow(row.name === name(relics.Sets[id].Name), 'Enka relic_sets', id);
  for (const [id, row] of Object.entries(data.relics)) {
    const e = relics.Items[id];
    requireRow(String(e.SetID) === row.set_id && e.Type === row.type && e.Rarity === row.rarity &&
      String(e.MainAffixGroup) === row.main_affix_id && String(e.SubAffixGroup) === row.sub_affix_id,
      'Enka relics', id);
  }
}
