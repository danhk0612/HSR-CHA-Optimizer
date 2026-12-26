import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { restoreGameData, currentGameManifest, previousGameVersion, syncGameData, syncIfNewer } from '../src/sync-core.mjs';
import { readLatestGameChangeReport } from '../src/game-changes.mjs';
import { chooseGame } from '../src/game-compatibility.mjs';
import { updateService } from '../src/update-service.mjs';
import { STAR, RAW, ENKA } from '../src/game-sources.mjs';
import { feed, gameSource, gameTables, response } from './game-fixture.mjs';

const hash = '16804121112131415161'; // Deliberately larger than Number.MAX_SAFE_INTEGER.
const sha = letter => letter.repeat(40);
const seven = row => Array.from({ length:7 }, (_, level) => row(level));
const one = { Value:1 };
const item = ID => ({ ID, ItemName:'1', Rarity:'Rare', ItemMainType:'Material', ItemSubType:'Material' });

// One record per required linked table, plus one LD character and one empty set.
function rawTables() {
  const baseType = { Release:true, AvatarBaseType:'Test', MaxPromotion:6 };
  const skill = SkillID => ({ SkillID, Level:1, MaxLevel:1, SkillName:'1', SkillTag:'1',
    SkillTypeDesc:'1', AttackType:'Normal', SkillEffect:'SingleAttack', SkillDesc:'1',
    ParamList:[one], SimpleParamList:[] });
  const rank = RankID => ({ RankID, Rank:1, Name:'1', Desc:'1', Param:[], SkillAddLevelList:{}, UnlockCost:[] });
  const affix = { AffixID:1, Property:'HPDelta', BaseValue:one };
  const raw = {
    AvatarConfigEnhanced:[{ AvatarID:9101, EnhancedID:1, RankIDList:[9301], SkillList:[9301] }],
    AvatarServantConfig:[{ ServantID:94, HPSkill:9101, SkillIDList:[9401] }],
    AvatarServantSkillConfig:[{ ...skill(9401), AttackType:'Servant' }],
    EquipmentConfig:[{ ...baseType, EquipmentID:9201, SkillID:9201, EquipmentName:'3',
      MaxRank:5, Rarity:'CombatPowerLightconeRarity5' }],
    ItemConfigEquipment:[{ ID:9201, ItemName:'3', ItemBGDesc:'1' }],
    EquipmentPromotionConfig:seven(Promotion => ({ Promotion, EquipmentID:9201, BaseHP:one, BaseHPAdd:one,
      BaseAttack:one, BaseAttackAdd:one, BaseDefence:one, BaseDefenceAdd:one,
      PromotionCostList:Promotion < 6 ? [{ ItemID:101, ItemNum:1 }] : [] })),
    EquipmentSkillConfig:[1,2,3,4,5].map(Level => ({
      Level, SkillID:9201, SkillName:'1', SkillDesc:'1', ParamList:[], AbilityProperty:[],
    })),
    RelicSetConfig:[4,5].map(SetID => ({ SetID, Release:true, SetName:'4', SetSkillList:[2,4] })),
    RelicSetSkillConfig:[4,5].flatMap(SetID => [2,4].map(RequireNum => ({
      SetID, RequireNum, AbilityName:'', AbilityParamList:[], PropertyList:[], SkillDesc:SetID === 4 ? '1' : '999',
    }))),
    RelicConfig:[4,5].map(SetID => ({ SetID, ID:SetID * 10 + 1, Type:'HEAD', Rarity:'CombatPowerRelicRarity5',
      MaxLevel:15, MainAffixGroup:51, SubAffixGroup:5 })),
    ItemConfigRelic:[{ ID:41, ItemName:'1' }, { ID:51, ItemName:'1' }],
    RelicMainAffixConfig:[{ ...affix, GroupID:51, LevelAdd:one }],
    RelicSubAffixConfig:[{ ...affix, GroupID:5, StepValue:one, StepNum:2 }],
    ItemConfig:[item(101),item(102)], ItemConfigAvatarRank:[item(201)], ItemConfigAvatarRankLD:[item(202)],
    ItemConfigBook:[item(203)], ItemConfigDisk:[item(204)], ItemComefrom:[{ ID:101, Desc:'1' }],
    AvatarBaseType:[{ ID:'Test', BaseTypeText:'1', FirstWordText:'Test' }],
    DamageType:[{ ID:'Ice', DamageTypeName:'1', Color:'#112233' }],
    AvatarPropertyConfig:[{ PropertyType:'HPDelta', PropertyName:'1', Order:1 }],
    RogueMazeBuff:[{ ID:1, Lv:1, LvMax:1, BuffName:'1', BuffDesc:'1', ParamList:[] }],
    RogueMiracle:[{ MiracleID:1, MiracleDisplayID:1, MiracleEffectDisplayID:1 }],
    RogueMiracleDisplay:[{ MiracleDisplayID:1, MiracleName:'1' }],
    RogueMiracleEffect:[{ MiracleEffectID:1, MiracleDesc:'1', ParamList:[] }],
    RogueTalkNameConfig:[{ TalkNameID:1, Name:'1', SubName:'1', ImageID:1 }],
    RogueImage:[{ ImageID:1, ImagePath:'sprite.png' }],
    RogueDLCBlockType:[{ BlockTypeID:1, BlockIntroID:1, BlockTypeNameID:'1', BlockTypeChessBoardColor:'#ffffff' }],
    RogueDLCBlockIntro:[{ BlockIntroID:1, BlockIntroDesc:'1' }],
  };
  for (const [id, suffix] of [[9101,''],[9102,'LD']]) {
    raw['AvatarConfig' + suffix] = [{ ...baseType, AvatarID:id, AvatarName:{ Hash:suffix ? hash : '2' },
      AvatarVOTag:'test', DamageType:'Ice', Rarity:'CombatPowerAvatarRarityType5', MaxRank:1,
      RankIDList:[id], SkillList:[id] }];
    raw['AvatarSkillConfig' + suffix] = [skill(id)];
    raw['AvatarRankConfig' + suffix] = [rank(id)];
    raw['AvatarSkillTreeConfig' + suffix] = [{ AvatarID:id, PointID:id, PointType:2, Level:1, MaxLevel:1,
      AnchorType:'Point01', PrePoint:[], LevelUpSkillID:[id], PointName:'', PointDesc:'',
      ParamList:[], MaterialList:[], StatusAddList:[] }];
    raw['AvatarPromotionConfig' + suffix] = seven(Promotion => ({ AvatarID:id, Promotion, PromotionCostList:[],
      HPBase:{ Value:10+Promotion }, HPAdd:one, AttackBase:one, AttackAdd:one, DefenceBase:one, DefenceAdd:one,
      SpeedBase:one, BaseAggro:one, CriticalChance:one, CriticalDamage:one }));
  }
  raw.AvatarSkillConfig.push(skill(9301));
  raw.AvatarRankConfig.push(rank(9301));
  return raw;
}

