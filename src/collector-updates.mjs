import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import release from './collector-release.json' with {type:'json'};

export const bundled = Object.freeze(release);
const repo = 'danhk0612/HSR-CHA-Optimizer';
const index = 'updates/collectors.json';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const version = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[a-z0-9.]{1,32})?$/;
const valid = item => item && typeof item.version==='string' && typeof item.build==='string' &&
  typeof item.sha256==='string' && version.test(item.version) && version.test(item.build) &&
  item.accountSchemaVersion === 4 && item.lineups === true && /^[0-9a-f]{64}$/.test(item.sha256) &&
  Array.isArray(item.supportedGameVersions) && item.supportedGameVersions.length > 0 &&
  item.supportedGameVersions.every(v=>typeof v==='string' && /^\d+\.\d+$/.test(v));
export const supports = (item,game) => !!game && item.supportedGameVersions.includes(game.split('.').slice(0,2).join('.'));

export async function verifiedCatalog(request=fetch) {
  const signal=AbortSignal.timeout(9000);
  const api='https://api.github.com/repos/'+repo;
  const get=async url=>{
    const response=await request(url,{signal,redirect:'error'});
    if (!response.ok) throw Error('호환성 정보 조회 실패 · HTTP '+response.status);
    return response.json();
  };
  // Only the owner's verified change to this exact file on the default branch is trusted.
  const [head]=await get(api+'/commits?sha=main&path='+index+'&per_page=1');
  if (!head) return [];
  if (!/^[0-9a-f]{40}$/.test(head.sha) || head.author?.id!==10498064 || head.committer?.login!=='web-flow' ||
      head.commit?.verification?.verified!==true || head.commit.verification.reason!=='valid')
    throw Error('수집기 배포 정보의 작성자 또는 서명을 검증할 수 없습니다.');
  const data=await get('https://raw.githubusercontent.com/'+repo+'/'+head.sha+'/'+index);
  if (data.schemaVersion!==1 || !Array.isArray(data.collectors) || !data.collectors.every(valid))
    throw Error('지원하지 않는 수집기 배포 형식입니다.');
  return data.collectors;
}

export function collectorManager(root,vault,request=fetch) {
  const folder=join(root,'.local-data','tools','collectors');
  const pointer=join(folder,'active.bin');
  const file=item=>join(folder,item.version,item.sha256+'.exe');
  let offer=null;
  async function state(){
    try {
      const data=JSON.parse(vault.decryptString(await readFile(pointer)));
      if (![data.current,data.previous].every(x=>x===null||valid(x))) throw Error();
      return data;
    } catch(e){
      if(e.code==='ENOENT') return {current:null,previous:null};
      throw Error('설치된 수집기 정보 검증 실패 · 기본 수집기로 복원하세요.');
    }
  }
  async function atomic(path,bytes){
    const temp=path+'.'+randomUUID();
    try {
      await writeFile(temp,bytes,{flag:'wx'});
      await rename(temp,path);
    } finally { await rm(temp,{force:true}); }
  }
  async function activate(current,previous){
    if(!vault.isEncryptionAvailable()) throw Error('로컬 수집기 정보 보호 기능을 사용할 수 없습니다.');
    await mkdir(folder,{recursive:true});
    await atomic(pointer,vault.encryptString(JSON.stringify({current,previous})));
    offer=null;
  }
  async function verify(item){
    if(item && digest(await readFile(file(item)).catch(()=>Buffer.alloc(0)))!==item.sha256)
      throw Error('설치된 수집기 SHA-256 검증 실패 · 이전 또는 기본 수집기로 복원하세요.');
  }
  return {
    async active(){
      const {current}=await state();
      await verify(current);
      return current && {...current,path:file(current)};
    },
    async status(){
      const {current,previous}=await state();
      return {current:current??bundled,previous:previous??(current?bundled:null),offer};
    },
    async check(game){
      offer=null;
      const {current}=await state();
      const latest=(await verifiedCatalog(request)).find(x=>supports(x,game));
      if(latest && latest.sha256!==current?.sha256) offer=latest;
      return latest ? (offer?'호환 수집기 설치 가능':'호환 수집기 사용 중') : '등록된 호환 업데이트 없음';
    },
    async install(hash){
      const item=offer;
      if (!item || item.sha256!==hash) throw Error('수집기 업데이트를 다시 확인하세요.');
      const {current}=await state();
      const url='https://github.com/'+repo+'/releases/download/collector-v'+item.version+'/lineups.exe';
      const response=await request(url,{signal:AbortSignal.timeout(60000)});
      const final=new URL(response.url);
      if(!response.ok || final.protocol!=='https:' ||
        !['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(final.host))
        throw Error('수집기 다운로드 실패');
      const bytes=Buffer.from(await response.arrayBuffer());
      if(digest(bytes)!==item.sha256) throw Error('수집기 SHA-256 불일치');
      await mkdir(join(folder,item.version),{recursive:true});
      await atomic(file(item),bytes);
      await verify(item);
      await activate(item,current);
    },
    async rollback(){
      const {current,previous}=await state();
      if(!current && !previous) throw Error('이전 수집기가 없습니다.');
      await verify(previous);
      await activate(previous,current);
    },
    async reset(){ await rm(pointer,{force:true}); offer=null; }
  };
}
