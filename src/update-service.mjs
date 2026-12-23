import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { onlineVersion, previousGameVersion, restoreGameData } from './sync-core.mjs';
import { chooseGame, detectGame, compatibility } from './game-compatibility.mjs';
import { getAccountRecovery, restoreAccountBackup } from './account-recovery.mjs';
import { collectorManager, bundled } from './collector-updates.mjs';

export function updateService(root,vault,smoke=false) {
  const manager=collectorManager(root,vault);
  const base=join(root,'.local-data');
  let online=null, note='온라인 확인 전';
  async function status(check=false) {
    const [game,db,recovery,previousDB]=await Promise.all([
      smoke?{installed:null,source:'모의 검사'}:detectGame(root),
      readFile(join(base,'game','current.json'),'utf8').then(text=>JSON.parse(text).version).catch(()=>null),
      getAccountRecovery(root),previousGameVersion(root)
    ]);
    if(check && !smoke){
      const [a,b]=await Promise.allSettled([onlineVersion(),manager.check(game.installed||db)]);
      online=a.status==='fulfilled'?a.value:'조회 실패';
      note=b.status==='fulfilled'?b.value:(b.reason?.message==='fetch failed'?'오프라인 · 설치본 유지':b.reason.message);
      await mkdir(base,{recursive:true});
      const info={at:new Date().toISOString(),installed:game.installed,db,online,collector:b.status==='fulfilled'?b.value:'조회 실패'};
      await writeFile(join(base,'update-last.log'),JSON.stringify(info)).catch(()=>{note+=' · 기록 저장 실패';});
    }
    let tools;
    try {tools=await manager.status();}
    catch {tools={current:bundled,broken:true};}
    const state=compatibility(game.installed,db,tools.current);
    if(tools.broken) {
      state.canTry=false;
      state.warnings.push('설치 정보가 손상되었습니다. 기본 수집기로 복원하세요.');
    }
    const target=game.installed||db;
    if (!target || !tools.offer?.supportedGameVersions.includes(target.split('.').slice(0,2).join('.')))
      tools.offer=null;
    return {...game,...state,...tools,db,previousDB,recovery,online,note};
  }
  return {
    status,
    async options(force){
      const active=await manager.active();
      const {installed}=await detectGame(root);
      return {installed,active,force:force===true};
    },
    async change(action,value){
      switch(action){
        case 'folder': await chooseGame(root,value); break;
        case 'auto': await chooseGame(root,null); break;
        case 'restoreDB': await restoreGameData(root); break;
        case 'restoreAccount': await restoreAccountBackup(root); break;
        case 'install':
          if(!value || (await status()).offer?.sha256!==value) throw Error('호환성 정보를 다시 확인하세요.');
          await manager.install(value); break;
        case 'rollback': await manager.rollback(); break;
        case 'reset': await manager.reset(); break;
        default: throw Error('지원하지 않는 작업입니다.');
      }
      if(action!=='restoreAccount') note='변경됨 · 온라인 확인 필요';
      return status(action==='folder'||action==='auto');
    }
  };
}
