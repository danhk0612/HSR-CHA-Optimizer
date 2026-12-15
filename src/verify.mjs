import { exportPurpose } from './purpose-export.mjs';
import assert from 'node:assert/strict';
import { loadAccountData } from './account-files.mjs';
import { buildAiReport, toAiMarkdown } from './ai-report.mjs';
import { buildFullAccountReport, buildFullAccountBundle } from './full-account-export.mjs';
import { buildInventoryCatalog, filterInventoryCatalog, selectInventoryForExport,
  formatSelectedInventory } from './inventory-explorer.mjs';

// Read actual local files; never upload, modify, or print user UID.
const { tables, scanner, manifest, imported } = await loadAccountData();
assert.equal(manifest.language, 'kr', '한국어 게임 데이터가 필요합니다.');
assert.ok(scanner.characters?.length, '캐릭터 수집 목록이 비었습니다.');
assert.ok(scanner.relics?.length, '유물 수집 목록이 비었습니다.');
assert.ok(scanner.light_cones?.length, '광추 수집 목록이 비었습니다.');
const withGear = scanner.characters.find(item =>
  tables.characters?.[String(item.id)] && scanner.relics.some(relic => String(relic.location) === String(item.id))
);
const id = String((withGear ?? scanner.characters.find(item => tables.characters?.[String(item.id)]))?.id ?? '');
assert.ok(id, '원본 데이터와 연결할 수 있는 캐릭터가 없습니다.');
const report = buildAiReport(scanner, tables, manifest, {
  characterIds: [id], candidateMode: 'equipped-sets', minRarity: 5,
  includeResources: true, importedAt: imported.importedAt,
});
const encoded = JSON.stringify(report);
assert.ok(!encoded.includes(String(scanner.metadata?.uid ?? 'never-match')), '내보내기에 UID가 포함됐습니다.');
assert.equal(report.characters.length, 1);
assert.equal(report.characters[0].gameDataAvailable, true);
assert.ok(report.characters[0].name);
const actualRelics = report.characters[0].relics;
assert.ok(actualRelics.length > 0, '검증 대상 캐릭터에 장착된 유물이 없습니다.');
const derivedRelics = actualRelics.filter(relic => relic.mainstatDetail !== null);
assert.ok(derivedRelics.length > 0, '주옵션 원본 데이터 연결에 실패했습니다.');
assert.ok(derivedRelics.every(relic => Number.isFinite(relic.mainstatDetail.value)), '유물 주옵션 숫자가 유효하지 않습니다.');
assert.ok(Array.isArray(report.resources.materials));
assert.ok(toAiMarkdown(report).includes('AI 분석용 계정 자료'));
// Verify exact set/slot/main/substat filtering against the user's real local inventory.
const probe = (scanner.relics ?? []).find(item => !item.location && item.substats?.length);
assert.ok(probe, '필터 검증에 사용할 미장착 유물이 없습니다.');
const specific = buildAiReport(scanner, tables, manifest, {
  characterIds: [id], candidateMode: 'all', candidateLimit: 1,
  candidateFilters: {
    setIds: [String(probe.set_id)], slots: [String(probe.slot)],
    mainstats: [String(probe.mainstat)], substats: [String(probe.substats[0].key)],
  },
});
assert.ok(specific.candidates.matching >= 1, '실제 미장착 유물 필터 매칭에 실패했습니다.');
assert.equal(specific.candidates.included, 1);
assert.equal(String(specific.candidates.relics[0].setId), String(probe.set_id));
assert.equal(specific.candidates.relics[0].slot, probe.slot);
assert.equal(specific.candidates.relics[0].mainstat, probe.mainstat);
assert.ok(specific.candidates.relics[0].substats.some(item => item.key === probe.substats[0].key));
assert.ok(!specific.candidates.relics[0].equippedBy, '장착 유물이 필터 후보에 포함됐습니다.');
assert.ok(!JSON.stringify(specific).includes(String(scanner.metadata?.uid ?? 'never-match')), '필터 결과에 UID가 포함됐습니다.');
// Verify actual local full-account AI handoff contains ALL inventory, including other equipped characters.
const complete = buildFullAccountReport(scanner, tables, manifest, {
  importedAt: imported.importedAt,
});
assert.equal(complete.counts.original.characters, scanner.characters.length);
assert.equal(complete.counts.original.lightCones, scanner.light_cones.length);
assert.equal(complete.counts.original.relics, scanner.relics.length);
assert.equal(complete.counts.allScannedEntriesExported, true);
assert.equal(new Set(complete.lightCones.map(item => item.key)).size, scanner.light_cones.length);
assert.equal(new Set(complete.relics.map(item => item.key)).size, scanner.relics.length);
assert.equal(complete.lightCones.filter(item => item.equippedBy.status === 'owned').length,
  scanner.light_cones.filter(item => item.location &&
    scanner.characters.some(c => String(c.id) === String(item.location))).length);
