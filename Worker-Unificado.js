const rolesWorker = (() => {
// ============ CONSTANTES ============
const BAHAMAS_ID = '6813b6d546e731854c7ac889';
const BATCH_SIZE = 8;

// ============ HELPERS ============
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  });

function safeEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

const isHex24     = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
const isDiscordId = (v) => typeof v === 'string' && /^\d{17,20}$/.test(v);

async function readJson(request) {
  try { return await request.json(); }
  catch { throw Object.assign(new Error('JSON inválido'), { status: 400 }); }
}

async function auth(request, env) {
  const h = request.headers.get('Authorization') || '';
  if (!h.startsWith('Bearer ')) {
    throw Object.assign(new Error('Falta cabecera Authorization'), { status: 401 });
  }
  const token = h.slice(7);
  if (!env.ADMIN_TOKEN || !safeEq(token, env.ADMIN_TOKEN)) {
    throw Object.assign(new Error('Clave de administración incorrecta'), { status: 401 });
  }
}

async function discord(env, path, options = {}) {
  const token = await getConfig(env, 'discord_bot_token');
  if (!token) throw new Error('Falta token del bot');
  const res = await fetch(`https://discord.com/api/v10${path}`, {
    ...options,
    headers: {
      Authorization: `Bot ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  if (res.status === 401) {
    await deleteConfig(env, 'discord_bot_token');
    throw Object.assign(new Error('Token del bot inválido, reconfigura el bot'), { status: 401 });
  }
  if (!res.ok) {
    const text = await res.text();
    if (res.status === 404 && path.includes('/members/')) {
      throw Object.assign(new Error('Usuario no encontrado en el servidor'), { status: 404 });
    }
    throw Object.assign(new Error(`Discord ${res.status} ${text.slice(0, 150)}`), { status: res.status });
  }
  return res.json();
}

async function warera(env, procedure, input, retries = 3) {
  const base = (await getConfig(env, 'warera_api_base')) || 'https://api3.warera.io/trpc';
  const apiKey = await getConfig(env, 'warera_api_key');
  const url = `${base}/${procedure}?input=${encodeURIComponent(JSON.stringify(input))}`;

  let lastErr = null;
  for (let i = 0; i < retries; i++) {
    let res;
    try {
      res = await fetch(url, { headers: apiKey ? { 'X-API-Key': apiKey } : {} });
    } catch (e) {
      lastErr = e;
      if (i === retries - 1) break;
      await new Promise(r => setTimeout(r, Math.min(8000, 500 * 2 ** i)));
      continue;
    }

    if (res.status === 429) {
      if (i === retries - 1) {
        throw Object.assign(new Error('WarEra rate limit'), { status: 429 });
      }
      const retryAfter = res.headers.get('retry-after');
      let wait = 1000 * 2 ** i;
      if (retryAfter) {
        const sec = parseFloat(retryAfter);
        if (Number.isFinite(sec) && sec > 0) wait = sec * 1000;
      }
      await new Promise(r => setTimeout(r, Math.min(15000, wait)));
      continue;
    }

    if (!res.ok) {
      const err = Object.assign(new Error(`WarEra ${res.status}`), { status: res.status });
      lastErr = err;
      if (res.status >= 500 && i < retries - 1) {
        await new Promise(r => setTimeout(r, Math.min(8000, 500 * 2 ** i)));
        continue;
      }
      throw err;
    }

    const data = await res.json();
    if (data.error) throw new Error(`WarEra ${data.error.message || 'error'}`);
    const payload = data.result && data.result.data;
    if (payload && typeof payload === 'object' && 'json' in payload) {
      return typeof payload.json === 'string' ? JSON.parse(payload.json) : payload.json;
    }
    return payload;
  }
  throw lastErr || new Error('WarEra fallo tras reintentos');
}

function uid(v) { return typeof v === 'string' ? v : (v && (v._id || v.id)); }

async function getConfig(env, key) {
  const row = await env.DB.prepare('SELECT value FROM config WHERE key = ?').bind(key).first();
  return row ? row.value : null;
}
async function setConfig(env, key, value) {
  await env.DB.prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').bind(key, value).run();
}
async function deleteConfig(env, key) {
  await env.DB.prepare('DELETE FROM config WHERE key = ?').bind(key).run();
}
async function getAllConfig(env) {
  const { results } = await env.DB.prepare('SELECT key, value FROM config').all();
  const map = Object.create(null);
  for (const r of results) map[r.key] = r.value;
  return map;
}

// Helper de concurrencia limitada (para throttling de WarEra)
async function parallelMap(items, concurrency, fn) {
  const results = new Array(items.length);
  let i = 0;
  const n = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) {
      const idx = i++;
      try { results[idx] = { ok: true, value: await fn(items[idx], idx) }; }
      catch (e) { results[idx] = { ok: false, error: e }; }
    }
  }));
  return results;
}

// ============ HANDLERS BASE ============
async function handleHealth() {
  // Público y mínimo: no filtra si está configurado
  return { ok: true };
}

async function handleSetup(request, env) {
  await auth(request, env);
  const existing = await getConfig(env, 'discord_bot_token');
  if (existing) throw Object.assign(new Error('Ya configurado. Usa el panel para modificar.'), { status: 409 });

  const body = await readJson(request);

  if (!body.bot_token || typeof body.bot_token !== 'string') throw new Error('Falta token del bot');
  if (!isHex24(body.uchiha_id))    throw new Error('ID de UM Uchiha inválido (24 hex)');
  if (!isHex24(body.akatsuki_id))  throw new Error('ID de UM Akatsuki inválido (24 hex)');
  if (!isDiscordId(body.guild_id)) throw new Error('ID de servidor inválido');

  const me = await fetch('https://discord.com/api/v10/users/@me', {
    headers: { Authorization: `Bot ${body.bot_token}` }
  });
  if (!me.ok) throw new Error('El token del bot es inválido');

  const guild = await fetch(`https://discord.com/api/v10/guilds/${body.guild_id}`, {
    headers: { Authorization: `Bot ${body.bot_token}` }
  });
  if (!guild.ok) throw new Error('El bot no tiene acceso a ese servidor');

  const stmts = [
    env.DB.prepare('INSERT OR REPLACE INTO config (key,value) VALUES (?,?)').bind('discord_bot_token', body.bot_token),
    env.DB.prepare('INSERT OR REPLACE INTO config (key,value) VALUES (?,?)').bind('discord_guild_id', body.guild_id),
    env.DB.prepare('INSERT OR REPLACE INTO config (key,value) VALUES (?,?)').bind('uchiha_id', body.uchiha_id.toLowerCase()),
    env.DB.prepare('INSERT OR REPLACE INTO config (key,value) VALUES (?,?)').bind('akatsuki_id', body.akatsuki_id.toLowerCase())
  ];
  if (body.warera_api_key) {
    stmts.push(env.DB.prepare('INSERT OR REPLACE INTO config (key,value) VALUES (?,?)').bind('warera_api_key', body.warera_api_key));
  }
  await env.DB.batch(stmts);

  return { ok: true };
}

async function handleGetConfig(env) {
  const cfg = await getAllConfig(env);
  return {
    configured:       !!cfg.discord_bot_token,
    guild_id:         cfg.discord_guild_id || '',
    uchiha_id:        cfg.uchiha_id || '',
    akatsuki_id:      cfg.akatsuki_id || '',
    default_channel_id: cfg.default_channel_id || '',
    has_bot_token:    !!cfg.discord_bot_token,
    has_warera_key:   !!cfg.warera_api_key
  };
}

async function handleSaveConfig(request, env) {
  const body = await readJson(request);
  const allowed = ['discord_bot_token', 'discord_guild_id', 'uchiha_id', 'akatsuki_id', 'warera_api_key', 'default_channel_id'];

  for (const [k, v] of Object.entries(body)) {
    if (!allowed.includes(k)) continue;

    // null o "" => borrar
    if (v === null || v === '') {
      await deleteConfig(env, k);
      continue;
    }
    if (typeof v !== 'string') continue;

    if (k === 'discord_bot_token') {
      const res = await fetch('https://discord.com/api/v10/users/@me', {
        headers: { Authorization: `Bot ${v}` }
      });
      if (!res.ok) throw new Error('Token del bot inválido');
    }
    if (k === 'uchiha_id' || k === 'akatsuki_id') {
      if (!isHex24(v)) throw new Error('ID de UM inválido (24 hex)');
      await setConfig(env, k, v.toLowerCase());
      continue;
    }
    if (k === 'discord_guild_id' || k === 'default_channel_id') {
      if (!isDiscordId(v)) throw new Error('ID de Discord inválido');
    }
    await setConfig(env, k, v);
  }
  return { ok: true };
}

async function handleDiscordChannels(env) {
  const guildId = await getConfig(env, 'discord_guild_id');
  if (!guildId) throw new Error('Configura primero el servidor de Discord.');
  const channels = await discord(env, '/guilds/' + guildId + '/channels');
  return { channels: channels.filter(channel => [0, 5].includes(channel.type))
    .sort((a, b) => a.position - b.position)
    .map(channel => ({ id: channel.id, name: channel.name })) };
}

async function handleDiscordRoles(env) {
  const guildId = await getConfig(env, 'discord_guild_id');
  if (!guildId) throw new Error('Falta el ID del servidor');
  const roles = await discord(env, `/guilds/${guildId}/roles`);
  return {
    roles: roles.map(r => ({ id: r.id, name: r.name, position: r.position, color: r.color, managed: r.managed }))
  };
}

async function handleDiscordMembers(env) {
  const guildId = await getConfig(env, 'discord_guild_id');
  if (!guildId) throw new Error('Falta el ID del servidor');
  const members = await discord(env, `/guilds/${guildId}/members?limit=1000`);
  return {
    members: members.map(m => ({
      id: m.user.id,
      username: m.user.username,
      display_name: m.nick || m.user.global_name || m.user.username,
      bot: !!m.user.bot
    }))
  };
}

async function handleWareraMembers(request, env) {
  const url    = new URL(request.url);
  const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10));
  const limit  = Math.min(50, Math.max(1, parseInt(url.searchParams.get('limit') || '10', 10)));

  const uchihaId   = await getConfig(env, 'uchiha_id');
  const akatsukiId = await getConfig(env, 'akatsuki_id');
  if (!isHex24(uchihaId) || !isHex24(akatsukiId)) throw new Error('Faltan IDs de UM válidos');

  const [uchiha, akatsuki] = await Promise.all([
    warera(env, 'mu.getById', { muId: uchihaId }),
    warera(env, 'mu.getById', { muId: akatsukiId })
  ]);

  const all = [];
  for (const u of (uchiha.members  || [])) all.push({ id: uid(u), mu: 'uchiha'   });
  for (const u of (akatsuki.members || [])) all.push({ id: uid(u), mu: 'akatsuki' });

  const total     = all.length;
  const batch     = all.slice(offset, offset + limit);
  const attempted = batch.length;

  // Concurrencia limitada (evita 429, sigue respetando rate limit)
  const results = await parallelMap(batch, 3, async (u) => {
    const p = await warera(env, 'user.getUserById', { userId: u.id });
    return { id: u.id, username: p.username, mu: u.mu, country: uid(p.country) };
  });

  const profiles = results.filter(r => r.ok).map(r => r.value);
  const failed   = results.length - profiles.length;

  // FIX: avanzar SIEMPRE por intentados (evita bucle infinito si todos fallan)
  const nextOffset = offset + attempted < total ? offset + attempted : null;

  return { members: profiles, total, failed, nextOffset };
}

