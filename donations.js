'use strict';
const $ = id => document.getElementById(id);
const API = 'https://bahamas-worker.danieel-dno.workers.dev/donations';
const TOKEN_KEY = 'bahamas.donations.token';
const REFRESH_AFTER_MS = 6 * 60 * 60 * 1000;
let data = null, busy = false;
let viewMode = localStorage.getItem('bahamas.donations.view') === 'grid' ? 'grid' : 'list';
let complexMode = localStorage.getItem('bahamas.donations.mode') === 'complex';
$('complexMode').checked = complexMode;
$('complexMode').onchange = () => {
  complexMode = $('complexMode').checked;
  localStorage.setItem('bahamas.donations.mode', complexMode ? 'complex' : 'basic');
  render();
};
const donatedTotal = player => (Number(player.countryDonated) || 0) + (Number(player.muDonated) || 0);
const donationOrder = (a, b) => donatedTotal(b) - donatedTotal(a) || (a.name || '').localeCompare(b.name || '', 'es');

// Permite que una publicación parcial (HTML anterior + JS nuevo) siga funcionando.
if (!$('captureMenuTrigger') && $('captureTop5')) {
  const oldCamera = $('captureTop5');
  const wrap = document.createElement('div'); wrap.className = 'capture-menu-wrap';
  oldCamera.parentNode.insertBefore(wrap, oldCamera);
  wrap.append(oldCamera);
  oldCamera.id = 'captureMenuTrigger';
  oldCamera.setAttribute('aria-label', 'Opciones de captura');
  oldCamera.setAttribute('aria-haspopup', 'menu');
  oldCamera.setAttribute('aria-expanded', 'false');
  const menu = document.createElement('div'); menu.id = 'captureMenu'; menu.className = 'capture-menu'; menu.hidden = true; menu.setAttribute('role', 'menu');
  const top = document.createElement('button'); top.id = 'captureTop5'; top.type = 'button'; top.textContent = 'Top 5 total'; menu.append(top);
  const pending = $('capturePending'); if (pending) { pending.textContent = 'Todos los pendientes'; menu.append(pending); }
  const under10 = document.createElement('button'); under10.id = 'captureUnder10'; under10.type = 'button'; under10.textContent = 'Menos de 10 en total'; menu.append(under10);
  wrap.append(menu);
  const switcher = document.querySelector('.view-switch'); const panel = document.querySelector('.simple-panel');
  if (switcher && panel) panel.append(switcher);
}

function controls() {
  $('update').disabled = busy || !data?.period;
  $('start').disabled = busy || !data;
  $('captureTop5').disabled = busy || !data?.period;
  $('capturePending').disabled = busy || !data?.period;
  $('captureUnder10').disabled = busy || !data?.period;
  $('captureMenuTrigger').disabled = busy || !data?.period;
  $('listView').disabled = busy; $('gridView').disabled = busy;
}

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const number = value => new Intl.NumberFormat('es', { maximumFractionDigits: 2 }).format(value);
let statusTimer;
function status(message, kind = 'info') {
  clearTimeout(statusTimer);
  const banner = $('status'); banner.textContent = message; banner.hidden = !message;
  banner.dataset.kind = kind;
  if (message && kind !== 'error') statusTimer = setTimeout(() => { banner.hidden = true; }, 5000);
}
function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

// --- Menú lateral ---
function toggleSidebar(open) {
  $('sidebar').classList.toggle('open', open);
  $('sidebarOverlay').classList.toggle('open', open);
}
$('openSidebar').onclick = () => toggleSidebar(true);
$('closeSidebar').onclick = () => toggleSidebar(false);
$('sidebarOverlay').onclick = () => toggleSidebar(false);
function closeCaptureMenu() { $('captureMenu').hidden = true; $('captureMenuTrigger').setAttribute('aria-expanded', 'false'); }
$('captureMenuTrigger').onclick = event => { event.stopPropagation(); const open = $('captureMenu').hidden; $('captureMenu').hidden = !open; $('captureMenuTrigger').setAttribute('aria-expanded', String(open)); };
$('captureMenu').onclick = event => event.stopPropagation();
document.addEventListener('click', closeCaptureMenu);
document.addEventListener('keydown', event => { if (event.key === 'Escape') closeCaptureMenu(); });