function upstream() {
  const base = gameTables();
  for (const key of Object.keys(base).filter(k => k.startsWith('simulated_')))
    base[key] = { 1:{ id:'1', name:'기존 자료' } };
  const primary = gameSource('4.7.0', { data:base });
  const actor = Hash => ({ AvatarName:{ Hash }, AvatarBaseType:'Test', Rarity:5, Element:'Ice',
    Promotion:seven(level => ({ HPBase:10+level, HPAdd:1, AttackBase:1, AttackAdd:1,
      DefenceBase:1, DefenceAdd:1, SpeedBase:1 })) });
  const relic = SetID => ({ SetID, Type:'HEAD', Rarity:5, MainAffixGroup:51, SubAffixGroup:5 });
  const enka = {
    avatars:{ 9101:actor('2'), 9102:actor(hash) },
    weapons:{ 9201:{ EquipmentName:{ Hash:'3' }, AvatarBaseType:'Test', Rarity:5,
      Promotion:seven(() => ({ BaseHP:1, BaseHPAdd:1, BaseAttack:1, BaseAttackAdd:1, BaseDefence:1, BaseDefenceAdd:1 })) } },
    relics:{ Sets:{ 4:{ Name:'4' }, 5:{ Name:'5' } }, Items:{ 41:relic(4), 51:relic(5) } },
    hsr:{ ko:{ 2:'기존 캐릭터', 3:'가상 광추', 4:'가상 세트', [hash]:'추가 캐릭터' } },
  };
  const maps = {
    TextMapMainKR:{ 1:'변환 결과', 6:'수정된 설명' }, TextMapKR_0:{ 2:'기존 캐릭터', 3:'가상 광추', 4:'가상 세트' },
    TextMapKR_1:{ [hash]:'추가\u00a0캐릭터' },
  };
  const raw = rawTables();
  const state = { calls:[], raw, enka, revision:sha('b'), indexRevision:sha('c'), rawVersion:'4.8.0', enkaVersion:'4.8.0' };
  state.request = async url => {
    state.calls.push(url);
    if (url.includes('/' + STAR + '/')) return primary(url);
    if (url.endsWith('.atom') && url.includes('/' + RAW + '/'))
      return response(feed(RAW, [['OSBETAWin4.8.0_D1_A1_L1',sha('f')], ['OSPRODWin'+state.rawVersion+'_D1_A1_L1',state.revision]]));
    if (url.endsWith('.atom') && url.includes('/' + ENKA + '/'))
      return response(feed(ENKA, [['HSR ' + state.enkaVersion,state.indexRevision]]));
    const file = url.split('/').pop().replace(/\.json$/, '');
    const pinned = 'https://raw.githubusercontent.com/';
    if (url.startsWith(pinned + ENKA + '/' + state.indexRevision + '/store/hsr/')) return response(enka[file]);
    if (url.startsWith(pinned + RAW + '/' + state.revision + '/TextMap/')) return response(maps[file]);
    if (url.startsWith(pinned + RAW + '/' + state.revision + '/ExcelOutput/')) {
      assert.ok(Object.hasOwn(raw, file), file);
      // Send a numeric JSON token so the actual parser must preserve all digits.
      return response(JSON.stringify(raw[file]).replace('"' + hash + '"', hash));
    }
    throw Error('Unexpected test URL ' + url);
  };
  return state;
}

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), '게임 변환-'));
  t.after(() => rm(root, { recursive:true, force:true, maxRetries:3 }));
  return { root, dir:join(root, '.local-data', 'game'), source:upstream() };
}

