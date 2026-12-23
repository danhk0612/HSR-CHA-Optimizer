import { resolveSelection, selectedLineups } from '../public/purpose.mjs';
import { buildInventoryCatalog, selectInventoryForExport, formatSelectedInventory } from './inventory-explorer.mjs';
import { compareCharacterSheet } from './stat-comparison.mjs';
import { MANUAL_STAT_FIELDS } from './character-stats.mjs';

function characterEffects(characters, tables) {
  const skills = {}, ranks = {}, traces = {}, byCharacter = {};
  for (const { id } of characters) {
    const ref = tables.characters?.[id];
    if (!ref) continue;
    byCharacter[id] = { skills:ref.skills, ranks:ref.ranks, traces:ref.skill_trees };
    for (const key of ref.skill_trees ?? []) {
      const node = tables.character_skill_trees?.[key];
      if (!node) { traces[key] = null; continue; }
      const { name, desc, params, anchor, level_up_skills } = node;
      traces[key] = { name, desc, params, anchor, level_up_skills,
        properties:node.levels?.map(level => level.properties).filter(values => values?.length) };
    }
    for (const key of ref.skills ?? []) {
      const skill = tables.character_skills?.[key];
      if (!skill) { skills[key] = null; continue; }
      const { name, type, desc, params } = skill;
      skills[key] = { name, type, desc, params };
    }
    for (const key of ref.ranks ?? []) {
      const rank = tables.character_ranks?.[key];
      if (!rank) { ranks[key] = null; continue; }
      const { name, desc, level_up_skills } = rank;
      ranks[key] = { name, desc, level_up_skills };
    }
  }
  return { byCharacter, skills, ranks, traces };
}