async function handleGetLinks(request, env) {
  const { results } = await env.DB.prepare('SELECT * FROM links ORDER BY created_at DESC').all();
  return { links: results };
}

async function handleCreateLink(request, env) {
  const body = await readJson(request);
  if (!isHex24(body.warera_id))    throw new Error('ID WarEra inválido');
  if (!isDiscordId(body.discord_id)) throw new Error('ID Discord inválido');

  const wid = body.warera_id.toLowerCase();
  const did = body.discord_id;

  let warera_username = null;
  try {
    const p = await warera(env, 'user.getUserById', { userId: wid });
    warera_username = p.username || null;
  } catch { /* guardamos null */ }

  try {
    await env.DB.prepare(
      'INSERT INTO links (warera_id, discord_id, warera_username, created_at) VALUES (?, ?, ?, ?)'
    ).bind(wid, did, warera_username, Date.now()).run();
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) {
      throw new Error('Ese WarEra o Discord ya está vinculado a otra cuenta');
    }
    throw e;
  }
  return { ok: true };
}

async function handleSyncNames(request, env) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM links WHERE warera_username IS NULL LIMIT 5"
  ).all();
  if (results.length === 0) return { done: true };

  for (const link of results) {
    try {
      const p = await warera(env, 'user.getUserById', { userId: link.warera_id });
      if (p.username) {
        await env.DB.prepare('UPDATE links SET warera_username = ? WHERE warera_id = ?')
          .bind(p.username, link.warera_id).run();
      }
    } catch (e) {
      // Solo marcamos como '?' cuando WarEra confirma que no existe (404)
      if (e.status === 404 || String(e.message).includes('404')) {
        await env.DB.prepare('UPDATE links SET warera_username = ? WHERE warera_id = ?')
          .bind('?', link.warera_id).run();
      }
      // Otros errores (red/5xx): dejamos NULL para reintentar después
    }
    await new Promise(r => setTimeout(r, 300));
  }
  return { done: false };
}

async function handleDeleteLink(wareraId, env) {
  await env.DB.prepare('DELETE FROM links WHERE warera_id = ?').bind(wareraId).run();
  return { ok: true };
}

async function handleGovernmentPositions(env) {
  const gov = await warera(env, 'government.getByCountryId', { countryId: BAHAMAS_ID });
  const titles = [...new Set((Array.isArray(gov.ministers) ? gov.ministers : [])
    .map(m => m && m.title).filter(t => typeof t === 'string' && t.trim()).map(t => t.trim()))];
  const entries = [
    { key: 'president', userId: uid(gov.president) },
    { key: 'vicePresident', userId: uid(gov.vicePresident) },
    ...(Array.isArray(gov.ministers) ? gov.ministers.map(m => ({ key: m.title, userId: uid(m.user) })) : [])
  ].filter(entry => typeof entry.key === 'string' && entry.key);
  const uniqueIds = [...new Set(entries.map(entry => entry.userId).filter(Boolean))];
  const profiles = new Map();
  await Promise.all(uniqueIds.map(async id => {
    try {
      const profile = await warera(env, 'user.getUserById', { userId: id });
      profiles.set(id, profile.username || profile.name || null);
    } catch { profiles.set(id, null); }
  }));
  return { titles, positions: entries.map(entry => ({ key: entry.key, userId: entry.userId || null, username: profiles.get(entry.userId) || null })) };
}

async function handleGetRoleMap(env) {
  const { results } = await env.DB.prepare('SELECT * FROM role_map').all();
  const map = Object.create(null);
  for (const r of results) map[r.key] = r.role_id;
  return { map };
}

async function handleSaveRoleMap(request, env) {
  const body = await readJson(request);
  const map = body.map || {};
  await env.DB.prepare('DELETE FROM role_map').run();
  for (const [key, roleId] of Object.entries(map)) {
    if (typeof roleId === 'string' && isDiscordId(roleId)) {
      await env.DB.prepare('INSERT INTO role_map (key, role_id) VALUES (?, ?)').bind(key, roleId).run();
    }
  }
  return { ok: true };
}

// ============ ROLES ============
async function doApply(env, target = null, cursor = null) {
  const cfg = await getAllConfig(env);
  if (!cfg.discord_guild_id) throw new Error('Falta el ID del servidor');

  const roleMapRows = await env.DB.prepare('SELECT * FROM role_map').all();
  const roleMap = Object.create(null);
  for (const r of roleMapRows.results) roleMap[r.key] = r.role_id;
  if (Object.keys(roleMap).length === 0) throw new Error('Configura el mapeo de roles primero');

  const managed = new Set(Object.values(roleMap).filter(Boolean));

  const [gov, muUchiha, muAkatsuki] = await Promise.all([
    warera(env, 'government.getByCountryId', { countryId: BAHAMAS_ID }),
    warera(env, 'mu.getById', { muId: cfg.uchiha_id }),
    warera(env, 'mu.getById', { muId: cfg.akatsuki_id })
  ]);

  const congressIds = new Set();
  const rawCongress = gov.congress || gov.congressMembers || [];
  if (Array.isArray(rawCongress)) {
    for (const c of rawCongress) { const id = uid(c); if (id) congressIds.add(id); }
  }

  let links;
  let done = false;
  let nextCursor = null;

  if (target) {
    const { results } = await env.DB.prepare('SELECT * FROM links WHERE discord_id = ?').bind(target).all();
    links = results;
    done = true;
  } else {
    // FIX: keyset pagination por warera_id (estable incluso si se borran filas a mitad)
    const { results } = await env.DB.prepare(
      'SELECT * FROM links WHERE warera_id > ? ORDER BY warera_id ASC LIMIT ?'
    ).bind(cursor || '', BATCH_SIZE).all();
    links = results;
    if (links.length < BATCH_SIZE) {
      done = true;
    } else {
      nextCursor = links[links.length - 1].warera_id;
    }
  }

  if (links.length === 0) {
    return { processed: 0, changed: 0, skipped: 0, errors: 0, total: 0, log: [], done: true, nextCursor: null };
  }

  const log = [];
  let processed = 0, changed = 0, skipped = 0, errors = 0;

  for (const link of links) {
    try {
      const profile = await warera(env, 'user.getUserById', { userId: link.warera_id });
      const country = uid(profile.country);
      const muId    = uid(profile.mu);

      const isBahamas  = country === BAHAMAS_ID;
      const inUchiha   = muId === cfg.uchiha_id;
      const inAkatsuki = muId === cfg.akatsuki_id;
      const inAnyUM    = inUchiha || inAkatsuki;

      if (!isBahamas && !inAnyUM) {
        skipped++;
        log.push(`⏭️ ${profile.username} no es de Bahamas ni está en las UM`);
        await new Promise(r => setTimeout(r, 100));
        continue;
      }

      const expected = new Set();
      const addRole = (key) => { if (roleMap[key]) expected.add(roleMap[key]); };

      if (inUchiha) addRole('uchiha');
      else if (inAkatsuki) addRole('akatsuki');
      if (inAnyUM) addRole('bahamas');

      let govKey = null;
      if (isBahamas) {
        if (uid(gov.president) === link.warera_id) govKey = 'president';
        else if (uid(gov.vicePresident) === link.warera_id) govKey = 'vicePresident';
        else if (Array.isArray(gov.ministers)) {
          const minister = gov.ministers.find(m => uid(m.user) === link.warera_id);
          if (minister) govKey = minister.title;
        }
        if (govKey) addRole(govKey);
      }

      if (congressIds.has(link.warera_id)) addRole('congress');

      let member;
      try {
        member = await discord(env, `/guilds/${cfg.discord_guild_id}/members/${link.discord_id}`);
      } catch (e) {
        if (e.status === 404) {
          await env.DB.prepare('DELETE FROM links WHERE warera_id = ?').bind(link.warera_id).run();
          errors++;
          log.push(`🗑️ ${profile.username} eliminado de Discord (vínculo borrado)`);
          continue;
        }
        throw e;
      }

      const current = member.roles || [];
      const next = new Set();
      for (const r of current) if (!managed.has(r)) next.add(r);
      for (const r of expected) if (r) next.add(r);

      const currentSorted = [...new Set(current)].sort().join(',');
      const nextSorted    = [...next].sort().join(',');

      if (currentSorted !== nextSorted) {
        await discord(env, `/guilds/${cfg.discord_guild_id}/members/${link.discord_id}`, {
          method: 'PATCH',
          body: JSON.stringify({ roles: [...next] })
        });
        changed++;
        log.push(`✅ ${profile.username} roles actualizados`);
      } else {
        log.push(`⚪ ${profile.username} sin cambios`);
      }
      processed++;
    } catch (e) {
      errors++;
      log.push(`❌ ${link.warera_id} ${e.message}`);
    }
    await new Promise(r => setTimeout(r, 300));
  }

  return { processed, changed, skipped, errors, total: links.length, log, done, nextCursor };
}

async function handleApply(request, env) {
  const body = await readJson(request).catch(() => ({}));
  const target = body.discord_id || null;
  const cursor = body.cursor || null;
  return doApply(env, target, cursor);
}

// ============ IMAGE UPLOAD (KV) ============
async function handleUpload(request, env) {
  if (!env.IMAGES_KV) throw new Error('KV no está configurado. Añade un KV Namespace con el nombre IMAGES_KV.');

  let formData;
  try { formData = await request.formData(); }
  catch { throw Object.assign(new Error('FormData inválido'), { status: 400 }); }

  const file = formData.get('file');
  if (!file || typeof file === 'string') throw new Error('No se envió ningún archivo');
  if (file.size > 8 * 1024 * 1024) throw new Error('La imagen no puede superar los 8MB');

  // Validar por magic bytes (el Content-Type del cliente no es fiable)
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const isPng  = head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4E && head[3] === 0x47;
  const isJpg  = head[0] === 0xFF && head[1] === 0xD8;
  const isGif  = head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46;
  const isWebp = head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46
              && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50;

  let contentType;
  if (isPng) contentType = 'image/png';
  else if (isJpg) contentType = 'image/jpeg';
  else if (isGif) contentType = 'image/gif';
  else if (isWebp) contentType = 'image/webp';
  else throw new Error('Formato no permitido (usa PNG, JPG, GIF o WEBP)');

  const originalName = file.name || 'imagen';
  const safeName = originalName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const key = `${Date.now()}_${safeName}`;

  const arrayBuffer = await file.arrayBuffer();
  await env.IMAGES_KV.put(key, arrayBuffer, {
    expirationTtl: 604800,
    metadata: { contentType, originalName }
  });

  const url = new URL(request.url);
  return { url: `${url.origin}/media/${key}` };
}

// ============ MENSAJES ============
async function handleGetMessages(env) {
  const { results } = await env.DB.prepare('SELECT * FROM messages ORDER BY scheduled_at DESC').all();
  return { messages: results };
}

