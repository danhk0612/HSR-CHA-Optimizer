import { execFile } from 'node:child_process';
import { access, readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import { dirname, join, isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { bundled, supports } from './collector-updates.mjs';

const settings=root=>join(root,'.local-data','game-folder.json');
export async function readInstalled(folder) {
  if (!folder || !isAbsolute(folder) || folder.startsWith('\\\\')) return null;
  try {
    await access(join(folder,'StarRail.exe'));
    const ini=await readFile(join(folder,'config.ini'),'utf8');
    return /^\s*game_version\s*=\s*(\d+\.\d+\.\d+)\s*$/mi.exec(ini)?.[1]??null;
  } catch {return null;}
}
export async function chooseGame(root,folder) {
  if (!folder) return rm(settings(root),{force:true});
  if (!await readInstalled(folder)) throw Error('StarRail.exe와 game_version이 있는 config.ini가 함께 있는 폴더를 선택하세요.');
  await mkdir(dirname(settings(root)),{recursive:true});
  await writeFile(settings(root),JSON.stringify({folder}));
}
async function runningFolder() {
  if (process.platform!=='win32') return null;
  try {
    const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const {stdout}=await promisify(execFile)(ps,['-NoProfile','-NonInteractive','-Command',
      '[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-Process -Name StarRail -ErrorAction SilentlyContinue | Select-Object -First 1).Path'],
      {timeout:3500,windowsHide:true});
    return stdout.trim()?dirname(stdout.trim()):null;
  } catch {return null;}
}
export async function detectGame(root,running=runningFolder) {
  const manual=await readFile(settings(root),'utf8').then(t=>JSON.parse(t).folder).catch(()=>null);
  const folder=manual||await running();
  if (folder) return {installed:await readInstalled(folder),source:manual?'직접 지정':'실행 중인 게임'};
  const installed=await readInstalled(join(process.env.ProgramFiles||'','Star Rail','Games'));
  return {installed,source:installed?'기본 설치 폴더':'설치 경로 미확인'};
}
export function compatibility(installed,local,item=bundled) {
  const warnings=[];
  if (!installed) warnings.push('설치된 게임 버전을 확인할 수 없습니다.');
  if (!local) warnings.push('게임 자료를 먼저 받으세요.');
  else if (installed && installed!==local) warnings.push('게임과 로컬 DB 버전이 다릅니다. 미등록 항목은 ID로 표시합니다.');
  if (!supports(item,installed||local)) warnings.push('수집기 지원 범위 밖입니다. 결과가 없을 수 있습니다.');
  return {warnings,requiresForce:warnings.length>0,canTry:!!local};
}
