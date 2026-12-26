import test from 'node:test';
import { gameSource, gameTables } from './game-fixture.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadGameData } from '../src/account-files.mjs';
import { onlineVersion, previousGameVersion, restoreGameData, syncGameData, syncIfNewer } from '../src/sync-core.mjs';
import { readLatestGameChangeReport } from '../src/game-changes.mjs';

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), '게임 자료 복원-'));
  t.after(() => rm(root, { recursive:true, force:true, maxRetries:3 }));
  return root;
}

function source(version, name) {
  const data=gameTables();
  data.items[1]={id:'1',name};
  for (const table of Object.values(data)) Object.values(table)[0].revision=name;
  return gameSource(version,{data});
}

const item = async root => (await loadGameData(root)).tables.items['1'].name;

test('matching installed version needs only info.json and offline failure preserves the local database', async t => {
  const root = await setup(t);
  const offline = async () => { throw Error('offline'); };
  let requests = 0;
  assert.equal(await onlineVersion(url => {
    requests++;
    assert.ok(url.endsWith('/info.json'));
    return source('4.8.0')(url);
  },'4.8.0'), '4.8.0');
  assert.equal(requests, 1);
  await assert.rejects(onlineVersion(source('../bad')), /Unsupported source version/);
  await syncGameData(root, undefined, source('4.7.0', '기존'));
  await assert.rejects(onlineVersion(offline), /offline/);
  await assert.rejects(syncGameData(root, undefined, offline), /offline/);
  assert.equal(await previousGameVersion(root), null);
  assert.equal(await item(root), '기존');
});

test('same-version backup survives an unchanged update and restores without network access', async t => {
  const root = await setup(t);
  for (const name of ['원본','수정','수정']) await syncGameData(root, undefined, source('4.7.0', name));
  assert.equal(await previousGameVersion(root), '4.7.0');
  const restored = await restoreGameData(root);
  assert.equal(restored.version, '4.7.0');
  assert.equal(await item(root), '원본');
  assert.equal((await readLatestGameChangeReport(root)).totals.modified, 20);
  await restoreGameData(root);
  assert.equal(await item(root), '수정');
});

test('different-version restore retains a way back and refuses damaged backup tables', async t => {
  const root = await setup(t);
  await syncGameData(root, undefined, source('4.7.0', '원본'));
  await syncGameData(root, undefined, source('4.8.0', '신규'));
  assert.equal(await previousGameVersion(root), '4.7.0');
  await restoreGameData(root);
  assert.equal(await previousGameVersion(root), '4.8.0');
  assert.equal((await loadGameData(root)).manifest.version, '4.7.0');
  await writeFile(join(root, '.local-data', 'game', 'previous', 'items.json'), '{}');
  await assert.rejects(restoreGameData(root), /불완전/);
  assert.equal(await item(root), '원본');
});

test('report publication failure rolls back replaced tables and last good backup', async t => {
  const root = await setup(t);
  for (const name of ['첫 자료','둘째 자료']) await syncGameData(root, undefined, source('4.8.0', name));
  const reports = join(root, '.local-data', 'game', 'changes');
  await rename(reports, reports+'-saved');
  await writeFile(reports, 'block directory creation');
  await assert.rejects(syncGameData(root, undefined, source('4.8.0','셋째 자료')));
  assert.equal(await item(root), '둘째 자료');
  await rm(reports);
  await rename(reports+'-saved', reports);
  await restoreGameData(root);
  assert.equal(await item(root), '첫 자료');
});

test('a missing table, truncated JSON or an unreadable current pointer cannot block offline restore',async t=>{
  for(const damage of ['missing','truncated','pointer','substituted']){
    const root=await setup(t);
    await syncGameData(root,undefined,source('4.7.0','정상 원본'),'4.7.0');
    await syncGameData(root,undefined,source('4.8.0','변경'),'4.8.0');
    const game=join(root,'.local-data','game');
    const file=join(game,'4.8.0','kr','items.json');
    if(damage==='missing')await rm(file);
    if(damage==='truncated')await writeFile(file,'{"1":');
    if(damage==='pointer')await writeFile(join(game,'current.json'),'{');
    if(damage==='substituted')await writeFile(file,(await readFile(file,'utf8')).replace('변경','손상'));
    const before=await readFile(join(game,'previous','items.json'));
    const restored=await restoreGameData(root);
    assert.equal(restored.version,'4.7.0');
    assert.equal(await item(root),'정상 원본');
    assert.deepEqual(await readFile(join(game,'previous','items.json')),before);
    assert.equal(await previousGameVersion(root),'4.7.0');
  }
});

test('automatic repair refreshes a missing file even at the same revision, keeping a valid backup',async t=>{
  const root=await setup(t);
  await syncGameData(root,undefined,source('4.7.0','초기'),'4.7.0');
  await syncGameData(root,undefined,source('4.8.0','정상'),'4.8.0');
  const dir=join(root,'.local-data','game');
  await rm(join(dir,'4.8.0','kr','characters.json'));
  await assert.rejects(syncIfNewer(root,source('4.7.0','이전'),'4.7.0'),/복구/);
  const repair=await syncIfNewer(root,source('4.8.0','정상'),'4.8.0');
  assert.ok(repair.changed);
  assert.equal(await item(root),'정상');
  assert.equal(await previousGameVersion(root),'4.7.0');
  await restoreGameData(root);
  assert.equal(await item(root),'초기');
});

test('a backup with a valid row count and edited contents is rejected by its saved digest',async t=>{
  const root=await setup(t);
  await syncGameData(root,undefined,source('4.7.0','초기'),'4.7.0');
  await syncGameData(root,undefined,source('4.8.0','정상'),'4.8.0');
  const file=join(root,'.local-data','game','previous','items.json');
  await writeFile(file,(await readFile(file,'utf8')).replace('초기','손상'));
  await assert.rejects(restoreGameData(root),/불완전/);
  assert.equal(await item(root),'정상');
});
