import { appendFileSync } from 'node:fs';
const output=(key,value)=>appendFileSync(process.env.GITHUB_OUTPUT,key+'='+value+'\n');
async function get(path){
  const r=await fetch('https://api.github.com/repos/'+path,{signal:AbortSignal.timeout(20000)});
  if(!r.ok) throw Error('GitHub metadata '+r.status);
  return r.json();
}
const repo='IceDynamix/reliquary-archiver';
const release=await get(repo+'/releases/latest');
const tag=release.tag_name;
if(!/^v\d+\.\d+\.\d+$/.test(tag)||release.draft||release.prerelease) throw Error('Unexpected upstream release');
const name=tag.slice(1)+'-lineups.1';
output('version',name);
const old=await fetch('https://raw.githubusercontent.com/danhk0612/HSR-CHA-Optimizer/main/updates/automatic.json');
if(!old.ok && old.status!==404) throw Error('Cannot read active channel');
if(old.ok && (await old.json()).collectors.some(x=>x.version===name)){
  console.log('Already published',name);
  process.exit(0);
}
const sha=(await get(repo+'/commits/'+tag)).sha;
if(!/^[a-f0-9]{40}$/.test(sha)) throw Error('Invalid upstream commit');
const lock=await (await fetch('https://raw.githubusercontent.com/'+repo+'/'+sha+'/Cargo.lock')).text();
const pinned=lock.match(/name = "reliquary"\r?\nversion = "(\d+\.\d+\.\d+)"\r?\nsource = "git\+https:\/\/github.com\/IceDynamix\/reliquary\?tag=v\1#([a-f0-9]{40})"/);
if(!pinned) throw Error('Library is not pinned to a release');
const lib=await get('IceDynamix/reliquary/commits/v'+pinned[1]);
const game=lib.commit.message.split('\n')[0].match(/Update protos for version (\d+\.\d+)\s*$/i)?.[1];
if(lib.sha!==pinned[2]||!game) throw Error('Game support needs review');
for(const [key,value] of Object.entries({sha,lib:lib.sha,libtag:'v'+pinned[1],game,tag,build:'yes'}))output(key,value);
console.log('Candidate',name,sha,game);
