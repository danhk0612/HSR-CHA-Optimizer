import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const REQUIRED_TABLES = [
  'characters', 'character_ranks', 'character_skills',
  'character_skill_trees', 'light_cones', 'light_cone_ranks',
  'relic_sets', 'relics', 'relic_main_affixes', 'properties',
  'items', 'paths', 'elements',
];

async function json(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

export async function loadGameData(root) {
  const gameRoot = resolve(root, '.local-data', 'game');
  const current = await json(join(gameRoot, 'current.json'));
  const dir = join(gameRoot, current.version, current.language);
  const tables = Object.fromEntries(await Promise.all(REQUIRED_TABLES.map(async name => [
    name, await json(join(dir, `${name}.json`)),
  ])));
  for (const name of ['character_promotions','light_cone_promotions','relic_sub_affixes']) {
    try { tables[name] = await json(join(dir,name+'.json')); }
    catch (e) { if (e.code!=='ENOENT') throw e; }
  }
  return {
    tables,
    manifest: await json(join(dir, 'manifest.json')),
  };
}

export async function loadAccountData(root = process.cwd()) {
  const accountRoot = resolve(root, '.local-data', 'account');
  return {
    ...await loadGameData(root),
    scanner: await json(join(accountRoot, 'scanner.json')),
    imported: await json(join(accountRoot, 'import.json')),
  };
}
