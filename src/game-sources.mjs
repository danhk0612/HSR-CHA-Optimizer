// Public data only. Neither repository names nor paths come from user input.
export const STAR = 'Mar-7th/StarRailRes';
export const RAW = 'DimbreathBot/TurnBasedGameData';
export const ENKA = 'EnkaNetwork/API-docs';
export const versionPattern = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
export const compareVersions = (a, b) => a.localeCompare(b, 'en', {numeric:true});
const shaPattern = /^[0-9a-f]{40}$/;
export const repositoryUrl = repo => 'https://github.com/' + repo;

async function download(url, request, maxMB, timeout) {
  const response = await request(url, {signal:AbortSignal.timeout(timeout), redirect:'error'});
  if (!response.ok) throw Error('Download failed: ' + response.status + ' ' + url);
  const max = maxMB * 1024 * 1024;
  if (Number(response.headers?.get('content-length')) > max) throw Error('게임 자료가 너무 큽니다.');
  const body = await response.text();
  if (!body || Buffer.byteLength(body) > max) throw Error('게임 자료 크기를 확인할 수 없습니다.');
  return body;
}

export function rawFile(repo, commit, path, request, maxMB = 24) {
  if (!shaPattern.test(commit) || ![STAR, RAW, ENKA].includes(repo) ||
      !/^[a-zA-Z0-9_/]+\.json$/.test(path)) throw Error('게임 자료 원본 경로가 잘못되었습니다.');
  return download('https://raw.githubusercontent.com/' + repo + '/' + commit + '/' + path,
    request, maxMB, maxMB > 24 ? 90000 : 30000);
}

export async function primaryInfo(request, commit) {
  const body = commit ? await rawFile(STAR, commit, 'info.json', request, 1)
    : await download('https://raw.githubusercontent.com/' + STAR + '/master/info.json', request, 1, 12000);
  const {version, folder, timestamp} = JSON.parse(body);
  if (typeof version !== 'string' || !versionPattern.test(version))
    throw Error('Unsupported source version in info.json');
  if (folder !== 'index_min' && folder !== 'index_new')
    throw Error('Unsupported source folder in info.json');
  return {version, folder, timestamp:Number.isSafeInteger(timestamp) ? timestamp : null};
}

// Read a small revision listing first. The Atom feed avoids spending the GitHub
// REST allowance on ordinary app launches. Only known repositories can be read.
async function revisions(repo, branch, path, request) {
  const url = repositoryUrl(repo) + '/commits/' + branch + (path ? '/' + path : '') + '.atom';
  try {
    const xml = await download(url, request, 1, 10000);
    const entries = [];
    for (const [,entry] of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
      const sha = entry.match(/<id>tag:github\.com,2008:Grit::Commit\/([0-9a-f]{40})<\/id>/)?.[1];
      const title = entry.match(/<title>\s*([^<]*?)\s*<\/title>/)?.[1];
      const date = entry.match(/<updated>([^<]+)<\/updated>/)?.[1];
      if (sha && title && entry.includes('href="' + repositoryUrl(repo) + '/commit/' + sha + '"'))
        entries.push({sha, title, date});
    }
    if (entries.length) return entries;
  } catch { /* Some networks serve raw content and the API but block Atom. */ }
  const api = 'https://api.github.com/repos/' + repo + '/commits?sha=' + branch +
    '&per_page=20' + (path ? '&path=' + path : '');
  const rows = JSON.parse(await download(api, request, 2, 10000));
  if (!Array.isArray(rows)) throw Error('게임 자료 변경 이력을 읽지 못했습니다.');
  return rows.filter(x => shaPattern.test(x?.sha) && typeof x.commit?.message === 'string')
    .map(x => ({sha:x.sha, title:x.commit.message.split('\n')[0], date:x.commit.committer?.date}));
}

