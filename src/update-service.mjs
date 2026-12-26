import { readFile, mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { currentGameManifest, gameDataFailure, previousGameVersion, restoreGameData, syncGameData, syncIfNewer } from './sync-core.mjs';
import { discoverGameSources } from './game-sources.mjs';
import { chooseGame, detectGame, compatibility } from './game-compatibility.mjs';
import { getAccountRecovery, restoreAccountBackup } from './account-recovery.mjs';
import { collectorManager, bundled, supports } from './collector-updates.mjs';

const defaults={startup:true,beforeCollect:true,gameData:true,collector:true,experimental:false};
function validateSettings(value){
  if(!value || Object.keys(value).length!==Object.keys(defaults).length ||
      !Object.keys(defaults).every(key=>typeof value[key]==='boolean'))
    throw Error('자동 업데이트 설정을 확인하세요.');
  return value;
}

export function updateService(root,vault,smoke=false,request=fetch,onProgress=()=>{}) {
  const manager=collectorManager(root,vault,request);
  const base=join(root,'.local-data');
  const config=join(base,'update-settings.json');
  let online=null, dbNotice='', note='온라인 확인 전';

  async function readSettings(){
    try { return validateSettings(JSON.parse(await readFile(config,'utf8'))); }
    catch(e){
      if(e.code==='ENOENT') return {...defaults};
      note='자동 업데이트 설정을 읽지 못해 자동 확인을 중지했습니다. 설정을 다시 저장하세요.';
      return {...defaults,startup:false,beforeCollect:false,gameData:false,collector:false};
    }
  }
  async function saveSettings(settings){
    validateSettings(settings);
    await mkdir(base,{recursive:true});
    const temp=config+'.'+randomUUID();
    try {
      await writeFile(temp,JSON.stringify(settings),{flag:'wx'});
      await rename(temp,config);
    } finally { await rm(temp,{force:true}).catch(()=>{}); }
  }
  // Pause automatic replacement before restoring, including across a restart.
  async function restore(key,work){
    const settings=await readSettings();
    if(settings[key]) await saveSettings({...settings,[key]:false});
    try { await work(); }
    catch(e){
      if(settings[key]) await saveSettings(settings);
      throw e;
    }
    note=(key==='gameData'?'게임 DB':'수집기')+' 복원 완료 · 해당 자동 업데이트를 껐습니다.';
  }

  async function status(check=false,trigger=null){
    const [game,local,recovery,backup,settings]=await Promise.all([
      smoke?{installed:null,source:'모의 검사'}:detectGame(root),
      currentGameManifest(root).catch(()=>null),
      getAccountRecovery(root),previousGameVersion(root),readSettings()
    ]);
    let manifest=local, db=local?.version??null, previousDB=backup;
    const messages=[];
    let changedDB=false, changedTool=false;
    if(!smoke && (check || (trigger && settings[trigger]))){
      try {
        if(trigger && settings.gameData){
          const result=await syncIfNewer(root,request,game.installed,onProgress);
          online=result.online;
          changedDB=result.changed;
          dbNotice=result.notice||'';
          if(changedDB){
            previousDB=await previousGameVersion(root);
            manifest=await currentGameManifest(root);
            db=manifest.version;
            messages.push('게임 DB '+db+' 갱신 완료');
          }
        } else {
          const plan=await discoverGameSources(request,game.installed);
          online=plan.version;
          dbNotice=plan.notice||(plan.enka?.version===null && plan.enka.commit!==manifest?.sources?.enka?.commit?
            'Enka 버전 미표기 · 갱신 시 실제 항목을 대조합니다.':'');
        }
        if(dbNotice)messages.push(dbNotice);
      } catch(error) {
        online='조회 실패';
        dbNotice='게임 DB 갱신 실패 · '+gameDataFailure(error)+(db?' · 기존 자료 유지':'');
        messages.push(dbNotice);
      }
      const target=game.installed||db;
      let collector='조회 실패';
      try {
        collector=note=await manager.check(target,settings.experimental);
        if(trigger && settings.collector){
          const {offer}=await manager.status();
          if(offer && (!offer.experimental || settings.experimental) && supports(offer,target)){
            // Preserve a verified rollback point. Do not replace a damaged selection silently.
            await manager.active();
            await manager.install(offer.sha256);
            changedTool=true;
            note='수집기 '+offer.version+' 설치 완료';
            messages.push(note);
          }
        }
      } catch(e) {
        note=e.message==='fetch failed'?'오프라인 · 설치본 유지':e.message;
        messages.push('수집기 확인 또는 설치 실패 · 기존 버전 유지');
      }
      const info={at:new Date().toISOString(),trigger:trigger||'manual',installed:game.installed,
        db,online,collector,changedDB,changedTool,summary:messages.join(' · ')};
      try {
        await mkdir(base,{recursive:true});
        await writeFile(join(base,'update-last.log'),JSON.stringify(info));
      } catch {note+=' · 기록 저장 실패';}
    }
    const result={changedDB,changedTool,summary:messages.join(' · ')};
    let tools;
    try {tools=await manager.status();}
    catch {tools={current:bundled,broken:true};}
    const state=compatibility(game.installed,db,tools.current);
    if(tools.broken) {
      state.canTry=false;
      state.warnings.push('설치 정보가 손상되었습니다. 기본 수집기로 복원하세요.');
    }
    if (!tools.offer || !supports(tools.offer,game.installed||db) ||
        (tools.offer.experimental && !settings.experimental)) tools.offer=null;
    const dbSource=manifest ? {
      provider:manifest.provider||'StarRailRes', primary:manifest.sources?.primary?.version??db,
      verified:manifest.sources?.enka?.version??null, excludedSets:manifest.excludedSets??[],
    } : null;
    return {...game,...state,...tools,db,dbSource,dbNotice,previousDB,recovery,online,note,settings,...result};
  }
  return {
    status,
    async syncGame(){
      const {installed}=await detectGame(root);
      try {
        const result=await syncGameData(root,onProgress,request,installed);
        online=result.online;
        dbNotice=result.notice||'';
        return result;
      } catch(error) {
        online='조회 실패';
        dbNotice='게임 DB 갱신 실패 · '+gameDataFailure(error);
        throw Error(dbNotice,{cause:error});
      }
    },
    async automatic(trigger){
      if(!['startup','beforeCollect'].includes(trigger)) throw Error('지원하지 않는 자동 확인 시점입니다.');
      return status(false,trigger);
    },
    async options(force){
      const active=await manager.active();
      const {installed}=await detectGame(root);
      return {installed,active,force:force===true};
    },
    async change(action,value){
      switch(action){
        case 'settings': await saveSettings(value); note='업데이트 설정 저장 완료'; break;
        case 'folder': await chooseGame(root,value); break;
        case 'auto': await chooseGame(root,null); break;
        case 'restoreDB': await restore('gameData',()=>restoreGameData(root)); dbNotice=''; break;
        case 'restoreAccount': await restoreAccountBackup(root); break;
        case 'install':
          if(!value || (await status()).offer?.sha256!==value) throw Error('호환성 정보를 다시 확인하세요.');
          await manager.install(value);
          note='수집기 설치 완료';
          break;
        case 'rollback': await restore('collector',()=>manager.rollback()); break;
        case 'reset': await restore('collector',()=>manager.reset()); break;
        default: throw Error('지원하지 않는 작업입니다.');
      }
      return status(action==='folder'||action==='auto');
    }
  };
}
