(() => {
  const API_ORIGIN = 'https://bahamas-worker.danieel-dno.workers.dev';
  const apiUrl = path => new URL(path, API_ORIGIN).href;
  sessionStorage.setItem('bahamas.site', new URL('index.html', location.href).href);

  const $ = id => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  if (new URLSearchParams(location.search).get('login') === '1') localStorage.removeItem('admin_token');
  let token = localStorage.getItem('admin_token') || '';
  let config = {};
  let discordRoles = [];
  let discordMembers = [];
  let wareraMembers = [];
  let links = [];
  let contacts = [];
  let roleMap = {};
  let selectedWarera = null;
  let selectedDiscord = null;
  let showOnlyUnlinked = false;

  function notice(text, type) {
    const el = $('notice');
    el.textContent = text || '';
    el.className = 'notice ' + (type || 'ok');
    if (text) setTimeout(() => { if (el.textContent === text) { el.textContent = ''; el.className = 'notice'; } }, 5000);
  }

  async function api(path, method = 'GET', body = null) {
    const res = await fetch(apiUrl(path), {
      method,
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({ error: 'Respuesta inválida' }));
    if (!res.ok) {
      if (res.status === 401) { localStorage.removeItem('admin_token'); token = ''; showLogin(); }
      const err = new Error(data.error || ('HTTP ' + res.status));
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function showLogin() {
    $('login-panel').classList.remove('hidden');
    $('main-panel').classList.add('hidden');
    $('setup-panel').classList.add('hidden');
    $('login-token').value = '';
  }
  function showSetup() {
    $('setup-panel').classList.remove('hidden');
    $('main-panel').classList.add('hidden');
    $('login-panel').classList.add('hidden');
    setBadge(false);
  }
  function showMain() {
    $('setup-panel').classList.add('hidden');
    $('main-panel').classList.remove('hidden');
    $('login-panel').classList.add('hidden');
    setBadge(true);
  }

  function setBadge(ok) {
    const el = $('status-badge');
    el.className = 'status-badge ' + (ok ? 'ok' : 'pending');
    el.textContent = ok ? 'Configurado' : 'Sin configurar';
  }

  async function init() {
    if (!token) { showLogin(); return; }
    try {
      config = await api('/api/config');
    } catch (e) {
      showLogin();
      return;
    }
    if (!config.configured) { showSetup(); return; }
    showMain();
    try {
      await loadRoleMap();
      await loadLinks();
      await loadMessages();
      fillSettings();
      selectPanel('roles');
    } catch (e) { notice(e.message, 'error'); }
  }

  function fillSettings() {
    $('cfg-guild-id').value = config.guild_id || '';
    $('cfg-uchiha-id').value = config.uchiha_id || '';
    $('cfg-akatsuki-id').value = config.akatsuki_id || '';
    $('cfg-default-channel').value = config.default_channel_id || '';
    $('cfg-test-channel').value = config.test_channel_id || '';
    renderWeeklyState();
    $('weekly-top5-channel').textContent = config.default_channel_id ? 'Canal oficial: ' + config.default_channel_id : 'Configura el canal oficial en Conexión del bot.';
    populateConfiguredChannels();
  }

  $('btn-login').onclick = async () => {
    const t = $('login-token').value.trim();
    if (!t) return;
    try {
      const res = await fetch(apiUrl('/api/config'), { headers: { Authorization: 'Bearer ' + t } });
      if (!res.ok) throw new Error('Clave incorrecta');
      token = t;
      localStorage.setItem('admin_token', t);
      init();
    } catch (e) { notice(e.message, 'error'); }
  };

  $('btn-setup').onclick = async () => {
    const btn = $('btn-setup');
    btn.disabled = true;
    try {
      await api('/api/setup', 'POST', {
        bot_token:      $('setup-bot-token').value.trim(),
        guild_id:       $('setup-guild-id').value.trim(),
        uchiha_id:      $('setup-uchiha-id').value.trim(),
        akatsuki_id:    $('setup-akatsuki-id').value.trim(),
        warera_api_key: $('setup-warera-key').value.trim()
      });
      notice('Configuración guardada');
      await init();
    } catch (e) { notice(e.message, 'error'); }
    finally { btn.disabled = false; }
  };

  function selectPanel(name) {
    const roleSection = ['roles', 'links', 'apply'].includes(name);
    $('role-steps').hidden = !roleSection;
    document.querySelectorAll('.tab').forEach(tab => tab.classList.toggle('active', tab.dataset.tab === name));
    document.querySelectorAll('.tab-content').forEach(panel => panel.classList.toggle('active', panel.dataset.content === name));
    document.querySelectorAll('[data-section]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.section === (roleSection ? 'roles' : name))));
    if (name === 'messages') { loadMentionTools(); loadChannels(); loadMessages().catch(error => notice(error.message, 'error')); }
    if (name === 'roles' && !discordRoles.length) $('btn-load-discord-roles').click();
    if (name === 'links' && $('links-ui').classList.contains('hidden')) $('btn-load-members').click();
  }
  document.querySelectorAll('.tab').forEach(tab => { tab.onclick = () => selectPanel(tab.dataset.tab); });
  document.querySelectorAll('[data-section]').forEach(button => { button.onclick = () => selectPanel(button.dataset.section); });

  function selectChannel(value) {
    const select = $('msg-channel');
    select.value = [config.default_channel_id, config.test_channel_id].includes(value) ? value : '';
  }
  function populateConfiguredChannels(available = []) {
    const selected = $('msg-channel').value || config.default_channel_id || '';
    const configured = [
      { id: config.default_channel_id, label: 'Oficial' },
      { id: config.test_channel_id, label: 'Pruebas' }
    ].filter((channel, index, all) => channel.id && all.findIndex(item => item.id === channel.id) === index);
    $('msg-channel').replaceChildren(new Option('Elige un canal configurado', ''));
    for (const channel of configured) {
      const found = available.find(item => item.id === channel.id);
      $('msg-channel').add(new Option(channel.label + ' · ' + (found ? '#' + found.name : channel.id), channel.id));
    }
    selectChannel(selected);
    return configured.length;
  }
  let loadingChannels = false;
  async function loadChannels() {
    if (loadingChannels) return;
    loadingChannels = true;
    const button = $('btn-refresh-channels');
    button.disabled = true;
    $('channel-feedback').textContent = 'Cargando canales…';
    try {
      const result = await api('/api/discord/channels');
      const count = populateConfiguredChannels(result.channels);
      $('channel-feedback').textContent = count ? 'Solo se muestran los canales configurados. Comprueba que el bot tenga permiso para publicar.' : 'Configura los canales oficial y de pruebas en Conexión del bot.';
    } catch (error) { $('channel-feedback').textContent = 'No se pudieron cargar los canales. ' + error.message; }
    finally { loadingChannels = false; button.disabled = false; }
  }
  $('btn-refresh-channels').onclick = loadChannels;
  function updateMessagePreview() {
    $('message-preview-text').textContent = $('msg-content').value || 'Escribe el aviso para revisarlo aquí.';
    const date = new Date($('msg-date').value);
    $('message-preview-date').textContent = Number.isFinite(date.getTime()) ? 'Envío previsto: ' + date.toLocaleString() : 'Selecciona la fecha y hora de envío.';
  }
  $('message-timezone').textContent = Intl.DateTimeFormat().resolvedOptions().timeZone;
  $('msg-content').addEventListener('input', updateMessagePreview);
  $('msg-date').addEventListener('input', updateMessagePreview);

  async function loadRoleMap() {
    const data = await api('/api/role-map');
    roleMap = data.map || {};
  }

  $('btn-load-discord-roles').onclick = async () => {
    const btn = $('btn-load-discord-roles');
    btn.disabled = true; btn.textContent = 'Cargando...';
    try {
      const data = await api('/api/discord/roles');
      discordRoles = data.roles.filter(r => !r.managed && r.name !== '@everyone');
      discordRoles.sort((a, b) => b.position - a.position);
      let positionsWarning = '';
      try { governmentTitles = (await api('/api/government/positions')).titles || []; }
      catch (error) { positionsWarning = ' No se pudieron consultar los cargos actuales: ' + error.message; }
      renderRoleSelects();
      $('roles-form').classList.remove('hidden');
      notice(discordRoles.length + ' roles cargados.' + positionsWarning, positionsWarning ? 'error' : undefined);
    } catch (e) { notice(e.message, 'error'); }
    finally { btn.disabled = false; btn.textContent = 'Cargar roles de Discord'; }
  };

  let governmentTitles = [];
  function renderRoleSelects() {
    const umContainer = $('um-selects');
    const govContainer = $('gov-selects');
    umContainer.innerHTML = '';
    govContainer.innerHTML = '';

    const umPositions = [
      { key: 'bahamas',  label: 'Ciudadano Bahamas (Rol Base)' },
      { key: 'uchiha',   label: 'Uchiha' },
      { key: 'akatsuki', label: 'Akatsuki' }
    ];
    const govPositions = [
      { key: 'president',          label: 'Presidente' },
      { key: 'vicePresident',      label: 'Vicepresidente' },
      { key: 'minOfDefense',       label: 'Ministro de Defensa' },
      { key: 'minOfEconomy',       label: 'Ministro de Economía' },
      { key: 'minOfForeignAffairs',label: 'Ministro de Asuntos Exteriores' },
      { key: 'minOfInterior',      label: 'Ministro de Interior' },
      { key: 'minOfCommunication', label: 'Ministro de Comunicaciones' },
      { key: 'chiefOfStaff',       label: 'Jefe de Personal' },
      { key: 'advisor',            label: 'Consejero' },
      { key: 'congress',           label: 'Congreso' }
    ];

    const makeSelect = (key, label) => {
      const wrap = document.createElement('label');
      wrap.textContent = label;
      const sel = document.createElement('select');
      sel.dataset.key = key;
      sel.innerHTML = '<option value="">— No gestionar —</option>' +
        discordRoles.map(r =>
          '<option value="' + esc(r.id) + '"' + (roleMap[key] === r.id ? ' selected' : '') + '>' + esc(r.name) + '</option>'
        ).join('');
      wrap.appendChild(sel);
      return wrap;
    };

    umPositions.forEach(p  => umContainer.appendChild(makeSelect(p.key, p.label)));
    const knownKeys = new Set(govPositions.map(p => p.key));
    governmentTitles.forEach(title => { if (!knownKeys.has(title)) govPositions.push({ key: title, label: title + ' (cargo actual)' }); });
    Object.keys(roleMap).forEach(key => {
      if (!knownKeys.has(key) && !govPositions.some(p => p.key === key) && key !== 'bahamas' && key !== 'uchiha' && key !== 'akatsuki')
        govPositions.push({ key, label: key + ' (guardado previamente)' });
    });
    govPositions.forEach(p => govContainer.appendChild(makeSelect(p.key, p.label)));
  }

  $('btn-save-roles').onclick = async () => {
    const btn = $('btn-save-roles');
    btn.disabled = true;
    try {
      const map = {};
      document.querySelectorAll('#roles-form select').forEach(sel => {
        if (sel.value) map[sel.dataset.key] = sel.value;
      });
      await api('/api/role-map', 'PUT', { map });
      roleMap = map;
      notice('Mapeo de roles guardado');
    } catch (e) { notice(e.message, 'error'); }
    finally { btn.disabled = false; }
  };

  async function loadLinks() {
    const results = await Promise.all([api('/api/links'), api('/api/contacts')]);
    links = results[0].links || [];
    contacts = results[1].contacts || [];
    renderLinksTable();
  }

  function renderLinksTable() {
    const tbody = $('links-tbody');
    if (contacts.length === 0) {
      tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; color:#6b7280;">Sin contactos</td></tr>';
      return;
    }
    tbody.innerHTML = '';
    for (const link of contacts) {
      const tr = document.createElement('tr');

      const tdWarera = document.createElement('td');
      let displayName = link.warera_username;
      if (!displayName) {
        const known = wareraMembers.find(m => m.id === link.warera_id);
        displayName = known ? known.username : null;
      }
      if (displayName && displayName !== '?' && displayName !== '') {
        tdWarera.innerHTML = '<strong>' + esc(displayName) + '</strong><br><span class="mono" style="font-size:0.7rem;">' + esc(link.warera_id) + '</span>';
      } else {
        tdWarera.innerHTML = '<span class="mono">' + esc(link.warera_id) + '</span>';
      }

      const tdDiscord = document.createElement('td');
      tdDiscord.className = 'mono';
      tdDiscord.textContent = link.discord_id || '—';

      const tdPhone = document.createElement('td');
      const phoneWrap = document.createElement('div');
      phoneWrap.className = 'contact-phone';
      const showPhone = () => {
        phoneWrap.replaceChildren();
        const value = document.createElement('span');
        value.className = link.phone ? 'contact-phone-number' : 'contact-phone-empty';
        value.textContent = link.phone || 'Sin número';
        const edit = document.createElement('button');
        edit.className = 'secondary small';
        edit.textContent = link.phone ? 'Editar número' : 'Agregar número';
        edit.onclick = () => {
          phoneWrap.replaceChildren();
          const input = document.createElement('input');
          input.type = 'text';
          input.inputMode = 'tel';
          input.autocomplete = 'off';
          input.placeholder = '+584121234567';
          input.value = link.phone || '';
          input.setAttribute('aria-label', 'Teléfono de ' + (displayName || link.warera_id));
          const save = document.createElement('button');
          save.className = 'small';
          save.textContent = 'Guardar';
          save.onclick = async () => {
            save.disabled = true;
            try {
              if (input.value.trim()) await api('/api/contacts/' + link.warera_id, 'PUT', { phone: input.value });
              else if (link.phone) await api('/api/contacts/' + link.warera_id, 'DELETE');
              else { input.focus(); return; }
              await loadLinks();
              renderLists();
              notice('Teléfono actualizado');
            } catch (e) { notice(e.message, 'error'); save.disabled = false; }
          };
          const cancel = document.createElement('button');
          cancel.className = 'secondary small';
          cancel.textContent = 'Cancelar';
          cancel.onclick = showPhone;
          input.onkeydown = event => { if (event.key === 'Enter') save.click(); if (event.key === 'Escape') showPhone(); };
          phoneWrap.append(input, save, cancel);
          input.focus();
        };
        phoneWrap.append(value, edit);
      };
      showPhone();
      tdPhone.append(phoneWrap);

      const tdActions = document.createElement('td');
      tdActions.className = 'actions';

      if (link.discord_id) {
        const applyBtn = document.createElement('button');
        applyBtn.textContent = 'Aplicar roles';
        applyBtn.className = 'small';
        applyBtn.onclick = async () => {
          applyBtn.disabled = true;
          applyBtn.textContent = 'Aplicando...';
          try {
            const r = await api('/api/apply', 'POST', { discord_id: link.discord_id });
            notice('Aplicado: ' + (r.changed > 0 ? 'roles actualizados' : 'sin cambios'));
          } catch (e) { notice(e.message, 'error'); }
          finally { applyBtn.disabled = false; applyBtn.textContent = 'Aplicar roles'; }
        };
        const delBtn = document.createElement('button');
        delBtn.textContent = 'Quitar Discord';
        delBtn.className = 'danger';
        delBtn.onclick = async () => {
          if (!confirm('¿Quitar el vínculo de Discord? El teléfono se conservará.')) return;
          try {
            await api('/api/links/' + link.warera_id, 'DELETE');
            await loadLinks();
            renderLists();
            notice('Vínculo de Discord eliminado');
          } catch (e) { notice(e.message, 'error'); }
        };
        tdActions.append(applyBtn, delBtn);
      }
      if (link.phone && !link.discord_id) {
        const removeBtn = document.createElement('button');
        removeBtn.className = 'danger';
        removeBtn.textContent = 'Quitar contacto';
        removeBtn.onclick = async () => {
          if (!confirm('¿Quitar este contacto del directorio?')) return;
          try { await api('/api/contacts/' + link.warera_id, 'DELETE'); await loadLinks(); renderLists(); notice('Contacto eliminado'); }
          catch (e) { notice(e.message, 'error'); }
        };
        tdActions.append(removeBtn);
      }

      tr.appendChild(tdWarera);
      tr.appendChild(tdDiscord);
      tr.appendChild(tdPhone);
      tr.appendChild(tdActions);
      tbody.appendChild(tr);
    }
  }

  $('btn-sync-names').onclick = async () => {
    const btn = $('btn-sync-names');
    btn.disabled = true;
    btn.textContent = 'Sincronizando...';
    try {
      let done = false;
      while (!done) {
        const res = await api('/api/links/sync-names', 'POST');
        done = res.done;
        if (!done) await new Promise(r => setTimeout(r, 300));
      }
      await loadLinks();
      notice('Nombres sincronizados');
    } catch (e) { notice(e.message, 'error'); }
    finally { btn.disabled = false; btn.textContent = 'Sincronizar nombres faltantes'; }
  };

  $('btn-load-members').onclick = async () => {
    const btn = $('btn-load-members');
    btn.disabled = true;
    btn.textContent = 'Cargando miembros Discord...';
    try {
      try {
        const discordData = await api('/api/discord/members');
        discordMembers = discordData.members.filter(m => !m.bot);
      } catch (error) {
        if (error.status === 401) throw error;
        discordMembers = [];
        notice('Discord no está disponible. Puedes guardar teléfonos igualmente.', 'error');
      }

      btn.textContent = 'Cargando miembros WarEra...';
      wareraMembers = [];
      let offset = 0;
      let total = 0;
      let hasMore = true;

      while (hasMore) {
        let data;
        while (true) {
          btn.textContent = 'Cargando WarEra ' + wareraMembers.length + ' de ' + total + '...';
          try {
            data = await api('/api/warera/members?offset=' + offset);
            break;
          } catch (e) {
            if (e.status === 429 || e.message.includes('WarEra')) {
              btn.textContent = 'Límite WarEra. Esperando 10s...';
              await new Promise(r => setTimeout(r, 10000));
            } else { throw e; }
          }
        }
        wareraMembers = wareraMembers.concat(data.members || []);
        total = data.total;
        hasMore = data.nextOffset !== null && data.nextOffset !== undefined;
        offset = data.nextOffset;
        if (hasMore) await new Promise(r => setTimeout(r, 200));
      }

      $('links-ui').classList.remove('hidden');
      renderLists();
      renderLinksTable();
      notice(wareraMembers.length + ' miembros WarEra, ' + discordMembers.length + ' miembros Discord');
    } catch (e) { notice(e.message, 'error'); }
    finally { btn.disabled = false; btn.textContent = 'Cargar miembros de WarEra y Discord'; }
  };

  function renderLists() { renderWareraList(); renderDiscordList(); updateLinkButton(); }

  function renderWareraList() {
    const q = ($('search-warera').value || '').toLowerCase();
    const container = $('list-warera');
    container.innerHTML = '';
    let filtered = wareraMembers.filter(m =>
      (m.username || '').toLowerCase().includes(q) || m.id.includes(q)
    );
    if (showOnlyUnlinked) {
      const linkedIds = new Set(links.map(l => l.warera_id));
      filtered = filtered.filter(m => !linkedIds.has(m.id));
    }
    filtered.sort((a, b) => (a.username || '').localeCompare(b.username || ''));
    for (const m of filtered) {
      const linkedTo = links.find(l => l.warera_id === m.id);
      const div = document.createElement('div');
      div.className = 'item';
      if (linkedTo) div.classList.add('linked');
      if (selectedWarera === m.id) div.classList.add('selected');
      div.innerHTML =
        '<div class="name">' + esc(m.username || m.id) + '</div>' +
        '<div class="meta">' + esc(m.mu) + ' · ' + esc(m.id.slice(0, 8)) + '...</div>';
      if (!linkedTo) div.onclick = () => { selectedWarera = selectedWarera === m.id ? null : m.id; renderLists(); };
      else div.title = 'Vinculado a Discord ' + linkedTo.discord_id;
      container.appendChild(div);
    }
    if (filtered.length === 0) container.innerHTML = '<div style="text-align:center; color:#6b7280; padding:1rem;">Sin resultados</div>';
  }

  function renderDiscordList() {
    const q = ($('search-discord').value || '').toLowerCase();
    const container = $('list-discord');
    container.innerHTML = '';
    const filtered = discordMembers.filter(m =>
      (m.display_name || '').toLowerCase().includes(q) ||
      (m.username || '').toLowerCase().includes(q) ||
      m.id.includes(q)
    ).sort((a, b) => (a.display_name || '').localeCompare(b.display_name || ''));
    for (const m of filtered) {
      const linkedTo = links.find(l => l.discord_id === m.id);
      const div = document.createElement('div');
      div.className = 'item';
      if (linkedTo) div.classList.add('linked');
      if (selectedDiscord === m.id) div.classList.add('selected');
      div.innerHTML =
        '<div class="name">' + esc(m.display_name || m.username) + '</div>' +
        '<div class="meta">@' + esc(m.username) + ' · ' + esc(m.id.slice(0, 8)) + '...</div>';
      if (!linkedTo) {
        div.onclick = () => { selectedDiscord = selectedDiscord === m.id ? null : m.id; renderLists(); };
      } else {
        div.title = 'Vinculado a WarEra ' + linkedTo.warera_id;
      }
      container.appendChild(div);
    }
    if (filtered.length === 0) container.innerHTML = '<div style="text-align:center; color:#6b7280; padding:1rem;">Sin resultados</div>';
  }

  function updateLinkButton() {
    const btn = $('btn-link-selected');
    const alreadyLinked = links.some(l => l.warera_id === selectedWarera);
    btn.disabled = !(selectedWarera && selectedDiscord) || alreadyLinked;
    if (alreadyLinked) {
      btn.textContent = 'Jugador ya vinculado a Discord';
    } else if (selectedWarera && selectedDiscord) {
      const w = wareraMembers.find(m => m.id === selectedWarera);
      const d = discordMembers.find(m => m.id === selectedDiscord);
      btn.textContent = 'Vincular ' + (w && w.username || '') + ' → ' + (d && d.display_name || '');
    } else {
      btn.textContent = 'Vincular seleccionados';
    }
  }

  $('filter-unlinked').onclick = () => {
    showOnlyUnlinked = !showOnlyUnlinked;
    $('filter-unlinked').classList.toggle('active', showOnlyUnlinked);
    renderWareraList();
  };

  $('search-warera').oninput = renderWareraList;
  $('search-discord').oninput = renderDiscordList;

  $('btn-link-selected').onclick = async () => {
    if (!selectedWarera || !selectedDiscord) return;
    const btn = $('btn-link-selected');
    btn.disabled = true;
    try {
      await api('/api/links', 'POST', { warera_id: selectedWarera, discord_id: selectedDiscord });
      selectedWarera = null;
      selectedDiscord = null;
      await loadLinks();
      renderLists();
      notice('Vínculo creado');
    } catch (e) { notice(e.message, 'error'); btn.disabled = false; }
  };

  $('btn-create-contact').onclick = async () => {
    const wareraId = $('new-contact-warera-id').value.trim();
    if (!wareraId) { notice('Indica el ID de WarEra.', 'error'); return; }
    const btn = $('btn-create-contact');
    btn.disabled = true;
    try {
      await api('/api/contacts/' + wareraId, 'PUT', { phone: $('new-contact-phone').value });
      await loadLinks();
      renderLists();
      $('new-contact-warera-id').value = '';
      $('new-contact-phone').value = '';
      notice('Contacto añadido al directorio');
    } catch (e) { notice(e.message, 'error'); }
    finally { btn.disabled = false; }
  };

  $('btn-export-contacts').onclick = async () => {
    try {
      const data = await api('/api/contacts');
      const rows = data.contacts || [];
      if (!rows.length) { notice('No hay contactos para exportar.', 'error'); return; }
      const cell = (value, forceText) => {
        let text = String(value == null ? '' : value);
        if (text && (forceText || /^[=+@-]/.test(text))) text = "'" + text;
        return '"' + text.replace(/"/g, '""') + '"';
      };
      const lines = [['Jugador WarEra','ID WarEra','ID Discord','Teléfono'].map(value => cell(value)).join(',')];
      rows.forEach(row => lines.push([
        cell(row.warera_username), cell(row.warera_id, true), cell(row.discord_id, true), cell(row.phone, true)
      ].join(',')));
      const blob = new Blob([String.fromCharCode(0xfeff) + lines.join(String.fromCharCode(13, 10))], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'Bahamas_contactos_' + new Date().toISOString().slice(0, 10) + '.csv';
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      notice(rows.length + ' contactos exportados');
    } catch (e) { notice(e.message, 'error'); }
  };

  $('btn-apply').onclick = async () => {
    const btn = $('btn-apply');
    btn.disabled = true;
    btn.textContent = 'Aplicando...';
    $('apply-log').textContent = 'Iniciando...';
    $('apply-stats').classList.add('hidden');

    let cursor = null;
    let allLogs = [];
    let totalStats = { total: 0, processed: 0, changed: 0, skipped: 0, errors: 0 };
    let done = false;

    try {
      while (!done) {
        let r;
        while (true) {
          try { r = await api('/api/apply', 'POST', { cursor }); break; }
          catch (e) {
            if (e.status === 429 || String(e.message).includes('WarEra')) {
              $('apply-log').insertAdjacentText('beforeend', '\n⏳ WarEra bloqueó el proceso. Esperando 10s...');
              await new Promise(r2 => setTimeout(r2, 10000));
            } else { throw e; }
          }
        }

        allLogs = allLogs.concat(r.log || []);
        totalStats.total     += r.total     || 0;
        totalStats.processed += r.processed || 0;
        totalStats.changed   += r.changed   || 0;
        totalStats.skipped   += r.skipped   || 0;
        totalStats.errors    += r.errors    || 0;
        done = !!r.done;
        cursor = r.nextCursor;
        if (!done && !cursor) { done = true; } // safety

        if (allLogs.length > 500) allLogs = allLogs.slice(-500);

        $('apply-log').textContent = allLogs.join('\n');
        $('apply-log').scrollTop = $('apply-log').scrollHeight;

        const stats = $('apply-stats');
        stats.innerHTML =
          '<span>Total <strong>' + totalStats.total + '</strong></span>' +
          '<span>Procesados <strong>' + totalStats.processed + '</strong></span>' +
          '<span>Modificados <strong>' + totalStats.changed + '</strong></span>' +
          '<span>Omitidos <strong>' + totalStats.skipped + '</strong></span>' +
          '<span>Errores <strong>' + totalStats.errors + '</strong></span>';
        stats.classList.remove('hidden');

        if (!done) $('apply-log').insertAdjacentText('beforeend', '\n⏳ Procesando siguiente lote...');
      }
      notice('Aplicación completada: ' + totalStats.changed + ' cuentas modificadas');
    } catch (e) {
      $('apply-log').insertAdjacentText('beforeend', '\nError: ' + e.message);
      notice(e.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Actualizar todos los jugadores vinculados';
    }
  };

  let mentionItems = [];
  const normalizeMention = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  function filterMentions() {
    const query = normalizeMention($('mention-search').value.trim());
    const matches = mentionItems.filter(item => normalizeMention(item.name + ' ' + item.id).includes(query));
    const select = $('mention-select');
    select.innerHTML = ['role', 'user'].map(type => {
      const items = matches.filter(item => item.type === type);
      return items.length ? '<optgroup label="' + (type === 'role' ? 'Roles' : 'Jugadores') + '">' + items.map(item => '<option value="' + esc(item.id) + '" data-type="' + type + '">' + esc(item.name) + '</option>').join('') + '</optgroup>' : '';
    }).join('');
    select.selectedIndex = -1;
    $('btn-insert-mention').disabled = true;
    $('mention-count').textContent = matches.length ? matches.length + ' resultados' : 'Sin coincidencias';
  }
  $('mention-search').oninput = filterMentions;
  $('mention-select').onchange = () => { $('btn-insert-mention').disabled = !$('mention-select').value; };
  async function loadMentionTools() {
    try {
      const rolesData = await api('/api/discord/roles');
      mentionItems = rolesData.roles.map(r => ({id:r.id, name:r.name, type:'role'}));
      (links || []).filter(l => /^\d{17,20}$/.test(l.discord_id)).forEach(l => {
        mentionItems.push({id:l.discord_id, name:l.warera_username && l.warera_username !== '?' ? l.warera_username : 'ID ' + l.discord_id, type:'user'});
      });
      filterMentions();
    } catch { $('mention-count').textContent = 'No se pudieron cargar las menciones.'; }
  }

  $('btn-insert-mention').onclick = () => {
    const select = $('mention-select');
    const opt = select.options[select.selectedIndex];
    if (!opt || !opt.value) return;
    const type = opt.dataset.type;
    const mention = type === 'role' ? '<@&' + opt.value + '>' : '<@' + opt.value + '>';
    const ta = $('msg-content');
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    ta.value = ta.value.substring(0, start) + mention + ta.value.substring(end);
    ta.selectionStart = ta.selectionEnd = start + mention.length;
    ta.focus();
    updateMessagePreview();
  };

  async function loadMessages() {
    const data = await api('/api/messages');
    const tbody = $('messages-tbody');
    if (data.messages.length === 0) {
      tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; color:#6b7280;">Sin mensajes programados</td></tr>';
      return;
    }
    tbody.innerHTML = '';
    for (const msg of data.messages) {
      const tr = document.createElement('tr');
      const date = new Date(msg.scheduled_at).toLocaleString();

      let statusBadge = '<span class="status-badge pending">Pendiente</span>';
      if (msg.status === 'sent')    statusBadge = '<span class="status-badge ok">Enviado</span>';
      if (msg.status === 'failed')  statusBadge = '<span class="status-badge" style="background:rgba(239,68,68,0.2);color:#fca5a5;">Error</span>';
      if (msg.status === 'sending') statusBadge = '<span class="status-badge">Enviando...</span>';

      const textSnippet = (msg.content || '').length > 30
        ? (msg.content || '').slice(0, 30) + '...'
        : (msg.content || '');

      tr.innerHTML =
        '<td>' + esc(date) + '</td>' +
        '<td title="' + esc(msg.content || '') + '">' + esc(textSnippet) + '</td>' +
        '<td>' + statusBadge + '</td>';

      const tdActions = document.createElement('td');
      tdActions.className = 'actions';

      if (msg.status === 'pending') {
        const editBtn = document.createElement('button');
        editBtn.textContent = 'Editar';
        editBtn.className = 'small secondary';
        editBtn.onclick = () => editMessage(msg);

        const sendBtn = document.createElement('button');
        sendBtn.textContent = 'Enviar Ya';
        sendBtn.className = 'small';
        sendBtn.onclick = async () => {
          if (!confirm('¿Enviar este mensaje ahora mismo?')) return;
          sendBtn.disabled = true; sendBtn.textContent = '...';
          try {
            await api('/api/messages/' + msg.id + '/send', 'POST');
            await loadMessages();
            notice('Mensaje enviado');
          } catch (e) { notice(e.message, 'error'); sendBtn.disabled = false; sendBtn.textContent = 'Enviar Ya'; }
        };

        const delBtn = document.createElement('button');
        delBtn.textContent = 'Borrar';
        delBtn.className = 'danger';
        delBtn.onclick = async () => {
          if (!confirm('¿Borrar este mensaje?')) return;
          try { await api('/api/messages/' + msg.id, 'DELETE'); await loadMessages(); notice('Mensaje borrado'); }
          catch (e) { notice(e.message, 'error'); }
        };

        tdActions.appendChild(editBtn);
        tdActions.appendChild(sendBtn);
        tdActions.appendChild(delBtn);
      }

      tr.appendChild(tdActions);
      tbody.appendChild(tr);
    }
  }

  function editMessage(msg) {
    $('msg-edit-id').value = msg.id;
    selectChannel(msg.channel_id);
    $('msg-content').value = msg.content || '';
    const d = new Date(msg.scheduled_at);
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    $('msg-date').value = d.toISOString().slice(0, 16);
    const container = $('img-container');
    container.innerHTML = '';
    if (msg.images) {
      try {
        const urls = JSON.parse(msg.images);
        urls.forEach(url => {
          const div = document.createElement('div');
          div.className = 'img-row';
          const inp = document.createElement('input');
          inp.type = 'text'; inp.className = 'msg-img'; inp.value = url;
          div.appendChild(inp);
          container.appendChild(div);
        });
      } catch {}
    }
    if (container.children.length === 0) {
      container.innerHTML = '<div class="img-row"><input type="text" class="msg-img" placeholder="https://..."></div>';
    }
    $('msg-form-title').textContent = 'Editar mensaje programado';
    $('btn-schedule-msg').textContent = 'Actualizar mensaje';
    $('btn-cancel-edit').classList.remove('hidden');
    updateMessagePreview();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  $('btn-cancel-edit').onclick = () => {
    $('msg-edit-id').value = '';
    $('msg-content').value = '';
    $('msg-date').value = '';
    $('img-container').innerHTML = '<div class="img-row"><input type="text" class="msg-img" placeholder="https://..."></div>';
    $('msg-form-title').textContent = 'Programar nuevo mensaje';
    $('btn-schedule-msg').textContent = 'Programar mensaje';
    $('btn-cancel-edit').classList.add('hidden');
    updateMessagePreview();
  };

  $('btn-add-img').onclick = () => {
    const div = document.createElement('div');
    div.className = 'img-row';
    div.innerHTML = '<input type="text" class="msg-img" placeholder="https://...">';
    $('img-container').appendChild(div);
  };

  $('btn-upload-img').onclick = () => $('img-file-input').click();

  $('img-file-input').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const btn = $('btn-upload-img');
    const original = btn.textContent;
    btn.disabled = true; btn.textContent = 'Subiendo...';
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch(apiUrl('/api/upload'), {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + token },
        body: formData
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error al subir');
      const div = document.createElement('div');
      div.className = 'img-row';
      const inp = document.createElement('input');
      inp.type = 'text'; inp.className = 'msg-img'; inp.value = data.url;
      div.appendChild(inp);
      $('img-container').appendChild(div);
      notice('Imagen subida');
    } catch (err) { notice(err.message, 'error'); }
    finally { btn.disabled = false; btn.textContent = original; e.target.value = ''; }
  };

  $('btn-schedule-msg').onclick = async () => {
    const btn = $('btn-schedule-msg');
    btn.disabled = true;
    try {
      const channel_id = $('msg-channel').value.trim();
      const dateStr = $('msg-date').value;
      const content = $('msg-content').value.trim();
      const editId = $('msg-edit-id').value;

      if (!channel_id) throw new Error('Falta el ID del canal');
      if (![config.default_channel_id, config.test_channel_id].includes(channel_id)) throw new Error('Selecciona un canal configurado.');
      if (!dateStr) throw new Error('Falta la fecha y hora');

      const scheduled_at = new Date(dateStr).getTime();
      const images = Array.from(document.querySelectorAll('.msg-img'))
        .map(i => i.value.trim()).filter(u => u.length > 0);

      if (editId) {
        await api('/api/messages/' + editId, 'PUT', { channel_id, content, images, scheduled_at });
        notice('Mensaje actualizado');
        $('btn-cancel-edit').click();
      } else {
        await api('/api/messages', 'POST', { channel_id, content, images, scheduled_at });
        notice('Mensaje programado');
        $('msg-content').value = '';
        $('msg-date').value = '';
        $('img-container').innerHTML = '<div class="img-row"><input type="text" class="msg-img" placeholder="https://..."></div>';
      }
      await loadMessages();
    } catch (e) { notice(e.message, 'error'); }
    finally { btn.disabled = false; }
  };

  $('btn-save-config').onclick = async () => {
    const btn = $('btn-save-config');
    btn.disabled = true;
    try {
      const body = {};
      if ($('cfg-bot-token').value.trim())        body.discord_bot_token    = $('cfg-bot-token').value.trim();
      if ($('cfg-guild-id').value.trim())         body.discord_guild_id     = $('cfg-guild-id').value.trim();
      if ($('cfg-uchiha-id').value.trim())        body.uchiha_id            = $('cfg-uchiha-id').value.trim();
      if ($('cfg-akatsuki-id').value.trim())      body.akatsuki_id          = $('cfg-akatsuki-id').value.trim();
      if ($('cfg-warera-key').value.trim())       body.warera_api_key       = $('cfg-warera-key').value.trim();
      if ($('cfg-default-channel').value.trim())  body.default_channel_id   = $('cfg-default-channel').value.trim();
      body.test_channel_id = $('cfg-test-channel').value.trim();

      await api('/api/config', 'PUT', body);
      $('cfg-bot-token').value = '';
      $('cfg-warera-key').value = '';
      config = await api('/api/config');
      fillSettings();
      notice('Configuración actualizada');
    } catch (e) { notice(e.message, 'error'); }
    finally { btn.disabled = false; }
  };

  function renderWeeklyState() {
    const enabled = !!config.weekly_top5_enabled;
    $('weekly-top5-enabled').checked = enabled;
    $('weekly-top5-state').textContent = enabled ? 'Activado' : 'Desactivado';
    $('weekly-top5-state').dataset.enabled = String(enabled);
  }
  $('weekly-top5-enabled').onchange = async () => {
    const toggle = $('weekly-top5-enabled');
    const feedback = $('weekly-top5-save-status');
    const enabled = toggle.checked;
    if (enabled && (!config.default_channel_id || !config.has_bot_token)) {
      renderWeeklyState();
      feedback.dataset.kind = 'error';
      feedback.textContent = 'Configura el canal oficial y el token en Conexión del bot.';
      return;
    }
    toggle.disabled = true;
    feedback.dataset.kind = 'info';
    feedback.textContent = 'Guardando…';
    try {
      await api('/api/config', 'PUT', { weekly_top5_enabled: enabled });
      config.weekly_top5_enabled = enabled;
      renderWeeklyState();
      feedback.textContent = enabled ? 'Guardado. Se enviará al cerrar la semana.' : 'Guardado. Envío automático desactivado.';
    } catch (e) {
      renderWeeklyState();
      feedback.dataset.kind = 'error';
      feedback.textContent = 'No se confirmó el cambio: ' + e.message;
    } finally { toggle.disabled = false; }
  };

  $('btn-test-weekly-top5').onclick = async () => {
    const button = $('btn-test-weekly-top5');
    const status = $('weekly-top5-test-status');
    if (!config.test_channel_id) { status.textContent = 'Configura el canal de pruebas en Conexión del bot.'; return; }
    button.disabled = true;
    status.textContent = 'Generando imagen y enviando al canal de pruebas…';
    try {
      const liveConfig = await api('/api/config');
      if (liveConfig.top5_renderer !== 'donations-page-v1') throw Error('El Worker publicado todavía usa el generador antiguo. Publica Worker-Unificado.js del último paquete antes de enviar la prueba.');
      if (!liveConfig.top5_browser_ready) throw Error('El Worker ya está actualizado, pero falta configurar su binding BROWSER.');
      const result = await api('/api/top5-test', 'POST', { testMentions: $('weekly-top5-test-mentions').checked });
      status.textContent = result.message || 'Prueba enviada con imagen.';
    } catch (error) { status.textContent = 'No se confirmó el envío: ' + error.message; }
    finally { button.disabled = false; }
  };

  init();
})();
(function () {
  'use strict';
  const trigger = document.getElementById('appSwitcherTrigger');
  const overlay = document.getElementById('appSwitcherOverlay');
  const menu = document.getElementById('appSwitcherMenu');
  const closeButton = document.getElementById('closeSwitcherBtn');
  let hideTimer;
  function close() {
    trigger.setAttribute('aria-expanded', 'false');
    overlay.classList.remove('show');
    menu.classList.remove('show');
    hideTimer = setTimeout(() => { overlay.hidden = true; menu.hidden = true; }, 250);
    trigger.focus();
  }
  function open() {
    clearTimeout(hideTimer);
    overlay.hidden = false;
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => { overlay.classList.add('show'); menu.classList.add('show'); });
    closeButton.focus();
  }
  trigger.addEventListener('click', open);
  trigger.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); }
  });
  closeButton.addEventListener('click', close);
  overlay.addEventListener('click', close);
  document.addEventListener('keydown', event => {
    if (menu.hidden) return;
    if (event.key === 'Escape') close();
    if (event.key === 'Tab') {
      const buttons = [...menu.querySelectorAll('button')];
      const first = buttons[0], last = buttons[buttons.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  });
  const destinations = { warroom: 'index.html', classroom: 'classroom.html', donations: 'donations.html', admin: 'admin.html' };
  menu.querySelectorAll('[data-target]').forEach(button => {
    let base;
    try { base = new URL(sessionStorage.getItem('bahamas.site')); } catch {}
    if (!base || !['https:', 'http:'].includes(base.protocol)) {
      button.disabled = true;
      document.getElementById('navigation-help').hidden = false;
      return;
    }
    button.addEventListener('click', () => { location.href = new URL(destinations[button.dataset.target], base).href; });
  });
})();