// --- Token ---
function getToken() { return $('token').value.trim(); }
function persistToken() { try { sessionStorage.setItem(TOKEN_KEY, getToken()); } catch {} }
function restoreToken() { try { const t = sessionStorage.getItem(TOKEN_KEY); if (t) $('token').value = t; } catch {} }
function openSettings() { toggleSidebar(true); $('adminSettings').open = true; $('token').focus(); }
function setBusy(isBusy) {
  busy = isBusy;
  $('donationsRefreshLabel').textContent = isBusy ? 'Actualizando…' : '↻ Actualizar donaciones';
  controls();
}

async function request(path, body) {
  const response = await fetch(API + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json', ...(path === '/start-week' ? { 'X-Admin-Token': getToken() } : {}) } : {},
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(body ? 150000 : 20000)
  });
  const result = await response.json();
  if (result.apiVersion !== 'manual-v2') throw Error('Publica el Worker manual-v2 antes de usar esta página.');
  if (!response.ok || !result.success) throw Error(result.error || 'No se completó la operación');
  return result;
}

let top5PreviewUrl = null;
async function top5AdminRequest(path, method = 'GET', image = false) {
  if (!getToken()) throw Error('Introduce el token administrativo de Donaciones.');
  const response = await fetch(API + path, { method, headers: { 'X-Admin-Token': getToken() }, cache: 'no-store', signal: AbortSignal.timeout(30000) });
  if (image && response.ok) return response.blob();
  const result = await response.json();
  if (!response.ok || !result.success) throw Error(result.error || 'No se completó la operación.');
  return result;
}
$('previewTop5').onclick = async () => {
  const button = $('previewTop5');
  button.disabled = true;
  $('sendTestTop5').disabled = true;
  $('top5TestStatus').textContent = 'Generando vista previa…';
  try {
    persistToken();
    const preview = await top5AdminRequest('/api/top5-preview');
    const image = await top5AdminRequest('/api/top5-preview.png', 'GET', true);
    if (top5PreviewUrl) URL.revokeObjectURL(top5PreviewUrl);
    top5PreviewUrl = URL.createObjectURL(image);
    $('top5TestText').textContent = preview.content;
    $('top5TestText').hidden = false;
    $('top5TestImage').src = top5PreviewUrl;
    $('top5TestImage').hidden = false;
    $('sendTestTop5').disabled = !preview.ready;
    $('top5TestStatus').textContent = preview.ready ? 'Destino de prueba: ' + preview.testChannelId + '. Vista previa basada en la medición actual.' : 'Vista previa lista. Configura un canal de pruebas distinto del oficial y el token del bot en Administración para enviarla.';
  } catch (error) { $('top5TestStatus').textContent = error.message; }
  finally { button.disabled = false; }
};
$('sendTestTop5').onclick = async () => {
  const button = $('sendTestTop5');
  button.disabled = true;
  $('top5TestStatus').textContent = 'Enviando al canal de pruebas…';
  try {
    const result = await top5AdminRequest('/api/top5-test', 'POST');
    $('top5TestStatus').textContent = result.message;
  } catch (error) { $('top5TestStatus').textContent = error.message; }
  finally { button.disabled = false; }
};