async function handleCreateMessage(request, env) {
  const body = await readJson(request);
  const { channel_id, content, images, scheduled_at } = body;

  if (!isDiscordId(channel_id)) throw new Error('ID de canal inválido');
  if (!content && (!images || images.length === 0)) throw new Error('El mensaje debe tener texto o al menos una imagen');
  if (!scheduled_at || scheduled_at < Date.now() - 60000) throw new Error('La fecha debe ser en el futuro');

  const imagesJson = images && images.length > 0 ? JSON.stringify(images) : null;

  await env.DB.prepare(
    'INSERT INTO messages (channel_id, content, images, scheduled_at, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).bind(channel_id, content || '', imagesJson, scheduled_at, 'pending', Date.now()).run();

  return { ok: true };
}

async function handleEditMessage(request, env, id) {
  const body = await readJson(request);
  const { channel_id, content, images, scheduled_at } = body;

  if (!isDiscordId(channel_id)) throw new Error('ID de canal inválido');
  if (!content && (!images || images.length === 0)) throw new Error('El mensaje debe tener texto o al menos una imagen');
  if (!scheduled_at || scheduled_at < Date.now() - 60000) throw new Error('La fecha debe ser en el futuro');

  const imagesJson = images && images.length > 0 ? JSON.stringify(images) : null;

  const r = await env.DB.prepare(
    "UPDATE messages SET channel_id = ?, content = ?, images = ?, scheduled_at = ? WHERE id = ? AND status = 'pending'"
  ).bind(channel_id, content || '', imagesJson, scheduled_at, id).run();

  if (r.meta.changes === 0) throw new Error('Mensaje no encontrado o ya enviado');
  return { ok: true };
}

async function handleDeleteMessage(request, env, id) {
  await env.DB.prepare("DELETE FROM messages WHERE id = ? AND status = 'pending'").bind(id).run();
  return { ok: true };
}

async function sendDiscordMessage(env, msg) {
  const token = await getConfig(env, 'discord_bot_token');
  if (!token) throw new Error('Falta token del bot');

  const payload = {
    content: msg.content || '',
    allowed_mentions: { parse: ['users', 'roles'] }
  };

  const form = new FormData();
  let hasAttachments = false;
  const embedList = [];

  if (msg.images) {
    let urls = [];
    try { urls = JSON.parse(msg.images).slice(0, 10); } catch { urls = []; }

    for (let i = 0; i < urls.length; i++) {
      const url = urls[i];
      let key = null;
      try {
        const u = new URL(url);
        if (u.pathname.startsWith('/media/')) key = u.pathname.slice(7);
      } catch { /* URL inválida, la saltamos */ }

      if (key && env.IMAGES_KV) {
        try {
          const { value, metadata } = await env.IMAGES_KV.getWithMetadata(key, { type: 'arrayBuffer' });
          if (value) {
            const filename = (metadata && metadata.originalName) || `adjunto_${i}.png`;
            const type     = (metadata && metadata.contentType)  || 'image/png';
            const blob     = new Blob([value], { type });
            form.append(`files[${i}]`, blob, filename);
            hasAttachments = true;
          }
        } catch (e) {
          console.error('Error fetching media from KV', e);
        }
      } else {
        embedList.push({ image: { url } });
      }
    }
  }

  if (embedList.length > 0) payload.embeds = embedList;

  const endpoint = `https://discord.com/api/v10/channels/${msg.channel_id}/messages`;

  let res;
  if (hasAttachments) {
    form.append('payload_json', JSON.stringify(payload));
    res = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bot ${token}` },
      body: form
    });
  } else {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  }

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Discord ${res.status} ${text.slice(0, 100)}`);
  }
}

async function handleSendMessageNow(request, env, id) {
  const msg = await env.DB.prepare("SELECT * FROM messages WHERE id = ? AND status = 'pending'").bind(id).first();
  if (!msg) throw new Error('Mensaje no encontrado o ya enviado');

  try {
    await sendDiscordMessage(env, msg);
    await env.DB.prepare("UPDATE messages SET status = 'sent' WHERE id = ?").bind(id).run();
  } catch (e) {
    await env.DB.prepare("UPDATE messages SET status = 'failed', error = ? WHERE id = ?").bind(e.message, id).run();
    throw e;
  }
  return { ok: true };
}

async function processScheduledMessages(env) {
  const now = Date.now();

  // FIX: recuperar mensajes colgados en 'sending' (> 5 min)
  await env.DB.prepare(
    "UPDATE messages SET status = 'pending' WHERE status = 'sending' AND scheduled_at < ?"
  ).bind(now - 5 * 60_000).run();

  const { results } = await env.DB.prepare(
    "SELECT * FROM messages WHERE status = 'pending' AND scheduled_at <= ?"
  ).bind(now).all();

  if (!results || results.length === 0) return;

  for (const msg of results) {
    try {
      const lock = await env.DB.prepare(
        "UPDATE messages SET status = 'sending' WHERE id = ? AND status = 'pending'"
      ).bind(msg.id).run();
      if (lock.meta.changes === 0) continue;

      await sendDiscordMessage(env, msg);
      await env.DB.prepare("UPDATE messages SET status = 'sent' WHERE id = ?").bind(msg.id).run();
    } catch (e) {
      await env.DB.prepare("UPDATE messages SET status = 'failed', error = ? WHERE id = ?")
        .bind(e.message, msg.id).run();
    }
    await new Promise(r => setTimeout(r, 300));
  }
}

// ============ ROUTER ============
const HTML_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; " +
    "script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
};

const JS_HEADERS = {
  'Content-Type': 'application/javascript; charset=utf-8',
  'X-Content-Type-Options': 'nosniff'
};