// Compare the pointer, current and prior tables, backup and change history byte-for-byte.
async function snapshot(dir) {
  const tree = {};
  for (const entry of await readdir(dir, { withFileTypes:true })) {
    const path = join(dir, entry.name);
    tree[entry.name] = entry.isDirectory() ? await snapshot(path) : await readFile(path);
  }
  return tree;
}

test('only matched production data upgrades a pinned StarRailRes database, then auto-sync skips payloads', async t => {
  const { root, dir, source } = await setup(t);
  const first = await syncGameData(root, undefined, source.request, '4.7.0');
  assert.equal(first.provider, 'StarRailRes');
  assert.equal(first.version, '4.7.0');
  const before = await snapshot(dir);
  source.enkaVersion = '4.7.0';
  source.calls.length = 0;
  const pending = await syncIfNewer(root, source.request, '4.8.0');
  assert.equal(pending.changed, false);
  assert.match(pending.notice, /Enka/);
  assert.ok(source.calls.every(url => url.endsWith('.atom') || url.endsWith('/info.json')));
  assert.deepEqual(await snapshot(dir), before);

  source.enkaVersion = '4.8.0';
  source.enka.avatars[9102].Rarity = 4;
  await assert.rejects(syncIfNewer(root, source.request, '4.8.0'), /Enka.*characters/);
  assert.deepEqual(await snapshot(dir), before);
  source.enka.avatars[9102].Rarity = 5;
  source.calls.length = 0;
  const upgrade = await syncIfNewer(root, source.request, '4.8.0');
  assert.equal(upgrade.changed, true);
  assert.equal(upgrade.version, '4.8.0');
  assert.ok(!source.calls.some(url => url.includes('/index_min/')));
  const manifest = await currentGameManifest(root);
  assert.equal(manifest.provider, 'TurnBasedGameData');
  assert.deepEqual([manifest.sources.primary.commit, manifest.sources.raw.commit, manifest.sources.enka.commit],
    [sha('a'),sha('b'),sha('c')]);
  assert.equal(manifest.sources.raw.version, manifest.sources.enka.version);
  assert.deepEqual(manifest.excludedSets, ['5']);
  assert.equal(await previousGameVersion(root), '4.7.0');
  const good = await snapshot(dir);
  assert.deepEqual(good.previous, before['4.7.0'].kr);
  const output = good['4.8.0'].kr;
  assert.equal(manifest.files.length, 20);
  const data = {};
  for (const { filename, count, sha256 } of manifest.files) {
    const body = output[filename];
    assert.equal(createHash('sha256').update(body).digest('hex'), sha256);
    data[filename] = JSON.parse(body);
    assert.equal(Object.keys(data[filename]).length, count);
  }
  assert.equal(data['characters.json'][9102].name, '추가 캐릭터');
  assert.equal(data['character_promotions.json'][9102].values[6].hp.base, 16);
  assert.deepEqual(data['characters.json'][9101].skills, ['9101','9301','9401']);
  assert.equal(data['items.json'][202].name, '변환 결과');
  assert.equal(data['simulated_blessings.json'][1].name, '변환 결과');
  assert.deepEqual(Object.keys(data['relic_sets.json']), ['4']);
  assert.deepEqual(Object.keys(data['relics.json']), ['41']);
  const report = await readLatestGameChangeReport(root);
  assert.equal(report.tables.find(x => x.filename === 'characters.json').added, 1);

  source.calls.length = 0;
  const unchanged = await syncIfNewer(root, source.request, '4.8.0');
  assert.equal(unchanged.changed, false);
  assert.equal(unchanged.version, '4.8.0');
  assert.ok(source.calls.some(url => url.includes(RAW)));
  assert.ok(source.calls.some(url => url.includes(ENKA)));
  assert.ok(source.calls.every(url => url.endsWith('.atom') || url.endsWith('/info.json')));
  assert.deepEqual(await snapshot(dir), good);
});