// --- Historial de semanas cerradas ---
let selectedHistory = null;
let historyLoadId = 0;
const historyDate = value => new Date(value).toLocaleString('es', {
  timeZone: 'America/Caracas', day: 'numeric', month: 'long', year: 'numeric',
  hour: '2-digit', minute: '2-digit'
});
function historyMessage(message, error = false) {
  $('historyMessage').textContent = message;
  $('historyMessage').dataset.kind = error ? 'error' : 'info';
  $('historyMessage').hidden = !message;
}
function historySheet(week) {
  const sheet = element('section', 'history-sheet');
  const head = element('div', 'history-sheet-head');
  const title = element('div');
  title.append(element('span', 'history-eyebrow', 'BAHAMAS · DONACIONES'), element('h2', '', 'Semana cerrada'));
  head.append(title, element('span', 'history-period', historyDate(week.closedAt) + ' · Caracas'));
  sheet.append(head);
  const stats = [...week.stats].sort(donationOrder);
  const totalDonated = stats.reduce((sum, player) => sum + donatedTotal(player), 0);
  const completed = stats.filter(player => donatedTotal(player) >= (week.goalCountry || 70)).length;
  const overview = element('div', 'history-overview');
  overview.append(element('span', '', `${stats.length} miembros`), element('span', '', `${completed} cumplieron la meta`), element('strong', '', `${number(totalDonated)} en total`));
  sheet.append(overview);
  const list = element('div', 'history-rows');
  for (const [index, player] of stats.entries()) {
    const country = Number(player.countryDonated) || 0;
    const mu = Number(player.muDonated) || 0;
    const clan = getClanName(player.muId, week.units || {});
    const row = element('div', 'history-row' + (country + mu >= (week.goalCountry || 70) ? ' history-done' : ' history-pending'));
    const identity = element('div', 'history-player');
    const names = element('div', 'history-player-names');
    names.append(element('strong', '', player.name || 'Sin nombre'), element('small', '', clan));
    identity.append(playerAvatar(player, 'capture-avatar'), names);
    const details = element('div', 'history-details');
    details.append(element('span', 'history-country', 'País ' + number(country)),
      element('span', 'history-mu', 'UM ' + number(mu)),
      element('span', 'history-state', country + mu >= (week.goalCountry || 70) ? 'Cumplida' : 'Pendiente'));
    row.append(element('strong', 'history-rank', '#' + (index + 1)), identity,
      element('strong', 'history-total', number(country + mu)), details);
    list.append(row);
  }
  sheet.append(list);
  const footer = element('div', 'history-sheet-footer', `Medición final: ${historyDate(week.measuredAt)} · Meta: ${number(week.goalCountry || 70)} en total (país + UM)`);
  sheet.append(footer);
  return sheet;
}
async function loadHistoryWeek(id) {
  const loadId = ++historyLoadId;
  selectedHistory = null;
  $('captureHistory').disabled = true;
  $('historyContent').replaceChildren();
  historyMessage('Cargando semana…');
  try {
    const result = await request('/api/history/' + encodeURIComponent(id));
    if (loadId !== historyLoadId) return;
    if (!result.week || !Array.isArray(result.week.stats)) throw Error('El historial recibido está incompleto.');
    selectedHistory = result.week;
    $('historyContent').append(historySheet(result.week));
    $('captureHistory').disabled = false;
    historyMessage('');
  } catch (error) { if (loadId === historyLoadId) historyMessage('No se pudo cargar la semana: ' + error.message, true); }
}
$('openHistory').onclick = async () => {
  toggleSidebar(false);
  $('historyDialog').showModal();
  $('historyWeek').disabled = true;
  $('captureHistory').disabled = true;
  $('historyContent').replaceChildren();
  historyMessage('Buscando semanas cerradas…');
  try {
    const result = await request('/api/history');
    const select = $('historyWeek');
    select.replaceChildren();
    for (const week of result.weeks || []) {
      const option = document.createElement('option');
      option.value = week.id;
      option.textContent = `${historyDate(week.closedAt)} · ${week.members} miembros`;
      select.append(option);
    }
    if (!select.options.length) { historyMessage('Aún no hay semanas cerradas. El primer registro aparecerá después del corte del domingo.'); return; }
    select.disabled = false;
    await loadHistoryWeek(select.value);
  } catch (error) { historyMessage('No se pudo consultar el historial: ' + error.message, true); }
};
$('historyWeek').onchange = () => loadHistoryWeek($('historyWeek').value);
$('closeHistory').onclick = () => $('historyDialog').close();
$('historyDialog').onclick = event => { if (event.target === $('historyDialog')) $('historyDialog').close(); };
$('captureHistory').onclick = async () => {
  if (!selectedHistory) return;
  if (typeof html2canvas !== 'function') { historyMessage('No se cargó la herramienta de capturas. Recarga la página e inténtalo de nuevo.', true); return; }
  const week = selectedHistory;
  const button = $('captureHistory');
  button.disabled = true;
  button.textContent = 'Preparando imagen…';
  const area = $('captureArea');
  const sheet = historySheet(week);
  sheet.classList.add('history-export');
  area.replaceChildren(sheet);
  try {
    await waitForCaptureImages(sheet);
    const canvas = await html2canvas(sheet, { backgroundColor: '#131316', useCORS: true, imageTimeout: 5000, scale: 2 });
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw Error('No se pudo crear el archivo PNG.');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'Historial_Donaciones_' + week.closedAt.slice(0, 10) + '.png';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    historyMessage('Imagen guardada.');
  } catch (error) { historyMessage('No se pudo guardar la imagen: ' + error.message, true); }
  finally { area.replaceChildren(); button.textContent = 'Guardar imagen'; button.disabled = !selectedHistory; }
};

