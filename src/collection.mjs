import { readFile, mkdir, mkdtemp, rename, rm, writeFile, access } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { bundled } from './collector-updates.mjs';
import { compatibility } from './game-compatibility.mjs';
import { diagnostics } from './collection-diagnostics.mjs';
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
const runtimeFolder = new URL('../lineup-runtime/', import.meta.url);
async function lineupHash() {
  try {
    const hash = (await readFile(new URL('sha256.txt',runtimeFolder),'utf8')).trim();
    return hash;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return null;
  }
}

export async function prepareLineupTool(root, signal, hash, source = new URL('lineups.exe',runtimeFolder)) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw Error('편성 수집기 SHA-256 형식 오류');
  const folder = resolve(root,'.local-data','tools','collectors',bundled.version);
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
  return spawn(path, [...args, output], { windowsHide:kind === 'pcap', cwd:dirname(output), stdio:['ignore','pipe','pipe'] });
}

export async function collect(root, progress, cancel, { prepare = prepareTool, run = launch, timeout = 150000, probe, installed, active, force=false } = {}) {
  const started = performance.now();
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(timeout)]);
  const local=(await loadGameData(root)).manifest.version;
  const check=compatibility(installed===undefined?local:installed,local,active||bundled);
  if (!check.canTry || (check.requiresForce && force!==true))
    throw Error(check.warnings.join(' ')+' 버전을 확인한 뒤 강제 갱신을 선택하세요.');
  const hash = active?.sha256 ?? (prepare === prepareTool ? await lineupHash() : null);
  const kind = hash !== null ? 'pktmon' : await backend();
  const log = diagnostics(root,kind,probe);
  if(force) log.record('버전 경고 확인 후 갱신 시도');
  progress((hash ? '편성 포함 · 로컬 수집기 ' : 'Reliquary ') + kind + ' 준비 중 · 게임의 ‘눌러서 시작’ 화면에서 기다려 주세요.');
  let path, dir;
  try {
    path = active?.path ?? (hash !== null ? await prepareLineupTool(root, signal, hash) : await prepare(root, kind, signal));
    if (active && await digest(path)!==active.sha256) throw Error('수집기 SHA-256 불일치');
    dir = await mkdtemp(resolve(root,'.local-data','capture-'));
  } catch (error) {
    log.record(cancel.aborted ? '갱신 취소' : '수집기 준비 실패');
    await log.finish();
    if (cancel.aborted) throw Error('갱신을 취소했습니다.');
    throw Error('수집기 준비 실패 · ' + error.message + ' · 네트워크를 확인하고 다시 시도하세요.');
  }
  const output = join(dir,'account.json');
  const clean = () => rm(dir,{ recursive:true, force:true, maxRetries:3 }).catch(() => {});
  let detail = '결과 파일 대기 중';
  let exit = '';
  let child, failure, closed = false, complete = false;
  try {
    signal.throwIfAborted();
    child = run(path, output, kind, !!hash);
    log.attach(child.stdout);
    log.attach(child.stderr);
    log.poll();
    let spawned = false, lastMessage;
    child.on('spawn', () => { spawned = true; log.record('실행기 시작'); });
    child.on('error', error => {
      failure = '수집기 실행 실패 · ' + (/^E[A-Z]{2,16}$/.test(error.code) ? error.code : '원인 미확인');
      log.record(failure);
    });
    child.on('close', (code, reason) => {
      closed = true;
      exit = reason || ('종료 코드 ' + code);
      log.record('실행기 종료 · '+exit);
      if (code !== 0) failure ??= '수집기 비정상 종료 · '+exit;
    });
    const guide = (kind === 'pktmon' ? 'Windows 권한 요청이 있으면 확인하세요.\n' : '') +
      '게임에서 ‘눌러서 시작’을 선택하세요. 터미널이 열리면 닫지 마세요.\n' +
      '이미 접속했다면 시작 화면으로 돌아가 다시 진입하세요.';
    const report = () => {
      const elapsed = Math.floor((performance.now() - started) / 1000);
      const state = closed ? '실행기 종료 · '+exit+' · 별도 수집 프로세스 상태는 확인할 수 없습니다.' :
        spawned ? '수집기 프로세스 실행 중' : '수집기 실행 요청 중';
      const message = kind + ' · ' + elapsed + '초 경과 / 최대 ' + Math.ceil(timeout / 1000) +
        '초\n' + state + '\n' + log.summary() + '\n' + detail + (previous === undefined && spawned ? '\n' + guide : '');
      if (message !== lastMessage) progress(message);
      lastMessage = message;
    };
    let previous;
    report();
    for (;;) {
      await delay(250, null, { signal });
      log.poll();
      let text;
      try { text = await readFile(output,'utf8'); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
      if (!text && failure) throw Error(failure);
      if (!text && closed && log.failure) throw Error('수집기 종료 · '+exit);
      detail = text === undefined ? '결과 파일 대기 중' :
        text ? '결과 파일 수신 · 내용 확인 중' : '빈 결과 파일 · 기록 대기 중';
      log.record(detail);
      if (text && text === previous) {
        try { JSON.parse(text); }
        catch {
          if (failure || (closed && kind !== 'pktmon')) throw Error('수집 파일이 불완전합니다.');
          detail = '결과 파일이 불완전합니다. 추가 기록 대기 중';
          log.record(detail);
          report();
          continue;
        }
        complete = true;
        detail = '계정과 장착 관계, 출력 수량 확인 중';
        progress(detail + '…');
        const account = await importAccountArchive(output, root, { automatic:true, signal, acceptedBuild:active?.build });
        log.record('계정 갱신 완료');
        return account;
      }
      previous = text;
      report();
    }
  } catch (e) {
    if (cancel.aborted) {
      log.record('사용자 취소');
      throw Error('갱신을 취소했습니다.');
    }
    const message = signal.aborted ? '수집 시간 초과 · '+Math.ceil(timeout/1000)+'초 · '+
      (closed && !complete ? '실행기 종료 · '+exit+' · ' : '')+detail : e.message;
    log.record(signal.aborted ? '수집 시간 초과 · '+detail : '계정 갱신 실패');
    if (closed && !log.failure && !failure && !complete) log.record('실행기 종료 원인 미확인');
    await log.settle();
    throw Error(message+'\n'+log.summary()+(closed && !log.failure && !failure && !complete ?
      '\n실행기 종료 원인 미확인' : ''));
  } finally {
    if (child && !closed) child.kill();
    await log.finish();
    // An elevated process may outlive its launcher. Never read its late result.
    if (!complete && child && kind === 'pktmon' && cancel.aborted) setTimeout(clean, 155000).unref();
    else await clean();
  }
}
