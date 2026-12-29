'use strict';
const assert=require('node:assert/strict');const mem=new Map();global.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,v)};
require('./warera-loot-api.js');const api=global.BahamasLootData;
const now=Date.parse('2026-12-28T18:00:00Z'),bid='a'.repeat(24),rid='b'.repeat(24),regionId='c'.repeat(24);
const config={items:{chest4:{type:'equipment',rarity:'epic',iconImg:'chest.webp',dynamicStats:{armor:[21,30]}},helmet6:{type:'equipment',rarity:'mythic'},knife:{type:'weapon',rarity:'common'},trash:{type:'product',rarity:'common'}},battle:{pointsToWinRound:300}};
const b={_id:bid,isActive:true,roundsToWin:2,defender:{region:regionId,country:'d'.repeat(24),wonRoundsCount:1},attacker:{wonRoundsCount:0},currentRound:{_id:rid,number:2,isActive:true,createdAt:new Date(now-600000).toISOString(),attacker:{points:40},defender:{points:100},live:{ticksCount:5,actualTickPoints:4,nextTickAt:new Date(now+120000).toISOString()}}};
const region={name:'Île-de-France',mainCity:'Paris'};const e=(rank,value,code)=>({rank,value,lootItem:{code,skills:{armor:27}}});
const c=api.convert(e(5,27699,'chest4'),b,'round',region,config,now);assert.equal(c.damageRequired,27700);assert.equal(c.rarity,'purple');assert.equal(c.piece,'chest');assert.equal(c.estimatedEnd,true);assert.match(c.detail,/Puesto #5/);assert.equal(c.price,null);assert.equal(c.statRolls[0].value,27);assert.equal(c.statRolls[0].roll,6/9*100);assert.match(c.sprite,/itemsv2\/chest.webp/);assert.equal(c.country,null);assert.equal(api.rolls({skills:{armor:999}},config.items.chest4)[0].roll,null);assert.equal(api.rolls({},config.items.chest4)[0].value,null);assert.equal(api.convert(e(1,1,'trash'),b,'round',region,config,now),null);
assert.equal(api.itemType('helmet6',config).rarity,'mythic');assert.equal(api.itemType('knife',config).rarity,'common');assert.equal(api.estimateRound(b,config,now),now+120000*50);
let calls=0;let pages=0;
const fetchBatch=async reqs=>{calls+=reqs.length;return reqs.map(({proc,input})=>{
 if(proc==='gameConfig.getGameConfig')return {ok:true,value:config};
 if(proc==='region.getRegionsObject')return {ok:true,value:{[regionId]:region}};
 if(proc==='country.getAllCountries')return {ok:true,value:[{_id:'d'.repeat(24),code:'fr',name:'France'}]};
 if(proc==='itemTrading.getPrices')return {ok:true,value:{bread:5}};
 if(proc==='battle.getBattles')return {ok:true,value:{items:[b],nextCursor:null}};
 if(proc==='battleRanking.getRanking'){
  if(input.cursor){pages++;return {ok:true,value:{items:[e(2,16200,'chest4'),{rank:3,value:100}],nextCursor:'ignored'}};}
  return {ok:true,value:{items:[e(1,40000,'chest4')],nextCursor:'pg2'}};
 }throw Error(proc);
})};
(async()=>{let provider=api.makeProvider({fetchBatch,now:()=>now});let result=await provider.scan({});assert.equal(result.targets.length,4);assert.equal(result.targets[0].country.code,'fr');assert.equal(result.targets[0].price,null);assert.equal(result.targets[0].priceSource,null);assert.equal(result.coverage.completed,2);assert.equal(result.coverage.partial,false);assert.equal(pages,2);assert.equal(calls,9);assert.equal(result.targets.filter(x=>x.damageRequired===16201).length,2);assert.equal(new Set(result.targets.map(x=>x.id)).size,4);
 api.setRef('rarity:purple',54);assert.equal(provider.valueSnapshot().targets[0].price,54);assert.equal(provider.valueSnapshot().targets[0].priceSource,'manual-rarity');assert.equal(api.refsFor([{...result.targets[0],marketPrice:25}],{'rarity:purple':54})[0].price,25);assert.equal(provider.valueSnapshot().targets[0].efficiency,54e6/40001);
 await provider.scan({});assert.equal(calls,9);
 mem.clear();provider=api.makeProvider({fetchBatch:async calls=>calls.map(c=>c.proc==='gameConfig.getGameConfig'?{ok:true,value:config}:c.proc==='region.getRegionsObject'?{ok:true,value:{[regionId]:region}}:c.proc==='country.getAllCountries'?{ok:true,value:[]}:c.proc==='itemTrading.getPrices'?{ok:true,value:{}}:c.proc==='battle.getBattles'?{ok:true,value:{items:[b]}}:({ok:false,error:{status:429}})),now:()=>now});
 await assert.rejects(()=>provider.scan({}),/ningún ranking/);
 console.log('PASS ranking umbral, raridad, timestamp estimado, paginación, separación ronda/batalla, caché, precio manual, error 429 y no duplicación');
})().catch(e=>{console.error(e);process.exit(1)});