test('automatic and manual same-version checks keep the complete database on conflicting evidence', async t => {
  const { root, dir, source } = await setup(t);
  await syncGameData(root, undefined, source.request, '4.7.0');
  const converted = await syncGameData(root, undefined, source.request, '4.8.0');
  assert.equal(converted.version, '4.8.0');
  const good = await snapshot(dir);
  for (const [letter, change, error] of [
    ['d', s => { s.enka.avatars[9102].Promotion[6].HPBase = 99; }, /Enka.*성장표/],
    ['e', s => { s.enka.hsr.ko[hash] = '다른 이름'; }, /Enka.*characters/],
    ['3', s => { delete s.enka.weapons[9201]; }, /Enka.*light_cones/],
    ['1', s => { s.enka.relics.Items[41].MainAffixGroup = 42; }, /Enka.*relics/],
    ['2', s => { s.raw.AvatarPromotionConfigLD.pop(); }, /캐릭터 자료/],
  ]) {
    const bad = upstream();
    bad.revision = sha(letter);
    change(bad);
    await assert.rejects(syncIfNewer(root, bad.request, '4.8.0'), error);
    assert.deepEqual(await snapshot(dir), good);
  }
  // Even a change in the independent reference alone needs a fresh comparison.
  source.indexRevision = sha('4');
  source.enka.avatars[9102].Element = 'Fire';
  await assert.rejects(syncIfNewer(root, source.request, '4.8.0'), /Enka.*characters/);
  assert.deepEqual(await snapshot(dir), good);
  source.indexRevision = sha('c');
  await assert.rejects(syncGameData(root, undefined, source.request, '4.8.0'), /Enka.*characters/);
  assert.deepEqual(await snapshot(dir), good);

  // A corrected publication must still be accepted after a rejected revision.
  const fixed = upstream();
  fixed.revision = sha('5');
  fixed.raw.AvatarSkillConfigLD[0].SkillDesc = '6';
  const retry = await syncIfNewer(root, fixed.request, '4.8.0');
  assert.equal(retry.changed, true);
  const after = await snapshot(dir);
  assert.deepEqual(after.previous, good['4.8.0'].kr);
  assert.equal(JSON.parse(after['4.8.0'].kr['character_skills.json'])[9102].desc, '수정된 설명');
  assert.equal((await currentGameManifest(root)).sources.raw.commit, fixed.revision);
});

