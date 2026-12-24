import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { collectorManager, verifiedCatalog, bundled } from '../src/collector-updates.mjs';

const sha='a'.repeat(40),parent='b'.repeat(40);
const bot={id:41898282,login:'github-actions[bot]'};
const head={sha,parents:[{sha:parent}],author:bot,committer:bot,commit:{verification:{verified:true,reason:'valid'}}};
const run={id:42,repository:{id:1458317374},head_repository:{id:1458317374},path:'.github/workflows/collector.yml',
  head_branch:'main',head_sha:parent,event:'schedule',status:'completed',conclusion:'success'};
const item={...bundled,sha256:'c'.repeat(64),version:'0.21.0-lineups.1',build:'0.21.0-lineups.1',supportedGameVersions:['4.8']};
function channel({commit=head,record=run,items=[item]}={}){
  return async url=>{
    const data=url.includes('/commits?')?(url.includes('automatic.json')?[commit]:[]):
      url.endsWith('actions/runs/42')?record:{schemaVersion:1,workflow:{run:42,commit:parent},collectors:items};
    return {ok:true,json:async()=>data};
  };
}
test('automated channel binds signature, parent and successful publisher run',async()=>{
  assert.deepEqual(await verifiedCatalog(channel(),true),[item]);
  for(const patch of [{author:{id:1}},{committer:{login:'fake'}},{commit:{}},{parents:[{sha}]}])
    await assert.rejects(verifiedCatalog(channel({commit:{...head,...patch}}),true));
  for(const patch of [{repository:{id:1}},{head_repository:{id:1}},{path:'other.yml'},{head_sha:sha},
    {event:'pull_request'},{conclusion:'failure'},{status:'pending'},{head_branch:'other'}])
    await assert.rejects(verifiedCatalog(channel({record:{...run,...patch}}),true));
});
test('automatic channel selects newest compatible release, excludes experiments or older replacements',async t=>{
  const root=await mkdtemp(join(tmpdir(),'channel-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const future={...item,version:'0.100.0-lineups.1',experimental:true};
  const manager=collectorManager(root,{},channel({items:[{...item,version:'0.19.0'},item,future]}));
  await manager.check('4.8.0');
  assert.equal((await manager.status()).offer.version,item.version);
  await manager.check('4.8.0',true);
  assert.equal((await manager.status()).offer.version,future.version);
  for(const version of [bundled.version,'0.19.0']){
    const old=collectorManager(root,{},channel({items:[{...item,version}]}));
    await old.check('4.8.0');
    assert.equal((await old.status()).offer,null);
  }
});
