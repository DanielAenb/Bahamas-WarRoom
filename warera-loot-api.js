/* Bahamas Radar: uses only documented read-only WarEra API methods.
   Reward identity comes from the live ranking's lootItem. No random drops
   are predicted, and no third-party radar, keys, or paid data are copied. */
(function (root) {
  'use strict';
  const BASE = 'https://api2.warera.io/trpc';
  const CACHE = 'bahamas_loot_snapshot_v3';
  const PRICE_KEY = 'bahamas_loot_price_refs_v1';
  const TTL = 120000, MAX_BATTLES = 40, MAX_PAGES = 5, MAX_PROCS = 100, BATCH_SIZE = 6, LIMIT = 100;
  const RARITY = {common:'common',uncommon:'green',rare:'blue',epic:'purple',legendary:'gold',mythic:'mythic'};
  const WEAPON_LABELS = {knife:'Cuchillo',gun:'Pistola',rifle:'Rifle',sniper:'Francotirador',tank:'Tanque',jet:'Avión'};
  const ITEM_LABELS = {helmet:'Casco',chest:'Pecho',boots:'Botas',gloves:'Guantes',pants:'Pantalón'};
  const STAT_LABELS={attack:'Ataque',criticalChance:'Prob. crítica',criticalDamages:'Daño crítico',armor:'Armadura',precision:'Precisión',dodge:'Esquiva'};
  const itemSprite = (code,def) => {
    const name=def?.iconImg || code+'.webp';
    return /^(helmet|chest|gloves|pants|boots|knife|gun|rifle|sniper|tank|jet)\.webp$/.test(name)?'https://media.warera.io/images/itemsv2/'+name+'?v=4':null;
  };
  function countryInfo(battle,countries){
    const c=countries?.[battle.defender?.country];
    if(!c||typeof c.name!=='string'||!(/^[a-z]{2}$/.test(c.code)))return null;
    return {name:c.name,code:c.code,flag:'https://media.warera.io/images/flags/'+c.code+'.svg?v=20'};
  }
  function rolls(item,def){
    const expected=Object.entries(def?.dynamicStats||{}).filter(([key,v])=>STAT_LABELS[key]&&Array.isArray(v)&&v.length===2&&num(v[0])&&num(v[1])&&v[1]>=v[0]);
    return expected.map(([key,range])=>{
      const value=item?.skills?.[key], [min,max]=range;
      return {key,label:STAT_LABELS[key],value:num(value)?value:null,min,max,roll:num(value)&&value>=min&&value<=max?(max===min?100:(value-min)/(max-min)*100):null};
    });
  }
  const num = x => typeof x==='number' && Number.isFinite(x) && x>=0;
  const obj = x => x && typeof x==='object' && !Array.isArray(x);
  const id = x => typeof x==='string' && /^[a-f0-9]{24}$/i.test(x);
  const timestamp = x => typeof x==='string' ? Date.parse(x) : Number(x);
  function getStorage(key, fallback) {try {return JSON.parse(root.localStorage.getItem(key))??fallback;} catch {return fallback;}}
  function putStorage(key, data) {try {root.localStorage.setItem(key,JSON.stringify(data));}catch{}}
  function getRefs() {const x=getStorage(PRICE_KEY,{});return obj(x)?x:{};}
  function setRef(code, price) {if(!/^[A-Za-z0-9:_-]{1,35}$/.test(code))throw Error('Código inválido');const refs=getRefs();if(price===null)delete refs[code];else{if(!num(price))throw Error('Precio inválido');refs[code]=price;}putStorage(PRICE_KEY,refs);return refs;}
  const sleep = (ms,signal) => new Promise((resolve,reject)=>{if(signal?.aborted)return reject(new DOMException('Aborted','AbortError'));let t;const abort=()=>{clearTimeout(t);reject(new DOMException('Aborted','AbortError'));};t=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},ms);signal?.addEventListener('abort',abort,{once:true});});
  class ApiError extends Error {constructor(message,status){super(message);this.name='ApiError';this.status=status;}}
  function unwrap(r) {if(!r||r.error||r.result?.data===undefined)throw new ApiError('Respuesta API no disponible',r?.error?.data?.httpStatus??0);const d=r.result.data;return obj(d)&&Object.prototype.hasOwnProperty.call(d,'json')?d.json:d;}
  async function request(calls, signal) {
    if(!Array.isArray(calls)||!calls.length||calls.length>BATCH_SIZE)throw Error('Batch inválido');
    const batch=calls.length!==1;
    const procedure=calls.map(c=>c.proc).join(',');
    const input=batch?Object.fromEntries(calls.map((c,i)=>[i,c.input??null])):calls[0].input;
    const params=new URLSearchParams();if(batch)params.set('batch','1');if(input!==undefined)params.set('input',JSON.stringify(input));
    const headers={};const key=root.WareraAPI?.getApiKey?.();if(key)headers['X-API-Key']=key;
    const aborter=new AbortController();const onAbort=()=>aborter.abort();signal?.addEventListener('abort',onAbort,{once:true});if(signal?.aborted)aborter.abort();const timeout=setTimeout(()=>aborter.abort(),18000);
    try{
      const res=await fetch(BASE+'/'+procedure+(params.size?'?'+params:''),{method:'GET',headers,signal:aborter.signal,credentials:'omit',cache:'no-store'});
      if(!res.ok&&res.status!==207)throw new ApiError('WarEra HTTP '+res.status,res.status);
      const body=await res.json();const list=batch?body:[body];if(!Array.isArray(list)||list.length!==calls.length)throw new ApiError('Respuesta de WarEra incompleta',0);
      return list.map(e=>{try{return {ok:true,value:unwrap(e)}}catch(err){return {ok:false,error:err}}});
    }finally{clearTimeout(timeout);signal?.removeEventListener('abort',onAbort);}
  }
  // Only the reward actually present in the public ranking is displayed.
  // A new player must beat the slot holder's damage by at least one unit.
  function itemType(code, config){
    if(typeof code!=='string')return null;
    const def=config?.items?.[code];if(!def||!RARITY[def.rarity])return null;
    const match=code.match(/^(helmet|chest|gloves|pants|boots)[1-6]$/);
    if(def.type==='equipment'&&match)return {piece:match[1],rarity:RARITY[def.rarity],itemName:null,code};
    if(def.type==='weapon'&&WEAPON_LABELS[code])return {piece:'weapon',rarity:RARITY[def.rarity],itemName:WEAPON_LABELS[code],code};
    return null;
  }
  function estimateRound(b, config, now){
    const r=b.currentRound;if(!obj(r)||!obj(r.live)||r.isActive!==true)return null;
    const start=timestamp(r.createdAt),next=timestamp(r.live.nextTickAt),ticks=r.live.ticksCount,step=r.live.actualTickPoints;
    const a=r.attacker?.points,d=r.defender?.points,total=config?.battle?.pointsToWinRound;
    if(![start,next,ticks,step,a,d,total].every(num)||ticks<2||step<=0||next<=now||total<=Math.max(a,d))return null;
    // Inferred average tick interval from the live clock; no fixed guessed interval.
    const interval=(next-start)/(ticks+1);
    if(interval<30000||interval>600000)return null;
    const more=Math.ceil((total-Math.max(a,d))/step);
    return next+Math.max(0,more-1)*interval;
  }
  function refsFor(rows,refs=getRefs()){
    return rows.map(r=>{
      const source=num(r.marketPrice)?'market':num(refs[r.code])?'manual-item':num(refs['rarity:'+r.rarity])?'manual-rarity':null;
      const p=source==='market'?r.marketPrice:source==='manual-item'?refs[r.code]:source==='manual-rarity'?refs['rarity:'+r.rarity]:null;
      return {...r,price:p,priceSource:source,efficiency:p!==null&&r.damageRequired>0?p*1e6/r.damageRequired:null};
    });
  }
  function convert(entry,battle,scope,region,config,now,countries={},prices={}){
    if(!obj(entry)||!obj(entry.lootItem)||!Number.isInteger(entry.rank)||entry.rank<1||!num(entry.value))return null;
    const meta=itemType(entry.lootItem.code,config);if(!meta)return null;
    const round=obj(battle.currentRound)?battle.currentRound:null;
    if(!id(battle._id)||scope==='round'&&!id(round?._id))return null;
    const lastScope=scope==='round'?round._id:battle._id;
    let estimatedEnd=null;
    if(scope==='round')estimatedEnd=estimateRound(battle,config,now);
    else if(round&&num(battle.roundsToWin)){
      const leadingAttacker=(round.attacker?.points??0)>=(round.defender?.points??0);
      const won=leadingAttacker?battle.attacker?.wonRoundsCount:battle.defender?.wonRoundsCount;
      if(num(won)&&won+1>=battle.roundsToWin)estimatedEnd=estimateRound(battle,config,now);
    }
    const regionName=region?.name||'Región desconocida';
    const city=typeof region?.mainCity==='string'?region.mainCity:'';
    const def=config.items[meta.code], statRolls=rolls(entry.lootItem,def);
    const detail=[city&&city!==regionName?city:'',scope==='round'?'Ronda '+(round.number??''):'Batalla','Puesto #'+entry.rank].filter(Boolean).join(' · ');
    return {id:battle._id+':'+scope+':'+lastScope+':'+entry.rank,region:regionName,detail,battleKey:battle._id,piece:meta.piece,rarity:meta.rarity,itemName:meta.itemName,code:meta.code,sprite:itemSprite(meta.code,def),country:countryInfo(battle,countries),statRolls,marketPrice:num(prices?.[meta.code])?prices[meta.code]:null,scope,rank:entry.rank,damageRequired:Math.floor(entry.value)+1,estimated:true,endsAt:estimatedEnd,estimatedEnd:estimatedEnd!==null,price:null,efficiency:null,url:'https://app.warera.io/battle/'+encodeURIComponent(battle._id)};
  }
  function makeProvider({onProgress=()=>{},fetchBatch=request,now=Date.now}={}){
    let memory=null;let staticCache=null;let promise=null;let lastAttempt=0;
    async function run(signal){
      const t=now(),cached=memory||getStorage(CACHE,null);
      if(cached&&num(cached.updatedAt)&&t-cached.updatedAt<TTL&&Array.isArray(cached.targets)){
        onProgress('Usando caché reciente · '+cached.targets.length+' objetivos');
        return {...cached,targets:refsFor(cached.targets)};
      }
      if(lastAttempt&&t-lastAttempt<TTL)throw new ApiError('Espera 2 minutos antes de volver a escanear.',429);
      lastAttempt=t;let procedures=0,partial=false,stop=false;
      const errors=[];
      async function fetchGroup(calls){
        if(signal?.aborted)throw new DOMException('Aborted','AbortError');
        if(procedures+calls.length>MAX_PROCS){partial=true;stop=true;return calls.map(()=>({ok:false,error:new ApiError('Límite local',429)}));}
        procedures+=calls.length;
        try{
          const result=await fetchBatch(calls,signal);
          if(result.some(x=>!x.ok&&x.error?.status===429)){partial=true;stop=true;errors.push('límite de API');}
          return result;
        }catch(error){
          if(signal?.aborted)throw error;
          partial=true;errors.push(error?.status===429?'límite de API':'fallo de red');
          if(error?.status===429||error?.status===401||error?.status===403)stop=true;
          return calls.map(()=>({ok:false,error}));
        }
      }
      onProgress('Cargando regiones y configuración…');
      if(!staticCache||t-staticCache.at>=3600000){
        const [cfg,reg,ct]=await fetchGroup([{proc:'gameConfig.getGameConfig'},{proc:'region.getRegionsObject'},{proc:'country.getAllCountries'}]);
        if(!cfg?.ok||!obj(cfg.value?.items)||!reg?.ok||!obj(reg.value))throw new ApiError('No se pudo leer configuración/regiones',cfg?.error?.status||reg?.error?.status||0);
        const countries=ct?.ok&&Array.isArray(ct.value)?Object.fromEntries(ct.value.filter(c=>id(c?._id)).map(c=>[c._id,c])):{};
        staticCache={at:t,config:cfg.value,regions:reg.value,countries};
      }
      const {config,regions,countries}=staticCache;
      const [market]=await fetchGroup([{proc:'itemTrading.getPrices'}]);
      const prices=market?.ok&&obj(market.value)?market.value:{};
      if(stop)throw new ApiError('Límite de API leyendo precios.',429);
      const battles=[];let cursor=null,listingPages=0;
      do{
        const input={isActive:true,limit:50,...(cursor?{cursor}:{})};
        const [r]=await fetchGroup([{proc:'battle.getBattles',input}]);
        if(!r?.ok||!Array.isArray(r.value?.items))throw new ApiError('No se pudo leer las batallas',r?.error?.status||0);
        for(const b of r.value.items)if(b.isActive===true&&id(b._id)&&!battles.some(x=>x._id===b._id))battles.push(b);
        cursor=r.value.nextCursor;listingPages++;
        if(battles.length>=MAX_BATTLES||listingPages>=3){if(cursor||battles.length>MAX_BATTLES)partial=true;break;}
      }while(cursor&&!stop);
      const selected=battles.slice(0,MAX_BATTLES);
      const jobs=[];for(const b of selected){jobs.push({battle:b,scope:'battle',page:0,cursor:null});if(obj(b.currentRound)&&id(b.currentRound._id)&&b.currentRound.isActive===true)jobs.push({battle:b,scope:'round',page:0,cursor:null});}
      let queue=jobs.slice(),done=0,capped=0,validResponses=0,targets=[];
      onProgress('Escaneando '+selected.length+' batallas y sus rondas…');
      while(queue.length&&!stop){
        const group=queue.splice(0,BATCH_SIZE);
        const calls=group.map(j=>({proc:'battleRanking.getRanking',input:{dataType:'damage',type:'user',side:'merged',limit:LIMIT,...(j.scope==='battle'?{battleId:j.battle._id}:{roundId:j.battle.currentRound._id}),...(j.cursor?{cursor:j.cursor}:{})}}));
        const results=await fetchGroup(calls);
        for(let i=0;i<group.length;i++){
          const j=group[i],r=results[i];if(!r?.ok||!Array.isArray(r.value?.items)){partial=true;continue;}
          validResponses++;const items=r.value.items;
          for(const entry of items){const target=convert(entry,j.battle,j.scope,regions[j.battle.defender?.region],config,t,countries,prices);if(target)targets.push(target);}
          // Pool rewards are attached to ranked players; continue where the last
          // row still has a reward. An empty reward tail has no cheaper known slots.
          const next=r.value.nextCursor;
          const rewardTail=items.length>0&&!!items.at(-1)?.lootItem;
          if(next&&rewardTail&&j.page+1<MAX_PAGES){queue.push({...j,cursor:next,page:j.page+1});}
          else{if(next&&rewardTail){partial=true;capped++;errors.push('límite de páginas');}else done++;}
        }
        onProgress('Rankings completados '+done+'/'+jobs.length+' · '+targets.length+' piezas encontradas');
        if(queue.length&&!stop)await sleep(350,signal);
      }
      if(queue.length||done<jobs.length)partial=true;
      if(jobs.length&&validResponses===0)throw new ApiError('No se pudo leer ningún ranking válido.',0);
      targets=[...new Map(targets.map(r=>[r.id,r])).values()];
      const notes=partial?'Cobertura parcial: '+done+'/'+jobs.length+' rankings completados'+(errors.length?' ('+[...new Set(errors)].join(', ')+')':'')+'. Los objetivos mostrados sí tienen premio confirmado en el ranking.':'';
      const snapshot={mode:'live',updatedAt:now(),targets,note:notes,coverage:{battles:selected.length,rankings:jobs.length,completed:done,procedures,capped,partial}};
      memory=snapshot;putStorage(CACHE,snapshot);onProgress('Escaneo listo · '+selected.length+' batallas · '+targets.length+' piezas'+(partial?' · parcial':''));
      return {...snapshot,targets:refsFor(targets)};
    }
    return {async scan({signal}={}){if(promise)return promise;promise=run(signal);try{return await promise;}finally{promise=null;}},valueSnapshot(){const s=memory||getStorage(CACHE,null);return s&&Array.isArray(s.targets)?{...s,targets:refsFor(s.targets)}:null;}};
  }
  root.BahamasLootData=Object.freeze({makeProvider,convert,itemType,estimateRound,getRefs,setRef,refsFor,rolls,countryInfo,itemSprite,ITEM_LABELS,WEAPON_LABELS,CACHE});
})(typeof window!=='undefined'?window:globalThis);
