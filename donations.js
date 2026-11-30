'use strict';
const $ = id => document.getElementById(id);
const API = 'https://bahamas-worker.danieel-dno.workers.dev/donations';
const TOKEN_KEY = 'bahamas.donations.token';
let data = null, busy = false;

function controls() {
  $('update').disabled = busy || !data?.period;
  $('start').disabled = busy || !data;
  $('captureTop5').disabled = busy || !data?.period;
}

const number = value => new Intl.NumberFormat('es', { maximumFractionDigits: 2 }).format(value);
function status(message) { $('status').textContent = message; $('status').hidden = !message; }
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

// --- Token ---
function getToken() { return $('token').value.trim(); }
function persistToken() { try { sessionStorage.setItem(TOKEN_KEY, getToken()); } catch {} }
function restoreToken() { try { const t = sessionStorage.getItem(TOKEN_KEY); if (t) $('token').value = t; } catch {} }
function openSettings() { toggleSidebar(true); $('token').focus(); }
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
  wrapper.append(track, element('span', 'stat-text', ready ? `${number(value)} / 70` : 'Sin base'));
  td.append(wrapper); return td;
}

function missingText(a, b) {
  const mu = Math.max(0, 70 - a), co = Math.max(0, 70 - b);
  const parts = [];
  if (mu > 0) parts.push(`MU: ${number(mu)}`);
  if (co > 0) parts.push(`País: ${number(co)}`);
  return parts.length ? `Falta ${parts.join(' · ')}` : '';
}

function getClanName(muId, units) {
  if (muId === units.Uchiha) return 'Uchiha';
  if (muId === units.Akatsuki) return 'Akatsuki';
  return 'Desconocido';
}

function render() {
  updateWeekTimeline();
  if (!data) return;
  if (!data.period) {
    $('rows').replaceChildren();
    const tr = element('tr'), td = element('td', 'empty-state-row',
      'Sin semana iniciada. Abre Administración para guardar la base.');
    td.colSpan = 4; tr.append(td); $('rows').append(tr);
    $('summary').textContent = 'Sin semana iniciada';
    $('dates').innerHTML = '';
    controls(); return;
  }
  
  const rows = data.stats
    .map(p => ({ ...p, totalDonated: (Number(p.muDonated) || 0) + (Number(p.countryDonated) || 0) }))
    .sort((a, b) => b.totalDonated - a.totalDonated);

  $('rows').replaceChildren();
  let done = 0;
  
  for (let i = 0; i < rows.length; i++) {
    const player = rows[i];
    const tr = element('tr');
    const ready = player.baselineReady === true;
    const a = Number(player.muDonated) || 0, b = Number(player.countryDonated) || 0;
    const complete = ready && a >= 70 && b >= 70;
    if (complete) done++;

    let medal = '';
    if (i === 0) medal = '⭐⭐⭐';
    else if (i === 1) medal = '⭐⭐';
    else if (i === 2) medal = '⭐';

    const nameCell = element('td');
    nameCell.setAttribute('data-label', 'Jugador');
    const info = element('div', 'player-info');
    const initial = (player.name || '?').slice(0, 1).toUpperCase();
    const avatar = element('span', 'simple-avatar', initial);
    avatar.setAttribute('aria-hidden', 'true');
    try {
      const url = new URL(player.avatar);
      if (url.protocol === 'https:') {
        const img = element('img'); img.alt = ''; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer';
        img.onerror = () => avatar.replaceChildren(document.createTextNode(initial));
        img.src = url.href; avatar.replaceChildren(img);
      }
    } catch {}
    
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
      const text = missingText(a, b);
      if (text) stateCell.append(element('small', 'simple-remaining', text));
    }

    tr.append(
      nameCell, 
      progressCell(a, ready, 'a la MU', 'Donado a MU'), 
      progressCell(b, ready, 'al país', 'Donado al país'), 
      stateCell
    );
    $('rows').append(tr);
  }
  
  if (!rows.length) {
    const tr = element('tr'), td = element('td', 'empty-state-row', 'No hay miembros registrados.');
    td.colSpan = 4; tr.append(td); $('rows').append(tr);
  }
  
  $('summary').textContent = `${done} de ${rows.length} miembros completaron ambas metas`;
  
  const startStr = data.period.startedAt ? new Date(data.period.startedAt).toLocaleString() : 'Sin registrar';
  const syncStr = data.period.lastSyncAt ? new Date(data.period.lastSyncAt).toLocaleString() : 'Sin registrar';
  
  // FIX: Mostramos las fechas en etiquetas separadas para que se acomoden mejor
  $('dates').innerHTML = `
    <span>Inicio: ${startStr}</span>
    <span>Actualizado: ${syncStr}</span>
    ${data.period.weekKey ? `<span>Semana: ${data.period.weekKey}</span>` : ''}
  `;
  controls();
}

async function load() { data = await request('/api/stats'); render(); }

