// Small but fully linked public tables. Account tests still provide their own scans.
export function gameTables({characters = {9101:{name:'캐릭터'}}, light_cones = {9201:{name:'광추'}}} = {}) {
  const data = {
    paths:{Test:{id:'Test',name:'운명의 길'}}, elements:{Ice:{id:'Ice',name:'얼음'}},
    properties:{HPDelta:{type:'HPDelta',name:'HP'}},
    characters:{}, character_ranks:{}, character_skills:{}, character_skill_trees:{}, character_promotions:{},
    light_cones:{}, light_cone_ranks:{}, light_cone_promotions:{},
    relics:{41:{id:'41',name:'유물',set_id:'4',type:'HEAD',rarity:5,main_affix_id:'51',sub_affix_id:'5'}},
    relic_sets:{4:{id:'4',name:'세트',desc:['효과'],properties:[[]]}},
    relic_main_affixes:{51:{id:'51',affixes:{1:{property:'HPDelta',base:1,step:1}}}},
    relic_sub_affixes:{5:{id:'5',affixes:{1:{property:'HPDelta',base:1,step:1}}}},
    items:{101:{id:'101',name:'티켓'},102:{id:'102',name:'전용 티켓'},sample:{id:'sample'}},
  };
  const values = Array.from({length:7}, () => Object.fromEntries(
    ['hp','atk','def','spd','crit_rate','crit_dmg'].map(key=>[key,{base:1,step:0}])));
  for (const [id, row] of Object.entries(characters)) {
    data.characters[id] = {id,rarity:5,path:'Test',element:'Ice',skills:[id],ranks:[id],skill_trees:[id],...row};
    data.character_ranks[id] = {id,name:'성혼',desc:'효과',level_up_skills:[]};
    data.character_skills[id] = {id,name:'스킬',params:[[1]]};
    data.character_skill_trees[id] = {id,levels:[{properties:[]}],level_up_skills:[]};
    data.character_promotions[id] = {id,values};
  }
  for (const [id,row] of Object.entries(light_cones)) {
    data.light_cones[id] = {id,rarity:5,path:'Test',...row};
    data.light_cone_ranks[id] = {id,skill:'효과',desc:'설명',params:[[],[],[],[],[]],properties:[[],[],[],[],[]]};
    data.light_cone_promotions[id] = {id,values};
  }
  for (const type of ['blessings','curios','events','blocks'])
    data['simulated_'+type] = {sample:{id:'sample',name:type}};
  return data;
}

export const response = data => ({ok:true, text:async()=>typeof data==='string'?data:JSON.stringify(data)});
export function feed(repo, entries) {
  return '<feed>' + entries.map(([title,sha,date='2026-12-23T00:00:00Z']) =>
    '<entry><id>tag:github.com,2008:Grit::Commit/'+sha+'</id><link href="https://github.com/'+repo+
    '/commit/'+sha+'"/><title>'+title+'</title><updated>'+date+'</updated></entry>').join('') + '</feed>';
}

export function gameSource(version, {timestamp=1, data=gameTables(), rejectFile=''}={}) {
  const repo='Mar-7th/StarRailRes';
  return async url=>{
    if (!url.includes(repo+'/')) return {ok:false,status:404};
    if (url.endsWith('.atom')) return response(feed(repo,[['revision','a'.repeat(40)]]));
    if (url.endsWith('/info.json')) return response({version,folder:'index_min',timestamp});
    if (rejectFile && url.endsWith('/'+rejectFile)) return {ok:false,status:404};
    const key=url.split('/').pop().split('.')[0];
    if (!Object.hasOwn(data,key)) throw Error('Unknown mock URL '+url);
    return response(data[key]);
  };
}
