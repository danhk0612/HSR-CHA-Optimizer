const { app, BrowserWindow, ipcMain, dialog, safeStorage } = require('electron');
const { join } = require('node:path');
const { writeFile, readFile } = require('node:fs/promises');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');

// Portable launchers change cwd. Resolve the normal account root before isolating smoke output.
const accountRoot = app.isPackaged ? app.getPath('userData') : process.cwd();
const smokeTest = process.argv.includes('--smoke-test');
const realAccountSmoke = process.argv.includes('--smoke-real-account');
const smokeMode = smokeTest || realAccountSmoke;
const suppliedSmokeDir = process.argv.find(arg => arg.startsWith('--smoke-temp-dir='));
const smokeRoot = smokeMode
  ? (suppliedSmokeDir ? suppliedSmokeDir.slice('--smoke-temp-dir='.length)
    : mkdtempSync(join(tmpdir(), 'hsr-cha-smoke-')))
  : null;
if (smokeRoot) {
  app.setPath('userData', smokeRoot);
  if (!suppliedSmokeDir) app.on('quit', () => {
    try { rmSync(smokeRoot, { recursive: true, force: true }); } catch {}
  });
}

if (!smokeMode && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });

  app.whenReady().then(async () => {
    // Development reuses existing local CLI files; packaged EXE uses private user storage.
    const userRoot = realAccountSmoke ? accountRoot : (smokeRoot ?? accountRoot);
    const [{ getDesktopState, getInventoryCatalog, exportSelectedInventory, saveAccountAnalysisPreferences }, { importAccountArchive }] =
      await Promise.all([
        import('./desktop-service.mjs'),
        import('./account-import.mjs'),
      ]);

    const win = new BrowserWindow({
      title: 'HSR-CHA-Optimizer',
      show: !smokeMode,
      width: 1280,
      height: 850,
      minWidth: 900,
      minHeight: 650,
      backgroundColor: '#f5f6f8',
      autoHideMenuBar: true,
      webPreferences: {
        preload: join(__dirname, 'desktop-preload.cjs'),
        backgroundThrottling: !(smokeTest && suppliedSmokeDir),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());

    let syncing = false;
    let capture;
    const service = await import('./desktop-service.mjs');
    const { lastLog } = await import('./collection-diagnostics.mjs');
    ipcMain.handle('hsr:collection-log', () => lastLog(userRoot));
    const { collect } = await import('./collection.mjs');
    const { collectWarps } = await import('./warp-collection.mjs');
    const cancel = () => capture?.abort();
    win.on('closed', cancel);
    ipcMain.handle('hsr:cancel', cancel);
    async function refresh(run) {
      if (capture || syncing) throw Error('이미 갱신 중입니다.');
      capture = new AbortController();
      try {
        return await run(userRoot, text => {
          if (!win.isDestroyed()) win.webContents.send('hsr:progress', text);
        }, capture.signal);
      } finally { capture = null; }
    }
    const {updateService}=await import('./update-service.mjs');
    const updates=updateService(userRoot,safeStorage,smokeMode,fetch,progress=>{
      if(!win.isDestroyed())win.webContents.send('hsr:sync-progress',progress);
    });
    async function exclusive(work){
      if(capture || syncing) throw Error('이미 갱신 중입니다.');
      syncing=true;
      try { return await work(); } finally { syncing=false; }
    }
    ipcMain.handle('hsr:automatic',(_,trigger)=>exclusive(async()=>{
      if(trigger!=='startup' && trigger!=='beforeCollect') throw Error('지원하지 않는 확인 시점입니다.');
      if(smokeMode) return null;
      return updates.automatic(trigger);
    }));
    ipcMain.handle('hsr:versions',(_,check)=>exclusive(()=>updates.status(check===true)));
    ipcMain.handle('hsr:update-action',(_,action,value)=>exclusive(async()=>{
      if(action==='folder'){
        const result=await dialog.showOpenDialog(win,{title:'StarRail.exe가 있는 게임 폴더 선택',properties:['openDirectory']});
        if(result.canceled) return null;
        value=result.filePaths[0];
      }
      return updates.change(action,value);
    }));
    ipcMain.handle('hsr:collect', (_,force) => refresh(async(root,progress,signal)=>
      collect(root,progress,signal,await updates.options(force))));
    ipcMain.handle('hsr:collect-warps', () => refresh(collectWarps));
    for (const name of ['saveWarpPool','clearWarpPool','saveManualSheet','clearManualSheet'])
      ipcMain.handle('hsr:' + name, (_, id, values) => service[name](userRoot, id, values));
    ipcMain.handle('hsr:showcase', async () => {
      const choice = await dialog.showOpenDialog(win, { title:'MiHoMo 전시 JSON 선택',
        properties:['openFile'], filters:[{ name:'JSON', extensions:['json'] }] });
      return choice.canceled ? null : service.importSavedShowcase(userRoot, choice.filePaths[0]);
    });
    ipcMain.handle('hsr:state', async () => ({ ...await getDesktopState(userRoot), smokeMode }));
    ipcMain.handle('hsr:inventory-catalog', () => getInventoryCatalog(userRoot));
    ipcMain.handle('hsr:inventory-export', (_, request) => exportSelectedInventory(userRoot, request));
    ipcMain.handle('hsr:inventory-save', async (_, request) => {
      const extension = request?.format === 'html' ? 'html'
        : request?.format === 'markdown' ? 'md' : 'json';
      const chosen = realAccountSmoke
        ? { canceled: false, filePath: join(smokeRoot, 'real-selected.' + extension) }
        : await dialog.showSaveDialog(win, {
          title: '선택한 계정 자료 저장',
          defaultPath: join(app.getPath('documents'), 'hsr-account-selected.' + extension),
          filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
        });
      if (chosen.canceled || !chosen.filePath) return null;
      const result = await exportSelectedInventory(userRoot, request);
      await writeFile(chosen.filePath, result.text, 'utf8');
      return { path: chosen.filePath, extension };
    });
    ipcMain.handle('hsr:analysis-preferences-save', (_, text) =>
      saveAccountAnalysisPreferences(userRoot, text));
    ipcMain.handle('hsr:import', () => exclusive(async () => {
      const choice = await dialog.showOpenDialog(win, {
        title: 'Reliquary Archiver / HSR-Scanner JSON 선택',
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (choice.canceled || !choice.filePaths.length) return null;
      return importAccountArchive(choice.filePaths[0], userRoot);
    }));
    ipcMain.handle('hsr:sync', () => exclusive(async()=>{
      const data=await updates.syncGame();
      return {version:data.version, syncedAt:data.syncedAt, notice:data.notice, status:data.changes.status};
    }));
    await win.loadFile(join(__dirname, '..', 'public', 'index.html'));
    if (realAccountSmoke) {
      try {
        const { runRealAccountSmoke } = require('./real-account-smoke.cjs');
        const summary = await runRealAccountSmoke({
          win, root: userRoot, smokeRoot, getDesktopState,
          getInventoryCatalog,
        });
        console.log('Electron real-account GUI smoke PASS: ' + JSON.stringify(summary));
        app.exit(0);
      } catch (error) {
        console.error('Electron real-account GUI smoke FAIL:', error);
        app.exit(1);
      }
      return;
    }
    if (smokeTest) {
      try {
        // Step 1: the actual packaged renderer must open without any personal account.
        const {compatibility} = await import('./game-compatibility.mjs');
        const example = await updates.status();
        ipcMain.removeHandler('hsr:versions');
        const mockCollector={...example.current,supportedGameVersions:['4.7']};
        ipcMain.handle('hsr:versions',async()=>({...example,settings:(await updates.status()).settings,
          installed:'4.8.0',db:'4.7.0',current:mockCollector,source:'모의 게임',
          dbSource:{provider:'StarRailRes',primary:'4.7.0'},
          ...compatibility('4.8.0','4.7.0',mockCollector)}));
        const initial = await win.webContents.executeJavaScript(`(async () => {
          const api = window.hsrDesktop;
          const state = await api.getState();
          document.getElementById('versions').click();
          for(let i=0;i<100 && !document.getElementById('installedVersion').textContent;i++)
            await new Promise(resolve=>setTimeout(resolve,30));
          document.getElementById('autoSettings').open=true;
          await new Promise(resolve=>setTimeout(resolve,100));
          return {
            preload: !!api,
            emptyAccount: state.ready === false,
            source: document.getElementById('dbSource').textContent==='StarRailRes',
            groups: document.querySelectorAll('#purpose option').length === 8,
            warps: typeof api.collectWarps === 'function' && !!document.getElementById('warpRefresh'),
            import: !!document.getElementById('importArchive'),
            noLegacyPanels: !document.getElementById('legacyOptions') &&
              !document.getElementById('fullAccountPanel'),
          };
        })()`);
        if (!Object.values(initial).every(Boolean)) {
          throw new Error('빈 계정 Electron 화면 검증 실패: ' + JSON.stringify(initial));
        }

        async function captureSmoke(name){
          if(!suppliedSmokeDir)return;
          await win.webContents.executeJavaScript(
            'new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))');
          const image=await win.webContents.capturePage();
          await writeFile(join(smokeRoot,name+'.png'),image.toPNG());
        }
        await captureSmoke('versions');
        // Exercise the progress and error dialogs without starting a collector.
        ipcMain.removeHandler('hsr:collect');
        ipcMain.handle('hsr:collect', (_,force) => refresh(async (_, progress, signal) => {
          if(force!==true)throw Error('버전 경고 확인 누락');
          const { diagnostics } = await import('./collection-diagnostics.mjs');
          await require('node:fs/promises').mkdir(join(userRoot,'.local-data'),{recursive:true});
          const log = diagnostics(userRoot,'pktmon');
          log.poll();
          log.record('모의 실행기 종료 · 종료 코드 7');
          await log.finish();
          progress('실행기 종료 · 결과 파일 대기 중\\n'+log.summary());
          await new Promise(resolve => signal.addEventListener('abort', resolve, { once:true }));
          throw Error('테스트 종료 코드 7');
        }));
        await win.webContents.executeJavaScript(`(async () => {
          const byId = id => document.getElementById(id);
          async function waitFor(check) {
            for (let i = 0; i < 200; i++) {
              if (check()) return;
              await new Promise(resolve => setTimeout(resolve, 30));
            }
            throw Error('계정 갱신 화면 검증 실패');
          }

          await waitFor(() => byId('versionDialog').open && byId('installedVersion').textContent.includes('4.8.0'));
          if(!byId('versionMessage').textContent.includes('지원 범위'))throw Error('호환성 경고 누락');
          const startup=byId('autoSettings').querySelector('[name=startup]');
          const wasEnabled=startup.checked;
          startup.click();
          byId('saveSettings').click();
          await waitFor(()=>!byId('versionDialog').hasAttribute('aria-busy'));
          const saved=await window.hsrDesktop.versions(false);
          if(saved.settings.startup===wasEnabled)throw Error('자동 업데이트 설정 저장 실패');
          startup.click();
          byId('saveSettings').click();
          await waitFor(()=>!byId('versionDialog').hasAttribute('aria-busy'));
          if((await window.hsrDesktop.versions(false)).settings.startup!==wasEnabled)
            throw Error('자동 업데이트 설정 복원 실패');
          byId('closeVersions').click();
          byId('showLog').click();
          await waitFor(() => byId('logDialog').open && byId('logBody').textContent.includes('기록된 갱신'));
          byId('logDialog').querySelector('button').click();
          byId('refresh').click();
          await waitFor(()=>byId('forceDialog').open);
          byId('forceDialog').querySelector('[value=cancel]').click();
          await waitFor(()=>!byId('forceDialog').open&&!byId('refresh').disabled);
          byId('refresh').click();
          await waitFor(()=>byId('forceDialog').open);
          byId('forceOnce').click();
          await waitFor(() => byId('progress').open && byId('step').textContent.includes('실행기 종료'));
          await window.hsrDesktop.cancel();
          await waitFor(() => byId('collectionError').open && byId('errorDetail').textContent.includes('종료 코드 7'));
          byId('errorLog').click();
          await waitFor(() => byId('logDialog').open && byId('logBody').textContent.includes('Windows 패킷 모니터'));
          byId('logDialog').querySelector('button').click();
          byId('collectionError').querySelector('form button').click();
          if (byId('collectionError').open || byId('progress').open) throw Error('오류 창 닫기 실패');
        })()`);

        // Verify the new source label, manual update and failed cross-check without network access.
        ipcMain.removeHandler('hsr:versions');
        ipcMain.removeHandler('hsr:sync');
        const matched={...example,installed:'4.8.0',source:'모의 게임',db:'4.8.0',online:'4.8.0',
          current:{...mockCollector,version:'0.21.0-lineups.1',supportedGameVersions:['4.8']},
          previousDB:'4.7.0',warnings:[],note:'모의 수집기 · 4.8.x 지원',
          dbSource:{provider:'TurnBasedGameData',primary:'4.7.0',verified:'4.8.0',excludedSets:['135']}};
        ipcMain.removeHandler('hsr:state');
        ipcMain.handle('hsr:state',()=>({ready:false,gameReady:true,accountReady:false,version:matched.db,
          gameChanges:{tables:[{filename:'characters.json',status:'baseline',currentCount:101}]}}));
        ipcMain.handle('hsr:versions',(_,check)=>{
          if(check)throw Error('저장 후 온라인 중복 조회');
          return matched;
        });
        ipcMain.handle('hsr:sync',()=>{
          if(matched.dbNotice)throw Error(matched.dbNotice);
          return {version:matched.db,status:'changed'};
        });
        const inspectUpdate=`(async()=>{
          const el=id=>document.getElementById(id);
          const panel=el('versionDialog');
          el('autoSettings').open=false;
          if(!panel.open){
            el('versions').click();
            for(let i=0;i<200&&panel.hasAttribute('aria-busy');i++)await new Promise(r=>setTimeout(r,20));
          }
          el('updateDB').click();
          for(let i=0;i<200&&(!panel.open||panel.hasAttribute('aria-busy'));i++)
            await new Promise(r=>setTimeout(r,20));
          if(!panel.open||!el('dbSource').textContent.includes('Enka 4.8.0')||
             !el('dbSummary').textContent.includes('135')||!el('dbSummary').textContent.includes('캐릭터 101개')||
             !el('dbSummary').closest('details').open)
            throw Error('게임 자료 출처 또는 제외 항목 표시 실패');
          return {message:el('versionMessage').textContent,warn:el('versionMessage').classList.contains('warn')};
        })()`;
        const success=await win.webContents.executeJavaScript(inspectUpdate);
        if(success.warn||!success.message.includes('갱신 완료'))throw Error('게임 DB 갱신 상태 표시 실패');
        await captureSmoke('multi-source');
        matched.dbNotice='게임 DB 갱신 실패 · Enka 대조 실패';
        const failure=await win.webContents.executeJavaScript(inspectUpdate);
        if(!failure.warn||!failure.message.includes('Enka 대조 실패'))throw Error('게임 DB 검증 경고 누락');
        await captureSmoke('multi-source-warning');
        await win.webContents.executeJavaScript("document.getElementById('closeVersions').click()");

        // Step 2: a disposable IPC fixture exercises the real rendered controls
        // without downloading data or reading/writing the user's actual account.
        const mockRows = [
          { key: 'character:0', group: 'characters', id: '1308', name: '아케론',
            rarity: 5, level: 80, eidolon: 2, element: 'Thunder', elementName: '번개',
            path: 'Warlock', pathName: '공허' },
          { key: 'character:1', group: 'characters', id: '1401', name: '테스트 캐릭터 이름이 아주 길 때 잘림과 스크롤을 확인합니다',
            rarity: 4, level: 50, eidolon: 0, element: 'Wind', elementName: '바람',
            path: 'Shaman', pathName: '화합' },
          { key: 'lightCone:0', group: 'lightCones', id: '21015', name: '광추 A',
            rarity: 5, level: 80, superimposition: 2, path: 'Warlock',
            equipped: 'owned', equippedName: '아케론' },
          { key: 'lightCone:1', group: 'lightCones', id: '21016', name: '광추 B',
            rarity: 4, level: 1, superimposition: 5, path: 'Warlock',
            equipped: 'unequipped' },
          { key: 'relic:0', group: 'relics', id: '101', name: '사수 세트',
            rarity: 5, level: 15, setId: '101', setName: '사수 세트',
            slot: 'Head', mainstat: 'HP', mainstatName: 'HP',
            substats: [{ key: 'SPD', name: '속도', value: 4, count: 2 }],
            equipped: 'owned', equippedName: '아케론' },
          { key: 'relic:1', group: 'ornaments', id: '201', name: '투영 장신구',
            rarity: 5, level: 0, setId: '201', setName: '투영 장신구',
            slot: 'Planar Sphere', mainstat: 'ATK', mainstatName: '공격력',
            substats: [{ key: 'SPD', name: '속도', value: 2, count: 1 }],
            equipped: 'unequipped' },
          ...Array.from({ length: 55 }, (_, index) => ({
            key: 'material:' + index, group: 'materials', id: String(10000 + index),
            resolved:index!==0, name: '시험 재료 ' + (index + 1), count: index + 1,
          })),
        ];
        const mockCatalog = {
          metadata: { gameVersion: '4.7.0' },
          groups: {
            characters: '캐릭터', lightCones: '광추', relics: '유물',
            ornaments: '차원 장신구', materials: '재료·티켓',
          },
          counts: { characters: 2, lightCones: 2, relics: 1, ornaments: 1, materials: 55 },
          rows: mockRows,
        };
        const mockState = {
          ready: true, identified:true, version: '4.7.0',
          analysisPreferences: { text: '스모크 테스트 개인 조건' },
        };
        ipcMain.removeHandler('hsr:state');
        ipcMain.handle('hsr:state', () => mockState);
        ipcMain.removeHandler('hsr:inventory-catalog');
        ipcMain.handle('hsr:inventory-catalog', () => mockCatalog);
        let previewRequest = null;
        ipcMain.removeHandler('hsr:inventory-export');
        ipcMain.handle('hsr:inventory-export', (_, request) => {
          previewRequest = request;
          return { text: JSON.stringify(request), extension: 'json' };
        });
        const savedFile = join(smokeRoot, 'selected-items.json');
        let savedRequest = null;
        ipcMain.removeHandler('hsr:inventory-save');
        ipcMain.handle('hsr:inventory-save', async (_, request) => {
          savedRequest = request;
          await writeFile(savedFile, JSON.stringify(request), 'utf8');
          return { path: savedFile, extension: 'json' };
        });
        await win.loadFile(join(__dirname, '..', 'public', 'index.html'));

        const interaction = await win.webContents.executeJavaScript(`(async () => {
          const ensure = (test, label) => { if (!test) throw new Error(label); };
          const waitFor = async (check, label) => {
            for (let i = 0; i < 80; i++) {
              if (check()) return;
              await new Promise(resolve => setTimeout(resolve, 40));
            }
            throw new Error('화면 데이터 로드 지연: ' + label);
          };
          const panel = name => document.getElementById('panel-' + name);
          const field = (name, kind) => panel(name).querySelector('[data-field="' + kind + '"]');
          const act = (name, action) => panel(name).querySelector('[data-action="' + action + '"]');
          const switchTab = name => document.querySelector('#tabBar [data-group="' + name + '"]').click();
          const fill = (input, text) => {
            input.value = text;
            input.dispatchEvent(new Event('input', { bubbles: true }));
          };
          const change = (input, text) => {
            input.value = text;
            input.dispatchEvent(new Event('change', { bubbles: true }));
          };
          await waitFor(() => panel('characters') &&
            panel('materials')?.querySelectorAll('tbody tr').length === 50, '모든 탭/50개 페이지');
          document.getElementById('warpRefresh').click();
          ensure(document.getElementById('warpStart').open, '워프 기록 안내 누락');
          document.getElementById('warpDismiss').click();
          ensure(!document.getElementById('warpStart').open, '워프 기록 취소 실패');
          change(document.getElementById('purpose'),'direct');
          ensure(document.querySelectorAll('#tabBar [role=tab]').length===5,'탭 누락');
          change(field('materials','registration'),'missing');
          ensure(panel('materials').querySelectorAll('tbody tr').length===1,'미등록 필터 오류');
          change(field('materials','registration'),'all');
          const maxCharacters = panel('characters').querySelector('[data-quick=max]');
          maxCharacters.click();
          ensure(panel('characters').querySelectorAll('tbody input').length===1,'최대 레벨 검색 실패');
          maxCharacters.click();
          const originalCones = panel('lightCones').querySelector('.count').textContent;
          fill(field('characters', 'query'), '아케론');
          ensure(panel('characters').querySelector('.count').textContent.includes('검색 1개'),
            '캐릭터 검색 실패');
          ensure(panel('lightCones').querySelector('.count').textContent === originalCones,
            '캐릭터 검색이 광추 목록에 영향을 줌');
          switchTab('lightCones');
          ensure(panel('characters').hidden && !panel('lightCones').hidden,
            '종류별 독립 탭 전환 실패');
          fill(field('lightCones', 'query'), '광추 B');
          ensure(panel('lightCones').querySelector('.count').textContent.includes('검색 1개'),
            '광추 검색 실패');
          act('lightCones', 'selectFiltered').click();
          ensure(panel('lightCones').querySelector('.count').textContent.includes('선택 1개'),
            '광추 검색 결과 일괄 선택 실패');
          switchTab('characters');
          ensure(field('characters', 'query').value === '아케론',
            '다른 탭 방문 후 캐릭터 검색 상태 소실');
          fill(field('characters', 'query'), '');
          change(field('characters', 'sortBy'), 'level');
          change(field('characters', 'direction'), 'desc');
          act('characters', 'selectFiltered').click();
          switchTab('relics');
          change(field('relics', 'statKey'), 'SPD');
          fill(field('relics', 'minStatValue'), '4');
          act('relics', 'selectFiltered').click();
          ensure(panel('relics').querySelector('.count').textContent.includes('선택 1개'),
            '유물 부옵션 조건 선택 실패');
          switchTab('ornaments');
          change(field('ornaments', 'statKey'), 'SPD');
          fill(field('ornaments', 'minStatValue'), '2');
          act('ornaments', 'selectFiltered').click();
          ensure(panel('ornaments').querySelector('.count').textContent.includes('선택 1개'),
            '장신구 부옵션 조건 선택 실패');
          ensure(field('relics', 'minStatValue').value === '4',
            '장신구 조건 변경으로 유물 필터가 초기화됨');
          switchTab('materials');
          ensure(panel('materials').querySelectorAll('tbody tr').length === 50,
            '첫 페이지는 50건이어야 함');
          act('materials', 'selectFiltered').click();
          ensure(panel('materials').querySelector('.count').textContent.includes('선택 55개'),
            '페이지 밖의 5건이 일괄 선택되지 않음');
          act('materials', 'next').click();
          ensure(panel('materials').querySelectorAll('tbody tr').length === 5,
            '두 번째 페이지 건수 오류');
          change(document.getElementById('purpose'),'gacha');
          ensure(document.getElementById('exportStatus').textContent.includes('4개 선택'),'목적 분리 실패');
          const quick = key => document.querySelector('#summary [data-group=characters] [data-quick="'+key+'"]').click();
          quick('4');quick('max');
          ensure(document.getElementById('exportStatus').textContent.includes('2개 선택'),'0건 필터 실패');
          quick('5');
          ensure(document.getElementById('exportStatus').textContent.includes('3개 선택'),'성급 복수 선택 실패');
          quick('max');
          ensure(document.getElementById('exportStatus').textContent.includes('4개 선택'),'레벨 필터 해제 실패');
          change(document.getElementById('purpose'),'direct');
          ensure(panel('materials').querySelector('.count').textContent.includes('선택 55개'),'목적 전환 후 선택 소실');
          switchTab('characters');
          ensure(panel('characters').querySelector('.count').textContent.includes('선택 2개'),
            '탭 이동으로 캐릭터 선택이 사라짐');
          document.getElementById('previewExport').click();
          await waitFor(() => document.getElementById('previewText').value.includes('"orderKeys"'),
            'IPC 미리보기');
          document.getElementById('closePreview').click();
          document.getElementById('saveExport').click();
          await waitFor(() => document.getElementById('exportStatus').textContent.includes('저장 완료'),
            'IPC 선택 파일 저장');
          return {
            categories: 5, uniqueSearches: true, persistentSort: true,
            retainedSelections: true, relicFilters: true, ornamentFilters: true,
            pagination: true, pageWideBulkSelect: true,
            purposeIsolation: true, preview: true, save: true,
          };
        })()`);
        if (!Object.values(interaction).every(value => value === true || value === 5)) {
          throw new Error('실제 UI 상호작용 검증 실패: ' + JSON.stringify(interaction));
        }
        const onDisk = JSON.parse(await readFile(savedFile, 'utf8'));
        if (!previewRequest || !savedRequest ||
            JSON.stringify(onDisk) !== JSON.stringify(savedRequest) ||
            savedRequest.keys.length !== 60 ||
            savedRequest.keys.filter(key => key.startsWith('material:')).length !== 55 ||
            !savedRequest.keys.includes('relic:0') ||
            !savedRequest.keys.includes('relic:1') ||
            savedRequest.orderKeys.slice(0, 2).join(',') !== 'character:0,character:1' ||
            savedRequest.orderKeys[2] !== 'lightCone:1' ||
            savedRequest.orderKeys[3] !== 'relic:0' ||
            savedRequest.orderKeys[4] !== 'relic:1' ||
            JSON.stringify(previewRequest.keys) !== JSON.stringify(savedRequest.keys) ||
            JSON.stringify(previewRequest.orderKeys) !== JSON.stringify(savedRequest.orderKeys)) {
          throw new Error('IPC 선택 출력/파일 저장 검증 실패: ' +
            JSON.stringify({ preview: previewRequest?.keys?.length,
              saved: savedRequest?.keys?.length,
              firstKeys: savedRequest?.orderKeys?.slice(0, 4) }));
        }
        console.log('Electron GUI smoke PASS: 자동 업데이트 설정 저장 및 복원, 호환성 경고, 독립 탭 검색/정렬, 필터/선택 유지, 유물/장신구 독립 부옵션, 55개 페이지 일괄 선택, 미리보기 및 파일 저장');
        app.exit(0);
      } catch (error) {
        console.error(error);
        app.exit(1);
      }
    }
  });

  app.on('window-all-closed', () => app.quit());
}
