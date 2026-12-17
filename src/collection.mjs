import { readFile, mkdir, mkdtemp, rename, rm, writeFile, access } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { importAccountArchive } from './account-import.mjs';
import { loadGameData } from './account-files.mjs';

const version = 'v0.20.0';
const hashes = {
  pcap: '503e195092f01cfaa473744b8458cbd3625ce668a5e0c92d2bc7f8419d538a84',
  pktmon: 'ce4a5bb00ba0c3d681772d9151ac2332934dd1b497926c3d7994f40c2a94cd9d',
};
const digest = async path => createHash('sha256').update(await readFile(path)).digest('hex');
// Local review builds carry the pinned, CLI-only pktmon variant inside app.asar.
// A checkout without this build keeps the verified upstream pcap/pktmon path.
const bundled = new URL('../lineup-runtime/', import.meta.url);
async function lineupHash() {
  try {
    const hash = (await readFile(new URL('sha256.txt',bundled),'utf8')).trim();
    return hash;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return null;
  }
}

export async function prepareLineupTool(root, signal, hash, source = new URL('lineups.exe',bundled)) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw Error('편성 수집기 SHA-256 형식 오류');
  const folder = resolve(root,'.local-data','tools','lineups-4.7');
  const path = join(folder,hash+'.exe');
  if (await digest(path).catch(()=>null) === hash) return path;
  await mkdir(folder,{ recursive:true });
  const temp = path+'.'+randomUUID();
  try {
    await writeFile(temp,await readFile(source),{ flag:'wx' });
    if (await digest(temp)!==hash) throw Error('편성 수집기 SHA-256 불일치');
    signal.throwIfAborted();
    await rename(temp,path);
    return path;
  } finally { await rm(temp,{ force:true }); }
}

async function backend() {
  try {
    if (!process.env.SystemRoot) return 'pktmon';
    const system = join(process.env.SystemRoot, 'System32');
    await access(join(system, 'Npcap', 'wpcap.dll'));
    const { stdout } = await promisify(execFile)(join(system, 'sc.exe'), ['query','npcap'], { windowsHide:true });
    if (/:\s*4\s+RUNNING/i.test(stdout)) return 'pcap';
  } catch {}
  return 'pktmon';
}

export async function prepareTool(root, kind, signal, download = fetch, expected = hashes[kind]) {
  if (!Object.hasOwn(hashes,kind)) throw Error('지원하지 않는 수집기입니다.');
  const folder = resolve(root, '.local-data', 'tools', version);
  const name = 'reliquary-archiver-' + kind + '-x64.exe';
  await mkdir(folder, { recursive:true });
  const path = join(folder, name);
  if (await digest(path).catch(() => null) === expected) return path;
  const temp = path + '.' + randomUUID();
  try {
    const url = 'https://github.com/IceDynamix/reliquary-archiver/releases/download/' + version + '/' + name;
    const response = await download(url, { signal });
    const final = new URL(response.url);
    if (!response.ok || final.protocol !== 'https:' ||
        !['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(final.hostname))
      throw Error('공식 수집기 다운로드 실패');
    await writeFile(temp, new Uint8Array(await response.arrayBuffer()), { flag:'wx' });
    if (await digest(temp) !== expected) throw Error('수집기 SHA-256 불일치');
    signal.throwIfAborted();
    await rename(temp, path);
    return path;
  } finally { await rm(temp, { force:true }); }
}

function launch(path, output, kind, custom) {
  const args = ['--no-update','--exit-after-capture'];
  if (!custom) args.unshift('--headless');
  if (kind === 'pcap') args.push('--detach');
  return spawn(path, [...args, output], { windowsHide:kind === 'pcap', stdio:'ignore' });
}

export async function collect(root, progress, cancel, { prepare = prepareTool, run = launch, timeout = 150000 } = {}) {
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(timeout)]);
  if (!/^4\.7\./.test((await loadGameData(root)).manifest.version))
    throw Error('현재 검증한 수집기는 게임 4.7용입니다.');
  const hash = prepare === prepareTool ? await lineupHash() : null;
  const kind = hash !== null ? 'pktmon' : await backend();
  progress((hash ? '편성 포함 · 로컬 수집기 ' : 'Reliquary ') + kind + ' 준비 중 · 게임의 ‘눌러서 시작’ 화면에서 기다려 주세요.');
  let path;
  try { path = hash !== null ? await prepareLineupTool(root, signal, hash) : await prepare(root, kind, signal); }
  catch (error) {
    if (cancel.aborted) throw Error('갱신을 취소했습니다.');
    throw Error('수집기 준비 실패 · ' + error.message + ' · 네트워크를 확인하고 다시 시도하세요.');
  }
  const dir = await mkdtemp(resolve(root,'.local-data','capture-'));
  const output = join(dir,'account.json');
  const clean = () => rm(dir,{ recursive:true, force:true, maxRetries:3 }).catch(() => {});
  let child, failure, closed = false, complete = false;
  try {
    signal.throwIfAborted();
    child = run(path, output, kind, !!hash);
    child.on('error', () => { failure = '수집기 실행 실패'; });
    child.on('close', code => {
      closed = true;
      if (code) failure = '실행 또는 권한 승인 실패';
    });
    progress((kind === 'pktmon'
      ? '수집기와 Windows 권한 요청을 확인하세요.\n터미널에 수집 메시지가 나오면 창을 닫지 마세요.\n'
      : '수집기가 백그라운드에서 실행됩니다.\n') +
      '게임으로 돌아가 ‘눌러서 시작’을 선택하세요. 게임에 진입해야 수집이 완료됩니다.\n' +
      '이미 게임에 접속했다면 시작 화면으로 돌아가 다시 진입하세요.');
    let previous;
    for (;;) {
      await delay(250, null, { signal });
      let text;
      try { text = await readFile(output,'utf8'); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
      if (text && text === previous) {
        try { JSON.parse(text); }
        catch { if (!closed || kind === 'pktmon') continue; throw Error('수집 파일이 불완전합니다.'); }
        complete = true;
        progress('계정과 장착 관계, 출력 수량 확인 중…');
        return await importAccountArchive(output, root, { automatic:true, signal });
      }
      if (!text && failure) throw Error(failure);
      previous = text;
    }
  } catch (e) {
    if (cancel.aborted) throw Error('갱신을 취소했습니다.');
    throw Error((signal.aborted ? '수집 시간 초과' : e.message) +
      (kind === 'pktmon' ? ' · 다시 시도하거나 Npcap 설치 후 갱신하세요.' : ' · Npcap 상태를 확인하고 다시 시도하세요.'));
  } finally {
    if (child && !closed) child.kill();
    // An elevated process may outlive its launcher. Never read its late result.
    if (!complete && child && kind === 'pktmon' && cancel.aborted) setTimeout(clean, 155000).unref();
    else await clean();
  }
}
