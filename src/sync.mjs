import { syncGameData } from './sync-core.mjs';
import { detectGame } from './game-compatibility.mjs';

const {installed} = await detectGame(process.cwd());

const result = await syncGameData(process.cwd(), ({ phase, done, total, filename, count }) => {
  if (phase) return console.log(phase);
  console.log(`[${done}/${total}] ${filename} (${count})`);
}, fetch, installed);
console.log(`Saved ${result.provider} ${result.version} -> ${result.target}`);
if (result.notice) console.log(result.notice);
if (result.sources.enka) console.log('Enka 교차 검증 통과 · ' + (result.sources.enka.version ?? '버전 미표기, 항목 대조'));
if (result.excludedSets?.length) console.log('미완성 유물 세트 제외 · ' + result.excludedSets.join(', '));
const changes = result.changes;
console.log(changes.status === 'initial'
  ? '변경 비교: 첫 스냅샷이므로 기준 데이터만 저장했습니다.'
  : `변경 비교: ${changes.previous.version} → ${changes.current.version}, ${changes.totals.changedTables}/${changes.tables.length}개 테이블, 추가 ${changes.totals.added}, 삭제 ${changes.totals.removed}, 변경 ${changes.totals.modified}`);
