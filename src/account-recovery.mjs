import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { restoreLatest } from './account-import.mjs';

const counts = data => Object.fromEntries(['characters','light_cones','relics','materials']
  .map(k=>[k,Array.isArray(data?.[k]) ? data[k].length : null]));

export async function getAccountRecovery(root) {
  async function read(name) {
    try { return JSON.parse(await readFile(resolve(root,'.local-data',name),'utf8')); }
    catch (e) {
      if (e.code === 'ENOENT' || e instanceof SyntaxError) return null;
      throw e;
    }
  }
  const [current, backup, partial] = await Promise.all([
    read('account/import.json'), read('backups/account/latest.json'), read('partial/latest.json')
  ]);
  // Keep raw account data in the main process.
  return {
    gameVersion:current?.gameVersion ?? null,
    backup:backup?.info ? {
      savedAt:backup.savedAt, importedAt:backup.info.importedAt,
      gameVersion:backup.info.gameVersion ?? null, counts:counts(backup.data)
    } : null,
    partial:partial ? {savedAt:partial.savedAt,reason:partial.reason,counts:counts(partial.data)} : null,
  };
}

export async function restoreAccountBackup(root) {
  const {gameVersion,importedAt,data} = await restoreLatest(root);
  return {gameVersion,importedAt,counts:counts(data)};
}