// --- UI de la tabla ---
function progressCell(value, ready, target, label) {
  const td = element('td');
  td.setAttribute('data-label', label);
  const wrapper = element('div', 'progress-wrapper');
  const track = element('div', 'progress-bg');
  const pct = ready ? Math.max(0, Math.min(100, (value / 70) * 100)) : 0;
  const fill = element('div', 'progress-fill' + (value >= 70 && ready ? ' health-fill' : ''));
  fill.style.width = `${pct}%`;
  track.setAttribute('role', 'progressbar');
  track.setAttribute('aria-label', `Donaciones ${target}`);
  track.setAttribute('aria-valuemin', '0'); track.setAttribute('aria-valuemax', '70');
  track.setAttribute('aria-valuenow', String(ready ? Math.max(0, Math.min(70, value)) : 0));
  track.setAttribute('aria-valuetext', ready ? `${number(value)} de 70` : 'Sin base');
  track.append(fill);
  const heading = element('div', 'progress-heading');
  heading.append(element('span', '', target), element('strong', '', ready ? number(value) + (target === 'Total · meta 70' ? ' / 70' : '') : 'Sin base'));
  wrapper.append(heading, track);
  td.append(wrapper); return td;
}

function missingText(b) {
  const remaining = Math.max(0, 70 - b);
  return remaining > 0 ? `Faltan ${number(remaining)} para la meta` : '';
}

function captureAvatarUrl(value) {
  try { const url = new URL(value); if (url.protocol === 'https:' && url.hostname === 'media.warera.io') return API + '/avatar?url=' + encodeURIComponent(url.href); } catch {}
  return null;
}
function captureAvatarMarkup(player) {
  const initial = escapeHtml((player.name || '?').slice(0, 1).toUpperCase());
  const url = captureAvatarUrl(player.avatar);
  if (url) return `<span class="capture-avatar">${initial}<img crossorigin="anonymous" src="${escapeHtml(url)}" alt=""></span>`;
  return `<span class="capture-avatar">${initial}</span>`;
}
function playerAvatar(player, className = 'simple-avatar') {
  const initial = (player.name || '?').slice(0, 1).toUpperCase();
  const avatar = element('span', className, initial); avatar.setAttribute('aria-hidden', 'true');
  try { const url = className === 'capture-avatar' ? captureAvatarUrl(player.avatar) : player.avatar;
    if (url && new URL(url).protocol === 'https:') {
    const img = element('img'); img.alt = ''; img.loading = className === 'capture-avatar' ? 'eager' : 'lazy'; img.referrerPolicy = 'no-referrer';
    if (className === 'capture-avatar') img.crossOrigin = 'anonymous';
    img.onerror = () => avatar.replaceChildren(document.createTextNode(initial));
    img.src = url; avatar.replaceChildren(img);
  } } catch {}
  return avatar;
}
async function waitForCaptureImages(card) {
  const images = [...card.querySelectorAll('img')];
  await Promise.all(images.map(img => {
    if (img.complete) return Promise.resolve();
    return Promise.race([
      new Promise(resolve => { img.addEventListener('load', resolve, { once:true }); img.addEventListener('error', resolve, { once:true }); }),
      new Promise(resolve => setTimeout(resolve, 6000))
    ]);
  }));
  for (const img of images) if (!img.naturalWidth) img.remove();
}
function getClanName(muId, units) {
  if (muId === units.Uchiha) return 'Uchiha';
  if (muId === units.Akatsuki) return 'Akatsuki';
  return 'Desconocido';
}
function renderMuBalance() {
  const units = data?.config?.units;
  for (const [name, prefix] of [['Uchiha', 'uchiha'], ['Akatsuki', 'akatsuki']]) {
    const players = data?.period && units?.[name]
      ? data.stats.filter(player => player.muId === units[name]) : [];
    const donated = players.reduce((sum, player) => sum + (Number(player.muDonated) || 0), 0);
    const donors = players.filter(player => (Number(player.muDonated) || 0) > 0).length;
    $(prefix + 'MuTotal').textContent = data?.period ? number(donated) : '—';
    $(prefix + 'MuDonors').textContent = data?.period
      ? `${donors} ${donors === 1 ? 'donante' : 'donantes'}` : 'Sin semana activa';
  }
}