export function exportPurpose(report, tables, request) {
  if (request.importedAt && request.importedAt !== report.metadata.importedAt)
    throw Error('계정 자료가 변경되었습니다. 다시 불러오세요.');
  const catalog = buildInventoryCatalog(report);
  const options = resolveSelection(catalog, request);
  const selected = selectInventoryForExport(report, options);
  const purpose = request.purpose ?? 'direct';
  const included = new Set(options.keys);
  const lineups = purpose === 'party' || purpose === 'all'
    ? selectedLineups(report.lineups, included) : undefined;
  if (selected.reference && (purpose !== 'direct' || options.format === 'compact'))
    selected.reference.characters = characterEffects(selected.characters, tables);
  if (options.format !== 'compact') return formatSelectedInventory(
    lineups ? {lineups,...selected} : selected, options.format);

  const explicit = new Set(lineups ? (request.keys ?? []).filter(k=>included.has(k)) : request.keys);
  const ownerKeys = new Map(report.characters.map(c => [c.id,c.key]));
  const owner = item => {
    const { characterId, status } = item.equippedBy;
    const key = status === 'owned' ? ownerKeys.get(characterId) : null;
    return { characterId, key, status:key && !included.has(key) ? 'excluded' : status };
  };
  const relic = item => {
    const { key, setId, setName, mainstatDetail, substats, previewSubstats, rerollSubstats, raw } = item;
    const { rarity, level, slot, mainstat, lock, discard } = raw;
    const stats = values => values?.map(({ displayValue, ...s }) => ({ ...s, unit:s.unit ?? 'unknown' }));
    return { key, setId, setName, resolved:item.resolved, name:item.name, rarity, level, slot, lock, discard, mainstat, mainstatDetail,
      substats:stats(substats), previewSubstats:stats(previewSubstats), rerollSubstats:stats(rerollSubstats),
      equippedBy:owner(item) };
  };
  const resources = {};
  if (options.includeGacha) resources.gacha = selected.resources.gacha;
  if (options.includeWarp) {
    const history = selected.resources.warpHistory;
    if (history) {
      const items = {};
      const summaries = {};
      for (const [pool,{records,...summary}] of Object.entries(history.pools)) {
        summaries[pool] = { ...summary, records:records.map(({itemId,name,kind,rarity,time,bannerId})=>{
          items[itemId] ??= { name,kind,rarity };
          return [time,itemId,bannerId];
        }) };
      }
      resources.warpHistory = { ...history, recordColumns:['time','itemId','bannerId'],
        order:'newest-first', items, pools:summaries };
    }
    const pools = selected.resources.manualWarpPity;
    resources.manualWarpPity = Object.keys(pools).length ? pools : null;
  }
  if (purpose === 'all' || purpose === 'gacha' || selected.resources?.materials) {
    const materials = selected.resources?.materials ?? [];
    resources.materials = report.resources.materials === null ? null :
      materials.map(({ key, koreanName, name, resolved, raw }) => ({ key, id:String(raw.id), resolved, name:name ?? koreanName ?? raw.name,
        count:raw.count, expireTime:raw.expire_time }));
    if (purpose !== 'direct') resources.ticketKeys = Object.fromEntries(['101','102'].map(id =>
      [id, catalog.rows.find(r => r.currency && r.id === id)?.key ?? null]));
  }
  const supplemental = selected.supplemental;
  const calculated = supplemental?.calculatedStats;
  if (supplemental) {
    delete supplemental.calculatedStats;
    supplemental.characterStats = { ...supplemental.characterStats };
    for (const c of selected.characters) {
      const entry = supplemental.characterStats[c.id];
      if (!entry?.manual && !entry?.showcase) continue;
      supplemental.characterStats[c.id] = { ...entry, comparison:compareCharacterSheet(entry,c.raw),
        predatesImport:[entry.manual?.recordedAt,entry.showcase?.importedAt]
          .some(t => t && t < report.metadata.importedAt) };
    }
    if (Object.keys(supplemental.characterStats).length)
      supplemental.manualUnits = Object.fromEntries(Object.entries(MANUAL_STAT_FIELDS).map(([k,v]) => [k,v.unit]));
  }
  const result = {
    format:'hsr-account-compact', schemaVersion:2, metadata:report.metadata,
    lineups,
    selection:{ ...selected.selection, mode:purpose, scope:purpose === 'all' && included.size===catalog.rows.length ? 'all-scanned' : 'partial',
      explicitKeys:[...explicit], automaticKeys:options.keys.filter(k => !explicit.has(k)),
      includeGacha:!!options.includeGacha, includeWarp:!!options.includeWarp,
      includeReference:!!options.includeReference, includeSupplemental:!!options.includeSupplemental },
    coverage:{ scan:report.coverage, scanAudit:report.audit,
      missingStats:supplemental ? selected.characters.filter(c => !calculated?.[c.key]?.values).map(c => c.key) : [],
      missingMainStats:[...selected.relics,...selected.ornaments].filter(r => !r.mainstatDetail).map(r => r.key) },
    characters:selected.characters.map(({ key,id,name,resolved,game,raw,equippedLightConeKeys,equippedRelicKeys }) => {
      const { level, ascension, eidolon, skills, traces, memosprite, affinitive_eidolons } = raw;
      return { key,id,name,resolved,calculatedStats:calculated?.[key],path:game?.path ?? raw.path,element:game?.element,rarity:game?.rarity,level,ascension,eidolon,
        skills,traces,memosprite,affinitive_eidolons,ability_version:raw.ability_version ?? 'unknown',
        equippedLightConeKeys,equippedRelicKeys };
    }),
    lightCones:selected.lightCones.map(item => {
      const { key,id,name,path,rarity,raw } = item;
      const { level,ascension,superimposition,lock } = raw;
      return { key,id,name,resolved:item.resolved,path,rarity,level,ascension,superimposition,lock,equippedBy:owner(item) };
    }),
    relics:selected.relics.map(relic), ornaments:selected.ornaments.map(relic),
    resources,supplemental,reference:selected.reference,
  };
  return { text:JSON.stringify(result) + '\n', extension:'json' };
}
