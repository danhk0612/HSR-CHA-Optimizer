import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const html = await readFile(join(process.cwd(), 'public', 'index.html'), 'utf8');
const desktop = await readFile(join(process.cwd(), 'src', 'desktop.cjs'), 'utf8');
const preload = await readFile(join(process.cwd(), 'src', 'desktop-preload.cjs'), 'utf8');
const realSmoke = await readFile(join(process.cwd(), 'src', 'real-account-smoke.cjs'), 'utf8');
const pkg = JSON.parse(await readFile(join(process.cwd(), 'package.json'), 'utf8'));
const realSmokeRunner = await readFile(join(process.cwd(), 'scripts', 'smoke-real-windows.mjs'), 'utf8');


test('the five data kinds are independent fixed tabs, not one shared dropdown or search', () => {
  for (const name of ['characters', 'lightCones', 'relics', 'ornaments', 'materials']) {
    assert.match(html, new RegExp("id:'" + name + "'"));
  }
  assert.doesNotMatch(html, /groupCheckboxes/);
  assert.match(html, /views\.set\(group\.id,view\)/);
  assert.match(html, /const view=createView\(group,rows\)/);
  assert.match(html, /const search=make\('input'\);search\.type='search'/);
  assert.match(html, /view\.filtered=filterRows\(view\.rows,f\)/);
  assert.match(html, /view\.selected=new Set|selected:new Set\(\)/);
  assert.doesNotMatch(html, /id="inventoryGroup"/);
});

test('legacy stacked panels and obsolete IPC controls are absent from the active interface', () => {
  for (const oldId of ['legacyOptions', 'publicEditor', 'fullAccountPanel', 'candidateMode',
    'sheetEditor', 'warpPanel', 'inventoryExplorer', 'inventorySearch', 'inventoryRows']) {
    assert.ok(!html.includes('id="' + oldId + '"'), 'legacy panel still visible: ' + oldId);
  }
  for (const oldHandler of ['hsr:enemy-sync', 'hsr:public-export', 'hsr:full-account-export',
    'hsr:manual-save', 'hsr:warp-save', 'hsr:export']) {
    assert.ok(!desktop.includes(oldHandler), 'obsolete IPC handler still exposed: ' + oldHandler);
    assert.ok(!preload.includes(oldHandler), 'obsolete IPC bridge still exposed: ' + oldHandler);
  }
  assert.doesNotMatch(html, /gender|성별/);
});

test('explicit direct selections are collected for output with per-tab ordering', () => {
  assert.match(html, /resolveSelection/);
  assert.match(html, /const view=views\.get\(group\.id\)/);
  assert.match(html, /const rows=filterRows\(view\.rows,readFilter\(view,true\)\)/);
  assert.match(html, /if\(view\.selected\.has\(row\.key\)\)/);
  assert.match(html, /return \{keys,orderKeys\}/);
  for (const required of ['purpose','tabBar','tabPanels','exportCounts','exportFormat',
    'previewExport','saveExport','profile','importArchive','syncGame']) {
    assert.ok(html.includes('id="' + required + '"'), required + ' is missing');
  }
});