function setView(mode) {
  viewMode = mode;
  try { localStorage.setItem('bahamas.donations.view', mode); } catch {}
  $('donationsList').hidden = mode !== 'list';
  $('donationsGrid').hidden = mode !== 'grid';
  $('listView').setAttribute('aria-pressed', String(mode === 'list'));
  $('gridView').setAttribute('aria-pressed', String(mode === 'grid'));
}
$('listView').onclick = () => setView('list');
$('gridView').onclick = () => setView('grid');
setView(viewMode);

function render() {
  updateWeekTimeline();
  if (!data) return;
  renderMuBalance();
  if (!data.period) {
    $('rows').replaceChildren();
    const tr = element('tr'), td = element('td', 'empty-state-row',
      'Sin semana iniciada. Abre Administración para guardar la base.');
    td.colSpan = 3; tr.append(td); $('rows').append(tr);
    $('summary').textContent = 'Sin semana iniciada';
    $('dates').replaceChildren();
    $('donationsGrid').replaceChildren();
    controls(); return;
  }
  
  const rows = [...data.stats].sort(donationOrder);
  $('donationColumnTitle').innerHTML = complexMode ? 'Donaciones <span>UM + país</span>' : 'Total donado <span> / 70</span>';

  $('rows').replaceChildren();
  $('donationsGrid').replaceChildren();
  let done = 0;
  
  for (let i = 0; i < rows.length; i++) {
    const player = rows[i];
    const tr = element('tr');
    const ready = player.baselineReady === true;
    const b = Number(player.countryDonated) || 0;
    const mu = Number(player.muDonated) || 0;
    const total = b + mu;
    const primaryIsMu = mu > b;
    const primaryValue = primaryIsMu ? mu : b;
    const secondaryValue = primaryIsMu ? b : mu;
    const primaryLabel = primaryIsMu ? 'UM' : 'País';
    const secondaryLabel = primaryIsMu ? 'País' : 'UM';
    const complete = ready && total >= 70;
    const rankClass = i < 5 ? `top-donor top-donor-${i + 1}`
      : i >= rows.length - 10 && !complete ? `bottom-donor bottom-donor-${rows.length - i}` : '';
    tr.className = rankClass;
    if (complete) done++;

    let medal = '';
    if (i === 0) medal = '⭐⭐⭐';
    else if (i === 1) medal = '⭐⭐';
    else if (i === 2) medal = '⭐';

    const nameCell = element('td');
    nameCell.setAttribute('data-label', 'Jugador');
    const info = element('div', 'player-info');
    const avatar = playerAvatar(player);
    
    const nameWrap = element('div', 'player-name-wrap');
    const nameSpan = element('strong', undefined, player.name || 'Sin nombre');
    if (medal) nameSpan.innerHTML += ` <span class="rank-medal" title="Top ${i+1}">${medal}</span>`;
    
    const clan = getClanName(player.muId, data.config.units);
    const clanBadge = element('span', `clan-badge ${clan.toLowerCase()}`, clan);
    
    nameWrap.append(nameSpan, clanBadge);
    info.append(avatar, nameWrap);
    nameCell.append(info);

    const stateCell = element('td');
    stateCell.setAttribute('data-label', 'Estado');
    stateCell.append(element('span', 'pill-badge ' + (!ready ? 'standby' : complete ? 'buff' : 'debuff'),
      !ready ? 'Sin base' : complete ? 'Completado' : 'Pendiente'));
    if (ready && !complete) {
      const text = missingText(total);
      if (text) stateCell.append(element('small', 'simple-remaining', text));
    }

    const donationCell = progressCell(complexMode ? primaryValue : total, ready, complexMode ? primaryLabel : 'Total · meta 70', 'Donaciones');
    if (complexMode) donationCell.classList.add('complex-donations', primaryIsMu ? 'primary-mu' : 'primary-country');
    const muLine = element('div', 'mu-contribution');
    const muBar = element('span', 'mu-contribution-bar');
    const muFill = element('span'); muFill.style.width = `${Math.min(100, Math.max(0, secondaryValue / 70 * 100))}%`;
    muBar.append(muFill);
    muLine.append(muBar, element('small', '', `${secondaryLabel} ${number(secondaryValue)} · Total ${number(total)} / 70`));
    if (complexMode) donationCell.querySelector('.progress-wrapper').append(muLine);
    tr.append(nameCell, donationCell, stateCell);
    $('rows').append(tr);
    const card = element('article', 'donation-card ' + (complete ? 'is-complete' : 'is-pending') + (rankClass ? ' ' + rankClass : ''));
    if (complexMode) card.classList.add('complex-donations', primaryIsMu ? 'primary-mu' : 'primary-country');
    const cardHead = element('div', 'donation-card-head');
    const cardName = element('strong', '', player.name || 'Sin nombre');
    const cardIdentity = element('div', 'donation-card-identity');
    cardIdentity.append(playerAvatar(player), cardName);
    cardHead.append(cardIdentity, element('span', `clan-badge ${clan.toLowerCase()}`, clan));
    const cardAmount = element('div', 'donation-card-amount');
    cardAmount.append(element('strong', '', number(complexMode ? primaryValue : total)), element('span', '', complexMode ? ` ${primaryIsMu ? 'a UM' : 'al país'} · Total ${number(total)} / 70` : ' / 70 en total'));
    const cardTrack = element('div', 'donation-card-track');
    const cardFill = element('span'); cardFill.style.width = `${Math.min(100, Math.max(0, (complexMode ? primaryValue : total) / 70 * 100))}%`;
    cardTrack.append(cardFill);
    const cardMuTrack = element('div', 'donation-card-mu-track');
    const cardMuFill = element('span'); cardMuFill.style.width = `${Math.min(100, Math.max(0, secondaryValue / 70 * 100))}%`;
    cardMuTrack.append(cardMuFill);
    card.append(cardHead, cardAmount, cardTrack);
    if (complexMode) card.append(cardMuTrack, element('small', '', `${secondaryLabel} ${number(secondaryValue)} · Total ${number(total)} / 70`));
    card.append(element('small', '', complete ? 'Objetivo cumplido' : `Faltan ${number(Math.max(0, 70 - total))} para la meta`));
    if (i < 5) card.append(element('span', 'grid-rank-number', `#${i + 1}`));
    $('donationsGrid').append(card);
  }
  
  if (!rows.length) {
    const tr = element('tr'), td = element('td', 'empty-state-row', 'No hay miembros registrados.');
    td.colSpan = 3; tr.append(td); $('rows').append(tr);
  }
  
  $('summary').textContent = `${done} de ${rows.length} miembros llegaron al objetivo`;
  
  const startStr = data.period.startedAt ? new Date(data.period.startedAt).toLocaleString() : 'Sin registrar';
  const syncStr = data.period.lastSyncAt ? new Date(data.period.lastSyncAt).toLocaleString() : 'Sin registrar';
  
  $('dates').replaceChildren(
    element('span', '', `Inicio: ${startStr}`),
    element('span', '', `Actualizado: ${syncStr}`)
  );
  controls();
}

