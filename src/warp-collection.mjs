import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { loadAccountData } from './account-files.mjs';
import { saveWarpHistory } from './warp-history.mjs';

const url = 'https://github.com/biuuu/star-rail-warp-export/releases/download/v0.3.2/StarRailWarpExport.zip';
const zipHash = '1cb8d76e39f2a606edbaeeb5096fd1193f965c46af3624adb7e7b4a650ba2410';
const exeHash = '8e0eef8147b44ef53b3bf292dc1bf4c647212a8adede76a3e5539e08b09ccfe4';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function powershell(script, env, signal) {
  const ps = join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  return promisify(execFile)(ps,['-NoProfile','-NonInteractive','-Command',script],
    { signal, env:{...process.env,...env}, windowsHide:true, timeout:30000 });
}

export async function prepareWarp(root, dir, signal, download=fetch) {
  const cache = resolve(root,'.local-data','tools','StarRailWarpExport-0.3.2.zip');
  await mkdir(resolve(root,'.local-data','tools'),{recursive:true});
  let bytes = await readFile(cache).catch(()=>null);
  if (!bytes || digest(bytes)!==zipHash) {
    const response = await download(url,{signal});
    const final = new URL(response.url);
    if (!response.ok || final.protocol!=='https:' ||
        !['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(final.hostname))
      throw Error('공식 워프 수집기 다운로드 실패');
    bytes = Buffer.from(await response.arrayBuffer());
    if (digest(bytes)!==zipHash) throw Error('워프 수집기 SHA-256 불일치');
    const temp = cache+'.'+randomUUID();
    try {
      await writeFile(temp,bytes,{flag:'wx'});
      signal.throwIfAborted();
      await rename(temp,cache);
    } finally { await rm(temp,{force:true}); }
  }
  // Only expand the pinned release, including its Electron runtime, into an empty run directory.
  const archive = join(dir,'release.zip');
  await writeFile(archive,bytes,{flag:'wx'});
  await powershell(`$ErrorActionPreference='Stop'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $sha=[Security.Cryptography.SHA256]::Create()
    $hash=[BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($env:WARP_ZIP))).Replace('-','')
    if ($hash -ne $env:WARP_HASH) {exit 1}
    [IO.Compression.ZipFile]::ExtractToDirectory($env:WARP_ZIP,$env:WARP_DIR)`,
    { WARP_ZIP:archive,WARP_HASH:zipHash,WARP_DIR:dir },signal);
  const path = join(dir,'StarRailWarpExport.exe');
  if (digest(await readFile(path))!==exeHash) throw Error('워프 수집기 실행 파일 검증 실패');
  await mkdir(join(dir,'userData'));
  await writeFile(join(dir,'userData','config.json'),JSON.stringify({
    urls:[],lang:'ko-kr',autoUpdate:false,proxyMode:false,fetchFullHistory:true,
  }));
  return path;
}

function launch(path,dir) {
  return spawn(path,['--user-data-dir='+join(dir,'profile'),'--force-renderer-accessibility'],
    { cwd:dir,stdio:'ignore' });
}

async function clickLoad(child,signal) {
  const script = await readFile(new URL('./warp-load.ps1',import.meta.url),'utf8');
  await powershell(script,{ WARP_PID:String(child.pid) },signal);
}

async function waitForHistory(dir, signal, stopped) {
  const folder = join(dir,'userData');
  let last;
  while (true) {
    await delay(350,null,{signal});
    const files = (await readdir(folder)).filter(name=>/^gacha-list-\d+\.json$/.test(name));
    if (files.length>1) throw Error('서로 다른 계정의 기록이 감지되었습니다.');
    if (files.length) {
      const text = await readFile(join(folder,files[0]),'utf8');
      if (last===text) {
        try { return JSON.parse(text); }
        catch { throw Error('워프 기록 파일이 불완전합니다.'); }
      }
      last=text;
    } else if (stopped()) throw Error('결과를 받기 전에 수집기가 닫혔습니다.');
  }
}

export async function collectWarps(root, progress, cancel,
    {prepare=prepareWarp, run=launch, load=clickLoad, timeout=300000}={}) {
  const signal = AbortSignal.any([cancel,AbortSignal.timeout(timeout)]);
  const {scanner,imported} = await loadAccountData(root);
  if (!scanner.metadata?.uid) throw Error('계정 자료를 먼저 갱신하세요.');
  const dir = await mkdtemp(resolve(root,'.local-data','warp-run-'));
  let child, closed, stopped=false;
  let stage = '워프 수집기 준비 실패 · 네트워크와 저장 공간을 확인하세요.';
  try {
    progress('Star Rail Warp Export 준비 중… 게임에서 워프 기록 목록을 열어 두세요.');
    const path = await prepare(root,dir,signal);
    signal.throwIfAborted();
    stage='워프 수집기를 실행할 수 없습니다.';
    child=run(path,dir);
    closed=new Promise(done=>{
      child.once('error',()=>{stopped=true;});
      child.once('close',()=>{stopped=true;done();});
    });
    progress('수집기 창에서 데이터를 불러옵니다. 게임의 기록 화면을 열어 두세요.');
    try {
      await load(child,signal);
      progress('워프 6종을 조회하고 있습니다. 수집기 창을 닫지 마세요. 오류가 보이면 갱신을 취소하고 기록 화면을 다시 여세요.');
    } catch {
      signal.throwIfAborted();
      progress('수집기 창에서 ‘데이터 로드’를 눌러 주세요. 조회가 끝나면 자동으로 반영됩니다.');
    }
    stage='워프 기록을 받지 못했습니다. 게임에서 기록 목록을 다시 열고 시도하세요.';
    const data = await waitForHistory(dir,signal,()=>stopped);
    progress('계정과 워프 기록을 확인하고 있습니다.');
    const current = await loadAccountData(root);
    if (current.imported.importedAt!==imported.importedAt ||
        String(current.scanner.metadata?.uid)!==String(scanner.metadata.uid))
      throw Error('조회 중 계정 자료가 변경되었습니다.');
    if (String(data?.uid)!==String(scanner.metadata.uid))
      throw Error('현재 계정과 워프 기록의 UID가 다릅니다.');
    stage='워프 기록이 불완전하거나 저장할 수 없습니다.';
    return await saveWarpHistory(root,scanner,data,signal);
  } catch (error) {
    if (cancel.aborted) throw Error('워프 기록 갱신을 취소했습니다.');
    if (signal.aborted) throw Error('워프 조회 시간이 초과되었습니다.');
    if (/^(현재 계정과|조회 중 계정|결과를 받기|서로 다른 계정|조회된 워프|워프 6종|워프 기록 파일이|같은 워프 기록|캐릭터 이벤트|광추 이벤트|상시|초보자|컬래버)/.test(error.message))
      throw error;
    throw Error(stage);
  } finally {
    if (child && !stopped) child.kill();
    if (closed) await closed;
    await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:150});
  }
}
