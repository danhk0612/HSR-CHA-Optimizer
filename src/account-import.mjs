import { mkdir, readFile, writeFile, rename, rm, copyFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve, join } from 'node:path';
import { validateScannerData } from './scanner-data.mjs';
import { loadGameData } from './account-files.mjs';
import { buildFullAccountReport } from './full-account-export.mjs';
import { exportPurpose } from './purpose-export.mjs';
import { buildInventoryCatalog } from './inventory-explorer.mjs';

const labels = { characters: '캐릭터', light_cones: '광추', relics: '유물', materials: '재료' };
const uint = n => Number.isSafeInteger(n) && n >= 0 && n <= 4294967295;
const id = x => (typeof x === 'string' || typeof x === 'number') && /^[1-9]\d*$/.test(x);
const object = x => x && typeof x === 'object' && !Array.isArray(x);

export function checkSnapshot(data, game, previous, automatic) {
  const missing = Object.keys(labels).filter(k => (automatic || k !== 'materials') && !Array.isArray(data[k]));
  if (missing.length) throw Error('부분 자료입니다. 누락된 목록 • ' + missing.map(k => labels[k]).join(', '));
  const uid = data.metadata?.uid;
  if (uid != null && uid !== '' && !id(uid)) throw Error('계정 식별 정보가 올바르지 않습니다.');
  if (automatic) {
    if (data.source !== 'reliquary_archiver' || !['0.20.0','0.20.0-lineups.1'].includes(data.build) ||
        data.filters || data.metadata?.filters || data.partial || data.metadata?.partial)
      throw Error('지원하는 전체 수집 결과가 아닙니다.');
    if (!id(uid) || (previous && String(previous.metadata?.uid) !== String(uid)))
      throw Error('계정이 다르거나 확인되지 않습니다. 계정 전환은 파일 가져오기를 이용하세요.');
    if (!uint(data.gacha?.stellar_jade) || !uint(data.gacha?.oneric_shards))
      throw Error('성옥 또는 오래된 꿈의 수량이 누락되었거나 올바르지 않습니다.');
    for (const k of Object.keys(labels)) {
      const before = previous?.[k]?.length;
      if (before && data[k].length < before * 0.7)
        throw Error(labels[k] + ' 수량 급감 (' + before + ' → ' + data[k].length + '). 이전 자료를 유지합니다. 확인 후 다시 수집하세요.');
    }
  }
  for (const [k,label] of Object.entries(labels)) {
    for (const x of data[k] ?? []) {
      if (!object(x) || (x.name != null && typeof x.name !== 'string') || !id(k === 'relics' ? x.set_id : x.id) ||
          (k === 'materials' && !uint(x.count)) ||
          (k === 'relics' && (!['Head','Hands','Body','Feet','Planar Sphere','Link Rope'].includes(x.slot) ||
            !Array.isArray(x.substats) || x.substats.some(s => !s?.key || !Number.isFinite(s.value)))))
        throw Error(label + ' 항목 형식이 올바르지 않습니다.');
      if (!automatic || k === 'materials') continue;
      if (!uint(x.level) || x.level > (k === 'relics' ? 15 : 80) ||
          (k !== 'relics' && (!uint(x.ascension) || x.ascension > 6 || !x.level)) ||
          (k !== 'characters' && (typeof x.location !== 'string' || !id(x._uid))) ||
          (k === 'characters' && (!uint(x.eidolon) || x.eidolon > 6 || !object(x.skills) ||
            !['basic','skill','ult','talent'].every(key => uint(x.skills[key])) || !object(x.traces))) ||
          (k === 'light_cones' && (!uint(x.superimposition) || !x.superimposition || x.superimposition > 5)) ||
          (k === 'relics' && (!x.mainstat || !uint(x.rarity) || !x.rarity || x.rarity > 5)))
        throw Error(label + '의 육성 또는 장착 정보가 불완전합니다.');
    }
  }
  const report = buildFullAccountReport(data, game.tables, game.manifest);
  const catalog = buildInventoryCatalog(report);
  const keys = catalog.rows.map(r => r.key);
  if (keys.length) {
    const result = JSON.parse(exportPurpose(report, game.tables, { purpose:'all', format:'compact' }).text);
    if (result.relics.length + result.ornaments.length !== data.relics.length ||
        result.characters.length !== data.characters.length || result.lightCones.length !== data.light_cones.length ||
        (result.resources.materials?.length ?? 0) !== (data.materials?.length ?? 0))
      throw Error('출력 수량 불일치');
  }
  const a = report.audit;
  if (automatic && (a.duplicatedCharacterIds.length || a.unknownLightConeLocationKeys.length ||
      a.unknownRelicLocationKeys.length || new Set(data.materials.map(x => String(x.id))).size !== data.materials.length ||
      report.characters.some(c => c.equippedLightConeKeys.length > 1 ||
        new Set(c.equippedRelicKeys.map(key => report.relics[Number(key.split(':')[1])].raw.slot)).size !== c.equippedRelicKeys.length)))
    throw Error('장착 관계 또는 중복 항목을 확인하세요.');
  return catalog.counts;
}

async function optional(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
}

export async function importAccountArchive(input, root = process.cwd(), { automatic, cli, signal } = {}) {
  const text = await readFile(resolve(input), 'utf8');
  let data;
  try { data = JSON.parse(text); }
  catch { throw Error('JSON 파일이 잘렸거나 형식이 올바르지 않습니다.'); }
  validateScannerData(data);
  const directory = resolve(root, '.local-data', 'account');
  const importedAt = new Date().toISOString();
  const info = { importedAt, source:data.source, version:data.version, automatic:!!automatic };
  const files = ['scanner.json','import.json'].map(name => {
    const path = join(directory, name);
    const temp = path + '.' + randomUUID();
    return { path, temp, backup:temp + '.bak' };
  });
  await mkdir(directory, { recursive:true });
  let counts;
  try {
    for (const [i,f] of files.entries()) {
      await writeFile(f.temp, JSON.stringify(i ? info : data, null, 2));
      try { await copyFile(f.path, f.backup); f.existed = true; }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    if (!cli) {
      const snapshot = await optional(files[0].temp);
      counts = checkSnapshot(snapshot, await loadGameData(root), await optional(files[0].backup), automatic);
    }
    if ((await optional(files[1].temp)).importedAt !== importedAt) throw Error('가져오기 시각 검증 실패');
    for (const f of files) {
      signal?.throwIfAborted();
      await rename(f.temp, f.path);
      f.changed = true;
    }
    signal?.throwIfAborted();
  } catch (e) {
    for (const f of files.reverse()) if (f.changed) {
      if (f.existed) {
        f.keep = true;
        await rename(f.backup, f.path);
      } else await rm(f.path);
    }
    throw e;
  } finally {
    for (const f of files) {
      await rm(f.temp, { force:true }).catch(() => {});
      if (!f.keep) await rm(f.backup, { force:true }).catch(() => {});
    }
  }
  return { ...info, counts, directory, characters:data.characters?.length ?? null,
    lightCones:data.light_cones?.length ?? null, relics:data.relics?.length ?? null };
}