assert.equal(complete.relics.filter(item => item.equippedBy.status === 'owned').length,
  scanner.relics.filter(item => item.location &&
    scanner.characters.some(c => String(c.id) === String(item.location))).length);
const accountBundle = buildFullAccountBundle(complete);
assert.equal(accountBundle.manifest.counts.original.relics, scanner.relics.length);
assert.equal(accountBundle.manifest.counts.original.lightCones, scanner.light_cones.length);
assert.equal(accountBundle.manifest.files.filter(file => file.file.startsWith('04-relics-'))
  .reduce((total, file) => total + file.records, 0), scanner.relics.length);
assert.equal(accountBundle.manifest.files.filter(file => file.file.startsWith('03-light-cones-'))
  .reduce((total, file) => total + file.records, 0), scanner.light_cones.length);
assert.ok(!JSON.stringify(accountBundle.files).includes(String(scanner.metadata?.uid ?? 'never-match')),
  '전체 계정 출력에 UID가 포함됐습니다.');

// Confirm selective browsing against the current account.
const catalog = buildInventoryCatalog(complete);
assert.equal(catalog.counts.characters, scanner.characters.length);
assert.equal(catalog.counts.lightCones, scanner.light_cones.length);
assert.equal(catalog.counts.relics + catalog.counts.ornaments, scanner.relics.length);
assert.equal(catalog.counts.materials, scanner.materials?.length ?? 0);
assert.equal(catalog.rows.length,
  scanner.characters.length + scanner.light_cones.length +
  scanner.relics.length + (scanner.materials?.length ?? 0));
const enhancedRelic = catalog.rows.find(item =>
  (item.group === 'relics' || item.group === 'ornaments') && item.substats?.length);
assert.ok(enhancedRelic, '실계정 유물 상세 필터에 필요한 부옵션이 없습니다.');
const matched = filterInventoryCatalog(catalog.rows, {
  group: enhancedRelic.group, sets: [enhancedRelic.setId],
  slots: [enhancedRelic.slot], mainstats: [enhancedRelic.mainstat],
  substats: [enhancedRelic.substats[0].key],
  minLevel: enhancedRelic.level, maxLevel: enhancedRelic.level,
});
assert.ok(matched.some(item => item.key === enhancedRelic.key));
const selectedExport = selectInventoryForExport(complete, {
  keys: [complete.characters[0].key, enhancedRelic.key],
  includeReference: true, sortBy: 'level', descending: true,
});
assert.equal(selectedExport.characters.length, 1);
assert.equal(selectedExport.relics.length + selectedExport.ornaments.length, 1);
assert.equal(selectedExport.selection.counts[enhancedRelic.group], 1);
assert.equal(selectedExport.selection.availableCounts.characters, scanner.characters.length);
assert.ok(formatSelectedInventory(selectedExport, 'markdown').text.includes('미선택'));
assert.ok(formatSelectedInventory(selectedExport, 'html').text.includes('<table>'));
assert.ok(!JSON.stringify(selectedExport).includes(String(scanner.metadata?.uid ?? 'never-match')),
  '선택 출력에 UID가 포함됐습니다.');