export async function pinPrimary(info, request) {
  if (info.commit) return info; // A historical info.json was already read at this commit.
  const [head] = await revisions(STAR, 'master', '', request);
  if (!head) throw Error('StarRailRes 원본 커밋을 확인할 수 없습니다.');
  const pinned = await primaryInfo(request, head.sha);
  if (pinned.version !== info.version || pinned.folder !== info.folder || pinned.timestamp !== info.timestamp)
    throw Error('확인 중 StarRailRes 자료가 변경되었습니다. 잠시 후 다시 시도하세요.');
  return {...pinned, commit:head.sha};
}

function release(row, pattern) {
  const match = row.title.match(pattern);
  const date = Date.parse(row.date);
  if (!match || !versionPattern.test(match[1]) || !Number.isFinite(date)) return null;
  return {version:match[1], commit:row.sha, timestamp:Math.floor(date / 1000)};
}

// A newer public DB can arrive while an older client is still installed.
// Prefer the last compatible release. A commit title alone never determines the version.
async function compatiblePrimary(request, target) {
  const latest = await primaryInfo(request);
  if (!target || compareVersions(latest.version, target) <= 0) return latest;
  const history = await revisions(STAR, 'master', 'info.json', request);
  for (const {title, sha} of history) {
    const match = title.match(/\bupdate to version (\d+\.\d+(?:\.\d+)?)\s*$/i);
    if (!match) continue;
    const version = match[1].split('.').length === 2 ? match[1] + '.0' : match[1];
    if (compareVersions(version, target) > 0) continue;
    const info = await primaryInfo(request, sha);
    if (info.version === version) return {...info, commit:sha};
    break;
  }
  throw Error('설치된 게임에 맞는 StarRailRes 기준 자료를 확인하지 못했습니다.');
}

// Match an actual production release, never a preview branch or a bare version
// taken from the installed client. Do not label an older provider as current.
export async function discoverGameSources(request, installed = null) {
  const target = typeof installed === 'string' && versionPattern.test(installed) ? installed : null;
  let primary, error;
  try { primary = await compatiblePrimary(request, target); } catch (e) { error = e; }
  const plan = {primary, version:primary?.version, provider:'StarRailRes'};
  if (target && primary?.version === target) return plan;
  try {
    const history = await revisions(RAW, 'main', '', request);
    const releases = history.map(x => release(x, /^OSPRODWin(\d+\.\d+\.\d+)_D\d+_A\d+_L\d+$/))
      .filter(x => x && (!target || compareVersions(x.version, target) <= 0) &&
        (!primary || compareVersions(x.version, primary.version) > 0))
      .sort((a,b) => compareVersions(b.version, a.version));
    if (releases.length) {
      const checks = await revisions(ENKA, 'master', 'store/hsr', request);
      const indexes = checks.map(x => release(x, /^HSR\s+v?(\d+\.\d+\.\d+)$/i)).filter(Boolean);
      for (const raw of releases) {
        const enka = indexes.find(x => x.version === raw.version);
        if (enka) {
          Object.assign(plan, {version:raw.version, provider:'TurnBasedGameData', raw, enka});
          break;
        }
      }
      // Enka also publishes unnumbered HSR updates. Do not assign them a
      // version from their date. The conversion must compare the actual data.
      const head = checks[0], raw = releases[0];
      if (head?.title === 'chore(hsr): update game data [automated]' &&
          Number.isFinite(Date.parse(head.date)) &&
          !indexes.some(x => compareVersions(x.version, raw.version) >= 0)) {
        const enka = {version:null, commit:head.sha, timestamp:Math.floor(Date.parse(head.date) / 1000)};
        if (plan.raw) plan.alternative = {...plan};
        Object.assign(plan, {version:raw.version, provider:'TurnBasedGameData', raw, enka});
      }
      if (plan.version !== releases[0].version)
        plan.notice = '게임 ' + releases[0].version + '의 Enka 대조 자료가 아직 없습니다.';
    }
    if (!plan.notice && target && target !== plan.version)
      plan.notice = '게임 ' + target + '의 정식 원자료를 기다리고 있습니다.';
  } catch (e) {
    if (!primary) throw error ?? e;
    plan.notice = '보완 자료 버전을 확인하지 못했습니다.';
  }
  if (!plan.version) throw error;
  return plan;
}