test('first install reports the validated base version when the supplemental index disagrees', async t => {
  const { root, dir, source } = await setup(t);
  delete source.enka.avatars[9102];
  const result = await syncGameData(root, undefined, source.request, '4.8.0');
  assert.equal(result.version, '4.7.0');
  assert.equal(result.provider, 'StarRailRes');
  assert.match(result.notice, /StarRailRes 4\.7\.0/);
  assert.ok(source.calls.some(url => url.endsWith('/store/hsr/avatars.json')));
  assert.equal((await currentGameManifest(root)).version, '4.7.0');
  assert.ok(!(await readdir(dir)).includes('4.8.0'));
});

test('when the primary catches up it supersedes the conversion and restores without a network', async t=>{
  const {root,dir,source}=await setup(t);
  const converted=await syncGameData(root,undefined,source.request,'4.8.0');
  const data={};
  for(const {filename} of converted.files)
    data[filename.slice(0,-5)]=JSON.parse(await readFile(join(converted.target,filename),'utf8'));
  data.characters[9102].name='보완된 정식 이름';
  const star=gameSource('4.8.0',{data,timestamp:42});
  const result=await syncIfNewer(root,star,'4.8.0');
  assert.equal(result.changed,true);
  const primary=await currentGameManifest(root);
  assert.equal(primary.provider,'StarRailRes');
  assert.equal(primary.sources.enka,undefined);
  assert.equal((await syncIfNewer(root,star,'4.8.0')).changed,false);
  const before=await snapshot(dir);
  const older=gameSource('4.8.0',{data,timestamp:41});
  assert.equal((await syncIfNewer(root,older,'4.8.0')).changed,false);
  await assert.rejects(syncGameData(root,undefined,older,'4.8.0'),/오래/);
  assert.deepEqual(await snapshot(dir),before);
  const restored=await restoreGameData(root);
  assert.equal(restored.provider,'TurnBasedGameData');
  assert.equal(restored.sources.enka.version,'4.8.0');
});

test('stale Enka metadata cannot overwrite a newer same-version check', async t=>{
  const {root,dir,source}=await setup(t);
  await syncGameData(root,undefined,source.request,'4.8.0');
  const original=await snapshot(dir);
  const request=async url=>{
    if(url.includes(ENKA)&&url.endsWith('.atom'))
      return response(feed(ENKA,[['HSR 4.8.0',sha('e'),'2026-01-01T00:00:00Z']]));
    return source.request(url);
  };
  source.calls.length=0;
  assert.equal((await syncIfNewer(root,request,'4.8.0')).changed,false);
  await assert.rejects(syncGameData(root,undefined,request,'4.8.0'),/오래/);
  assert.ok(source.calls.every(url=>url.endsWith('.atom')||url.endsWith('/info.json')));
  assert.deepEqual(await snapshot(dir),original);
});

test('startup and collection follow later game releases, retain notices and honor DB restore settings',async t=>{
  const {root,source}=await setup(t);
  await writeFile(join(root,'StarRail.exe'),'');
  const install=version=>writeFile(join(root,'config.ini'),'game_version='+version);
  await install('4.7.0');
  await chooseGame(root,root);
  let primaryOffline=false;
  const progress=[];
  const app=()=>updateService(root,{},false,async url=>{
    if(![STAR,RAW,ENKA].some(repo=>url.includes('/'+repo+'/')))return {ok:false,status:503};
    if(primaryOffline&&url.includes(STAR))throw Error('offline');
    return source.request(url);
  },event=>progress.push(event));
  const client=app();
  await client.change('settings',{...(await client.status()).settings,collector:false});
  const first=await client.automatic('startup');
  assert.equal(first.db,'4.7.0');
  assert.equal(first.dbSource.provider,'StarRailRes');
  for(const [version,trigger,digit,id] of [
    ['4.8.0','beforeCollect','1',301],['4.9.0','startup','2',302],
    ['4.10.0','beforeCollect','3',303],['5.0.0','startup','4',304],
  ]){
    await install(version);
    source.rawVersion=version;
    source.enkaVersion=version;
    source.revision=sha(digit);
    source.indexRevision=sha(digit);
    source.raw.ItemConfig.push(item(id));
    const result=await app().automatic(trigger);
    assert.equal(result.db,version);
    assert.ok(result.changedDB);
    assert.equal(result.dbSource.verified,version);
    assert.equal(result.dbSource.primary,'4.7.0');
    assert.deepEqual(result.dbSource.excludedSets,['5']);
    const items=JSON.parse(await readFile(join(root,'.local-data','game',version,'kr','items.json'),'utf8'));
    assert.equal(items[id].name,'변환 결과');
    primaryOffline=true; // Later releases reuse the last healthy local baseline.
  }
  assert.ok(progress.some(x=>x.phase?.includes('Enka')));
  const active=app();
  source.enka.avatars[9102].Rarity=3;
  source.indexRevision=sha('e');
  const failure=await active.automatic('beforeCollect');
  assert.ok(!failure.changedDB);
  assert.match(failure.dbNotice,/Enka 대조 실패/);
  assert.equal(failure.db,'5.0.0');
  await assert.rejects(active.syncGame(),/Enka 대조 실패/);
  assert.match((await active.status()).dbNotice,/Enka 대조 실패/);
  source.enka.avatars[9102].Rarity=5;
  const fixed=await active.syncGame();
  assert.equal(fixed.version,'5.0.0');
  assert.equal((await active.status()).dbNotice,'');
  const restored=await active.change('restoreDB');
  assert.equal(restored.db,'4.10.0');
  assert.equal(restored.settings.gameData,false);
  source.calls.length=0;
  const paused=await app().automatic('startup');
  assert.equal(paused.db,'4.10.0');
  assert.equal(paused.online,'5.0.0');
  assert.ok(!source.calls.some(url=>url.includes('/ExcelOutput/')));
});