async function load() { data = await request('/api/stats'); render(); }
async function refreshIfStale() {
  if (!data?.period) return;
  const lastSync = Date.parse(data.period.lastSyncAt || data.period.startedAt);
  if (!Number.isFinite(lastSync) || Date.now() - lastSync < REFRESH_AFTER_MS) return;
  await run(false, { automatic: true });
}

async function run(start, { automatic = false } = {}) {
  if (busy) return;
  if (!data) { status('Recarga la página para consultar el estado antes de continuar.', 'error'); return; }
  if (!start && !data.period) { status('La primera semana debe iniciarse desde Administración.', 'error'); return; }
  if (start && !getToken()) { status('Introduce tu token administrativo.', 'error'); openSettings(); return; }
  if (start && !automatic && !confirm('El progreso semanal de país y UM comenzará desde cero a partir de la lectura actual. ¿Iniciar una nueva semana?')) return;

  const requestId = start ? crypto.randomUUID() : null;
  const expectedPeriodId = data.period?.id ?? null;
  setBusy(true);
  try {
    status(start
      ? 'Consultando miembros y donaciones de país y UM…'
      : 'Actualizando donaciones de país y UM…');
    if (start) persistToken();
    const result = await request(
      start ? '/start-week' : '/refresh',
      start ? { confirm: 'INICIAR', requestId, expectedPeriodId } : { expectedPeriodId });
    data = result; render();
    status(result.message, 'success');
  } catch (error) {
    let msg = error.message;
    if (error.name === 'AbortError') msg = 'La petición tardó demasiado y fue cancelada.';
    status(msg + ' No se confirmó la operación.', 'error');
    try {
      await load();
      if (start && data.period?.id === requestId) status('Semana iniciada. Se confirmó el guardado al volver a consultar.');
      else status(msg + ' Se muestra la última medición guardada.', 'error');
    } catch { status(msg + ' No se pudo verificar el estado. Recarga antes de reintentar.', 'error'); }
  } finally { setBusy(false); }
}

