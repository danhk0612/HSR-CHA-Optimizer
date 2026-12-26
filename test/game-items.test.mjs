import test from 'node:test';
import assert from 'node:assert/strict';
import { convertItems } from '../src/game-items.mjs';
import { buildFullAccountReport } from '../src/full-account-export.mjs';
import { exportPurpose } from '../src/purpose-export.mjs';
import { localizeSubstat } from '../src/relic-stats.mjs';

const item = (ID, Rarity, ItemSubType = 'Material') => ({
  ID, Rarity, ItemMainType: 'Material', ItemSubType, ItemName: { Hash: String(ID) },
});
const labels = {
  101: '표 하나', 102: '표 둘', 301: '새 재료', 401: '가상 성혼', 402: '특별 성혼',
  501: '{RUBY_B#읽기}책{RUBY_E#}', 601: '음반', 701: '획득 [{TextID#FloorName_1}]',
  702: '합성', FloorName_1: '가상 구역', 801: '새 길', 802: '속성', 803: '비율', 804: '신규',
};
function fixture() {
  const base = {
    items: {
      101: { id: '101', name: '이전 표', icon: 'icon/item/101.png', come_from: ['지난 행사'] },
      999: { id: '999', name: '과거 항목' },
    },
    paths: { Rogue: { name: '기존 길', desc: '기존 설명', icon: 'icon/path/Hunt.png' } },
    elements: { Fire: { name: '기존 속성', color: '#000000' } },
    properties: {
      AttackAddedRatio: { name: '이전 비율', field: 'atk', percent: true, affix: true, ratio: true },
      SpeedAddedRatio: { name: '기준 전용', percent: true },
    },
  };
  const tables = {
    ItemConfig: [item(101, 'SuperRare'), item(102, 'SuperRare'), item(301, 'Rare', 'TracePath')],
    ItemConfigAvatarRank: [item(401, 'VeryRare', 'Eidolon')],
    ItemConfigAvatarRankLD: [item(402, 'SuperRare', 'Eidolon')],
    ItemConfigBook: [{ ...item(501, 'Normal', 'Book'), ItemMainType: 'Usable' }],
    ItemConfigDisk: [{ ...item(601, 'NotNormal', 'MusicAlbum'), ItemMainType: 'Usable' }],
    ItemComefrom: [{ ID: 301, Desc: { Hash: '701' } }, { ID: 301, Desc: { Hash: '702' } }],
    AvatarBaseType: [{ FirstWordText: '' }, { ID: 'Rogue', FirstWordText: 'The Hunt', BaseTypeText: '801' }],
    DamageType: [{ ID: 'Fire', DamageTypeName: '802', Color: '#123456' }],
    AvatarPropertyConfig: [
      { PropertyType: 'AttackAddedRatio', PropertyName: '803', Order: 4 },
      { PropertyType: 'OtherStat', PropertyName: '804', Order: 5 },
    ],
  };
  const text = ref => labels[ref?.Hash ?? ref] ?? null;
  return { base, tables, convert: () => convertItems({ base, text, excel: async name => tables[name] }) };
}

test('item indexes merge Korean sources without overwriting base data or assuming icon availability', async () => {
  const { base, tables, convert } = fixture();
  const before = structuredClone({ base, tables });
  const { items } = await convert();
  assert.deepEqual({ base, tables }, before);
  assert.deepEqual(items[999], base.items[999]);
  assert.deepEqual(items[101], {
    id: '101', name: '표 하나', type: 'Material', sub_type: 'Material',
    rarity: 5, icon: 'icon/item/101.png', come_from: [],
  });
  assert.deepEqual(items[301].come_from, ['획득 [가상 구역]', '합성']);
  assert.equal(items[301].icon, '');
  assert.deepEqual([501, 601, 301, 401, 402].map(id => items[id].rarity), [1, 2, 3, 4, 5]);
  assert.deepEqual([401, 402, 501, 601].map(id => items[id].name), ['가상 성혼', '특별 성혼', '책', '음반']);
  assert.equal(items[601].type, 'Usable');
});

test('reference names update while StarRailRes units, manual entries and unresolved translations survive', async () => {
  const { base, tables, convert } = fixture();
  delete tables.ItemConfig[0].ItemName;
  tables.ItemComefrom.push({ ID: 101, Desc: { Hash: '0' } });
  const { items, paths, elements, properties } = await convert();
  assert.equal(items[101].name, base.items[101].name);
  assert.deepEqual(items[101].come_from, ['지난 행사']);
  assert.deepEqual(Object.keys(paths), ['Rogue']);
  assert.equal(paths.Rogue.name, '새 길');
  assert.equal(paths.Rogue.icon, base.paths.Rogue.icon);
  assert.equal(paths.Rogue.desc, '기존 설명');
  assert.equal(elements.Fire.name, '속성');
  assert.equal(elements.Fire.color, '#123456');
  assert.deepEqual(properties.SpeedAddedRatio, base.properties.SpeedAddedRatio);
  assert.equal(properties.AttackAddedRatio.field, 'atk');
  assert.equal(localizeSubstat({ key: 'ATK_', value: 2.5 }, properties).unit, '%');
  assert.equal(properties.OtherStat.percent, null);
});

test('ticket IDs and zero counts flow through compact export, with absent translations left unresolved', async () => {
  const { tables, convert } = fixture();
  tables.ItemConfig.push({ ...item(302, 'Rare'), ItemName: undefined });
  const indexes = await convert();
  const scanner = {
    source: 'reliquary_archiver', version: 4, characters: [], light_cones: [], relics: [],
    materials: [101, 102, 301, 302].map((id, count) => ({ id, count })),
  };
  const report = buildFullAccountReport(scanner, indexes, { version: '4.8.0' });
  assert.equal(report.resources.materials[2].name, '새 재료');
  assert.equal(report.resources.materials[3].resolved, false);
  const { resources } = JSON.parse(exportPurpose(report, indexes, { purpose: 'gacha', format: 'compact' }).text);
  assert.deepEqual(resources.ticketKeys, { 101: 'material:0', 102: 'material:1' });
  const tickets = resources.materials.map(v => [v.id, v.count]).sort(([a], [b]) => a.localeCompare(b));
  assert.deepEqual(tickets, [['101', 0], ['102', 1]]);
});

test('ambiguous IDs or unrecognized rarity cannot replace inventory', async () => {
  for (const row of [item(101, 'Rare'), item(888, 'Unknown'), item(null, 'Rare')]) {
    const { tables, convert } = fixture();
    tables.ItemConfigDisk.push(row);
    await assert.rejects(convert, /ItemConfigDisk/);
  }
});

test('missing currencies and invalid reference rows fail without reusing an old table as current', async () => {
  const { tables, convert } = fixture();
  tables.ItemConfig.shift();
  await assert.rejects(convert, /ItemConfig 101/);
  for (const key of ['ItemComefrom', 'AvatarBaseType', 'DamageType', 'AvatarPropertyConfig']) {
    const source = fixture();
    source.tables[key].push({});
    await assert.rejects(source.convert, new RegExp(key));
  }
  const duplicate = fixture();
  duplicate.tables.DamageType.push({ ...duplicate.tables.DamageType[0] });
  await assert.rejects(duplicate.convert, /DamageType/);
});
