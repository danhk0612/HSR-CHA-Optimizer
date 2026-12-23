import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadGameData } from '../src/account-files.mjs';
import { onlineVersion, previousGameVersion, restoreGameData, syncGameData } from '../src/sync-core.mjs';
import { readLatestGameChangeReport } from '../src/game-changes.mjs';

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), '게임 자료 복원-'));
  t.after(() => rm(root, { recursive:true, force:true, maxRetries:3 }));
  return root;
}

function source(version, name) {
  return async url => {
    const data = url.endsWith('/info.json') ? { version, folder:'index_min' } : { '1':{ name } };
    return { ok:true, text:async () => JSON.stringify(data) };
  };
}

const item = async root => (await loadGameData(root)).tables.items['1'].name;

test('online version uses only info.json and offline failure preserves the local database', async t => {
  const root = await setup(t);
  const offline = async () => { throw Error('offline'); };
  let requests = 0;
  assert.equal(await onlineVersion(url => {
    requests++;
    assert.ok(url.endsWith('/info.json'));
    return source('4.8.0')(url);
  }), '4.8.0');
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