const handler = {
  async fetch(request, env) {
    const url  = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') return new Response(null, { status: 204 });

    // Servir imágenes desde KV
    if (path.startsWith('/media/') && request.method === 'GET') {
      const key = path.slice(7);
      if (!env.IMAGES_KV) return new Response('KV no configurado', { status: 404 });

      const { value, metadata } = await env.IMAGES_KV.getWithMetadata(key, { type: 'arrayBuffer' });
      if (!value) return new Response('No encontrado', { status: 404 });

      const headers = new Headers();
      headers.set('Content-Type', (metadata && metadata.contentType) || 'application/octet-stream');
      headers.set('Cache-Control', 'public, max-age=31536000, immutable');
      headers.set('X-Content-Type-Options', 'nosniff');
      headers.set('Content-Disposition', 'inline');
      return new Response(value, { headers });
    }

    if (path === '/' && request.method === 'GET') {
      return new Response(PANEL_HTML, { headers: HTML_HEADERS });
    }
    if (path === '/app.js' && request.method === 'GET') {
      return new Response(PANEL_JS, { headers: JS_HEADERS });
    }

    try {
      if (path === '/api/health' && request.method === 'GET') return json(await handleHealth());

      await auth(request, env);

      if (path === '/api/setup'   && request.method === 'POST') return json(await handleSetup(request, env));
      if (path === '/api/config'  && request.method === 'GET')  return json(await handleGetConfig(env));
      if (path === '/api/config'  && request.method === 'PUT')  return json(await handleSaveConfig(request, env));
      if (path === '/api/discord/channels' && request.method === 'GET') return json(await handleDiscordChannels(env));
      if (path === '/api/discord/roles'   && request.method === 'GET') return json(await handleDiscordRoles(env));
      if (path === '/api/discord/members' && request.method === 'GET') return json(await handleDiscordMembers(env));
      if (path === '/api/warera/members'  && request.method === 'GET') return json(await handleWareraMembers(request, env));
      if (path === '/api/links'   && request.method === 'GET')  return json(await handleGetLinks(request, env));
      if (path === '/api/links'   && request.method === 'POST') return json(await handleCreateLink(request, env));
      if (path === '/api/links/sync-names' && request.method === 'POST') return json(await handleSyncNames(request, env));
      if (path.startsWith('/api/links/') && request.method === 'DELETE')
        return json(await handleDeleteLink(path.slice('/api/links/'.length), env));
      if (path === '/api/government/positions' && request.method === 'GET') return json(await handleGovernmentPositions(env));
      if (path === '/api/role-map' && request.method === 'GET') return json(await handleGetRoleMap(env));
      if (path === '/api/role-map' && request.method === 'PUT') return json(await handleSaveRoleMap(request, env));
      if (path === '/api/apply'    && request.method === 'POST') return json(await handleApply(request, env));
      if (path === '/api/upload'   && request.method === 'POST') return json(await handleUpload(request, env));
      if (path === '/api/messages' && request.method === 'GET')  return json(await handleGetMessages(env));
      if (path === '/api/messages' && request.method === 'POST') return json(await handleCreateMessage(request, env));

      const msgMatch = path.match(/^\/api\/messages\/(\d+)(\/send)?$/);
      if (msgMatch) {
        const id = msgMatch[1];
        if (msgMatch[2] === '/send' && request.method === 'POST') return json(await handleSendMessageNow(request, env, id));
        if (request.method === 'DELETE') return json(await handleDeleteMessage(request, env, id));
        if (request.method === 'PUT')    return json(await handleEditMessage(request, env, id));
      }

      return json({ error: 'Ruta no encontrada' }, 404);
    } catch (e) {
      return json({ error: e.message }, e.status || 500);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(processScheduledMessages(env).catch(e => console.error('Error cron messages', e)));
  }
};

// ============ HTML DEL PANEL ============
const PANEL_HTML = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Administración · Bahamas</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0a0a0c; color: #f8fafc; padding: 1.5rem; line-height: 1.5; }
  .container { max-width: 1000px; margin: 0 auto; }
  header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 1.5rem; padding-bottom: 1rem; border-bottom: 1px solid #2a2a30; }
  h1 { font-size: 1.4rem; }
  h1 span { color: #a855f7; }
  h2 { font-size: 1.1rem; margin-bottom: 0.75rem; padding-bottom: 0.5rem; border-bottom: 1px solid #2a2a30; }
  h3 { font-size: 0.9rem; margin: 1rem 0 0.5rem; color: #a0a7b5; text-transform: uppercase; letter-spacing: 0.5px; }
  .panel { background: #1c1c1f; border: 1px solid #2a2a30; border-radius: 8px; padding: 1.25rem; margin-bottom: 1rem; }
  label { display: block; margin-bottom: 0.75rem; font-size: 0.85rem; color: #a0a7b5; }
  input, select, button, textarea { font-family: inherit; font-size: 0.9rem; }
  input[type=text], input[type=password], input[type=datetime-local], select, textarea { width: 100%; padding: 0.6rem; margin-top: 0.3rem; background: #0a0a0c; color: #f8fafc; border: 1px solid #2a2a30; border-radius: 4px; }
  input:focus, select:focus, textarea:focus { outline: none; border-color: #a855f7; }
  button { padding: 0.6rem 1.2rem; background: #7e22ce; color: white; border: none; border-radius: 4px; cursor: pointer; font-weight: 600; }
  button:hover { background: #9333ea; }
  button:disabled { background: #3f3f46; cursor: not-allowed; opacity: 0.6; }
  button.secondary { background: #2a2a30; color: #f8fafc; }
  button.secondary:hover { background: #3a3a42; }
  button.danger { background: #7f1d1d; padding: 0.3rem 0.6rem; font-size: 0.8rem; }
  button.danger:hover { background: #991b1b; }
  button.small { padding: 0.3rem 0.6rem; font-size: 0.75rem; }
  .notice { padding: 0.75rem 1rem; border-radius: 4px; margin-bottom: 1rem; font-size: 0.9rem; }
  .notice.error { background: rgba(239, 68, 68, 0.1); border: 1px solid rgba(239, 68, 68, 0.4); color: #fca5a5; }
  .notice.ok { background: rgba(34, 197, 94, 0.1); border: 1px solid rgba(34, 197, 94, 0.4); color: #86efac; }
  .notice:empty { display: none; }
  .row { display: grid; grid-template-columns: 1fr 1fr; gap: 0.75rem; }
  .tabs { display: flex; gap: 0.4rem; margin-bottom: 1rem; flex-wrap: wrap; }
  .tab { background: #2a2a30; color: #a0a7b5; padding: 0.5rem 1rem; border-radius: 4px; cursor: pointer; border: none; font-size: 0.85rem; }
  .tab.active { background: #7e22ce; color: white; }
  .tab:hover:not(.active) { background: #3a3a42; }
  .tab-content { display: none; }
  .tab-content.active { display: block; }
  .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; }
  .col { background: #0a0a0c; border: 1px solid #2a2a30; border-radius: 6px; padding: 0.75rem; max-height: 500px; display: flex; flex-direction: column; }
  .col h4 { font-size: 0.75rem; color: #a0a7b5; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 0.5rem; display: flex; justify-content: space-between; align-items: center; }
  .col input[type=text] { margin-bottom: 0.5rem; }
  .filter-btn { background: #2a2a30; padding: 0.2rem 0.5rem; font-size: 0.7rem; border-radius: 4px; }
  .filter-btn.active { background: #7e22ce; }
  .list { flex: 1; overflow-y: auto; min-height: 0; }
  .item { padding: 0.5rem 0.75rem; margin-bottom: 0.25rem; border-radius: 4px; cursor: pointer; border: 1px solid transparent; font-size: 0.85rem; transition: all 0.15s; }
  .item:hover { background: #1c1c1f; }
  .item.linked { background: rgba(34, 197, 94, 0.12); border-color: rgba(34, 197, 94, 0.4); cursor: default; }
  .item.linked .name::after { content: ' ✓'; color: #22c55e; }
  .item.selected { background: rgba(59, 130, 246, 0.2); border-color: #3b82f6; }
  .item .name { font-weight: 600; }
  .item .meta { font-size: 0.72rem; color: #6b7280; margin-top: 2px; font-family: monospace; }
  .item.linked .meta { color: #86efac; }
  .table-responsive { overflow-x: auto; width: 100%; -webkit-overflow-scrolling: touch; }
  table { width: 100%; border-collapse: collapse; font-size: 0.85rem; min-width: 500px; }
  th, td { padding: 0.5rem; text-align: left; border-bottom: 1px solid #2a2a30; }
  th { color: #6b7280; font-weight: 600; font-size: 0.75rem; text-transform: uppercase; }
  td.mono { font-family: monospace; font-size: 0.8rem; color: #a0a7b5; }
  td.actions { display: flex; gap: 0.4rem; flex-wrap: wrap; }
  #apply-log { background: #0a0a0c; border: 1px solid #2a2a30; border-radius: 4px; padding: 1rem; margin-top: 1rem; font-family: monospace; font-size: 0.8rem; max-height: 400px; overflow-y: auto; white-space: pre-wrap; }
  #apply-log:empty { display: none; }
  .hidden { display: none !important; }
  .stats { display: flex; gap: 1rem; margin-top: 1rem; padding: 0.75rem 1rem; background: #0a0a0c; border-radius: 4px; font-size: 0.85rem; flex-wrap: wrap; }
  .stats strong { color: #a855f7; }
  .status-badge { padding: 2px 8px; border-radius: 999px; font-size: 0.72rem; font-weight: 600; }
  .status-badge.ok { background: rgba(34, 197, 94, 0.15); color: #86efac; }
  .status-badge.pending { background: rgba(148, 163, 184, 0.15); color: #94a3b8; }
  .img-row { display: flex; gap: 0.5rem; margin-bottom: 0.5rem; }
  .img-row input { flex: 1; }
  .mention-tools { display: flex; gap: 0.5rem; margin-bottom: 0.5rem; }
  .mention-tools select { flex: 1; margin-top: 0; }
  @media (max-width: 768px) {
    body { padding: 0.75rem; }
    header { flex-direction: column; align-items: flex-start; gap: 0.5rem; }
    h1 { font-size: 1.2rem; }
    .row, .grid-2 { grid-template-columns: 1fr; }
    .tabs { flex-wrap: nowrap; overflow-x: auto; padding-bottom: 0.5rem; -webkit-overflow-scrolling: touch; }
    .tab { white-space: nowrap; flex-shrink: 0; }
    .mention-tools { flex-direction: column; }
    .mention-tools button { width: 100%; margin-top: 0.5rem; }
    td.actions { flex-wrap: wrap; }
    td.actions button { flex: 1 1 calc(50% - 0.4rem); margin-bottom: 0.4rem; }
    .panel { padding: 1rem; }
  }

.bahamas-nav { display:flex; align-items:center; gap:24px; max-width:1300px; margin:0 auto 24px; padding:16px 20px; background:#131316; border:1px solid #292930; border-radius:12px; font-family:Geist,'Segoe UI',sans-serif; }
.bahamas-nav .bahamas-home { color:#f8fafc; font-size:16px; font-weight:750; letter-spacing:2px; text-decoration:none; }
.bahamas-links { display:flex; gap:6px; flex-wrap:wrap; }
.bahamas-links a { color:#a1a8b8; text-decoration:none; font-size:14px; font-weight:600; padding:10px 14px; border-radius:7px; white-space:nowrap; }
.bahamas-links a:hover { color:white; background:#24242b; }
.bahamas-links a[aria-current=page] { color:white; background:#2d5bff; }
.bahamas-nav a:focus-visible { outline:2px solid #92a9ff; outline-offset:4px; }
.suite-connect { max-width:640px; padding:28px; background:#131316; border:1px solid #292930; border-radius:12px; }
.suite-connect p { color:#a1a8b8; line-height:1.6; margin:16px 0; }
.suite-connect label { display:block; margin:20px 0 8px; }
.suite-connect input { width:100%; padding:12px; border:1px solid #41414a; border-radius:6px; background:#0a0a0c; color:white; margin-bottom:16px; font:inherit; }
@media(max-width:640px) { .bahamas-nav { padding:16px; gap:14px; flex-direction:column; align-items:flex-start; } .bahamas-links { width:100%; display:grid; grid-template-columns:1fr 1fr; gap:6px; } .bahamas-links a { text-align:center; padding:10px 8px; } }

.container { max-width:1300px; } body { background:#000; font-family:Geist,'Segoe UI',sans-serif; } header { background:#131316; padding:20px 24px; border:1px solid #292930; border-radius:8px; } h1 span,.stats strong { color:#6687ff; } button,.tab.active,.filter-btn.active { background:#2d5bff; } button:hover { background:#244bda; } input:focus,select:focus,textarea:focus { border-color:#6687ff; } .panel { background:#131316; border-color:#292930; border-radius:10px; } label,.item,.tab,table { font-size:14px; } h3 { color:#a1a8b8; } .tabs { padding:8px; background:#131316; border:1px solid #292930; border-radius:10px; } .tab { padding:12px 16px; }

  [hidden] { display:none !important; }
  .admin-sections { display:flex; gap:8px; margin-bottom:20px; flex-wrap:wrap; }
  .admin-sections button { background:#18181e; border:1px solid #30303a; padding:14px 22px; font-size:16px; }
  .admin-sections button[aria-pressed="true"] { background:#2d5bff; border-color:#2d5bff; }
  .attachments { margin:20px 0; border:1px solid #30303a; border-radius:8px; padding:16px; }
  .attachments summary { cursor:pointer; font-weight:600; margin-bottom:12px; }
  .message-preview { flex-basis:100%; padding:16px; border:1px solid #30303a; border-radius:8px; background:#0a0a0c; margin-bottom:16px; }
  #message-preview-text { white-space:pre-wrap; overflow-wrap:anywhere; }
  #message-preview-date,#message-timezone,#channel-feedback { display:block; color:#a1a8b8; font-size:14px; margin-top:8px; }
/* Shared Bahamas visual language, with a focused administrative workspace. */
body { background:#08090c; color:#eef1f8; font-family:Geist,'Segoe UI',sans-serif; font-size:16px; line-height:1.6; padding:24px; }
.container { max-width:1300px; }
.admin-header { display:flex; align-items:center; justify-content:space-between; gap:16px; padding:20px 24px; margin-bottom:28px; border:1px solid #242733; background:#13151b; border-radius:8px; }
.admin-header h1 { margin:0; line-height:1.3; }
#appSwitcherTrigger { display:flex; gap:8px; align-items:center; flex-wrap:wrap; padding:0; color:#f8fafc; background:transparent; font-size:20px; letter-spacing:1px; border:0; font-weight:700; }
#appSwitcherTrigger span { color:#6b8cff; }
#appSwitcherTrigger .brand-arrow { font-size:16px; }
.admin-header .status-badge { font-size:13px; padding:5px 10px; }
h2 { font-size:22px; font-weight:650; letter-spacing:-.4px; border:0; padding:0; margin-bottom:12px; color:#f6f7fc; }
h3 { font-size:14px; font-weight:650; letter-spacing:.6px; color:#aab4cf; margin:24px 0 12px; }
.panel { padding:28px; border:1px solid #262b38; border-radius:14px; background:#11141b; margin-bottom:24px; }
.panel > p { line-height:1.7; max-width:72ch; }
.admin-sections { gap:8px; padding:6px; background:#11141b; border:1px solid #262b38; border-radius:12px; width:fit-content; margin-bottom:24px; }
.admin-sections button { font-size:15px; padding:10px 24px; border:0; border-radius:8px; background:transparent; color:#aeb7cb; }
.admin-sections button[aria-pressed="true"] { background:#2d5bff; color:white; box-shadow:0 3px 12px #102251; }
.tabs { padding:0 0 16px; gap:10px; border:0; border-bottom:1px solid #262b38; border-radius:0; background:transparent; margin-bottom:24px; }
.tab { font-size:14px; border:1px solid #30384a; background:transparent; padding:9px 16px; border-radius:8px; }
.tab.active { color:#b6c6ff; background:#19284c; border-color:#4965af; }
button { border-radius:8px; padding:11px 18px; font-size:15px; font-weight:600; }
button.secondary { background:#202633; color:#dce2f0; border:1px solid #343e50; }
button.small { font-size:13px; padding:8px 12px; }
button:focus-visible,summary:focus-visible { outline:2px solid #89a3ff; outline-offset:3px; }
label { font-size:15px; font-weight:600; color:#dce2f0; margin-bottom:10px; }
input[type=text],input[type=password],input[type=datetime-local],select,textarea { background:#090d14; border:1px solid #354054; border-radius:8px; padding:12px 14px; font-size:15px; color:#f1f4fa; margin-top:8px; min-height:46px; color-scheme:dark; }
input::placeholder,textarea::placeholder { color:#748097; }
input:focus,select:focus,textarea:focus { border-color:#7c99ff; outline:2px solid #273960; outline-offset:1px; }
.section-heading { margin:28px 0 24px; }
.section-heading h2 { font-size:28px; margin-bottom:6px; }
.section-heading p,.section-description { color:#a1acc1; font-size:15px; line-height:1.65; }
.message-layout { display:grid; grid-template-columns:minmax(0,1.35fr) minmax(280px,.85fr); gap:24px; align-items:start; }
.message-editor h2 { font-size:20px; margin-bottom:28px; }
.field-group { margin-bottom:26px; }
.field-group label { display:block; margin-bottom:4px; }
.field-group textarea { width:100%; resize:vertical; min-height:180px; line-height:1.7; }
.channel-tools { display:flex; gap:12px; align-items:flex-start; flex-wrap:wrap; margin-top:12px; }
#channel-feedback { flex:1; min-width:180px; margin:0; font-size:13px; line-height:1.6; color:#94a2bc; }
#message-timezone { color:#94a2bc; font-size:13px; margin-top:8px; }
.mention-tools { align-items:center; margin-top:10px; }
.attachments { border:1px dashed #354054; padding:16px; border-radius:10px; margin:16px 0 26px; }
.attachments summary { margin:0; font-size:14px; color:#c1cbe0; }
.attachments[open] summary { margin-bottom:16px; }
.attachment-actions,.composer-actions { display:flex; gap:10px; flex-wrap:wrap; }
.composer-actions { padding-top:20px; border-top:1px solid #262b38; }
#btn-schedule-msg { padding:13px 24px; }
.message-preview { position:sticky; top:24px; padding:28px; background:#161b25; border:1px solid #303b50; border-radius:14px; }
.preview-label { font-size:12px; letter-spacing:1.4px; font-weight:650; color:#9daeca; }
.preview-author { display:flex; gap:10px; align-items:center; margin-top:24px; }
.preview-avatar { display:grid; place-items:center; width:38px; height:38px; border-radius:12px; background:#2d5bff; color:white; font-weight:700; }
.preview-bot { font-size:10px; background:#354e94; color:#d6e0ff; border-radius:4px; padding:1px 5px; }
#message-preview-text { margin:18px 0 24px; white-space:pre-wrap; overflow-wrap:anywhere; font-size:16px; line-height:1.75; color:#e1e6f0; }
#message-preview-date { padding-top:18px; border-top:1px solid #303b50; color:#c4d2f0; font-size:14px; line-height:1.6; }
.preview-help { font-size:13px; line-height:1.65; color:#90a0bd; margin-top:16px; }
.message-history h2 { margin-bottom:6px; }
.message-history .table-responsive { margin-top:24px; }
th { color:#aab5ca; font-size:12px; letter-spacing:.5px; padding:14px 12px; }
td { padding:16px 12px; line-height:1.6; }
/* Selectores de roles y formularios integrados con el panel. */
#roles-form select,.field-group select,#mention-select {
  appearance:none; -webkit-appearance:none; width:100%; min-height:46px;
  padding:10px 42px 10px 14px; border:1px solid #3a4862; border-radius:10px;
  background-color:#161d2b; color:#eef2ff; font:inherit; font-size:14px;
  box-shadow:inset 0 1px 0 #ffffff0a; cursor:pointer;
  background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16'%3E%3Cpath d='m3 6 5 5 5-5' fill='none' stroke='%239db4eb' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  background-repeat:no-repeat; background-position:right 14px center;
}
#roles-form select:hover,.field-group select:hover,#mention-select:hover { border-color:#6b8cff; background-color:#1c263a; }
#roles-form select:focus-visible,.field-group select:focus-visible,#mention-select:focus-visible { outline:2px solid #7c99ff; outline-offset:2px; border-color:#7c99ff; }
#roles-form select option,.field-group select option,#mention-select option { background:#161d2b; color:#eef2ff; }
#roles-form label { display:block; margin:0; padding:10px 12px; border:1px solid #283244; border-radius:10px; background:#151a25; line-height:1.35; }
#roles-form label select { display:block; margin-top:7px; }
#um-selects,#gov-selects { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr)); gap:10px; }
#roles-form .field-help { color:#a4b1c7; font-size:14px; line-height:1.5; margin:0 0 14px; }
@media(max-width:600px) { #um-selects,#gov-selects { grid-template-columns:1fr; } #roles-form label { padding:9px; } }
.app-switcher-overlay { position:fixed; inset:0; z-index:1000; background:rgba(0,0,0,.65); backdrop-filter:blur(8px); opacity:0; transition:opacity .2s; }
.app-switcher-menu { position:fixed; left:50%; top:50%; transform:translate(-50%,-50%); width:min(420px,calc(100vw - 32px)); padding:28px; border:1px solid #343b4c; border-radius:18px; background:#13151d; z-index:1001; opacity:0; transition:opacity .2s; box-shadow:0 24px 80px #0008; }
.app-switcher-overlay.show,.app-switcher-menu.show { opacity:1; }
.app-switcher-close { position:absolute; right:12px; top:10px; padding:4px 10px; background:transparent; color:#aab4ca; }
.app-switcher-actions { display:grid; gap:10px; margin-top:24px; }
.app-switcher-btn { width:100%; text-align:left; background:#1b202b; border:1px solid #30394b; padding:14px; color:#eef1f8; }
#navigation-help { color:#a1acc1; font-size:14px; margin-top:16px; }
@media(max-width:800px) { body { padding:14px; } .message-layout { grid-template-columns:1fr; } .message-preview { position:static; margin-bottom:24px; } .panel { padding:20px; } .admin-header { padding:18px; } #appSwitcherTrigger { font-size:16px; } .admin-sections { width:100%; } .admin-sections button { padding:10px 14px; flex:1; } .row,.grid-2 { grid-template-columns:1fr; } }

.app-switcher-btn { display:flex; align-items:center; gap:14px; }
.app-switcher-btn[data-target="warroom"],.app-switcher-btn[data-target="admin"] { --tool-color:#6b8cff; }
.app-switcher-btn[data-target="classroom"] { --tool-color:#c084fc; }
.app-switcher-btn[data-target="donations"] { --tool-color:#fbbf24; }
.app-switcher-btn .tool-icon { display:grid; place-items:center; width:38px; height:38px; border-radius:10px; background:color-mix(in srgb,var(--tool-color) 14%,transparent); color:var(--tool-color); font-size:22px; }
.app-switcher-btn:hover { border-color:var(--tool-color); }
.week-timeline { margin-top:18px; }
.week-labels { display:flex; justify-content:space-between; gap:10px; flex-wrap:wrap; font-size:14px; margin-bottom:10px; }
.week-labels span { color:var(--text-secondary); }
#weekProgress { display:block; width:100%; height:8px; border:0; border-radius:8px; overflow:hidden; background:#282830; accent-color:#f59e0b; }
#weekProgress::-webkit-progress-bar { background:#282830; }
#weekProgress::-webkit-progress-value { background:#f59e0b; border-radius:8px; }
#weekProgress::-moz-progress-bar { background:#f59e0b; }
</style>
</head>
<body>

<div class="container">
  <header class="admin-header"><h1><button id="appSwitcherTrigger" aria-haspopup="dialog" aria-expanded="false" aria-controls="appSwitcherMenu">BAHAMAS <span>ADMINISTRACIÓN</span><span class="brand-arrow">▾</span></button></h1><span id="status-badge" class="status-badge pending">Verificando…</span></header>

  <div id="notice" class="notice"></div>

  <div id="login-panel" class="panel hidden" style="max-width: 400px; margin: 4rem auto;">
    <h2>🔒 Acceso restringido</h2>
    <p style="color: #a0a7b5; font-size: 0.85rem; margin-bottom: 1rem;">Introduce la clave de administración del equipo.</p>
    <label>Clave de administración
      <input type="password" id="login-token" placeholder="••••••••">
    </label>
    <button id="btn-login" style="width:100%">Entrar</button>
  </div>

  <div id="setup-panel" class="panel hidden">
    <h2>Configuración inicial</h2>
    <p style="color: #a0a7b5; font-size: 0.85rem; margin-bottom: 1rem;">Esta configuración solo se hace una vez. Después podrás modificarla.</p>
    <div class="row">
      <label>Token del bot de Discord
        <input type="password" id="setup-bot-token" placeholder="MTIz...">
      </label>
      <label>ID del servidor Discord
        <input type="text" id="setup-guild-id" placeholder="123456789012345678">
      </label>
    </div>
    <div class="row">
      <label>ID UM Uchiha
        <input type="text" id="setup-uchiha-id" placeholder="24 caracteres hex" value="6997581b896745b3e1b21d0f">
      </label>
      <label>ID UM Akatsuki
        <input type="text" id="setup-akatsuki-id" placeholder="24 caracteres hex" value="69f542668d7015d064d4147a">
      </label>
    </div>
    <label>Clave WarEra (opcional)
      <input type="password" id="setup-warera-key" placeholder="Opcional">
    </label>
    <button id="btn-setup">Guardar configuración</button>
  </div>

  <div id="main-panel" class="hidden">

    <nav class="admin-sections" aria-label="Administración">
      <button data-section="roles" aria-pressed="true">Roles</button>
      <button data-section="messages" aria-pressed="false">Mensajes</button>
      <button data-section="settings" aria-pressed="false">Conexión del bot</button>
    </nav>
    <div class="tabs" id="role-steps">
      <button class="tab active" data-tab="roles">Configurar roles</button>
      <button class="tab" data-tab="links">Vincular jugadores</button>
      <button class="tab" data-tab="apply">Actualizar Discord</button>
      <button class="tab" data-tab="messages" hidden>Programar mensajes</button>
      <button class="tab" data-tab="settings" hidden>Conexión del bot</button>
    </div>

    <div class="tab-content active" data-content="roles">
      <div class="panel">
        <h2>Elegir los roles de Discord</h2>
        <p style="color: #a0a7b5; font-size: 0.85rem; margin-bottom: 1rem;">Asigna cada cargo o UM a un rol de Discord. El bot solo gestionará los roles que configures aquí.</p>
        <button id="btn-load-discord-roles" class="secondary">Cargar roles de Discord</button>
        <div id="roles-form" class="hidden" style="margin-top: 1rem;">
          <h3>Base y UM</h3>
          <div id="um-selects"></div>
          <h3>Cargos de gobierno</h3>
          <p class="field-help">Los títulos actuales del juego aparecen aquí. Asigna a cada uno cualquier rol de Discord, incluido Congreso o Consejero.</p>
          <div id="gov-selects"></div>
          <button id="btn-save-roles" style="margin-top: 1rem;">Guardar asignación de roles</button>
        </div>
      </div>
    </div>

    <div class="tab-content" data-content="links">
      <div class="panel">
        <h2>Relacionar cada jugador con su cuenta de Discord</h2>
        <p style="color: #a0a7b5; font-size: 0.85rem; margin-bottom: 1rem;">
          Elige un miembro de WarEra y uno de Discord para vincularlos. Los vinculados se marcan en <strong style="color:#22c55e;">verde</strong>.
        </p>
        <button id="btn-load-members" class="secondary">Cargar miembros de WarEra y Discord</button>
        <div id="links-ui" class="hidden" style="margin-top: 1rem;">
          <div class="grid-2">
            <div class="col">
              <h4>WarEra (Uchiha + Akatsuki)
                <button class="filter-btn" id="filter-unlinked">Solo no vinculados</button>
              </h4>
              <input type="text" id="search-warera" placeholder="Buscar por nombre...">
              <div class="list" id="list-warera"></div>
            </div>
            <div class="col">
              <h4>Discord</h4>
              <input type="text" id="search-discord" placeholder="Buscar por nombre...">
              <div class="list" id="list-discord"></div>
            </div>
          </div>
          <div style="margin-top: 1rem;">
            <button id="btn-link-selected" disabled>Vincular seleccionados</button>
          </div>
        </div>

        <div style="display:flex; justify-content:space-between; align-items:center; margin-top: 1.5rem; margin-bottom: 0.5rem;">
          <h3 style="margin:0;">Vínculos actuales</h3>
          <button id="btn-sync-names" class="secondary small">Sincronizar nombres faltantes</button>
        </div>
        <div class="table-responsive">
          <table id="links-table">
            <thead><tr><th>WarEra</th><th>Discord</th><th>Acciones</th></tr></thead>
            <tbody id="links-tbody"></tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="tab-content" data-content="apply">
      <div class="panel">
        <h2>Actualizar los roles de los jugadores en Discord</h2>
        <p style="color: #a0a7b5; font-size: 0.85rem; margin-bottom: 1rem;">
          El bot revisará cada cuenta vinculada y aplicará los roles según su UM y cargo. Solo tocará los roles que configuraste en el mapeo.
        </p>
        <button id="btn-apply">Actualizar todos los jugadores vinculados</button>
        <div id="apply-stats" class="stats hidden"></div>
        <div id="apply-log"></div>
      </div>
    </div>

    <div class="tab-content" data-content="messages">
      <div class="section-heading"><h2>Mensajes del equipo</h2><p>Prepara un aviso, elige cuándo publicarlo y revisa los envíos pendientes.</p></div>
      <div class="message-layout">
        <div class="panel message-editor">
          <h2 id="msg-form-title">Programar nuevo mensaje</h2>
          <input type="hidden" id="msg-edit-id">
          <div class="field-group"><label for="msg-channel">¿Dónde se publica?</label><select id="msg-channel"><option value="">Elige un canal de Discord</option></select><div class="channel-tools"><button id="btn-refresh-channels" class="secondary small" type="button">Actualizar canales</button><span id="channel-feedback" role="status"></span></div></div>
          <div class="field-group"><label for="msg-date">¿Cuándo se envía?</label><input type="datetime-local" id="msg-date"><span id="message-timezone"></span></div>
          <div class="field-group"><label for="msg-content">¿Qué quieres comunicar?</label><textarea id="msg-content" rows="7" maxlength="2000" placeholder="Escribe el aviso para el equipo…"></textarea><div class="mention-tools"><select id="mention-select" aria-label="Añadir una mención"><option value="">Selecciona una mención</option></select><button type="button" id="btn-insert-mention" class="secondary small">Añadir mención</button></div></div>
          <details class="attachments"><summary>Adjuntar imágenes</summary><div id="img-container"><div class="img-row"><input type="text" class="msg-img" aria-label="Dirección de imagen" placeholder="https://…"></div></div><div class="attachment-actions"><button type="button" id="btn-add-img" class="secondary small">Añadir enlace</button><input type="file" id="img-file-input" accept="image/*" hidden><button type="button" id="btn-upload-img" class="secondary small">Subir imagen</button></div></details>
          <div class="composer-actions"><button id="btn-schedule-msg">Programar mensaje</button><button id="btn-cancel-edit" class="secondary hidden">Cancelar edición</button></div>
        </div>
        <aside class="message-preview" aria-label="Vista previa del mensaje"><span class="preview-label">VISTA PREVIA DEL TEXTO</span><div class="preview-author"><span class="preview-avatar" aria-hidden="true">B</span><strong>Bahamas</strong><span class="preview-bot">BOT</span></div><p id="message-preview-text">Escribe el aviso para revisarlo aquí.</p><p id="message-preview-date">Selecciona la fecha y hora de envío.</p><p class="preview-help">El envío se procesa automáticamente después de guardar. Puedes cerrar esta página.</p></aside>
      </div>
      <div class="panel message-history"><h2>Programados y enviados</h2><p class="section-description">Revisa el estado de los avisos. Los pendientes se pueden editar o cancelar.</p><div class="table-responsive"><table id="messages-table"><thead><tr><th>Fecha</th><th>Mensaje</th><th>Estado</th><th>Acciones</th></tr></thead><tbody id="messages-tbody"></tbody></table></div></div>
    </div>

    <div class="tab-content" data-content="settings">
      <div class="panel">
        <h2>Conexión con Discord y War Era</h2>
        <div class="row">
          <label>Token del bot (vacío = conservar)
            <input type="password" id="cfg-bot-token" placeholder="••••••••">
          </label>
          <label>ID del servidor
            <input type="text" id="cfg-guild-id">
          </label>
        </div>
        <div class="row">
          <label>ID UM Uchiha
            <input type="text" id="cfg-uchiha-id">
          </label>
          <label>ID UM Akatsuki
            <input type="text" id="cfg-akatsuki-id">
          </label>
        </div>
        <div class="row">
          <label>Clave WarEra (vacío = conservar)
            <input type="password" id="cfg-warera-key" placeholder="••••••••">
          </label>
          <label>Canal por defecto para mensajes
            <input type="text" id="cfg-default-channel" placeholder="ID del canal">
          </label>
        </div>
        <button id="btn-save-config">Guardar cambios</button>
      </div>
    </div>
  </div>
</div>
<div id="appSwitcherOverlay" class="app-switcher-overlay" hidden></div><div id="appSwitcherMenu" class="app-switcher-menu" role="dialog" aria-modal="true" aria-label="Herramientas Bahamas" hidden><button id="closeSwitcherBtn" class="app-switcher-close" aria-label="Cerrar menú">✕</button><h2>Bahamas</h2><div class="app-switcher-actions"><button class="app-switcher-btn" data-target="warroom"><span class="tool-icon" aria-hidden="true">⚔</span><span>War Room</span></button><button class="app-switcher-btn" data-target="classroom"><span class="tool-icon" aria-hidden="true">✦</span><span>ClassRoom</span></button><button class="app-switcher-btn" data-target="donations"><span class="tool-icon" aria-hidden="true">◈</span><span>Donation Tracker</span></button></div><p id="navigation-help" hidden>Abre Administración desde el menú de tu página para habilitar estos accesos.</p></div><script src="/app.js"></script>
</body>
</html>`;
const PANEL_JS = `(() => {
  try {
    const incoming = new URLSearchParams(location.search).get('site');
    const saved = incoming || sessionStorage.getItem('bahamas.site');
    if (saved) {
      const url = new URL(saved);
      if (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname))) {
        sessionStorage.setItem('bahamas.site', url.href);

      }
    }
  } catch {}

  const $ = id => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  if (new URLSearchParams(location.search).get('login') === '1') localStorage.removeItem('admin_token');
  let token = localStorage.getItem('admin_token') || '';
  let config = {};
  let discordRoles = [];
  let discordMembers = [];
  let wareraMembers = [];
  let links = [];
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
    const res = await fetch(path, {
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
    selectChannel(config.default_channel_id || '');
  }

  $('btn-login').onclick = async () => {
    const t = $('login-token').value.trim();
    if (!t) return;
    try {
      const res = await fetch('/api/config', { headers: { Authorization: 'Bearer ' + t } });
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
    if (value && !Array.from(select.options).some(option => option.value === value)) {
      select.add(new Option('Canal guardado (' + value + ')', value));
    }
    select.value = value || '';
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
      const selected = $('msg-channel').value || config.default_channel_id || '';
      $('msg-channel').replaceChildren(new Option('Elige un canal', ''));
      result.channels.forEach(channel => $('msg-channel').add(new Option('#' + channel.name, channel.id)));
      selectChannel(selected);
      $('channel-feedback').textContent = result.channels.length ? 'El bot necesita permiso para enviar mensajes en el canal elegido.' : 'No hay canales de texto disponibles.';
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
    const data = await api('/api/links');
    links = data.links || [];
    renderLinksTable();
  }

  function renderLinksTable() {
    const tbody = $('links-tbody');
    if (links.length === 0) {
      tbody.innerHTML = '<tr><td colspan="3" style="text-align:center; color:#6b7280;">Sin vínculos</td></tr>';
      return;
    }
    tbody.innerHTML = '';
    for (const link of links) {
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
      tdDiscord.textContent = link.discord_id;

      const tdActions = document.createElement('td');
      tdActions.className = 'actions';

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
      delBtn.textContent = 'Eliminar';
      delBtn.className = 'danger';
      delBtn.onclick = async () => {
        if (!confirm('¿Eliminar este vínculo?')) return;
        try {
          await api('/api/links/' + link.warera_id, 'DELETE');
          await loadLinks();
          renderLists();
          notice('Vínculo eliminado');
        } catch (e) { notice(e.message, 'error'); }
      };

      tdActions.appendChild(applyBtn);
      tdActions.appendChild(delBtn);

      tr.appendChild(tdWarera);
      tr.appendChild(tdDiscord);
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
      const discordData = await api('/api/discord/members');
      discordMembers = discordData.members.filter(m => !m.bot);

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
      if (!linkedTo) {
        div.onclick = () => { selectedWarera = selectedWarera === m.id ? null : m.id; renderLists(); };
      } else {
        div.title = 'Vinculado a Discord ' + linkedTo.discord_id;
      }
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
    btn.disabled = !(selectedWarera && selectedDiscord);
    if (selectedWarera && selectedDiscord) {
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
              $('apply-log').insertAdjacentText('beforeend', '\\n⏳ WarEra bloqueó el proceso. Esperando 10s...');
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

        $('apply-log').textContent = allLogs.join('\\n');
        $('apply-log').scrollTop = $('apply-log').scrollHeight;

        const stats = $('apply-stats');
        stats.innerHTML =
          '<span>Total <strong>' + totalStats.total + '</strong></span>' +
          '<span>Procesados <strong>' + totalStats.processed + '</strong></span>' +
          '<span>Modificados <strong>' + totalStats.changed + '</strong></span>' +
          '<span>Omitidos <strong>' + totalStats.skipped + '</strong></span>' +
          '<span>Errores <strong>' + totalStats.errors + '</strong></span>';
        stats.classList.remove('hidden');

        if (!done) $('apply-log').insertAdjacentText('beforeend', '\\n⏳ Procesando siguiente lote...');
      }
      notice('Aplicación completada: ' + totalStats.changed + ' cuentas modificadas');
    } catch (e) {
      $('apply-log').insertAdjacentText('beforeend', '\\nError: ' + e.message);
      notice(e.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Actualizar todos los jugadores vinculados';
    }
  };

  async function loadMentionTools() {
    const select = $('mention-select');
    try {
      const rolesData = await api('/api/discord/roles');
      let html = '<option value="">Selecciona un rol o usuario...</option>';
      html += '<optgroup label="Roles">';
      rolesData.roles.forEach(r => {
        html += '<option value="' + esc(r.id) + '" data-type="role">' + esc(r.name) + '</option>';
      });
      html += '</optgroup>';
      html += '<optgroup label="Usuarios Vinculados">';
      if (links && links.length > 0) {
        links.forEach(l => {
          const name = l.warera_username && l.warera_username !== '?' && l.warera_username !== ''
            ? l.warera_username : 'ID ' + l.discord_id;
          html += '<option value="' + esc(l.discord_id) + '" data-type="user">' + esc(name) + '</option>';
        });
      } else {
        html += '<option value="" disabled>No hay usuarios vinculados aún</option>';
      }
      html += '</optgroup>';
      select.innerHTML = html;
    } catch { select.innerHTML = '<option value="">Error al cargar</option>'; }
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
      const res = await fetch('/api/upload', {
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

      await api('/api/config', 'PUT', body);
      $('cfg-bot-token').value = '';
      $('cfg-warera-key').value = '';
      config = await api('/api/config');
      selectChannel(config.default_channel_id || '');
      notice('Configuración actualizada');
    } catch (e) { notice(e.message, 'error'); }
    finally { btn.disabled = false; }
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
`;

return handler;
})();
const donationsWorker = (() => {
// Bahamas: período manual. Sin dependencias ni cambios de esquema D1.
const ACTIVE = 'manual:active:v1';
const LOCK = '__sync_lock__';
const API_VERSION = 'manual-v2';
const DEFAULT_UNITS = { Uchiha: '6997581b896745b3e1b21d0f', Akatsuki: '69f542668d7015d064d4147a' };
const DEFAULT_COUNTRY = '6813b6d546e731854c7ac889';
const fail = (message, status = 502) => Object.assign(new Error(message), { status });
const validAmount = n => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const delta = (total, base) => Math.round((total - base) * 1e6) / 1e6;

const SCHEDULE_KEY = 'weekly:schedule:v1';
const INTERNAL_CRON = Symbol('weekly-cron');

// Caracas is UTC-4. Monday 01:00 Caracas is Monday 05:00 UTC.
function nextWeeklyBoundary(now) {
  const date = new Date(now);
  date.setUTCHours(5, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  if (date.getTime() < now) date.setUTCDate(date.getUTCDate() + 7);
  return date.toISOString();
}
const handler = {
  async fetch(request, env, internal) {
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': 'https://bahamaswarera.pages.dev', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Token' };
    const reply = (body, status = 200) => new Response(JSON.stringify({ apiVersion: API_VERSION, ...body }), { status, headers });
    const stmt = (sql, ...args) => env.DB.prepare(sql).bind(...args);
    const putMeta = (key, value) => stmt('INSERT INTO weekly_metadata (weekStart, snapshotAt) VALUES (?, ?) ON CONFLICT(weekStart) DO UPDATE SET snapshotAt=excluded.snapshotAt', key, JSON.stringify(value));
    let lease = null;
    try {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      const route = new URL(request.url).pathname;
      const write = ['/start-week', '/refresh'].includes(route);
      if (!write && route !== '/api/stats' && route !== '/') throw fail('Ruta retirada o inexistente. Usa la página de la versión manual.', 404);
      if (request.method !== (write ? 'POST' : 'GET')) throw fail('Método no permitido.', 405);
      if (route === '/') return reply({ success: true, message: 'Donaciones: corte semanal los lunes a la 01:00, America/Caracas.' });

      // Todas las lecturas de una vista pertenecen a la misma transacción D1.
      async function readState() {
        const [meta, members, totals, bases] = await env.DB.batch([
          stmt('SELECT weekStart, snapshotAt FROM weekly_metadata'),
          stmt('SELECT id, name, avatar, muId FROM members'),
          stmt('SELECT userId, totalMu, totalCountry FROM user_totals'),
          stmt('SELECT userId, weekStart, baselineMu, baselineCountry FROM weekly_snapshots')]);
        const record = meta.results.find(r => r.weekStart === ACTIVE);
        const period = record ? JSON.parse(record.snapshotAt) : null;
        if (period && (period.version !== 1 || !period.id || !Array.isArray(period.roster) || !period.roster.length)) throw fail('El período guardado no es válido. No se modificaron datos.', 409);
        return { period, meta: meta.results, members: members.results, totals: totals.results, bases: bases.results };
      }
      function view(state) {
        const p = state.period;
        if (!p) return { success: true, period: null, stats: [], config: { units: DEFAULT_UNITS, goalMu: 70, goalCountry: 70 } };
        const totals = new Map(state.totals.map(t => [t.userId, t]));
        const bases = new Map(state.bases.filter(s => s.weekStart === p.id).map(s => [s.userId, s]));
        const muMeasured = state.meta.some(row => row.weekStart === 'mu:measured:' + p.id);
        const stats = p.roster.map(m => {
          const t = totals.get(m.id), b = bases.get(m.id);
          if (!t || !b || ![t.totalMu, t.totalCountry, b.baselineMu, b.baselineCountry].every(validAmount) || (muMeasured && t.totalMu < b.baselineMu) || t.totalCountry < b.baselineCountry) throw fail('Falta una base o un total válido del período. Se necesita revisar D1; no se mostrará el histórico como progreso.', 409);
          return { userId: m.id, name: m.name, avatar: m.avatar, muId: m.muId, baselineReady: true,
            muDonated: muMeasured ? delta(t.totalMu, b.baselineMu) : 0, countryDonated: delta(t.totalCountry, b.baselineCountry) };
        });
        return { success: true, config: { units: p.units, goalMu: 70, goalCountry: 70 },
          period: { id: p.id, startedAt: p.startedAt, lastSyncAt: p.lastSyncAt, collectionStartedAt: p.collectionStartedAt, scheduledFor: p.scheduledFor || null, endsAt: nextWeeklyBoundary(Date.parse(p.scheduledFor || p.startedAt) + 1) }, stats };
      }
      if (route === '/api/stats') return reply(view(await readState())); // Ni consultas al juego ni escrituras.

      if (route === '/start-week' && internal !== INTERNAL_CRON && !env.ADMIN_TOKEN) throw fail('Configura ADMIN_TOKEN para administrar las donaciones.', 503);
      if (route === '/start-week' && internal !== INTERNAL_CRON && request.headers.get('X-Admin-Token') !== env.ADMIN_TOKEN) throw fail('Token administrativo incorrecto.', 403);
      let input;
      try { input = await request.json(); } catch { throw fail('Solicitud inválida.', 400); }
      if (!input || typeof input !== 'object') throw fail('Solicitud inválida.', 400);
      if (route === '/start-week' && (input.confirm !== 'INICIAR' || !/^[a-f0-9-]{36}$/i.test(input.requestId || ''))) throw fail('Confirma el inicio desde la página.', 400);

      lease = `${new Date(Date.now() + 180000).toISOString()}|${crypto.randomUUID()}`;
      const acquired = await stmt(`INSERT INTO weekly_metadata (weekStart,snapshotAt) VALUES (?,?)
        ON CONFLICT(weekStart) DO UPDATE SET snapshotAt=excluded.snapshotAt WHERE weekly_metadata.snapshotAt < ?`, LOCK, lease, new Date().toISOString()).run();
      if (!acquired.meta?.changes) { lease = null; throw fail('Hay una operación en curso. Espera y vuelve a consultar.', 409); }
      const state = await readState();
      if (internal === INTERNAL_CRON) {
        const scheduleRow = state.meta.find(row => row.weekStart === SCHEDULE_KEY);
        const schedule = scheduleRow ? JSON.parse(scheduleRow.snapshotAt) : null;
        if (!schedule || schedule.nextBoundary !== input.weekBoundary || Date.parse(input.weekBoundary) > Date.now()) {
          return reply({ ...view(state), message: 'El corte semanal ya fue procesado o todavía no corresponde.' });
        }
        input.expectedPeriodId = state.period?.id ?? null;
      }
      if (route === '/start-week' && state.period?.id === input.requestId) return reply({ ...view(state), message: 'Esta semana ya se inició con esa solicitud.' });
      if ((input.expectedPeriodId ?? null) !== (state.period?.id ?? null)) throw fail('El período cambió desde que abriste la página. Recarga antes de continuar.', 409);
      if (route === '/refresh' && !state.period) throw fail('Sin semana iniciada. Iníciala desde Administración.', 409);
      if (state.period) view(state); // No ocultar corrupción de una medición existente.

      const collectionStartedAt = new Date().toISOString();
      const deadline = Date.now() + 110000;
      async function api(host, procedure, payload) {
        for (let attempt = 0; attempt < 3; attempt++) {
          if (Date.now() >= deadline) throw fail('El juego tardó demasiado. Se conserva la medición anterior.');
          try {
            const r = await fetch(`https://${host}/trpc/${procedure}?batch=1`, { method: 'POST',
              headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
              signal: AbortSignal.timeout(Math.max(1, Math.min(12000, deadline - Date.now()))) });
            if (!r.ok) throw fail(`El juego respondió HTTP ${r.status}.`);
            const result = await r.json();
            if (!Array.isArray(result) || result.length !== Object.keys(payload).length || result.some(x => x.error || x.result?.data == null)) throw fail('Respuesta incompleta del juego.');
            return result.map(x => x.result.data);
          } catch (e) {
            if (attempt === 2) throw fail(e.message || 'No se pudo consultar el juego.');
            await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt));
          }
        }
      }
      async function readDonations(type, id) {
        const totals = new Map(), seen = new Map(), cursors = new Set();
        let cursor;
        for (let page = 0; page < 100; page++) {
          const [d] = await api('api3.warera.io', 'donation.getManyPaginated', { 0: { [type]: id, limit: 100, ...(cursor == null ? {} : { cursor }) } });
          if (!Array.isArray(d.items)) throw fail('Formato de donaciones incompleto.');
          for (const item of d.items) {
            if (typeof item.userId !== 'string' || !validAmount(item.amount) || (item[type] != null && item[type] !== id)) throw fail('El juego devolvió una donación inválida o de otro destino.');
            const key = item._id || item.id;
            if (key && seen.has(key)) {
              const prior = seen.get(key);
              if (prior.userId !== item.userId || prior.amount !== item.amount) throw fail('Los datos cambiaron durante la paginación. Reintenta.');
              continue;
            }
            if (key) seen.set(key, item);
            const amount = (totals.get(item.userId) || 0) + item.amount;
            if (!validAmount(amount)) throw fail('Total de donaciones inválido.');
            totals.set(item.userId, amount);
          }
          cursor = d.nextCursor;
          if (cursor == null || cursor === '') return totals;
          const encoded = JSON.stringify(cursor);
          if (cursors.has(encoded)) throw fail('El juego repitió una página.');
          cursors.add(encoded);
        }
        throw fail('La consulta quedó incompleta por límite de páginas. No se guardaron cambios.');
      }
      let period;
      if (route === '/start-week') {
        const raw = env.MU_IDS || DEFAULT_UNITS;
        let units;
        try { units = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { throw fail('MU_IDS no es un JSON válido.', 503); }
        if (!units || !['Uchiha', 'Akatsuki'].every(k => /^[a-f0-9]{24}$/i.test(units[k] || '')) || units.Uchiha === units.Akatsuki) throw fail('Configura los IDs distintos de Uchiha y Akatsuki.', 503);
        units = { Uchiha: units.Uchiha, Akatsuki: units.Akatsuki };
        const countryId = env.COUNTRY_ID || DEFAULT_COUNTRY;
        if (!/^[a-f0-9]{24}$/i.test(countryId)) throw fail('COUNTRY_ID inválido.', 503);
        const roster = [], seen = new Set();
        for (const muId of Object.values(units)) {
          const [mu] = await api('api2.warera.io', 'mu.getById', { 0: { muId } });
          if (!Array.isArray(mu.members) || !mu.members.length || mu.members.some(id => typeof id !== 'string')) throw fail('No se obtuvo una lista completa de miembros.');
          for (let i = 0; i < mu.members.length; i += 25) {
            const group = mu.members.slice(i, i + 25);
            const profiles = await api('api2.warera.io', group.map(() => 'user.getUserById').join(','), Object.fromEntries(group.map((userId, j) => [j, { userId }])));
            profiles.forEach((u, j) => {
              if (u._id !== group[j] || typeof u.username !== 'string' || seen.has(u._id)) throw fail('Miembros incompletos o duplicados entre unidades.');
              seen.add(u._id);
              roster.push({ id: u._id, name: u.username, avatar: typeof u.avatarUrl === 'string' ? u.avatarUrl : '', muId });
            });
          }
        }
        period = { version: 1, id: input.requestId, units, countryId, roster, collectionStartedAt };
      } else {
        // Lista, país, unidades y base quedan congelados durante el período.
        period = { ...state.period };
      }
      const [countryTotals, ...unitTotals] = await Promise.all([
        readDonations('countryId', period.countryId),
        ...Object.values(period.units).map(muId => readDonations('muId', muId))
      ]);
      const muTotals = new Map();
      for (const totals of unitTotals) for (const [userId, amount] of totals) muTotals.set(userId, (muTotals.get(userId) || 0) + amount);
      const muMeasured = state.meta.some(row => row.weekStart === 'mu:measured:' + period.id);
      const resetMuBase = route === '/start-week' || !muMeasured;
      const oldTotals = new Map(state.totals.map(t => [t.userId, t]));
      const writes = [], newTotals = [], newBases = [];
      for (const m of period.roster) {
        const b = countryTotals.get(m.id) || 0;
        const a = muTotals.get(m.id) || 0;
        const old = oldTotals.get(m.id);
        if (route === '/refresh' && muMeasured && a < old.totalMu) throw fail(`El total de donaciones a la UM de ${m.name} disminuyó. Se conserva la última lectura válida.`);
        if (route === '/refresh' && b < old.totalCountry) throw fail(`El total de donaciones al país de ${m.name} disminuyó en el juego. Se conserva la última lectura válida.`);
        newTotals.push({ userId: m.id, totalMu: a, totalCountry: b });
        writes.push(stmt('INSERT INTO user_totals (userId,totalMu,totalCountry) VALUES (?,?,?) ON CONFLICT(userId) DO UPDATE SET totalMu=excluded.totalMu,totalCountry=excluded.totalCountry', m.id, a, b));
        if (route === '/start-week') {
          writes.push(stmt('INSERT INTO members (id,name,avatar,muId) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,avatar=excluded.avatar,muId=excluded.muId', m.id, m.name, m.avatar, m.muId));
          // D1 real tiene userId PRIMARY KEY: actualizamos su única base, no insertamos otra por lunes.
          writes.push(stmt('INSERT INTO weekly_snapshots (userId,weekStart,baselineMu,baselineCountry) VALUES (?,?,?,?) ON CONFLICT(userId) DO UPDATE SET weekStart=excluded.weekStart,baselineMu=excluded.baselineMu,baselineCountry=excluded.baselineCountry', m.id, period.id, a, b));
          newBases.push({ userId: m.id, weekStart: period.id, baselineMu: a, baselineCountry: b });
        } else if (resetMuBase) {
          const priorBase = state.bases.find(base => base.userId === m.id && base.weekStart === period.id);
          writes.push(stmt('UPDATE weekly_snapshots SET baselineMu=? WHERE userId=? AND weekStart=?', a, m.id, period.id));
          newBases.push({ ...priorBase, baselineMu: a });
        }
      }
      const at = new Date().toISOString();
      if (route === '/start-week') {
        period.startedAt = at;
        if (internal === INTERNAL_CRON) {
          period.scheduledFor = input.weekBoundary;
          const nextBoundary = nextWeeklyBoundary(Date.now() + 1);
          writes.push(putMeta(SCHEDULE_KEY, { nextBoundary }));
        }
        // Una copia de seguridad interna; no modifica ni elimina los registros originales antes del éxito.
        const backupKey = state.period ? 'manual:previous:v1' : 'manual:legacy-backup:v1';
        if (state.period || !state.meta.some(m => m.weekStart === backupKey)) writes.push(putMeta(backupKey, { savedAt: at, ...state, meta: state.meta.filter(m => ![LOCK, 'manual:previous:v1', 'manual:legacy-backup:v1'].includes(m.weekStart)) }));
      }
      period.lastSyncAt = at;
      if (resetMuBase) writes.push(putMeta('mu:measured:' + period.id, { startedAt: at }));
      writes.push(putMeta(ACTIVE, period));
      const nextState = { ...state, period, totals: newTotals, bases: resetMuBase ? newBases : state.bases, meta: resetMuBase ? [...state.meta, { weekStart: 'mu:measured:' + period.id }] : state.meta };
      const result = view(nextState); // Validar también el resultado ANTES de publicarlo.
      const renewed = `${new Date(Date.now() + 180000).toISOString()}|${crypto.randomUUID()}`;
      const renewedResult = await stmt('UPDATE weekly_metadata SET snapshotAt=? WHERE weekStart=? AND snapshotAt=? AND snapshotAt > ?', renewed, LOCK, lease, new Date().toISOString()).run();
      if (!renewedResult.meta?.changes) throw fail('La operación perdió su turno. Consulta el estado antes de reintentar.', 409);
      lease = renewed;
      await env.DB.batch(writes); // Una transacción: ambas unidades y el país, o ningún cambio.
      return reply({ ...result, message: route === '/start-week' ? 'Semana iniciada. La meta semanal al país comienza desde cero.' : 'Donaciones al país actualizadas.' });
    } catch (error) {
      console.error('Donaciones manuales:', error.message);
      return reply({ success: false, error: error.status ? error.message : 'Error interno. Revisa el enlace DB y los registros del Worker. No se confirmó la operación.' }, error.status || 500);
    } finally {
      if (lease) try { await stmt('DELETE FROM weekly_metadata WHERE weekStart=? AND snapshotAt=?', LOCK, lease).run(); } catch (e) { console.error('Liberar turno:', e.message); }
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runWeeklyCheckpoint(env));
  }
};
async function runWeeklyCheckpoint(env) {
  // Register the first upcoming boundary without resetting an existing period on deployment.
  const firstBoundary = nextWeeklyBoundary(Math.floor(Date.now() / 60000) * 60000);
  await env.DB.prepare('INSERT OR IGNORE INTO weekly_metadata (weekStart,snapshotAt) VALUES (?,?)')
    .bind(SCHEDULE_KEY, JSON.stringify({ nextBoundary: firstBoundary })).run();
  const row = await env.DB.prepare('SELECT snapshotAt FROM weekly_metadata WHERE weekStart=?').bind(SCHEDULE_KEY).first();
  const schedule = JSON.parse(row.snapshotAt);
  if (!Number.isFinite(Date.parse(schedule.nextBoundary))) throw Error('Fecha de corte semanal inválida.');
  if (Date.now() < Date.parse(schedule.nextBoundary)) return;
  const response = await handler.fetch(new Request('https://internal/start-week', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: 'INICIAR', requestId: crypto.randomUUID(), weekBoundary: schedule.nextBoundary })
  }), env, INTERNAL_CRON);
  if (!response.ok && response.status !== 409) {
    const result = await response.json();
    throw Error(result.error || 'Falló el corte semanal. El próximo Cron reintentará.');
  }
}
return handler;

})();
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/donations' || url.pathname.startsWith('/donations/')) {
      const origin = request.headers.get('Origin');
      const allowed = new Set([
        'https://bahamas-warroom.danieel-dno.workers.dev',
        ...(env.ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean)
      ]);
      let local = false;
      try { const source = new URL(origin); local = source.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(source.hostname); } catch {}
      if (origin && !local && !allowed.has(origin)) return new Response('Origen no autorizado', { status: 403 });
      if (url.pathname === '/donations/avatar') {
        if (request.method !== 'GET') return new Response('Método no permitido', { status: 405 });
        let source;
        try { source = new URL(url.searchParams.get('url') || ''); } catch { return new Response('Imagen inválida', { status: 400 }); }
        if (source.protocol !== 'https:' || source.hostname !== 'media.warera.io' || source.port || source.username || source.password)
          return new Response('Origen de imagen no permitido', { status: 400 });
        try {
          const upstream = await fetch(source.href, { redirect: 'error' });
          if (!upstream.ok) return new Response('Imagen no disponible', { status: 502 });
          const type = (upstream.headers.get('Content-Type') || '').split(';')[0].toLowerCase();
          if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(type))
            return new Response('Formato de imagen no permitido', { status: 415 });
          const size = Number(upstream.headers.get('Content-Length'));
          if (size > 2_000_000) return new Response('Imagen demasiado grande', { status: 413 });
          const bytes = await upstream.arrayBuffer();
          if (bytes.byteLength > 2_000_000) return new Response('Imagen demasiado grande', { status: 413 });
          const headers = new Headers({ 'Content-Type': type, 'Cache-Control': 'public, max-age=86400', 'Cross-Origin-Resource-Policy': 'cross-origin', 'Vary': 'Origin' });
          if (origin) headers.set('Access-Control-Allow-Origin', origin);
          return new Response(bytes, { headers });
        } catch { return new Response('No se pudo obtener la imagen', { status: 502 }); }
      }
      url.pathname = url.pathname.slice('/donations'.length) || '/';
      const response = await donationsWorker.fetch(new Request(url, request), { ...env, DB: env.DONATIONS_DB, ADMIN_TOKEN: env.DONATIONS_ADMIN_TOKEN || env.ADMIN_TOKEN }, ctx);
      const headers = new Headers(response.headers);
      headers.delete('Access-Control-Allow-Origin');
      if (origin) headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Vary', 'Origin');
      return new Response(response.body, { status: response.status, headers });
    }
    return rolesWorker.fetch(request, { ...env, DB: env.ROLES_DB || env.DB }, ctx);
  },
  scheduled(event, env, ctx) {
    rolesWorker.scheduled(event, { ...env, DB: env.ROLES_DB || env.DB }, ctx);
    return donationsWorker.scheduled(event, { ...env, DB: env.DONATIONS_DB }, ctx);
  }
};
