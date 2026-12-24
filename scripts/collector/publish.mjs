// Runs on a clean runner. Never execute the artifact from the unprivileged job here.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, lstatSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

const {VERSION,GAME,SHA,LIB,GITHUB_SHA,GITHUB_RUN_ID,GITHUB_REPOSITORY:repo}=process.env;
if(repo!=='danhk0612/HSR-CHA-Optimizer'||!/^0\.\d+\.\d+-lineups\.1$/.test(VERSION)||
  !/^\d+\.\d+$/.test(GAME)||![SHA,LIB,GITHUB_SHA].every(x=>/^[a-f0-9]{40}$/.test(x)))throw Error('Invalid build metadata');
const gh=(...args)=>execFileSync('gh',args,{encoding:'utf8',timeout:120000}).trim();
const api=path=>JSON.parse(gh('api','repos/'+repo+'/'+path));
const tag='collector-v'+VERSION;
const base='candidate/';
const path='updates/automatic.json';
const current=()=>api('commits/main').sha;
if(current()!==GITHUB_SHA)throw Error('main changed during build; rerun from current main');
const digest=file=>createHash('sha256').update(readFileSync(base+file)).digest('hex');
for(const file of ['lineups.exe','LICENSE']){
  const st=lstatSync(base+file);
  if(!st.isFile()||st.size<500||st.size>95000000)throw Error('Invalid artifact');
}
if(!readFileSync(base+'LICENSE','utf8').includes('MIT License'))throw Error('Missing license');
const item={version:VERSION,build:VERSION,lineups:true,accountSchemaVersion:4,supportedGameVersions:[GAME],
  sha256:digest('lineups.exe'),source:SHA,library:LIB};
const old=existsSync(path)?JSON.parse(readFileSync(path,'utf8')).collectors:[];
if(old.some(x=>x.version===VERSION))throw Error('Duplicate version');
const catalog={schemaVersion:1,workflow:{run:Number(GITHUB_RUN_ID),commit:GITHUB_SHA},collectors:[item,...old]};
writeFileSync(base+'compatibility.json',JSON.stringify({schemaVersion:1,collectors:[item]},null,2)+'\n');
const names=['lineups.exe','LICENSE','compatibility.json'];
writeFileSync(base+'SHA256SUMS.txt',names.map(n=>digest(n)+'  '+n+'\n').join(''));
names.push('SHA256SUMS.txt');
const releases=api('releases?per_page=100');
if(!releases.some(r=>r.tag_name===tag)){
  gh('release','create',tag,'--target',GITHUB_SHA,'--latest=false','--title','편성 수집기 '+VERSION+' · 게임 '+GAME+'.x',
    '--notes','Optimizer 독립 업데이트용 Windows x64 수집기입니다. 게임 '+GAME+'.x용 라이브러리 기반으로 빌드하고 자동 테스트를 통과했습니다. 실계정 수집 성공은 별도 확인이 필요합니다.\n\n[공식 소스](https://github.com/IceDynamix/reliquary-archiver/commit/'+SHA+') · [검증 기록](https://github.com/'+repo+'/actions/runs/'+GITHUB_RUN_ID+')',
    ...names.map(n=>base+n));
}
const release=api('releases/tags/'+tag);
if(release.draft||release.prerelease||release.author.id!==41898282||release.target_commitish!==GITHUB_SHA)
  throw Error('Unexpected release origin');
for(const n of names)if(release.assets.find(a=>a.name===n)?.digest!=='sha256:'+digest(n))throw Error('Asset digest mismatch');
const variables={input:{branch:{repositoryNameWithOwner:repo,branchName:'main'},expectedHeadOid:GITHUB_SHA,
  message:{headline:'Publish tested collector '+VERSION+' for '+GAME+'.x'},
  fileChanges:{additions:[{path,contents:Buffer.from(JSON.stringify(catalog,null,2)+'\n').toString('base64')}]}}};
const query='mutation($input:CreateCommitOnBranchInput!){createCommitOnBranch(input:$input){commit{oid signature{isValid}}}}';
const result=JSON.parse(execFileSync('gh',['api','graphql','--input','-'],{
  input:JSON.stringify({query,variables}),encoding:'utf8'}));
const commit=result.data.createCommitOnBranch.commit;
if(!commit.signature?.isValid)throw Error('Missing GitHub signature');
console.log('Published',tag,commit.oid);