async function run(start) {
  if (busy) return;
  if (!data) { status('Recarga la página para consultar el estado antes de continuar.'); return; }
  if (!start && !data.period) { status('Inicia la semana desde Administración.'); return; }
  if (start && !getToken()) { status('Introduce tu token administrativo.'); openSettings(); return; }
  if (start && !confirm('El progreso visible de todas las unidades comenzará desde cero a partir de la lectura actual. ¿Iniciar una nueva semana?')) return;

  const requestId = start ? crypto.randomUUID() : null;
  const expectedPeriodId = data.period?.id ?? null;
  setBusy(true);
  try {
    status(start
      ? 'Consultando miembros y totales…'
      : 'Consultando los totales de las unidades y del país…');
    if (start) persistToken();
    const result = await request(
      start ? '/start-week' : '/refresh',
      start ? { confirm: 'INICIAR', requestId, expectedPeriodId } : { expectedPeriodId });
    data = result; render();
    status(result.message);
  } catch (error) {
    let msg = error.message;
    if (error.name === 'AbortError') msg = 'La petición tardó demasiado y fue cancelada.';
    status(msg + ' No se confirmó la operación.');
    try {
      await load();
      if (start && data.period?.id === requestId) status('Semana iniciada. Se confirmó el guardado al volver a consultar.');
      else status(msg + ' Se muestra la última medición guardada.');
    } catch { status(msg + ' No se pudo verificar el estado. Recarga antes de reintentar.'); }
  } finally { setBusy(false); }
}

// --- Captura Top 5 (Global) ---
$('captureTop5').onclick = async () => {
  if (!data?.period || busy) return;
  
  const top5 = data.stats
    .map(p => ({ ...p, totalDonated: (Number(p.muDonated) || 0) + (Number(p.countryDonated) || 0) }))
    .sort((a, b) => b.totalDonated - a.totalDonated)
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
  
  captureArea.innerHTML = `
    <div class="capture-card">
      <div class="capture-header">
        <h2>BAHAMAS <span>TOP DONADORES</span></h2>
        <p>Top 5 Semanal Global (Uchiha y Akatsuki)</p>
      </div>
      <div class="capture-list">
        ${top5.map((p, i) => {
          const medal = i === 0 ? '⭐⭐⭐' : i === 1 ? '⭐⭐' : i === 2 ? '⭐' : '';
          const a = Number(p.muDonated) || 0, b = Number(p.countryDonated) || 0;
          const clan = getClanName(p.muId, data.config.units);
          return `
            <div class="capture-item">
              <div class="capture-rank">#${i + 1}</div>
              <div class="capture-name">
                ${p.name || 'Sin nombre'} ${medal}
                <span class="capture-clan ${clan.toLowerCase()}">${clan}</span>
              </div>
              <div class="capture-stats">
                <span>MU: ${number(a)}</span>
                <span>País: ${number(b)}</span>
                <strong>Total: ${number(a + b)}</strong>
              </div>
            </div>
          `;
        }).join('')}
      </div>
      <div class="capture-footer">Generado el ${new Date().toLocaleDateString()}</div>
    </div>
  `;

  try {
    await new Promise(r => setTimeout(r, 100));
    const canvas = await html2canvas(captureArea.querySelector('.capture-card'), {
      backgroundColor: '#12121a',
      scale: 2
    });
    const link = document.createElement('a');
    link.download = `Top5_Global_${new Date().toISOString().slice(0,10)}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
  } catch (e) {
    status('Error al generar la imagen: ' + e.message);
  } finally {
    captureArea.innerHTML = '';
    btn.setAttribute('aria-label', originalLabel);
    btn.removeAttribute('aria-busy');
    btn.disabled = false;
  }
};

async function bootstrap() {
  await load();
  // El inicio de cada período requiere la acción manual desde Administración.
}

$('update').onclick = () => run(false);
$('start').onclick = () => run(true);


restoreToken();
controls();
bootstrap().catch(error => {
  status('No se pudieron leer los datos: ' + error.message);
  $('rows').replaceChildren();
  $('summary').textContent = 'Datos no disponibles';
  controls();
});

function weekEnd(period) {
  if (period.endsAt) return Date.parse(period.endsAt);
  const start = Date.parse(period.scheduledFor || period.startedAt);
  const date = new Date(start);
  date.setUTCHours(5, 0, 0, 0);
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
  $('weekEnds').textContent = 'Cierre ' + new Date(end).toLocaleString('es', { timeZone:'America/Caracas', weekday:'long', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' }) + ' · Caracas';
  dot.style.backgroundColor = remaining ? '#22c55e' : '#f59e0b';
  dot.title = remaining ? 'Semana vigente hasta el lunes a la 1:00 a. m. de Caracas' : 'Semana finalizada; esperando el nuevo corte';
  dot.setAttribute('aria-label', dot.title);
}
setInterval(updateWeekTimeline, 60000);
