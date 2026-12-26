function check(ok, label) {
  if (!ok) throw Error('시뮬레이션 우주 자료 누락 또는 불일치 · ' + label);
}

function index(rows, key) {
  const out = new Map();
  for (const row of rows) {
    const id = row[key];
    check(Number.isSafeInteger(id) && id > 0 && !out.has(id), key);
    out.set(id, row);
  }
  return out;
}

function required(value, label) {
  check(typeof value === 'string' && value.trim(), label);
  return value.replace(/\n+/g, '\n');
}

function description(value, row, label) {
  check(Array.isArray(row.ParamList), label);
  return required(value, label).replace(/#(\d+)(?:\[([^\]]*)\])?(%?)/g,
    (token, index, format, percent) => {
      const n = row.ParamList[Number(index) - 1]?.Value;
      check(Number.isFinite(n) && /^(i|f\d)$/.test(format), label + ' ' + token);
      return (n * (percent ? 100 : 1)).toFixed(format === 'i' ? 0 : Number(format[1])) + percent;
    });
}

async function blessings(excel, text, base) {
  const groups = new Map();
  for (const row of await excel('RogueMazeBuff')) {
    const { ID, Lv = 0, LvMax } = row;
    check(Number.isSafeInteger(ID) && ID > 0 && Number.isSafeInteger(LvMax) &&
      LvMax > 0 && Number.isSafeInteger(Lv) && Lv >= 0 && Lv <= LvMax, 'RogueMazeBuff');
    if (!groups.has(ID)) groups.set(ID, new Map());
    const levels = groups.get(ID);
    check(!levels.has(Lv), 'RogueMazeBuff ' + ID);
    levels.set(Lv, row);
  }
  const result = {};
  for (const [key, levels] of groups) {
    const id = String(key), label = '축복 ' + id;
    // StarRailRes exposes levels 1 and 2, even when more levels exist.
    const first = levels.get(1), second = levels.get(2);
    check(first && levels.size - Number(levels.has(0)) === first.LvMax &&
      (first.LvMax >= 2) === !!second, label);
    for (const row of levels.values()) check(row.LvMax === first.LvMax, label);
    const name = text(first.BuffName), desc = text(first.BuffDesc);
    if (!name && !desc && base[id]?.name === '' && base[id].desc === '') {
      result[id] = { ...base[id] }; // Existing untranslated placeholders.
      continue;
    }
    result[id] = {
      ...base[id], id, name: required(name, label), desc: description(desc, first, label),
      enhanced_desc: second ? description(text(second.BuffDesc), second, label) : '',
    };
  }
  return result;
}

async function curios(excel, text, base) {
  const rows = index(await excel('RogueMiracle'), 'MiracleID');
  const displays = index(await excel('RogueMiracleDisplay'), 'MiracleDisplayID');
  const effects = index(await excel('RogueMiracleEffect'), 'MiracleEffectID');
  const result = {};
  for (const [key, row] of rows) {
    const id = String(key), label = '기물 ' + id;
    // Entries with just an ID have no displayable curio.
    if (row.MiracleDisplayID == null && row.MiracleEffectDisplayID == null && !base[id]) continue;
    const display = displays.get(row.MiracleDisplayID);
    // The reference is named EffectDisplayID, but the Korean description and
    // parameter list are on RogueMiracleEffect, indexed by MiracleEffectID.
    const effect = effects.get(row.MiracleEffectDisplayID);
    check(display && effect && (effect.MiracleDesc != null || !base[id]?.desc) &&
      (display.MiracleBGDesc != null || !base[id]?.bg_desc), label);
    result[id] = {
      ...base[id], id, name: required(text(display.MiracleName), label),
      desc: effect.MiracleDesc == null ? '' : description(text(effect.MiracleDesc), effect, label),
      bg_desc: display.MiracleBGDesc == null ? '' : required(text(display.MiracleBGDesc), label),
      icon: base[id]?.icon ?? '',
    };
  }
  return result;
}

async function events(excel, text, base) {
  const rows = index(await excel('RogueTalkNameConfig'), 'TalkNameID');
  const images = index(await excel('RogueImage'), 'ImageID');
  const result = {};
  for (const [key, row] of rows) {
    const id = String(key), label = '사건 ' + id;
    check(images.get(row.ImageID)?.ImagePath, label);
    result[id] = {
      ...base[id], id, name: required(text(row.Name), label),
      type: required(text(row.SubName), label), image: base[id]?.image ?? '',
    };
  }
  return result;
}

async function blocks(excel, text, base) {
  const rows = index(await excel('RogueDLCBlockType'), 'BlockTypeID');
  const intros = index(await excel('RogueDLCBlockIntro'), 'BlockIntroID');
  const result = {};
  for (const [key, row] of rows) {
    const id = String(key), label = '구역 ' + id, previous = base[id];
    if (row.BlockIntroID == null && !row.BlockTypeNameID && previous?.name === '') {
      result[id] = { ...previous };
      continue;
    }
    const intro = intros.get(row.BlockIntroID);
    check(intro && typeof row.BlockTypeChessBoardColor === 'string', label);
    // Some older StarRailRes descriptions used BlockTypeID as the intro key.
    // Preserve those existing descriptions. New blocks use the explicit link.
    const desc = previous && key !== row.BlockIntroID ? previous.desc : required(text(intro.BlockIntroDesc), label);
    result[id] = {
      icon: '', icon_board: '', ...previous, id,
      name: required(text(row.BlockTypeNameID), label), desc, color: row.BlockTypeChessBoardColor,
    };
  }
  return result;
}

export async function convertSimulated({ excel, text, base }) {
  const result = {};
  const converters = {
    simulated_blessings: blessings, simulated_curios: curios,
    simulated_events: events, simulated_blocks: blocks,
  };
  for (const [table, convert] of Object.entries(converters)) {
    const previous = base[table] ?? {};
    const current = await convert(excel, text, previous);
    for (const id of Object.keys(previous)) check(Object.hasOwn(current, id), table + ' ' + id);
    result[table] = current;
  }
  return result;
}
