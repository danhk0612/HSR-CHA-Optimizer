// TextMap has decimal unsigned 64-bit keys. Numeric Hash tokens must never round
// through a JS Number, including on Node 20 where JSON.parse lacks context.source.
export function parseExcel(body) {
  const rows = JSON.parse(body.replace(/("Hash"\s*:\s*)(-?\d+)(?=\s*[,}])/g, '$1"$2"'));
  if (!Array.isArray(rows)) throw Error('게임 원본 표의 형식이 변경되었습니다.');
  return rows;
}

// Some configuration fields (e.g. AvatarRankName_*) are text IDs instead of hashes.
// XXH64, UTF-8, seed 0. See github.com/Cyan4973/xxHash/blob/dev/doc/xxhash_spec.md.
const p1 = 11400714785074694791n, p2 = 14029467366897019727n;
const p3 = 1609587929392839161n, p4 = 9650029242287828579n, p5 = 2870177450012600261n;
const u64 = value => BigInt.asUintN(64, value);
const rotate = (value, bits) => u64(value << bits) | (value >> (64n - bits));
const round = (state, input) => u64(rotate(u64(state + input * p2), 31n) * p1);

export function textKey(id) {
  const bytes = Buffer.from(id, 'utf8');
  let i = 0, h = p5;
  if (bytes.length >= 32) {
    const lanes = [u64(p1 + p2), p2, 0n, u64(-p1)];
    while (i + 32 <= bytes.length) {
      for (let lane = 0; lane < 4; lane++, i += 8)
        lanes[lane] = round(lanes[lane], bytes.readBigUInt64LE(i));
    }
    h = u64(rotate(lanes[0], 1n) + rotate(lanes[1], 7n) + rotate(lanes[2], 12n) + rotate(lanes[3], 18n));
    for (const lane of lanes) h = u64((h ^ round(0n, lane)) * p1 + p4);
  }
  h = u64(h + BigInt(bytes.length));
  for (; i + 8 <= bytes.length; i += 8)
    h = u64(rotate(h ^ round(0n, bytes.readBigUInt64LE(i)), 27n) * p1 + p4);
  if (i + 4 <= bytes.length) {
    h = u64(rotate(h ^ u64(BigInt(bytes.readUInt32LE(i)) * p1), 23n) * p2 + p3);
    i += 4;
  }
  for (; i < bytes.length; i++) h = u64(rotate(h ^ u64(BigInt(bytes[i]) * p5), 11n) * p1);
  h = u64((h ^ (h >> 33n)) * p2);
  h = u64((h ^ (h >> 29n)) * p3);
  return (h ^ (h >> 32n)).toString();
}

export function cleanText(value) {
  return value.replace(/\u00a0/g, ' ').replace(/\\n/g, '\n')
    .replace(/<\/?[a-z][^<>]*>/gi, '').trim();
}

export function createTextLookup(maps) {
  if (!maps.length || maps.some(m => !m || typeof m !== 'object' || Array.isArray(m)))
    throw Error('한국어 TextMap 형식이 올바르지 않습니다.');
  const cache = new Map();
  return ref => {
    if (ref === '') return '';
    const id = ref && typeof ref === 'object' ? ref.Hash : ref;
    if (id == null || (typeof id !== 'string' && !Number.isSafeInteger(id))) return null;
    const raw = String(id);
    if (cache.has(raw)) return cache.get(raw);
    const key = /^-?\d+$/.test(raw) ? raw : textKey(raw);
    let result = null;
    for (const map of maps) {
      const hit = map[key];
      if (typeof hit !== 'string' || hit === '') continue;
      const value = cleanText(hit);
      if (result !== null && result !== value) throw Error('한국어 TextMap의 동일 키 내용이 다릅니다.');
      result = value;
    }
    cache.set(raw, result);
    return result;
  };
}
