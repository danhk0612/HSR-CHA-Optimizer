import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { readPreviousGameSnapshot, compareGameSnapshots, saveGameChangeReport } from './game-changes.mjs';
import { STAR, RAW, compareVersions, discoverGameSources, pinPrimary, rawFile,
  repositoryUrl, versionPattern } from './game-sources.mjs';
import { convertGameData } from './game-conversion.mjs';
import { tables, validateTables, verifyChanges } from './game-validation.mjs';

const LANGUAGE = 'kr';
const INDEX_FILES = tables.map(name => name + '.json');
const digest = body => createHash('sha256').update(body).digest('hex');

export function gameDataFailure(error){
  const message=error?.message||'';
  if(error?.name==='TimeoutError'||/fetch failed|Download failed|offline/.test(message))
    return '공개 자료 연결 또는 다운로드 실패';
  if(message.includes('Enka'))return 'Enka 대조 실패';
  if(message.includes('한국어'))return '한국어 원문 확인 실패';
  if(message.includes('오래되었')||message.includes('복구에 필요한'))return '현재 DB 버전 이상의 자료를 받지 못했습니다.';
  if(error instanceof SyntaxError||/누락|손상|자료|Unsupported source/.test(message))
    return '게임 원본 형식 또는 데이터 검증 실패';
  return '게임 DB 확인 또는 저장 실패';
}

export async function onlineVersion(fetchImpl = fetch, installed = null) {
  return (await discoverGameSources(fetchImpl, installed)).version;
}

function validSnapshot(ref) {
  return typeof ref?.version === 'string' && versionPattern.test(ref.version) && ref.language === LANGUAGE;
}

export async function currentGameManifest(root) {
  const store = resolve(root, '.local-data', 'game');
  const current = await readPreviousGameSnapshot(store);
  if (!current) return null;
  return snapshotManifest(store, current);
}

async function snapshotManifest(store, current) {
  if (!validSnapshot(current)) throw Error('현재 게임 자료 경로가 잘못되었습니다.');
  const manifest = JSON.parse(await readFile(join(store, current.version, LANGUAGE, 'manifest.json'), 'utf8'));
  if (!validSnapshot(manifest) || current.version !== manifest.version)
    throw Error('현재 게임 자료 버전이 일치하지 않습니다.');
  return manifest;
}

async function readTables(dir, manifest) {
  if (!Array.isArray(manifest.files)) throw Error('저장된 게임 자료 목록이 손상되었습니다.');
  const data = {};
  for (const name of tables) {
    const filename = name + '.json';
    const file = manifest.files.find(entry => entry?.filename === filename);
    const body = await readFile(join(dir, filename), 'utf8');
    const row = JSON.parse(body);
    if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).length !== file?.count ||
        (file?.sha256 != null && digest(body) !== file.sha256))
      throw Error('저장된 게임 자료가 불완전합니다. ' + filename);
    data[name] = row;
  }
  validateTables(data);
  return data;
}

// Only a complete, checked snapshot can seed conversion or replace the last backup.
// A readable version number still prevents a repair from silently downgrading.
async function localSnapshot(root) {
  const store = resolve(root, '.local-data', 'game');
  let version;
  try {
    const ref = await readPreviousGameSnapshot(store);
    if (!ref) return {};
    if (validSnapshot(ref)) version = ref.version;
    const current = await snapshotManifest(store, ref);
    const data = await readTables(join(store, current.version, LANGUAGE), current);
    return {current, data, version};
  } catch (error) {
    if (error.code && error.code !== 'ENOENT') throw error;
    return {version};
  }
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
  const dir = join(store, 'previous');
  await readTables(dir, manifest);
  for (const filename of INDEX_FILES) await copyFile(join(dir, filename), join(staging, filename));
  return { ...manifest, syncedAt: new Date().toISOString() };
}

export async function restoreGameData(root = process.cwd()) {
  const {current} = await localSnapshot(root);
  return updateGame(root, current, stageRestore, true);
}

async function primaryTables(info, request, progress) {
  const primary = await pinPrimary(info, request);
  const data = {};
  let done = 0;
  for (const name of tables) {
    const filename = name + '.json';
    const body = await rawFile(STAR, primary.commit, primary.folder + '/' + LANGUAGE + '/' + filename, request);
    const row = JSON.parse(body);
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw Error('게임 자료 형식 오류 · ' + filename);
    data[name] = row;
    progress({done:++done, total:tables.length, filename, count:Object.keys(row).length});
  }
  validateTables(data);
  return {primary, data};
}

function primaryOf(manifest) {
  return manifest?.sources?.primary ?? (manifest && {
    version:manifest.version, folder:manifest.sourceFolder, timestamp:manifest.sourceTimestamp,
  });
}

