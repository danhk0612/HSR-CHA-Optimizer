import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFullAccountReport } from '../src/full-account-export.mjs';
import { exportPurpose } from '../src/purpose-export.mjs';
import { buildInventoryCatalog } from '../src/inventory-explorer.mjs';
import { resolveSelection, matchesQuick } from '../public/purpose.mjs';

const tables = { characters:{ 1001:{ name:'가상', skills:['s'], ranks:['r'] } },
  character_skills:{ s:{ name:'기술', desc:'설명', params:[[1]] } },
  character_ranks:{ r:{ name:'성혼', desc:'효과' } }, items:{ 101:{ name:'일반' }, 102:{ name:'전용' } } };
const data = {
  source:'reliquary_archiver', version:4, metadata:{ uid:123456789 },
  characters:[{ id:'1001', level:80, eidolon:2, skills:{ basic:4 }, nickname:'PRIVATE' }],
  light_cones:['1001',''].map(location=>({ id:'2001', location, _uid:1, superimposition:2 })),
  relics:['Head','Hands','Feet','Body','Planar Sphere','Link Rope','Feet','Link Rope','Body']
    .map((slot,i)=>({ set_id:'101', slot, location:i<6?'1001':i===8?'9999':'', level:15,
      substats:[{ key:'SPD', value:3.123456, count:1 }] })),
  materials:[101,102,500].map((id,i)=>({ id, count:i })), gacha:{ stellar_jade:0, oneric_shards:10 },
};
const make = d => buildFullAccountReport(d,tables,{ version:'4.7.0' });
const report = make(data);
const output = (request, r=report) => JSON.parse(exportPurpose(r,tables,{ format:'compact', ...request }).text);
for (const [purpose, expected] of Object.entries({ detail:8, gacha:5, party:8, cones:3, compare:10, all:15, direct:1 })) {
  test(purpose+' • renderer counts and compact export agree',()=>{
    const request={ purpose, keys:['detail','compare','direct'].includes(purpose)?['character:0']:[], spare:'free' };
    const out=output(request);
    assert.equal(resolveSelection(buildInventoryCatalog(report),request).keys.length,expected);
    assert.equal(Object.values(out.selection.counts).reduce((a,b)=>a+b),expected);
    assert.doesNotMatch(JSON.stringify(out),/PRIVATE|123456789|"raw"/);
    if (purpose==='detail') {
      assert.equal(out.lightCones[0].key,'lightCone:0');
      assert.equal(out.ornaments.length,2);
      assert.equal(out.relics[0].substats[0].value,3.123456);
      assert.equal(out.reference.characters.skills.s.desc,'설명');
      assert.equal(out.reference.characters.ranks.r.name,'성혼');
      assert.equal(out.selection.automaticKeys.length,7);
    }
    if (purpose==='compare') assert.ok(!out.relics.some(x=>x.key==='relic:8'));
    if (purpose==='gacha') {
      assert.deepEqual(out.resources.materials.map(x=>x.count),[0,1]);
      assert.equal(out.resources.manualWarpPity,null);
      assert.equal(out.resources.gacha.stellar_jade,0);
    }
  });
}
test('missing tickets stay null and excluded equipment owners remain distinct',()=>{
  const out=output({purpose:'gacha'},make({...data,materials:undefined}));
  assert.deepEqual(out.resources.ticketKeys,{101:null,102:null});
  assert.equal(out.resources.materials,null);
  const explicit=output({purpose:'direct',keys:['lightCone:0','lightCone:1','relic:8']});
  assert.deepEqual(explicit.lightCones.map(x=>x.equippedBy.status),['excluded','unequipped']);
  assert.equal(explicit.relics[0].equippedBy.status,'unknown-character-id');
  assert.throws(()=>output({purpose:'all',importedAt:'stale'}),/변경/);
});

test('quick filters combine rarities with level caps per category',()=>{
  for(const group of ['characters','lightCones','relics','ornaments']){
    for(const rarity of [2,3,4,5]){
      const level=['characters','lightCones'].includes(group)?80:rarity*3;
      const row={group,rarity,level};
      assert.ok(matchesQuick(row,{}));
      assert.ok(matchesQuick(row,{[group]:{max:true}}));
      assert.ok(!matchesQuick({...row,level:level-1},{[group]:{max:true}}));
      assert.equal(!!matchesQuick(row,{[group]:{4:true,5:true,max:true}}),rarity>=4);
      assert.equal(!!matchesQuick(row,{[group]:{4:true}}),rarity===4);
    }
  }
  assert.ok(!matchesQuick({group:'relics',level:15},{relics:{max:true}}));
});
test('filtered all export reports partial scope and preserves unfiltered groups',()=>{
  const r=make({...data,relics:data.relics.map((x,i)=>({...x,rarity:i%2?4:5,level:i%2?12:15}))});
  const quick={relics:{4:true,max:true},ornaments:{5:true},characters:{max:true}};
  const request={purpose:'all',quick};
  const out=output(request,r);
  assert.equal(out.selection.scope,'partial');
  assert.equal(out.characters.length,1);
  assert.equal(out.lightCones.length,2);
  assert.equal(out.resources.materials.length,3);
  assert.deepEqual(out.relics.map(r=>r.key),['relic:1','relic:3']);
  assert.deepEqual(out.ornaments.map(r=>r.key),['relic:4']);
  const detailed=JSON.parse(exportPurpose(r,tables,{...request,format:'json'}).text);
  assert.deepEqual(detailed.selection.counts,out.selection.counts);
  assert.equal(output({purpose:'all'},r).selection.scope,'all-scanned');
});
test('party gear follows filtered roster, and direct selection remains explicit',()=>{
  const quick={characters:{5:true}};
  const catalog={rows:[
    {group:'characters',key:'a',rarity:4,equipment:['c']},
    {group:'characters',key:'b',rarity:5,equipment:['d']},
    {group:'lightCones',key:'c',rarity:5},{group:'lightCones',key:'d',rarity:4}]};
  assert.deepEqual(resolveSelection(catalog,{purpose:'party',quick}).keys,['b','d']);
  assert.deepEqual(resolveSelection(catalog,{purpose:'party',quick:{...quick,lightCones:{5:true}}}).keys,['b']);
  assert.deepEqual(resolveSelection(catalog,{purpose:'direct',quick,keys:['a']}).keys,['a']);
});
