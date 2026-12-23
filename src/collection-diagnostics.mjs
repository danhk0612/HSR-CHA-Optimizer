import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { StringDecoder } from 'node:string_decoder';

const logPath = root => join(root,'.local-data','collection-last.log');
export async function lastLog(root) {
  try { return await readFile(logPath(root),'utf8'); }
  catch (e) { return e.code === 'ENOENT' ? '기록된 갱신이 없습니다.' : '진단 기록을 읽을 수 없습니다.'; }
}

export function monitorState(text) {
  if (/패킷 모니터가 실행되고 있지 않습니다|Packet Monitor is not running/i.test(text)) return '중지됨';
  if (/access is denied|액세스가 거부|관리자 권한/i.test(text)) return '조회 권한 없음';
  if (/^\s*(패킷 카운터,\s*패킷 캡처|Packet counters,\s*packet capture)/im.test(text)) return '패킷 캡처 실행 중';
  if (/^\s*(로깅 모드|Logging mode)\s*:|Packet Monitor is running/im.test(text)) return '실행 중 · 캡처 여부 미확인';
  return '상태 확인 불가';
}

export async function queryMonitor() {
  if (process.platform !== 'win32') return 'Windows 전용';
  try {
    const {stdout} = await promisify(execFile)(join(process.env.SystemRoot,'System32','pktmon.exe'),
      ['status'],{windowsHide:true,timeout:1800,encoding:'buffer'});
    const text = stdout.toString();
    return monitorState(text.includes('\uFFFD') ? new TextDecoder('euc-kr').decode(stdout) : text);
  } catch (e) {
    if (e.killed) return '조회 시간 초과';
    if (e.code === 'ENOENT') return 'pktmon.exe 없음';
    if (e.code === 'EACCES' || e.code === 5 || monitorState(String(e.stdout)) === '조회 권한 없음')
      return '조회 권한 없음';
    return '조회 실패';
  }
}

// Never persist raw collector output, command lines, identifiers or paths.
const events = [
  [/This game version is not supported yet/i,'현재 게임 버전 미지원',true],
  [/Failed to escalate privileges/i,'관리자 권한 요청 실패',true],
  [/Failed to start packet capture|Cannot start capturing/i,'패킷 캡처 시작 실패',true],
  [/access is denied|permission denied|액세스가 거부|os error 5\b/i,'접근 권한 거부',true],
  [/Failed to write to |aborting write/i,'결과 파일 저장 실패',true],
  [/unexpected argument|invalid value for/i,'실행 인수 오류',true],
  [/os error 183\b/i,'Windows 오류 183 · 이미 존재하는 리소스',true],
  [/os error 1223\b/i,'Windows 오류 1223 · 요청 취소',true],
  [/panicked|wrote crashlog/i,'수집기 내부 오류',true],
  [/skipped writing output/i,'수집기가 결과 저장을 건너뜀',true],
  [/Administrative privileges are required/i,'관리자 권한 필요'],
  [/listening with a timeout of/i,'수집 대기 시작'],
  [/detected login end/i,'로그인 완료 감지'],
  [/retrieved all relevant packets/i,'필요한 데이터 수신 완료'],
  [/exporting collected data/i,'결과 변환 중'],
  [/wrote output to/i,'결과 저장 완료'],
  [/\bERROR\b/,'분류되지 않은 오류'],
  [/\bWARN\b/,'분류되지 않은 경고'],
];

export function diagnostics(root,kind,probe=queryMonitor) {
  const lines = [], seen = new Set();
  let monitor = kind === 'pktmon' ? '조회 중' : '해당 없음 (Npcap)';
  let pending, next = 0, last = '', fatal = '', stopped = false, saveFailed = false;
  let writes = Promise.resolve();
  function record(message) {
    if (stopped || seen.has(message) || lines.length >= 80) return;
    seen.add(message);
    lines.push(new Date().toISOString()+'  '+message);
    const snapshot = lines.join('\n')+'\n';
    writes = writes.then(()=>writeFile(logPath(root),snapshot,'utf8')).catch(()=>{ saveFailed=true; });
  }
  record(kind+' · 갱신 시작');
  function inspect(line) {
    const text = stripVTControlCharacters(line);
    for (const [pattern,label,serious] of events) {
      if (!pattern.test(text)) continue;
      if (serious && (!fatal || fatal === '수집기 내부 오류')) fatal = label;
      last = label;
      record('수집기 · '+label);
      if (serious) {
        const code = text.match(/os error (2|3|5|32|87|183|1223)\b/i)?.[1];
        if (code) {
          const description = code === '5' ? ' · 접근 권한 거부' : '';
          record('수집기 · Windows 오류 '+code+description);
          if (fatal === label && !label.includes('Windows 오류')) fatal += ' (Windows '+code+description+')';
        }
      }
      break;
    }
  }
  function attach(stream) {
    if (!stream) return;
    let rest = '';
    const decoder = new StringDecoder('utf8');
    stream.on('data',chunk=>{
      const parts = (rest+decoder.write(chunk)).split(/[\r\n]/);
      rest = parts.pop().slice(-4096);
      parts.forEach(inspect);
    });
    stream.on('end',()=>inspect(rest+decoder.end()));
    stream.on('error',()=>record('수집기 출력 읽기 실패'));
  }
  function poll() {
    if (kind !== 'pktmon' || pending || performance.now()<next || stopped) return;
    next=performance.now()+2000;
    pending=probe().catch(()=>'조회 실패').then(value=>{
      if (monitor !== value) {
        monitor=value;
        // Preserve transitions, including a return to the initial state.
        seen.delete('Windows 패킷 모니터 · '+monitor);
        record('Windows 패킷 모니터 · '+monitor);
      }
    }).finally(()=>{pending=null;});
  }
  return {
    record, attach, poll,
    get failure(){return fatal;},
    summary(){
      return 'Windows 패킷 모니터 · '+monitor+'\n수집기 로그 · '+(fatal || last || '인식된 메시지 없음')+
        (saveFailed ? '\n진단 로그 저장 실패' : '');
    },
    async settle(){await pending; await writes;},
    async finish(){
      await pending;
      stopped=true;
      await writes;
    },
  };
}
