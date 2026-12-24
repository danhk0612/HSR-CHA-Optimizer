import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { readPreviousGameSnapshot, compareGameSnapshots, saveGameChangeReport } from './game-changes.mjs';

const BASE_URL = 'https://raw.githubusercontent.com/Mar-7th/StarRailRes/master';
const LANGUAGE = 'kr';
const INDEX_FILES = [
  'paths.json', 'elements.json', 'properties.json',
  'characters.json', 'character_ranks.json', 'character_skills.json',
  'character_skill_trees.json', 'character_promotions.json',
  'light_cones.json', 'light_cone_ranks.json', 'light_cone_promotions.json',
  'relics.json', 'relic_sets.json', 'relic_main_affixes.json',
  'relic_sub_affixes.json', 'items.json',
  'simulated_blessings.json', 'simulated_curios.json',
  'simulated_events.json', 'simulated_blocks.json',
];

async function fetchJson(url, fetchImpl) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`Download failed: ${response.status} ${url}`);
  const body = await response.text();
  const data = JSON.parse(body);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`Unexpected JSON format: ${url}`);
  }
  return { body, data };
}

async function sourceInfo(fetchImpl) {
  const { data: info } = await fetchJson(`${BASE_URL}/info.json`, fetchImpl);
  const { version, folder } = info;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error('Unsupported source version in info.json');
  }
  if (folder !== 'index_min' && folder !== 'index_new') {
    throw new Error('Unsupported source folder in info.json');
  }
  return info;
}

export async function onlineVersion(fetchImpl = fetch) {
  return (await sourceInfo(fetchImpl)).version;
}

function validSnapshot(ref) {
  return typeof ref?.version === 'string' && /^\d+\.\d+\.\d+$/.test(ref.version) && ref.language === LANGUAGE;
}

async function rollbackManifest(store) {
  const path = join(store, 'previous', 'manifest.json');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  if (!validSnapshot(manifest) || !Array.isArray(manifest.files)) return null;
  return manifest;
}

export async function previousGameVersion(root = process.cwd()) {
  try { return (await rollbackManifest(resolve(root, '.local-data', 'game')))?.version ?? null; }
  catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function stageRestore(store, staging) {
  const manifest = await rollbackManifest(store);
  if (!manifest) throw Error('이전 게임 자료 정보가 잘못되었습니다.');
  for (const filename of INDEX_FILES) {
    const body = await readFile(join(store, 'previous', filename), 'utf8');
    const data = JSON.parse(body);
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        Object.keys(data).length !== manifest.files.find(entry => entry.filename === filename)?.count)
      throw Error('이전 게임 자료가 불완전합니다. ' + filename);
    await writeFile(join(staging, filename), body, 'utf8');
  }
  return { ...manifest, syncedAt: new Date().toISOString() };
}

export async function restoreGameData(root = process.cwd()) {
  return updateGame(root, stageRestore);
}

// The automatic path downloads tables only after an upgrade or a newer same-version revision.
export async function syncIfNewer(root, fetchImpl = fetch) {
  const info = await sourceInfo(fetchImpl);
  const store = resolve(root, '.local-data', 'game');
  const current = await readPreviousGameSnapshot(store);
  if (current) {
    if (!validSnapshot(current)) throw Error('현재 게임 자료 경로가 잘못되었습니다.');
    const order = info.version.localeCompare(current.version, 'en', {numeric:true});
    if (order < 0) return {online:info.version, changed:false};
    if (order === 0) {
      const manifest = JSON.parse(await readFile(join(store, current.version, LANGUAGE, 'manifest.json'), 'utf8'));
      if (!Number.isFinite(info.timestamp) || info.timestamp <= (manifest.sourceTimestamp ?? 0))
        return {online:info.version, changed:false};
    }
  }
  const result = await downloadGame(root, info, () => {}, fetchImpl);
  return {online:info.version, changed:result.changes.status !== 'unchanged' || current?.version !== info.version};
}

