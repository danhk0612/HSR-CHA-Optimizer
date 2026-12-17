const { readFile } = require('node:fs/promises');
const { join } = require('node:path');

// This mode reads existing .local-data without modifying it.
// Saved artifacts live only in Electron's disposable smokeRoot.
async function runRealAccountSmoke({ win, root, smokeRoot, getDesktopState, getInventoryCatalog }) {
  const state = await getDesktopState(root);
  if (!state.ready) throw new Error('실계정 테스트에 필요한 로컬 게임 자료와 계정 JSON이 없습니다.');
  const catalog = await getInventoryCatalog(root);
  const groups = ['characters', 'lightCones', 'relics', 'ornaments', 'materials'];
  for (const group of groups) {
    if (!Number.isInteger(catalog.counts[group]) || catalog.counts[group] < 2)
      throw new Error('실계정 항목 2개 미만: ' + group);
  }
  if (catalog.counts.characters !== state.characters.length ||
      catalog.counts.lightCones !== state.lightCones ||
      catalog.counts.relics + catalog.counts.ornaments !== state.relics)
    throw new Error('실제 인벤토리 개수가 화면 원본과 일치하지 않습니다.');

  const interactionScript = `(async () => {
    const ensure = (condition, message) => {
      if (!condition) throw new Error(message);
    };
    const waitFor = async (check, label) => {
      for (let i = 0; i < 150; i++) {
        if (check()) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error('실계정 화면 대기 실패: ' + label);
    };
    const panel = kind => document.getElementById('panel-' + kind);
    const field = (kind, name) => panel(kind).querySelector('[data-field="' + name + '"]');
    const action = (kind, name) => panel(kind).querySelector('[data-action="' + name + '"]');
    const tab = kind => document.querySelector('#tabBar [data-group="' + kind + '"]');
    const switchTab = kind => {
      ensure(tab(kind), '탭 누락: ' + kind);
      tab(kind).click();
    };
    const setInput = (control, value) => {
      control.value = value;
      control.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const setSelect = (control, value) => {
      control.value = value;
      control.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const count = kind => panel(kind).querySelector('.count').textContent;
    const pickTwo = kind => {
      switchTab(kind);
      const boxes = panel(kind).querySelectorAll('tbody input[type=checkbox]');
      ensure(boxes.length >= 2, kind + ' 화면 항목 부족');
      boxes[0].click();
      boxes[1].click();
      ensure(count(kind).includes('선택 2개'), kind + ' 선택 상태 검증 실패');
    };
    const kinds = ['characters', 'lightCones', 'relics', 'ornaments', 'materials'];
    await waitFor(() => kinds.every(kind => panel(kind)) &&
      panel('materials').querySelectorAll('tbody input[type=checkbox]').length === Math.min(50, ${catalog.counts.materials}),
      '종류별 탭 및 재료 첫 페이지 로드');
    setSelect(document.getElementById('purpose'),'direct');
    ensure(document.querySelectorAll('#tabBar [role=tab]').length === 5, '탭 누락');
    switchTab('characters');
    setSelect(field('characters', 'sortBy'), 'level');
    setSelect(field('characters', 'direction'), 'desc');
    pickTwo('characters');
    const name = panel('characters').querySelector('.item-name')?.textContent;
    ensure(name, '캐릭터 이름 표시 실패');
    const previousLightConeCount = count('lightCones');
    setInput(field('characters', 'query'), name);
    ensure(panel('characters').querySelector('.item-name')?.textContent.includes(name),
      '캐릭터 검색 결과 표시 실패');
    ensure(count('lightCones') === previousLightConeCount,
      '캐릭터 검색이 광추 검색 결과를 변경했습니다.');

    pickTwo('lightCones');
    ensure(field('characters', 'query').value === name,
      '다른 탭 방문 후 검색어가 초기화됐습니다.');
    pickTwo('relics');
    const relicSetFilter = panel('relics').querySelector('[data-multi="sets"]');
    ensure(relicSetFilter, '유물 세트 필터 없음');
    relicSetFilter.click();
    ensure(panel('relics').querySelectorAll('tbody input[type=checkbox]').length >= 1,
      '유물 세트 필터 결과가 비었습니다.');
    pickTwo('ornaments');
    ensure(relicSetFilter.checked, '장신구 탭 방문으로 유물 필터가 초기화됐습니다.');

    switchTab('materials');
    ensure(panel('materials').querySelectorAll('tbody input[type=checkbox]').length === Math.min(50, ${catalog.counts.materials}),
      '재료 첫 페이지 항목 수 오류');
    pickTwo('materials');
    if (${catalog.counts.materials} > 50) action('materials', 'next').click();
    ensure(panel('materials').querySelectorAll('tbody input[type=checkbox]').length > 0,
      '재료 다음 페이지가 표시되지 않습니다.');
    ensure(count('materials').includes('선택 2개'), '페이지 이동 후 재료 선택 상태 소실');

    setSelect(document.getElementById('purpose'),'gacha');
    ensure(document.getElementById('tabPanels').hidden, '가챠 화면 전환 실패');
    const sheet = document.getElementById('sheetSummary');
    if (${!!state.identified}) {
      ensure(!sheet.hidden, '능력치 요약 누락');
      sheet.click();
      ensure(document.getElementById('profile').open, '능력치 상세 열기 실패');
      const samples = ${JSON.stringify(catalog.rows.filter(c=>c.group==='characters'&&c.calculatedStats?.values)
        .map(c=>[c.id,c.calculatedStats.values.spd.toLocaleString('ko-KR',{maximumFractionDigits:4})]))};
      for (const [id,speed] of samples) {
        setSelect(document.querySelector('#editor [data-field="target"]'),id);
        ensure(document.querySelector('.sheet-grid div:nth-child(4) strong')?.textContent === speed,'속도 표시 불일치');
      }
      document.getElementById('closeProfile').click();
    }
    setSelect(document.getElementById('purpose'),'direct');
    ensure(count('materials').includes('선택 2개'), '재료 선택 상태 복원 실패');
    ensure(document.getElementById('exportStatus').textContent.includes('10개 선택'),
      '종류 5개에서 각 2개 선택 후 총수량 불일치');

    const formatSelect = document.getElementById('exportFormat');
    const preview = document.getElementById('previewExport');
    const save = document.getElementById('saveExport');
    const status = document.getElementById('exportStatus');
    for (const format of ['json','markdown','html']) {
      setSelect(formatSelect, format);
      status.textContent = '미리보기 검사 준비';
      preview.click();
      await waitFor(() => status.textContent.includes('미리보기 생성 완료'),
        format + ' 미리보기');
      if (format === 'json') ensure(
        document.getElementById('previewText').value.includes('"selection"'),
        'JSON 미리보기의 선택 정보 누락');
      if (format === 'markdown') ensure(
        document.getElementById('previewText').value.includes('# 붕괴: 스타레일'),
        'Markdown 미리보기 제목 누락');
      status.textContent = '저장 검사 준비';
      document.getElementById('closePreview').click();
      save.click();
      await waitFor(() => status.textContent.includes('저장 완료'),
        format + ' 임시 파일 저장');
    }
    return { categories: 5, selected: 10, searchIndependent: true,
      filtersIndependent: true, purposeRestore: true, allFilesSaved: true };
  })()`;
  const result = await win.webContents.executeJavaScript(interactionScript);
  if (result.categories !== 5 || result.selected !== 10 ||
      Object.entries(result).some(([key, item]) =>
        !['categories', 'selected'].includes(key) && item !== true))
    throw new Error('실계정 UI 조작 결과 오류');

  const jsonText = await readFile(join(smokeRoot, 'real-selected.json'), 'utf8');
  const markdown = await readFile(join(smokeRoot, 'real-selected.md'), 'utf8');
  const html = await readFile(join(smokeRoot, 'real-selected.html'), 'utf8');
  const parsed = JSON.parse(jsonText);
  const expected = { characters: 2, lightCones: 2, relics: 2, ornaments: 2, materials: 2 };
  for (const [category, count] of Object.entries(expected)) {
    if (parsed.selection.counts[category] !== count)
      throw new Error('실계정 JSON 수량 오류: ' + category);
  }
  if (parsed.characters.length !== 2 || parsed.lightCones.length !== 2 ||
      parsed.relics.length !== 2 || parsed.ornaments.length !== 2 ||
      parsed.resources?.materials?.length !== 2)
    throw new Error('실계정 JSON 선택 항목이 원본 목록과 일치하지 않습니다.');
  for (const title of ['캐릭터', '광추', '유물', '차원 장신구', '재료·티켓']) {
    if (!markdown.includes('## ' + title + ' (2개)'))
      throw new Error('실계정 Markdown 섹션 누락: ' + title);
  }
  const checkHtmlScript = '(() => {' +
    'const doc = new DOMParser().parseFromString(' +
    JSON.stringify(html) + ', "text/html");' +
    'return { title: !!doc.querySelector("h1"),' +
    'sections: doc.querySelectorAll("section table").length,' +
    'rows: doc.querySelectorAll("section tbody tr").length,' +
    'headers: [...doc.querySelectorAll("section table")].every(t => t.querySelectorAll("thead th").length === 4),' +
    'noScripts: !doc.querySelector("script") }; })()';
  const htmlCheck = await win.webContents.executeJavaScript(checkHtmlScript);
  if (!htmlCheck.title || htmlCheck.sections !== 5 ||
      htmlCheck.rows !== 10 || !htmlCheck.headers || !htmlCheck.noScripts)
    throw new Error('실계정 HTML 문서 구조 검증 실패: ' + JSON.stringify(htmlCheck));
  // Compare the same account snapshot through the actual renderer and save IPC.
  for (const mode of ['party','all']) {
    const preview = await win.webContents.executeJavaScript(`(async () => {
      const el = id => document.getElementById(id);
      const set = (id,value) => {
        el(id).value=value;
        el(id).dispatchEvent(new Event('change',{bubbles:true}));
      };
      set('purpose','${mode}');
      set('exportFormat','compact');
      const box=el('lineups');
      if (box.hidden || !box.querySelector('summary')) throw Error('편성 요약 없음');
      box.querySelector('summary').click();
      if (box.querySelectorAll('details .team').length !== ${(catalog.lineups.teams?.length??0)+(catalog.lineups.presets?.length??0)})
        throw Error('편성 목록 수량 불일치');
      const wait = async check => {
        for(let n=0;n<200;n++){
          if(check())return;
          await new Promise(done=>setTimeout(done,50));
        }
        throw Error('편성 미리보기 또는 저장 실패');
      };
      el('previewExport').click();
      await wait(()=>el('preview').open);
      const prefix=el('previewText').value.slice(0,20000);
      el('closePreview').click();
      el('exportStatus').textContent='';
      el('saveExport').click();
      await wait(()=>el('exportStatus').textContent.includes('저장 완료'));
      return prefix;
    })()`);
    const saved = await readFile(join(smokeRoot,'real-selected.json'),'utf8');
    const out = JSON.parse(saved);
    if (!saved.startsWith(preview) || out.selection.mode !== mode ||
        JSON.stringify(out.lineups) !== JSON.stringify(catalog.lineups))
      throw Error('편성 미리보기와 저장 자료 불일치');
  }
  return {
    lineupModes:2,
    gameVersion: catalog.metadata.gameVersion,
    available: catalog.counts,
    selection: expected,
    outputFormats: ['json', 'markdown', 'html'],
    markdownSections: 5,
    htmlRows: 10,
    temporaryOutputOnly: true,
  };
}
module.exports = { runRealAccountSmoke };