test('an unnumbered Enka HSR publish must pass roster and full stat checks without inventing a version',async t=>{
  const {root,source,dir}=await setup(t);
  const auto='chore(hsr): update game data [automated]';
  const request=async url=>url.includes(ENKA)&&url.endsWith('.atom')
    ?response(feed(ENKA,[[auto,source.indexRevision],['HSR 4.7.0',sha('1')]]))
    :source.request(url);
  await syncGameData(root,undefined,request,'4.7.0');
  const base=await snapshot(dir);
  const row=source.enka.avatars[9102];
  delete source.enka.avatars[9102];
  await assert.rejects(syncIfNewer(root,request,'4.8.0'),/Enka ID/);
  assert.ok(!source.calls.some(url=>url.includes('/TextMap/')));
  assert.deepEqual(await snapshot(dir),base);
  source.enka.avatars[9102]=row;
  row.Promotion[0].HPBase=12;
  await assert.rejects(syncIfNewer(root,request,'4.8.0'),/Enka .*성장표/);
  assert.deepEqual(await snapshot(dir),base);
  row.Promotion[0].HPBase=10;
  source.calls.length=0;
  const result=await syncIfNewer(root,request,'4.8.0');
  assert.ok(result.changed);
  const manifest=await currentGameManifest(root);
  assert.equal(manifest.version,'4.8.0');
  assert.equal(manifest.sources.enka.version,null);
  assert.equal(manifest.sources.enka.commit,source.indexRevision);
  assert.equal(source.calls.filter(url=>url.endsWith('/AvatarConfig.json')).length,1);
  source.calls.length=0;
  assert.equal((await syncIfNewer(root,request,'4.8.0')).changed,false);
  assert.ok(source.calls.every(url=>url.endsWith('/info.json')||url.endsWith('.atom')));
});

test('if an unnumbered index disagrees the previous exact match is still usable',async t=>{
  const {root,source}=await setup(t);
  const request=async url=>{
    if(url.includes(ENKA)&&url.endsWith('.atom'))return response(feed(ENKA,[
      ['chore(hsr): update game data [automated]',sha('d')],['HSR 4.8.0',source.indexRevision],
    ]));
    if(url.includes(RAW)&&url.endsWith('.atom'))return response(feed(RAW,[
      ['OSPRODWin4.9.0_D1_A1_L1',sha('e')],['OSPRODWin4.8.0_D1_A1_L1',source.revision],
    ]));
    if(url.includes('/'+sha('d')+'/store/hsr/avatars.json'))return response({});
    return source.request(url.replace(sha('d'),source.indexRevision).replace(sha('e'),source.revision));
  };
  const result=await syncGameData(root,undefined,request,'4.9.0');
  assert.equal(result.online,'4.9.0');
  assert.equal(result.version,'4.8.0');
  assert.equal(result.sources.enka.version,'4.8.0');
  assert.match(result.notice,/Enka.*4\.8/);
});