function top5Markup(top5, units, at = new Date().toISOString(), closed = false) {
  return `
    <div class="capture-card">
      <div class="capture-header">
        <h2>BAHAMAS <span>TOP DONADORES</span></h2>
        <p>${closed ? "Semana cerrada" : "Top 5 actual"} · país + unidad militar</p>
      </div>
      <div class="capture-list">
        ${top5.map((p, i) => {
          const medal = i === 0 ? '⭐⭐⭐' : i === 1 ? '⭐⭐' : i === 2 ? '⭐' : '';
          const b = Number(p.countryDonated) || 0;
          const clan = getClanName(p.muId, units);
          return `
            <div class="capture-item capture-top-${i + 1}">
              <div class="capture-rank">#${i + 1}</div>
              <div class="capture-person">${captureAvatarMarkup(p)}<div class="capture-name">${escapeHtml(p.name || 'Sin nombre')} ${medal}<span class="capture-clan ${clan.toLowerCase()}">${clan}</span></div></div>
              <div class="capture-stats"><strong>${number(p.totalDonated)} / 70 en total</strong><small>País ${number(b)} · UM ${number(Number(p.muDonated) || 0)}</small><div class="capture-track"><span style="width:${Math.min(100, Math.max(0, p.totalDonated / 70 * 100))}%"></span></div></div>
            </div>
          `;
        }).join('')}
      </div>
      <div class="capture-footer">Generado el ${new Date(at).toLocaleDateString()}</div>
    </div>
  `;
}

