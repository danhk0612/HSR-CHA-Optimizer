// Developer only. Nothing is downloaded at account import time for this variant.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const temp = mkdtempSync(join(tmpdir(),'hsr-lineup-build-'));
const runtime = resolve(import.meta.dirname,'../../candidate');
const run = (cwd,command,...args)=>execFileSync(command,args,{cwd,stdio:'inherit'});
function clone(name,tag,revision) {
  const dir = join(temp,name);
  run(temp,'git','clone','--depth','1','--branch',tag,'https://github.com/IceDynamix/'+name+'.git',dir);
  if (execFileSync('git',['rev-parse','HEAD'],{cwd:dir,encoding:'utf8'}).trim()!==revision)
    throw Error('Unexpected upstream revision: '+name);
  return dir;
}
const {TAG,SHA,LIBTAG,LIB}=process.env;
const archiver=clone('reliquary-archiver',TAG,SHA);
const lib=clone('reliquary',LIBTAG,LIB);
run(archiver,'git','apply',join(import.meta.dirname,'archiver.patch'));
const dest=join(archiver,'src/export/fribbels/lineups');
mkdirSync(dest);
for (const name of ['GetAllLineupDataScRsp','GetCurLineupDataScRsp','SyncAllPresetLineupNotify',
  'LineupInfo','LineupAvatar','SpBarInfo','AvatarType','ExtraLineupType']) {
  copyFileSync(join(lib,'src/network/command/proto',name+'.rs'),join(dest,name+'.rs'));
}
process.env.CARGO_PROFILE_RELEASE_LTO='false';
process.env.CARGO_PROFILE_RELEASE_OPT_LEVEL='1';
process.env.CARGO_NET_GIT_FETCH_WITH_CLI='true';
for(const task of ['build','test'])
  run(archiver,'cargo',task,'--release','--locked','--no-default-features','--features','pktmon');
const bytes=readFileSync(join(archiver,'target/release/reliquary-archiver.exe'));
const digest=createHash('sha256').update(bytes).digest('hex');
mkdirSync(runtime,{recursive:true});
copyFileSync(join(archiver,'LICENSE'),join(runtime,'LICENSE'));
writeFileSync(join(runtime,'lineups.exe'),bytes);
writeFileSync(join(runtime,'sha256.txt'),digest+'\n');
console.log('Local lineup collector SHA-256',digest);

const exe=join(runtime,'lineups.exe');
const help=execFileSync(exe,['--help'],{encoding:'utf8',timeout:15000});
for(const flag of ['--no-update','--exit-after-capture','--lineup-wait'])
  if(!help.includes(flag)) throw Error('CLI incompatibility: '+flag);
if(!readFileSync(join(archiver,'Cargo.toml'),'utf8').includes('version = "'+TAG.slice(1)+'"')) throw Error('Version mismatch');