export async function syncGameData(root = process.cwd(), onProgress = () => {}, fetchImpl = fetch) {
  return downloadGame(root, await sourceInfo(fetchImpl), onProgress, fetchImpl);
}

async function downloadGame(root, info, onProgress, fetchImpl) {
  const { version, folder } = info;
  return updateGame(root, async (_store, staging) => {
    const files = [];
    for (const filename of INDEX_FILES) {
      const { body, data } = await fetchJson(`${BASE_URL}/${folder}/${LANGUAGE}/${filename}`, fetchImpl);
      await writeFile(join(staging, filename), body, 'utf8');
      const count = Object.keys(data).length;
      files.push({ filename, count });
      onProgress({ done: files.length, total: INDEX_FILES.length, filename, count });
    }
    const syncedAt = new Date().toISOString();
    return {
      source: 'https://github.com/Mar-7th/StarRailRes',
      version, sourceTimestamp: info.timestamp ?? null,
      sourceFolder: folder, language: LANGUAGE, syncedAt, files,
    };
  });
}

async function updateGame(root, stage) {
  const store = resolve(root, '.local-data', 'game');
  await mkdir(store, { recursive: true });
  const previous = await readPreviousGameSnapshot(store);
  if (previous && !validSnapshot(previous)) throw Error('현재 게임 자료 경로가 잘못되었습니다.');
  const work = await mkdtemp(join(store, '.sync-'));
  const staging = join(work, 'tables');
  const undo = [];
  let keep = false;
  async function move(from, to, optional = false) {
    try { await rename(from, to); }
    catch (error) { if (optional && error.code === 'ENOENT') return; throw error; }
    undo.push(() => rename(to, from));
  }
  try {
    await mkdir(staging);
    const manifest = await stage(store, staging);
    const { version, language, syncedAt } = manifest;
    await writeFile(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    const changes = await compareGameSnapshots(store, previous, { version, language }, INDEX_FILES, staging, syncedAt);
    await saveGameChangeReport(work, changes);
    await writeFile(join(work, 'current.json'), JSON.stringify({ version, language, syncedAt }, null, 2), 'utf8');

    // Never rotate the last useful backup away on an unchanged refresh.
    if (previous && (previous.version !== version || changes.status !== 'unchanged')) {
      const current = join(store, previous.version, LANGUAGE);
      const backup = join(work, 'backup');
      await mkdir(backup);
      for (const name of [...INDEX_FILES, 'manifest.json']) {
        await copyFile(join(current, name), join(backup, name));
      }
      await move(join(store, 'previous'), join(work, 'old-previous'), true);
      await move(backup, join(store, 'previous'));
    }

    const target = join(store, version, language);
    await mkdir(join(store, version), { recursive: true });
    await move(target, join(work, 'old-target'), true);
    await move(staging, target);

    const reports = join(store, 'changes');
    await mkdir(reports, { recursive: true });
    const filename = syncedAt.replace(/[^\dA-Za-z]/g, '-') + '.json';
    await move(join(reports, filename), join(work, 'old-report'), true);
    await move(join(work, 'changes', filename), join(reports, filename));
    await move(join(reports, 'latest.json'), join(work, 'old-latest'), true);
    await move(join(work, 'changes', 'latest.json'), join(reports, 'latest.json'));
    // Final commit replaces the pointer only after all related files are ready.
    await rename(join(work, 'current.json'), join(store, 'current.json'));
    return { ...manifest, target, changes };
  } catch (error) {
    for (const rollback of undo.reverse()) {
      try { await rollback(); }
      catch { keep = true; }
    }
    if (keep) throw Error('게임 자료 자동 복구 실패. 임시 백업을 보존했습니다.', { cause:error });
    throw error;
  } finally {
    if (!keep) await rm(work, { recursive:true, force:true, maxRetries:3 }).catch(() => {});
  }
}