function newerPrimary(plan, current) {
  const base = primaryOf(current);
  if (!base) return true;
  if (!plan.primary) return false;
  const order = compareVersions(plan.primary.version, base.version);
  return order > 0 || (order === 0 && plan.primary.timestamp > (base.timestamp ?? 0));
}

function shouldApply(plan, current, automatic) {
  if (!current) return true;
  const order = compareVersions(plan.version, current.version);
  if (order !== 0) return order > 0;
  const prior = current.sources?.raw;
  if (!plan.raw) {
    if (prior) return true; // StarRailRes caught up to the converted version.
    return automatic ? newerPrimary(plan, current) : plan.primary.timestamp >= (current.sourceTimestamp ?? 0);
  }
  if (!prior || plan.raw.timestamp < prior.timestamp ||
      plan.enka.timestamp < (current.sources.enka?.timestamp ?? 0)) return false;
  return !automatic || plan.raw.commit !== prior.commit ||
    plan.enka.commit !== current.sources.enka?.commit || newerPrimary(plan, current);
}

async function prepareSnapshot(plan, local, request, progress) {
  const {current} = local;
  let primary, base;
  const reuse = plan.raw && !newerPrimary(plan, current);
  if (reuse) {
    primary = primaryOf(current);
    base = local.data;
  } else {
    if (!plan.primary) throw Error('첫 설치에 필요한 StarRailRes 기준 자료를 받을 수 없습니다.');
    ({primary, data:base} = await primaryTables(plan.primary, request, progress));
  }
  if (plan.raw) {
    let failure;
    const candidates = [plan];
    if (plan.alternative && (!local.version || compareVersions(plan.alternative.version, local.version) > 0))
      candidates.push(plan.alternative);
    for (const candidate of candidates) {
      try {
        const converted = await convertGameData(candidate, base, request, progress);
        if (failure) plan.notice = gameDataFailure(failure) + ' · 대조를 마친 ' + candidate.version + ' 자료를 적용했습니다.';
        return {...converted, version:candidate.version, provider:candidate.provider,
          source:repositoryUrl(RAW), sourceTimestamp:candidate.raw.timestamp,
          sources:{primary, raw:candidate.raw, enka:candidate.enka}};
      } catch (error) { failure = error; }
    }
    // Never relabel a cached conversion or roll a working DB back.
    if (reuse || (local.version && compareVersions(primary.version, local.version) < 0) ||
        (current && !shouldApply({primary, version:primary.version}, current, true))) throw failure;
    plan.notice = gameDataFailure(failure) + ' · 검증을 마친 StarRailRes ' + primary.version + ' 자료를 적용했습니다.';
  }
  return {data:base, version:primary.version, provider:'StarRailRes', source:repositoryUrl(STAR),
    sourceTimestamp:primary.timestamp, sources:{primary}};
}

async function synchronize(root, request, installed, progress, automatic) {
  const local = await localSnapshot(root);
  const {current} = local;
  const plan = await discoverGameSources(request, installed);
  if (!current && local.version && compareVersions(plan.version, local.version) < 0)
    throw Error('현재 DB 복구에 필요한 버전의 자료가 없습니다. 이전 DB 복원을 이용하세요.');
  if (!shouldApply(plan, current, automatic)) {
    if (!automatic) throw Error('온라인 자료가 현재 DB보다 오래되었습니다. 기존 자료를 유지합니다.');
    return {online:plan.version, version:current.version, changed:false, notice:plan.notice ||
      (plan.version !== current.version ? '온라인 자료가 오래되어 기존 DB를 유지합니다.' : '')};
  }
  const result = await updateGame(root, current, async (_store, staging) => {
    const {data, ...ref} = await prepareSnapshot(plan, local, request, progress);
    const files = [];
    for (const name of tables) {
      const filename = name + '.json';
      const body = JSON.stringify(data[name]);
      await writeFile(join(staging, filename), body, 'utf8');
      files.push({filename, count:Object.keys(data[name]).length, sha256:digest(body)});
    }
    return {...ref, sourceFolder:ref.sources.primary.folder, language:LANGUAGE,
      syncedAt:new Date().toISOString(), files};
  });
  return {...result, online:plan.version, notice:plan.notice,
    changed:result.changes.status !== 'unchanged' || current?.version !== result.version ||
      current?.source !== result.source};
}

export async function syncIfNewer(root, fetchImpl = fetch, installed = null, onProgress = () => {}) {
  const {online, changed, version, notice} = await synchronize(root, fetchImpl, installed, onProgress, true);
  return {online, changed, version, notice};
}

export async function syncGameData(root = process.cwd(), onProgress = () => {}, fetchImpl = fetch, installed = null) {
  return synchronize(root, fetchImpl, installed, onProgress, false);
}

async function updateGame(root, previous, stage, restoring = false) {
  const store = resolve(root, '.local-data', 'game');
  await mkdir(store, { recursive: true });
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
    if (!restoring) verifyChanges(changes);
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
