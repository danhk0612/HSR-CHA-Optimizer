// These five tables cover the general inventory, Eidolons (including collaborations),
// books and records. Characters, Light Cones and relics have separate indexes.
const ITEM_TABLES = [
  'ItemConfig', 'ItemConfigAvatarRank', 'ItemConfigAvatarRankLD', 'ItemConfigBook', 'ItemConfigDisk',
];
const RARITIES = ['Normal', 'NotNormal', 'Rare', 'VeryRare', 'SuperRare'];

function check(ok, label) {
  if (!ok) throw Error('품목 또는 분류 자료 누락이나 형식 오류 · ' + label);
}

function itemSources(rows, text) {
  const sources = new Map();
  for (const { ID, Desc } of rows) {
    check(Number.isSafeInteger(ID) && ID > 0 && Desc != null, 'ItemComefrom');
    const id = String(ID);
    if (!sources.has(id)) sources.set(id, []);
    const value = text(Desc)?.replace(/\{TextID#([^}]+)\}/g, (token, key) => text(key) || token);
    sources.get(id).push(value && !value.includes('{TextID#') ? value : null);
  }
  return sources;
}

async function convertInventory(excel, text, base) {
  const items = { ...base };
  const sources = itemSources(await excel('ItemComefrom'), text);
  const seen = new Set();
  for (const table of ITEM_TABLES) {
    for (const row of await excel(table)) {
      const id = String(row.ID);
      const rarity = RARITIES.indexOf(row.Rarity) + 1;
      check(Number.isSafeInteger(row.ID) && row.ID > 0 && !seen.has(id) && rarity &&
        typeof row.ItemMainType === 'string' && row.ItemMainType &&
        typeof row.ItemSubType === 'string' && row.ItemSubType, table + ' ' + id);
      seen.add(id);
      const previous = base?.[id];
      const from = sources.get(id) ?? [];
      const name = text(row.ItemName)?.replace(/\{RUBY_[BE]#[^}]*\}/g, '');
      // Some game-internal items intentionally omit ItemName altogether.
      check(row.ItemName == null || name || previous, table + ' ItemName ' + id);
      items[id] = {
        ...previous, id, name: name || previous?.name || '',
        type: row.ItemMainType, sub_type: row.ItemSubType, rarity,
        // A raw game asset path is not a StarRailRes icon path.
        icon: previous ? previous.icon : '',
        come_from: from.every(Boolean) ? from : previous?.come_from ?? from.filter(Boolean),
      };
    }
  }
  for (const id of ['1', '2', '3', '101', '102', '251', '252']) {
    if (base?.[id]) check(seen.has(id) && items[id].name, 'ItemConfig ' + id);
  }
  return items;
}

function* entries(rows, table, key = 'ID') {
  const seen = new Set();
  for (const row of rows) {
    const id = row[key];
    // Universal has no ID and is not a playable path.
    if (table === 'AvatarBaseType' && id == null && row.FirstWordText === '') continue;
    check(typeof id === 'string' && /^[A-Z][A-Za-z0-9_]*$/.test(id) && !seen.has(id), table + ' ' + key);
    seen.add(id);
    yield [id, row];
  }
}

export async function convertItems({ excel, text, base }) {
  const items = await convertInventory(excel, text, base.items);
  const paths = { ...base.paths }, elements = { ...base.elements }, properties = { ...base.properties };
  for (const [id, row] of entries(await excel('AvatarBaseType'), 'AvatarBaseType')) {
    check(row.BaseTypeText && typeof row.FirstWordText === 'string', 'AvatarBaseType ' + id);
    const previous = paths[id];
    paths[id] = {
      icon: '', icon_middle: '', icon_small: '', ...previous,
      id, text: row.FirstWordText || previous?.text || '',
      name: text(row.BaseTypeText) || previous?.name || '',
      desc: text(row.BaseTypeDesc) || previous?.desc || '',
    };
  }
  for (const [id, row] of entries(await excel('DamageType'), 'DamageType')) {
    check(row.DamageTypeName && typeof row.Color === 'string', 'DamageType ' + id);
    const previous = elements[id];
    elements[id] = {
      icon: '', ...previous, id,
      name: text(row.DamageTypeName) || previous?.name || '',
      desc: text(row.DamageTypeIntro) || previous?.desc || '',
      color: row.Color || previous?.color || '',
    };
  }
  const stats = await excel('AvatarPropertyConfig');
  for (const [type, row] of entries(stats, 'AvatarPropertyConfig', 'PropertyType')) {
    check(row.PropertyName && Number.isSafeInteger(row.Order), 'AvatarPropertyConfig ' + type);
    const previous = properties[type];
    // Only StarRailRes defines the scanner field and units. Unknown units must
    // not be interpreted as flat values or multiplied by 100 in relic-stats.
    properties[type] = {
      field: '', affix: null, ratio: null, percent: null, icon: '', ...previous, type,
      name: text(row.PropertyName)?.replace(/#\d+\[[^\]]+\]%?/g, '') || previous?.name || '',
      order: row.Order,
    };
  }
  return { items, paths, elements, properties };
}