// --- Captura Top 5 (Global) ---
$('captureTop5').onclick = async () => {
  closeCaptureMenu();
  if (!data?.period || busy) return;
  
  const top5 = data.stats
    .map(p => ({ ...p, totalDonated: donatedTotal(p) }))
    .sort(donationOrder)
    .slice(0, 5);

  if (!top5.length) {
    status('No hay datos para capturar.');
    return;
  }

  const btn = $('captureTop5');
  const originalLabel = btn.getAttribute('aria-label');
  btn.setAttribute('aria-label', 'Generando captura');
  btn.setAttribute('aria-busy', 'true');
  btn.disabled = true;

  const captureArea = $('captureArea');
  
  captureArea.innerHTML = top5Markup(top5, data.config.units);

  try {
    await waitForCaptureImages(captureArea.querySelector('.capture-card'));
    const canvas = await html2canvas(captureArea.querySelector('.capture-card'), {
      backgroundColor: '#131316', useCORS: true, imageTimeout: 5000,
      scale: 2
    });
    const link = document.createElement('a');
    link.download = `Top5_Global_${new Date().toISOString().slice(0,10)}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
  } catch (e) {
    status('Error al generar la imagen: ' + e.message, 'error');
  } finally {
    captureArea.innerHTML = '';
    btn.setAttribute('aria-label', originalLabel);
    btn.removeAttribute('aria-busy');
    btn.disabled = false;
  }
};

async function bootstrap() {
  if (new URLSearchParams(location.search).get('capture') === 'top5') {
    const week = JSON.parse(decodeURIComponent(location.hash.slice(1)));
    if (!Array.isArray(week.stats) || !week.stats.length) throw Error('No hay datos para la captura.');
    const top = week.stats.map(p => ({...p, totalDonated: donatedTotal(p)})).sort(donationOrder).slice(0,5);
    document.body.classList.add('top5-render-mode');
    const area = $('captureArea');
    area.innerHTML = top5Markup(top, week.units || {}, week.closedAt, !!week.closeReason);
    await document.fonts.ready;
    await waitForCaptureImages(area.querySelector('.capture-card'));
    area.querySelector('.capture-card').id = 'top5-render-ready';
    return;
  }
  await load();
  await refreshIfStale();
  // El inicio de cada período requiere la acción manual desde Administración.
}

$('update').onclick = () => run(false);
$('start').onclick = () => run(true);


restoreToken();
controls();
bootstrap().catch(error => {
  status('No se pudieron leer los datos: ' + error.message, 'error');
  $('rows').replaceChildren();
  $('summary').textContent = 'Datos no disponibles';
  controls();
});

function weekEnd(period) {
  if (period.endsAt) return Date.parse(period.endsAt);
  const start = Date.parse(period.scheduledFor || period.startedAt);
  const date = new Date(start);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  if (date.getTime() <= start) date.setUTCDate(date.getUTCDate() + 7);
  return date.getTime();
}
function updateWeekTimeline() {
  const dot = $('donationsFreshness');
  const period = data?.period;
  $('weekTimeline').hidden = !period;
  if (!period) { dot.style.backgroundColor = '#818fa3'; dot.title = 'Sin semana iniciada'; return; }
  const end = weekEnd(period);
  const remaining = Math.max(0, end - Date.now());
  const week = 7 * 24 * 60 * 60 * 1000;
  const percentage = Math.max(0, Math.min(100, (1 - remaining / week) * 100));
  $('weekProgress').value = percentage;
  const minutes = Math.ceil(remaining / 60000);
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60);
  $('weekRemaining').textContent = remaining ? 'Quedan ' + days + ' d ' + hours + ' h ' + minutes % 60 + ' min' : 'Esperando el nuevo corte semanal';
  dot.style.backgroundColor = remaining ? '#22c55e' : '#f59e0b';
  dot.title = remaining ? 'Semana vigente hasta el domingo a las 8:00 p. m. de Caracas' : 'Semana finalizada; esperando el nuevo corte';
  dot.setAttribute('aria-label', dot.title);
}
setInterval(updateWeekTimeline, 60000);

async function captureMembers(players, title, subtitle, fileName) {
  closeCaptureMenu();
  if (!data?.period || busy) return;
  if (!players.length) { status('No hay miembros en esta captura.'); return; }
  const area = $('captureArea');
  area.innerHTML = '<div class="capture-card pending-capture"><div class="capture-header"><h2>BAHAMAS <span>' + escapeHtml(title) + '</span></h2><p>' + escapeHtml(subtitle) + '</p></div><div class="pending-capture-grid"></div><div class="capture-footer">Medición: ' + escapeHtml(data.period.lastSyncAt ? new Date(data.period.lastSyncAt).toLocaleString('es', {timeZone:'America/Caracas'}) : 'sin fecha') + ' · Caracas</div></div>';
  const grid = area.querySelector('.pending-capture-grid');
  for (const [index, player] of players.entries()) {
    const country = Number(player.countryDonated) || 0;
    const mu = Number(player.muDonated) || 0;
    const item = element('div', 'pending-capture-item' + (index < 10 ? ' capture-low' : ''));
    const person = element('div', 'pending-capture-person');
    person.append(playerAvatar(player, 'capture-avatar'), element('strong', '', player.name || 'Sin nombre'), element('span', 'capture-clan ' + getClanName(player.muId, data.config.units).toLowerCase(), getClanName(player.muId, data.config.units)));
    const total = country + mu;
    const amount = element('span', 'pending-capture-amount', number(total) + ' / 70');
    item.append(person, amount, element('small', '', 'País ' + number(country) + ' · UM ' + number(mu)));
    grid.append(item);
  }
  $('captureMenuTrigger').disabled = true;
  try {
    await waitForCaptureImages(area.querySelector('.capture-card'));
    const canvas = await html2canvas(area.querySelector('.capture-card'), { backgroundColor:'#131316', useCORS:true, imageTimeout:5000, scale:2 });
    const link = document.createElement('a'); link.download = fileName + '_' + new Date().toISOString().slice(0,10) + '.png';
    link.href = canvas.toDataURL('image/png'); link.click();
  } catch (error) { status('Error al generar la captura: ' + error.message, 'error'); }
  finally { area.replaceChildren(); controls(); }
}
$('capturePending').onclick = () => captureMembers(
  data?.stats.filter(p => p.baselineReady === true && donatedTotal(p) < 70)
    .sort((a,b) => donatedTotal(a) - donatedTotal(b)) || [],
  'PENDIENTES', 'Miembros por debajo de 70 en total · país + UM', 'Pendientes_Donaciones');
$('captureUnder10').onclick = () => captureMembers(
  data?.stats.filter(p => p.baselineReady === true && donatedTotal(p) < 10)
    .sort((a,b) => donatedTotal(a) - donatedTotal(b)) || [],
  'MENOS DE 10', 'Miembros por debajo de 10 en total · país + UM', 'Menos_10_Donaciones');
