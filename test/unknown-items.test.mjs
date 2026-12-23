import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFullAccountReport } from '../src/full-account-export.mjs';
import { buildInventoryCatalog, filterInventoryCatalog } from '../src/inventory-explorer.mjs';
import { exportPurpose } from '../src/purpose-export.mjs';

const scanner = {
  source:'reliquary_archiver', version:4,
  characters:[{ id:'1501', level:40, name:'original' }],
  light_cones:[{ id:'23099', location:'1501' }],
  relics:['Hands','Link Rope'].map((slot,i)=>({ set_id:188+i, slot, location:'1501', substats:[] })),
  materials:[{ id:120099, count:0 },{ id:10, count:5 }],
};
const tables = { items:{10:{name:'기존 재료'}} };

test('unknown items retain ids, original names, counts and ownership without speculative stats',()=>{
  const report = buildFullAccountReport(scanner,tables,{version:'4.7.0'});
  const catalog = buildInventoryCatalog(report);
  assert.deepEqual(catalog.unresolvedCounts,{characters:1,lightCones:1,relics:1,ornaments:1,materials:1});
  assert.equal(filterInventoryCatalog(catalog.rows,{unresolved:true}).length,5);
  assert.equal(report.characters[0].raw.name,'original');
  assert.equal(catalog.rows[0].calculatedStats.values,null);
  const data = JSON.parse(exportPurpose(report,tables,{purpose:'all',format:'compact'}).text);
  assert.equal(data.lightCones[0].equippedBy.characterId,'1501');
  const material = data.resources.materials.find(item=>item.id==='120099');
  assert.equal(material.count,0);
  const items=[...data.characters,...data.lightCones,...data.relics,...data.ornaments,material];
  assert.ok(items.every(item=>item.resolved===false));
  assert.deepEqual(items.map(item=>item.name),['미등록 캐릭터 #1501','미등록 광추 #23099',
    '미등록 유물 #188','미등록 장신구 #189','미등록 재료 #120099']);
});

test('new database resolves old scanner data without reimport',()=>{
  const next = { characters:{1501:{name:'새 캐릭터'}}, light_cones:{23099:{name:'새 광추'}},
    relic_sets:{188:{name:'새 유물'},189:{name:'새 장신구'}}, items:{...tables.items,120099:{name:'새 재료'}} };
  const catalog = buildInventoryCatalog(buildFullAccountReport(scanner,next,{version:'4.8.0'}));
  assert.ok(catalog.rows.every(r=>r.resolved));
  assert.deepEqual(catalog.rows.map(r=>r.name),['새 캐릭터','새 광추','새 유물','새 장신구','새 재료','기존 재료']);
  assert.equal(scanner.characters[0].name,'original');
});