test('packaged Electron smoke verifies actual tab interactions, not only presence of controls', () => {
  const inlineScripts = [...desktop.matchAll(/executeJavaScript\(`([\s\S]*?)`\)/g)]
    .map(match => match[1]);
  assert.equal(inlineScripts.length, 3);
  for (const script of inlineScripts) {
    assert.doesNotThrow(() => new Function('return ' + script));
  }
  const collection = inlineScripts[1];
  assert.ok(collection.includes("byId('progress').open"));
  assert.ok(collection.includes("byId('collectionError').open"));
  assert.ok(collection.includes("byId('errorDetail').textContent.includes('종료 코드 7')"));
  const interaction = inlineScripts[2];
  for (const expected of [
    "field('characters', 'query')",
    "field('lightCones', 'query')",
    "switchTab('lightCones')",
    "field('relics', 'statKey')",
    "field('ornaments', 'statKey')",
    "act('materials', 'selectFiltered')",
    "act('materials', 'next')",
    "document.getElementById('previewExport').click()",
    "document.getElementById('saveExport').click()",
  ]) {
    assert.ok(interaction.includes(expected), 'GUI action is missing from smoke: ' + expected);
  }
  assert.match(desktop, /ipcMain\.handle\('hsr:inventory-catalog'/);
  assert.match(desktop, /const savedFile = join\(smokeRoot, 'selected-items.json'\)/);
  assert.match(desktop, /savedRequest\.keys\.length !== 60/);
});

test('real account smoke keeps account read-only and verifies three user-facing formats', () => {
  assert.doesNotThrow(() => new Function(realSmoke));
  assert.match(desktop, /accountRoot = app\.isPackaged \? app\.getPath\('userData'\) : process\.cwd\(\)/);
  assert.ok(desktop.indexOf('const accountRoot') < desktop.indexOf("app.setPath('userData'"));
  assert.match(desktop, /realAccountSmoke \? accountRoot : \(smokeRoot \?\? accountRoot\)/);
  assert.match(desktop, /filePath: join\(smokeRoot, 'real-selected\.' \+ extension\)/);
  assert.match(desktop, /require\('\.\/real-account-smoke\.cjs'\)/);
  for (const category of ['characters','lightCones','relics','ornaments','materials']) {
    assert.ok(realSmoke.includes(category), 'missing real account category: ' + category);
  }
  for (const extension of ['json','md','html']) {
    assert.ok(realSmoke.includes("'real-selected." + extension + "'"),
      'real account format not verified: ' + extension);
  }
  assert.match(realSmoke, /new DOMParser\(\)/);
  assert.match(realSmoke, /htmlCheck\.rows !== 10/);
  assert.match(realSmoke, /temporaryOutputOnly: true/);
  assert.match(realSmokeRunner, /await rm\(tempRoot, \{ recursive: true, force: true/);
  assert.match(realSmokeRunner, /--smoke-temp-dir=/);
  assert.match(desktop, /suppliedSmokeDir/);
  assert.match(pkg.scripts['verify:local-win'], /npm run smoke:real-win/);
  assert.doesNotMatch(pkg.scripts['verify:win'], /smoke:real-win/);
});

test('automatic checks are separate from manual settings and skip network in smoke mode', () => {
  for (const key of ['startup','beforeCollect','gameData','collector','experimental']) {
    assert.ok(html.includes('type="checkbox" name="'+key+'"'));
  }
  assert.ok(html.includes("if(desktop)await automatic('startup')"));
  assert.ok(html.includes("await automatic('beforeCollect')??await desktop.versions(false)"));
  assert.ok(html.includes('if(v.changedDB)await loadAccount(true)'));
  assert.ok(html.includes('if(keep)view.selected=views.get(group.id).selected'));
  assert.ok(html.includes("if(v&&(action==='restoreAccount'||action==='restoreDB'))await loadAccount()"));
  assert.ok(preload.includes("ipcRenderer.invoke('hsr:automatic',trigger)"));
  assert.match(desktop,/ipcMain\.handle\('hsr:automatic',\(_,trigger\)=>exclusive\(async\(\)=>\{[^}]+if\(smokeMode\) return null;[^}]+updates\.automatic\(trigger\)/);
  assert.ok(desktop.includes("byId('saveSettings').click()"));
  assert.ok(desktop.includes('saved.settings.startup===wasEnabled'));
  assert.ok(desktop.includes('settings.startup!==wasEnabled'));
  assert.ok(html.includes('HSR-CHA-Optimizer '+pkg.version+' · 계정 자료'));
});

test('preflight uses fresh compatibility, preserves selections on DB changes and falls back offline', async () => {
  const source=html.slice(html.indexOf('async function automatic(trigger)'),html.indexOf('if(desktop){',html.indexOf('async function approveVersion')));
  const makeApproval=new Function('desktop','$','notify','friendly','loadAccount',source+';return approveVersion;');
  const calls=[];
  let offline=false;
  const desktopBridge={
    async automatic(trigger){
      calls.push(trigger);
      if(offline)throw Error('offline');
      return {requiresForce:false,changedDB:true,summary:'updated'};
    },
    async versions(check){ calls.push(['local',check]); return {requiresForce:false}; }
  };
  const dialog={querySelector:()=>({}),showModal(){calls.push('open');},close(){calls.push('close');}};
  const approve=makeApproval(desktopBridge,id=>id==='progress'?dialog:{},
    msg=>calls.push(msg),e=>e.message,keep=>calls.push(['load',keep]));
  assert.equal(await approve(),false);
  assert.deepEqual(calls,['open','beforeCollect','updated','close',['load',true]]);
  calls.length=0;
  offline=true;
  assert.equal(await approve(),false);
  assert.deepEqual(calls,['open','beforeCollect','자동 업데이트 실패 · 기존 설치본 유지 · offline','close',['local',false]]);
});
