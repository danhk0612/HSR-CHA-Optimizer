import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { WARP_POOLS } from './warp-state.mjs';

const pools = new Map([
  ['11','character'], ['12','lightCone'], ['1','standard'], ['2','departure'],
  ['21','collaborationCharacter'], ['22','collaborationLightCone'],
]);

function file(root, scanner) {
  const uid = scanner.metadata?.uid;
  if (!/^[1-9]\d+$/.test(uid)) throw Error('계정을 확인할 수 없습니다.');
  const key = createHash('sha256').update(String(uid)).digest('hex').slice(0,16);
  return resolve(root,'.local-data','account','warp-history-' + key + '.json');
}

async function readArchive(root, scanner) {
  try {
    const archive = JSON.parse(await readFile(file(root,scanner),'utf8'));
    if (archive.version !== 1 || !Array.isArray(archive.rows) || !archive.ranges)
      throw Error('워프 기록 저장 형식을 확인하세요.');
    return archive;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

const digits = value => typeof value === 'string' && /^[1-9]\d{0,24}$/.test(value);
const newest = (a,b) => b.id.length-a.id.length || (a.id < b.id ? 1 : a.id === b.id ? 0 : -1);

export function mergeWarps(previous, data, uid, updatedAt) {
  if (!uid || String(data?.uid) !== String(uid)) throw Error('현재 계정과 워프 기록의 UID가 다릅니다.');
  if (!Array.isArray(data.result)) throw Error('워프 기록 목록이 없습니다.');
  const rows = new Map((previous?.rows ?? []).map(row=>[row.pool+':'+row.id,row]));
  const ranges = {};
  let added = 0;
  for (const pair of data.result) {
    if (!Array.isArray(pair) || pair.length !== 2 || !Array.isArray(pair[1])) throw Error('워프 기록 형식 오류');
    const [code,list] = pair;
    const pool = pools.get(code);
    if (!pool || ranges[pool]) throw Error('워프 종류가 중복되거나 지원되지 않습니다.');
    const current = new Set();
    for (const item of list) {
      if (!item || item.gacha_type !== code || !digits(item.id) || !digits(item.item_id) ||
          !digits(item.gacha_id) || !['3','4','5'].includes(item.rank_type) ||
          (item.count != null && String(item.count) !== '1') ||
          !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(item.time) ||
          !Number.isFinite(Date.parse(item.time.replace(' ','T')+'Z')))
        throw Error(WARP_POOLS[pool].name+'의 획득 기록이 올바르지 않습니다.');
      const row = { pool, id:item.id, bannerId:item.gacha_id, itemId:item.item_id,
        rarity:Number(item.rank_type), time:item.time };
      const key = pool+':'+item.id;
      const old = rows.get(key);
      if (old && JSON.stringify(old)!==JSON.stringify(row)) throw Error('같은 워프 기록의 내용이 다릅니다.');
      if (!old) added++;
      rows.set(key,row);
      current.add(item.id);
    }
    const available = [...rows.values()].filter(r=>r.pool===pool).sort(newest);
    // A rolling server window can lose old entries, never an entry inside its current prefix.
    if (available.slice(0,current.size).some(r=>!current.has(r.id)))
      throw Error(WARP_POOLS[pool].name+' 기록에 공백이 있습니다. 다시 조회하세요.');
    const oldRows = previous?.rows.filter(r=>r.pool===pool) ?? [];
    const gap = oldRows.length>0 && !oldRows.some(r=>current.has(r.id));
    ranges[pool] = { count:current.size, disconnected:gap || !!previous?.ranges[pool]?.disconnected };
  }
  if (Object.keys(ranges).length !== pools.size) throw Error('워프 6종 중 일부가 누락되었습니다.');
  if (!Object.values(ranges).some(r=>r.count)) throw Error('조회된 워프 기록이 없습니다. 기존 기록은 유지됩니다.');
  return { version:1, updatedAt, ranges, added, rows:[...rows.values()].sort(newest) };
}

// 4.7 기준 비픽업 구간. Scighost/Starward, Features/Gacha/GachaNoUp.cs.
// 배너 전환일과 확인한 기간 밖의 기록은 추정하지 않는다.
function guarantee(pool, last, tables) {
  if (!WARP_POOLS[pool].guarantee || !last) return 'unknown';
  const day = last.time.slice(0,10);
  const id = last.itemId;
  if (day < '2023-04-26' || day > '2026-12-22') return 'unknown';
  const collab = pool.startsWith('collaboration');
  if (collab && day < '2025-07-11') return 'unknown';
  const cone = pool === 'lightCone' || pool === 'collaborationLightCone';
  if ((cone ? tables.light_cones : tables.characters)?.[id]?.rarity !== 5) return 'unknown';
  if (cone) return ['23000','23002','23003','23004','23005','23012','23013'].includes(id) ? 'yes' : 'no';
  if (['1003','1004','1101','1104','1107','1209','1211'].includes(id)) return 'yes';
  if (['1006','1221','1302'].includes(id)) {
    if (day==='2026-04-21'||day==='2026-04-22') return 'unknown';
    return day>'2026-04-22' ? 'yes' : 'no';
  }
  if (['1102','1205','1208'].includes(id)) {
    if (day==='2025-04-08'||day==='2025-04-09') return 'unknown';
    if (id==='1205' && !collab && day>='2025-07-23' && day<='2025-08-12')
      return day==='2025-07-23'||day==='2025-08-12' ? 'unknown' : 'no';
    return day>'2025-04-09' ? 'yes' : 'no';
  }
  return 'no';
}

export function describeWarps(archive, tables, includeRecords=true) {
  if (!archive) return null;
  const summaries = {};
  const record = ({ itemId, rarity, time, bannerId }) => {
    const character = tables.characters?.[itemId];
    const cone = tables.light_cones?.[itemId];
    return { itemId, name:character?.name ?? cone?.name ?? null,
      kind:character?'character':cone?'lightCone':'unknown', rarity, time, bannerId };
  };
  for (const pool of pools.values()) {
    const rows = archive.rows.filter(r=>r.pool===pool);
    const range = archive.ranges[pool];
    const latest = rows.slice(0,range.count);
    const index = latest.findIndex(r=>r.rarity===5);
    const known = index>=0 && index<WARP_POOLS[pool].maxPity && pool!=='departure';
    summaries[pool] = { count:rows.length, latestQueryCount:range.count, possibleGap:range.disconnected,
      pity:known ? index : null, guarantee:guarantee(pool,known?latest[index]:null,tables),
      recentFiveStars:rows.filter(r=>r.rarity===5).slice(0,5).map(record),
      ...(includeRecords ? { records:rows.map(record) } : {}) };
  }
  return { source:'StarRailWarpExport 0.3.2', updatedAt:archive.updatedAt, count:archive.rows.length,
    coverage:'서버 조회 기간 이전과 최근 미반영 기록은 누락될 수 있습니다. 최신 조회 내 5성 이후만 집계합니다.',
    guaranteeBasis:'4.7 비픽업 기간 기준 추정', pools:summaries };
}

export async function readWarpHistory(root, data, includeRecords=true) {
  if (!data.scanner.metadata?.uid) return null;
  return describeWarps(await readArchive(root,data.scanner),data.tables,includeRecords);
}

export async function saveWarpHistory(root, scanner, data, signal) {
  const path = file(root,scanner);
  const previous = await readArchive(root,scanner);
  const archive = mergeWarps(previous,data,scanner.metadata.uid,new Date().toISOString());
  const temp = path+'.'+randomUUID()+'.tmp';
  try {
    await writeFile(temp,JSON.stringify(archive),{ flag:'wx' });
    signal.throwIfAborted();
    await rename(temp,path);
    return { added:archive.added, count:archive.rows.length };
  } finally { await rm(temp,{force:true}); }
}
