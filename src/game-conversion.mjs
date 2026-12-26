import { RAW, ENKA, rawFile } from './game-sources.mjs';
import { parseExcel, createTextLookup } from './game-text.mjs';
import { convertCharacters } from './game-characters.mjs';
import { convertEquipment } from './game-equipment.mjs';
import { convertItems } from './game-items.mjs';
import { convertSimulated } from './game-simulated.mjs';
import { checkEnka, checkEnkaRoster, validateTables } from './game-validation.mjs';

async function koreanText(commit, request) {
  const names = ['TextMapMainKR','TextMapKR_0','TextMapKR_1'];
  const maps = [];
  // The two large Korean dictionaries are read sequentially to bound peak memory.
  for (const name of names) {
    const body = await rawFile(RAW, commit, 'TextMap/' + name + '.json', request, 96);
    const map = JSON.parse(body);
    if (!map || !Object.keys(map).length) throw Error('한국어 원문 누락 · ' + name);
    maps.push(map);
  }
  return createTextLookup(maps);
}

async function enkaIndex(commit, request) {
  return Object.fromEntries(await Promise.all(['avatars','weapons','relics','hsr'].map(async name => {
    const body = await rawFile(ENKA, commit, 'store/hsr/' + name + '.json', request);
    return [name, JSON.parse(body)];
  })));
}

export async function convertGameData(plan, base, request, progress) {
  const {raw, enka} = plan;
  const controller = new AbortController();
  const fetchFile = (url, options) => request(url, {...options,
    signal:AbortSignal.any([controller.signal, options.signal])});
  const excludedSets = [];
  const roster = new Map();
  async function excel(name) {
    if (roster.has(name)) return roster.get(name);
    const body = await rawFile(RAW, raw.commit, 'ExcelOutput/' + name + '.json', fetchFile, 48);
    const rows = parseExcel(body);
    if (!rows.length || rows.some(x => !x || typeof x !== 'object' || Array.isArray(x)))
      throw Error('게임 원본 표가 비어 있거나 손상되었습니다. ' + name);
    return rows;
  }
  try {
    let reference;
    if (enka.version === null) {
      progress({phase:'버전 미표기 Enka 자료의 캐릭터·광추 목록을 먼저 대조하는 중'});
      reference = await enkaIndex(enka.commit, fetchFile);
      for (const key of ['AvatarConfig','AvatarConfigLD','EquipmentConfig'])
        roster.set(key, await excel(key));
      checkEnkaRoster([...roster.get('AvatarConfig'), ...roster.get('AvatarConfigLD')],
        roster.get('EquipmentConfig'), reference);
    }
    progress({phase:'게임 ' + raw.version + ' 한국어 원문을 받는 중'});
    const text = await koreanText(raw.commit, fetchFile);
    const context = {excel, text, base, excludedSets};
    progress({phase:'캐릭터·장비·품목 자료를 변환하는 중'});
    const [characters, equipment, items, simulated] = await Promise.all([
      convertCharacters(context), convertEquipment(context), convertItems(context), convertSimulated(context),
    ]);
    const data = {...characters, ...equipment, ...items, ...simulated};
    validateTables(data);
    progress({phase:'Enka의 캐릭터·장비·승급 자료와 대조하는 중'});
    checkEnka(data, reference ?? await enkaIndex(enka.commit, fetchFile), excludedSets);
    return {data, excludedSets};
  } finally {
    controller.abort();
  }
}
