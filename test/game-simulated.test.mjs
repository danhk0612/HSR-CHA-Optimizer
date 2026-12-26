import test from 'node:test';
import assert from 'node:assert/strict';
import { convertSimulated } from '../src/game-simulated.mjs';
import { searchPublicData } from '../src/public-resources.mjs';

const names = {
  1: '새로운 축복', 2: '증가 #1[i]%\n\n횟수 #2[i]', 3: '증가 #1[f1]%', 4: '가상 기물',
  5: '변화 #1[f2]', 6: '배경', 7: '새 사건', 8: '유형', 9: '새 구역', 10: '구역 설명',
};
const text = ref => names[ref?.Hash ?? ref] ?? null;
const buff = (ID, Lv, LvMax, BuffDesc, ...values) => ({
  ID, Lv, LvMax, BuffName: { Hash: '1' }, BuffDesc, ParamList: values.map(Value => ({ Value })),
});

function fixture() {
  const base = {
    simulated_blessings: { 11: { id: '11', name: '예전 축복', desc: '이전', enhanced_desc: '이전' } },
    simulated_curios: { 21: { id: '21', icon: 'icon/curio/test.png' } },
    simulated_events: { 31: { id: '31', image: 'image/simulated_event/test.png' } },
    simulated_blocks: { 41: { id: '41', desc: '기존 설명', icon: 'icon/block/test.png' } },
  };
  const tables = {
    RogueMazeBuff: [buff(11, 2, 2, '3', 0.125), buff(12, 1, 1, '2', 0.27, 0), buff(11, 1, 2, '2', 0.15, 2)],
    RogueMiracle: [{ MiracleID: 21, MiracleDisplayID: 22, MiracleEffectDisplayID: 23 }, { MiracleID: 29 }],
    RogueMiracleDisplay: [{ MiracleDisplayID: 22, MiracleName: '4', MiracleBGDesc: '6' }],
    RogueMiracleEffect: [{ MiracleEffectID: 23, MiracleDesc: '5', ParamList: [{ Value: 1.25 }] }],
    RogueTalkNameConfig: [{ TalkNameID: 31, Name: '7', SubName: '8', ImageID: 32 }],
    RogueImage: [{ ImageID: 32, ImagePath: 'SpriteOutput/sample.png' }],
    RogueDLCBlockType: [41, 42].map(BlockTypeID => ({
      BlockTypeID, BlockIntroID: 49, BlockTypeNameID: '9', BlockTypeChessBoardColor: '#ffffff',
    })),
    RogueDLCBlockIntro: [{ BlockIntroID: 49, BlockIntroDesc: '10' }],
  };
  return { base, tables, convert: () => convertSimulated({ base, excel: async key => tables[key], text }) };
}

test('public blessings group by level, retain zero values and are searchable by ID and Korean name', async () => {
  const { base, tables, convert } = fixture();
  const before = structuredClone({ base, tables });
  const { simulated_blessings: results } = await convert();
  assert.deepEqual({ base, tables }, before);
  assert.deepEqual(results[11], {
    id: '11', name: '새로운 축복', desc: '증가 15%\n횟수 2', enhanced_desc: '증가 12.5%',
  });
  assert.equal(searchPublicData(results, 'blessings', '새로운').total, 2);
  assert.deepEqual(searchPublicData(results, 'blessings', '12').items, [
    { id: '12', name: '새로운 축복', desc: '증가 27%\n횟수 0', enhanced_desc: '' },
  ]);
});

test('curios, events and blocks use their own linked IDs and preserve existing asset references', async () => {
  const { convert } = fixture();
  const { simulated_curios: curios, simulated_events: events, simulated_blocks: blocks } = await convert();
  assert.deepEqual(curios, {
    21: { id: '21', name: '가상 기물', desc: '변화 1.25', bg_desc: '배경', icon: 'icon/curio/test.png' },
  });
  assert.deepEqual(events[31], { id: '31', name: '새 사건', type: '유형', image: 'image/simulated_event/test.png' });
  assert.equal(blocks[41].desc, '기존 설명');
  assert.equal(blocks[41].icon, 'icon/block/test.png');
  assert.equal(blocks[42].desc, '구역 설명');
  assert.equal(blocks[42].icon, '');
});

test('known blank entries and higher levels do not replace valid display text', async () => {
  const { tables, base, convert } = fixture();
  base.simulated_blessings[13] = { id: '13', name: '', desc: '', enhanced_desc: '' };
  base.simulated_blocks[43] = { id: '43', name: '', desc: '', icon: null };
  tables.RogueDLCBlockType.push({ BlockTypeID: 43 });
  tables.RogueMazeBuff.push({ ...buff(13, 1, 1, 'missing'), BuffName: 'missing' });
  for (const r of tables.RogueMazeBuff.filter(row => row.ID === 11)) r.LvMax = 3;
  tables.RogueMazeBuff.push(buff(11, undefined, 3, '2', 0.1, 1), buff(11, 3, 3, '2', 0.7, 3));
  const result = await convert();
  assert.deepEqual(result.simulated_blocks[43], base.simulated_blocks[43]);
  assert.deepEqual(result.simulated_blessings[13], base.simulated_blessings[13]);
  assert.equal(result.simulated_blessings[11].enhanced_desc, '증가 12.5%');
});

test('incomplete levels, missing terms or parameters and duplicate IDs cannot overwrite prior data', async () => {
  for (const change of [
    t => t.RogueMazeBuff.shift(),
    t => t.RogueMazeBuff.push(t.RogueMazeBuff[0]),
    t => { t.RogueMazeBuff[0].BuffDesc = 'missing'; },
    t => { t.RogueMazeBuff[1].ParamList.pop(); },
    t => { t.RogueMiracle[0].MiracleEffectDisplayID = 99; },
    t => { t.RogueTalkNameConfig[0].ImageID = 99; },
    t => t.RogueImage.push(t.RogueImage[0]),
    t => { t.RogueDLCBlockType[1].BlockIntroID = 99; },
  ]) {
    const { tables, convert } = fixture();
    change(tables);
    await assert.rejects(convert, /시뮬레이션 우주/);
  }
  const missing = fixture();
  missing.base.simulated_events[88] = { id: '88', name: '사라진 사건' };
  await assert.rejects(missing.convert, /simulated_events 88/);
});
