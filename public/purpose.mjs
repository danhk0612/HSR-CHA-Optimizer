export function atMaxLevel(row) {
  if (row.group==='characters'||row.group==='lightCones') return row.level===80;
  return ['relics','ornaments'].includes(row.group) && [2,3,4,5].includes(row.rarity) &&
    row.level===3*row.rarity;
}

export function matchesQuick(row, filters) {
  const f=filters?.[row.group];
  if (!f || row.group==='materials') return true;
  return (!f[5]&&!f[4] || row.rarity===5&&f[5] || row.rarity===4&&f[4]) &&
    (!f.max || atMaxLevel(row));
}

// Shared by the renderer and the export service. Keys are valid for one scan only.
export function resolveSelection(catalog, request) {
  const { purpose = 'direct', keys = [], limited, spare } = request;
  if (purpose === 'direct') return request;
  const funds = purpose === 'gacha' || purpose === 'all';
  const targets = new Set(keys);
  const selected = new Set();
  const available = catalog.rows.filter(row=>matchesQuick(row,request.quick));
  const roster = available.filter(row => row.group === 'characters' &&
    (funds || (!limited && ['party','cones'].includes(purpose)) || targets.has(row.key)));
  for (const row of roster) {
    selected.add(row.key);
    if (['detail','party','compare'].includes(purpose))
      for (const key of row.equipment) selected.add(key);
  }
  for (const row of available) {
    if (purpose === 'all' || (['cones','gacha'].includes(purpose) && row.group === 'lightCones') ||
        (purpose === 'gacha' && row.currency) ||
        (purpose === 'compare' && roster.length && spare && ['relics','ornaments'].includes(row.group) &&
          (spare === 'all' || row.equipped === 'unequipped'))) selected.add(row.key);
  }
  // Keep the original selection order, including attached equipment.
  const allowed = new Set(available.map(r=>r.key));
  return { ...request, keys:[...selected].filter(key=>allowed.has(key)), orderKeys:undefined, includeGacha:funds, includeWarp:funds,
    includeReference:purpose !== 'gacha', includeSupplemental:true, includeMaterials:true };
}

export function selectedLineups(lineups, keys) {
  const result = { ...lineups };
  for (const kind of ['teams','presets']) {
    result[kind] = lineups[kind]?.map(t=>({ ...t, members:t.members.map(m=>
      m.status==='owned' && !keys.has(m.key)
        ? { slot:m.slot, status:'excluded', key:null, characterId:null } : m) })) ?? null;
  }
  return result;
}
