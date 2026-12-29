(function(){
  'use strict';
  const $=id=>document.getElementById(id);
  const provider=BahamasLootData.makeProvider({onProgress:t=>{$('loot-progress').textContent=t;}});
  const radar=BahamasLoot.mount('#loot-radar',{provider:async({signal})=>{if(window.bahamasLeaderboardBusy)throw Error('El leaderboard está escaneando.');window.bahamasRadarBusy=true;try{return await provider.scan({signal})}finally{window.bahamasRadarBusy=false}},autoLoad:false});
  const select=$('price-code'),fields=$('price-items'),labels={1:'común',2:'verde',3:'azul',4:'morada',5:'dorada',6:'mítica'};
  for(const [piece,label] of Object.entries(BahamasLootData.ITEM_LABELS))for(let n=1;n<=6;n++){
    const o=document.createElement('option');o.value=piece+n;o.textContent=label+' · '+labels[n];fields.append(o);
  }
  for(const [code,label] of Object.entries(BahamasLootData.WEAPON_LABELS)){const o=document.createElement('option');o.value=code;o.textContent=label;fields.append(o);}
  const value=$('price-value');
  function populate(){const x=BahamasLootData.getRefs()[select.value];value.value=typeof x==='number'?x:'';}
  function updatePrices(){const snapshot=provider.valueSnapshot();if(snapshot)radar.setData(snapshot);window.dispatchEvent(new Event('bahamas-prices-updated'));}
  select.addEventListener('change',populate);populate();
  $('loot-radar').addEventListener('bahamas-price-request',e=>{const code=e.detail?.code;if(!Array.from(select.options).some(o=>o.value===code))return;select.value=code;populate();const settings=document.querySelector('.loot-settings');settings.open=true;settings.scrollIntoView({block:'center',behavior:'smooth'});value.focus({preventScroll:true});});
  $('price-form').addEventListener('submit',e=>{e.preventDefault();const v=value.value.trim();if(v===''||!Number.isFinite(Number(v))||Number(v)<0){$('price-status').textContent='Introduce un número válido.';return;}BahamasLootData.setRef(select.value,Number(v));$('price-status').textContent='Referencia guardada en este navegador.';updatePrices();});
  $('price-clear').addEventListener('click',()=>{BahamasLootData.setRef(select.value,null);populate();$('price-status').textContent='Referencia retirada.';updatePrices();});
  const cached=provider.valueSnapshot();if(cached)radar.setData(cached);
  if(new URLSearchParams(location.search).get('view')!=='leaderboard')radar.refresh();
  else $('tab-leaderboard').click();
  $('tab-opportunities').addEventListener('click',()=>{if(!provider.valueSnapshot()&&!window.bahamasLeaderboardBusy)radar.refresh();});
  window.addEventListener('pagehide',()=>radar.destroy(),{once:true});
})();