const matchingCharacters = scanner.characters.filter(item => tables.characters[String(item.id)]).length;
const matchingCones = (scanner.light_cones ?? []).filter(item => tables.light_cones[String(item.id)]).length;
const matchingRelics = (scanner.relics ?? []).filter(item => tables.relic_sets[String(item.set_id)]).length;
assert.equal(matchingCharacters, scanner.characters.length, '일부 캐릭터의 게임 원본 ID 매칭 실패');
assert.equal(matchingCones, scanner.light_cones.length, '일부 광추의 게임 원본 ID 매칭 실패');
assert.equal(matchingRelics, scanner.relics.length, '일부 유물의 게임 원본 세트 매칭 실패');
const materialMatches = scanner.materials?.filter(item => tables.items[String(item.id)]).length ?? 0;
console.log(`통합 검증 통과: 게임 ${manifest.version}, 캐릭터 ${matchingCharacters}/${scanner.characters.length}, 광추 ${matchingCones}/${scanner.light_cones.length}, 유물 ${matchingRelics}/${scanner.relics.length}, 한국어 재료 ${materialMatches}/${scanner.materials?.length ?? 0}`);
console.log(`AI용 실제 데이터 출력: 캐릭터 1명, 장착 유물 주옵션 ${derivedRelics.length}/${actualRelics.length}개 값 연결, 조건별 미장착 유물 필터 ${specific.candidates.matching}개 일치/1개 출력, UID 제외 확인`);
console.log(`전체 계정 AI 자료 검증: 캐릭터 ${complete.characters.length}명 / 광추 ${complete.lightCones.length}개 / 유물 ${complete.relics.length}개, 분할 파일 ${Object.keys(accountBundle.files).length}개, 누락 0개·UID 제외`);
console.log(`탐색·선택 출력 검증: 캐릭터 ${catalog.counts.characters}명 / 광추 ${catalog.counts.lightCones}개 / 유물 ${catalog.counts.relics}개 / 장신구 ${catalog.counts.ornaments}개 / 재료 ${catalog.counts.materials}종, 실제 필터·JSON·Markdown·HTML 정상`);

const started = performance.now();
const compactText = exportPurpose(complete, tables, { purpose:'all', format:'compact' }).text;
const elapsed = Math.round(performance.now()-started);
const compact = JSON.parse(compactText);
const detailed = exportPurpose(complete, tables, { purpose:'all', format:'json' }).text;
assert.deepEqual(compact.selection.counts,catalog.counts);
for (const c of compact.characters) {
  const sheet=c.calculatedStats;
  assert.deepEqual(sheet,complete.supplemental.calculatedStats[c.key]);
  if (sheet.status==='complete') {
    assert.ok(Object.values(sheet.values).every(Number.isFinite));
    assert.ok(sheet.values.spd>0);
  } else {
    assert.equal(sheet.values,null);
    assert.ok(sheet.missingEffects.length);
  }
}
console.log('비전투 능력치 계산',compact.characters.length-compact.coverage.missingStats.length,'/',compact.characters.length);
assert.deepEqual(compact.resources.gacha,complete.resources.gacha);
for (const [group,items] of [['lightCones',scanner.light_cones],['relics',scanner.relics]]) {
  const rows = group === 'lightCones' ? compact.lightCones : [...compact.relics,...compact.ornaments];
  assert.equal(rows.length,items.length);
  assert.equal(rows.filter(x=>x.equippedBy.status==='unequipped').length,items.filter(x=>!x.location).length);
  for (const row of rows) {
    const i = Number(row.key.split(':')[1]);
    assert.equal(row.equippedBy.characterId,items[i].location ? String(items[i].location) : null);
    if (group === 'relics') {
      assert.deepEqual(row.mainstatDetail,complete.relics[i].mainstatDetail);
      assert.deepEqual(row.substats.map(x=>[x.key,x.value,x.unit]),
        complete.relics[i].substats.map(x=>[x.key,x.value,x.unit??'unknown']));
    }
  }
}
const gacha = JSON.parse(exportPurpose(complete,tables,{ purpose:'gacha',format:'compact' }).text);
for (const ticket of ['101','102']) {
  const original = scanner.materials.find(m=>String(m.id)===ticket);
  const entry = gacha.resources.materials.find(m=>m.id===ticket);
  assert.equal(entry?.count,original?.count);
}
assert.equal(compact.resources.materials.length,scanner.materials.length);
assert.ok(!compactText.includes(String(scanner.metadata?.uid??'never-match')),'간결형 UID 제외 실패');
console.log('전체 JSON 대조 통과', { compactBytes:Buffer.byteLength(compactText),
  detailedBytes:Buffer.byteLength(detailed), compactMs:elapsed,
  missingMaterials:scanner.materials.length-materialMatches });
