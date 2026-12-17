const index = n => Number.isSafeInteger(n) && n >= 0;

// Only explicit slot numbers and character IDs are evidence of a position.
export function normalizeLineups(raw, roster) {
  const ids = new Map();
  for (const c of roster) {
    const id = String(c.id);
    ids.set(id, ids.has(id) ? null : c.key);
  }
  const time = raw?.capturedAt;
  const result = { capturedAt: null, activeIndex: null, coverage: {}, teams: null, presets: null };
  for (const kind of ['teams','presets']) {
    const scope = raw?.coverage?.[kind];
    result.coverage[kind] = 'unknown';
    if (!['partial','complete'].includes(scope) || !Array.isArray(raw[kind])) continue;
    const list = [], seen = new Set(), invalid = new Set();
    let broken = false;
    for (const t of raw[kind]) {
      if (!index(t?.index) || !Array.isArray(t.members) || seen.has(t.index)) {
        broken = true;
        if (index(t?.index)) invalid.add(t.index);
        continue;
      }
      seen.add(t.index);
      const slots = new Set(), members = [];
      for (const m of t.members) {
        if (!index(m?.slot) || slots.has(m.slot)) {
          invalid.add(t.index);
          break;
        }
        slots.add(m.slot);
        const id = typeof m.characterId === 'string' || index(m.characterId) ? String(m.characterId) : '';
        const characterId = /^[1-9]\d*$/.test(id) ? id : null;
        const key = m.status === 'owned' ? ids.get(characterId) : null;
        const status = key ? 'owned' : ['empty','guest','excluded'].includes(m.status) ? m.status : 'unresolved';
        members.push({ slot:m.slot, status, key:key ?? null,
          characterId:['empty','excluded'].includes(status) ? null : characterId });
      }
      members.sort((a,b)=>a.slot-b.slot);
      const leader = members.some(m=>m.slot===t.leaderSlot && m.status!=='empty');
      if (t.leaderSlot != null && !leader) broken = true;
      list.push({ index:t.index, name:typeof t.name==='string' ? t.name : null,
        leaderSlot:leader ? t.leaderSlot : null, members });
    }
    result[kind] = list.filter(t=>!invalid.has(t.index));
    result.coverage[kind] = broken || invalid.size ? 'partial' : scope;
  }
  if (result.teams?.some(t=>t.index===raw.activeIndex)) result.activeIndex = raw.activeIndex;
  if ((result.teams || result.presets) && typeof time==='string' && Number.isFinite(Date.parse(time)))
    result.capturedAt = new Date(time).toISOString();
  return result;
}
