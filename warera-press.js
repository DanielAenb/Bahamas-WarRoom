/**
 * Bahamas WarRoom — Press-and-hold para abrir la ficha del jugador.
 * Expone window.WareraPress.
 *
 * Requiere init({ getPlayerById, copyPlayerCapture, holdMs }).
 */
(function () {
  'use strict';

  const SPINNER_RADIUS = 22;
  const SPINNER_CIRCUMFERENCE = 2 * Math.PI * SPINNER_RADIUS;
  const MOVE_TOLERANCE = 10;

  let deps = null;
  let pressState = null;
  let holdSpinnerEl = null;
  let playerMenuEl = null;
  let suppressClickUntil = 0;

  function init(d) { deps = d; }

  function initPressToCapture() {
    holdSpinnerEl = document.createElement('div');
    holdSpinnerEl.className = 'hold-spinner';
    holdSpinnerEl.innerHTML = `
      <svg viewBox="0 0 52 52" width="52" height="52" aria-hidden="true">
        <circle class="spinner-track"
                cx="26" cy="26" r="${SPINNER_RADIUS}"
                fill="none"
                stroke="rgba(255,255,255,0.15)"
                stroke-width="3"></circle>
        <circle class="spinner-ring"
                cx="26" cy="26" r="${SPINNER_RADIUS}"
                fill="none"
                stroke="#00b1ff"
                stroke-width="3"
                stroke-linecap="round"
                stroke-dasharray="${SPINNER_CIRCUMFERENCE}"
                stroke-dashoffset="${SPINNER_CIRCUMFERENCE}"
                transform="rotate(-90 26 26)"></circle>
      </svg>
    `;
    document.body.appendChild(holdSpinnerEl);

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('pointermove', onPointerMove);

    ['pointerup', 'pointercancel'].forEach(ev => {
      document.addEventListener(ev, cancelPress);
    });

    window.addEventListener('scroll', cancelPress, { passive: true, capture: true });

    document.addEventListener('contextmenu', (e) => {
      const card = e.target.closest('[data-copy-player]');
      if (!card || e.target.closest('[data-status-trigger], .pill-badge')) return;
      e.preventDefault();
      cancelPress();
      const player = deps.getPlayerById(card.dataset.copyPlayer);
      if (player) openPlayerMenu(player, e.clientX, e.clientY);
    });

    document.addEventListener('click', (e) => {
      if (Date.now() < suppressClickUntil && e.target.closest('[data-copy-player]')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (playerMenuEl && !playerMenuEl.contains(e.target)) closePlayerMenu();
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closePlayerMenu();
    });
    window.addEventListener('scroll', closePlayerMenu, { passive: true, capture: true });
    window.addEventListener('resize', closePlayerMenu, { passive: true });
  }

  function onPointerDown(e) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    if (e.target.closest('[data-status-trigger], .pill-badge, .player-quick-menu')) return;
    const card = e.target.closest('[data-copy-player]');
    if (!card) return;
    closePlayerMenu();
    startPress(card, e.clientX, e.clientY);
  }

  function onPointerMove(e) {
    if (!pressState) return;
    const dx = e.clientX - pressState.startX;
    const dy = e.clientY - pressState.startY;
    if (Math.hypot(dx, dy) > MOVE_TOLERANCE) cancelPress();
  }

  function startPress(card, x, y) {
    cancelPress();
    const playerId = card.dataset.copyPlayer;
    const player = deps.getPlayerById(playerId);
    if (!player) return;

    card.classList.add('pressing');
    card.style.setProperty('--progress', '0%');

    showHoldSpinner(x, y);

    const startTime = performance.now();
    const ringEl = holdSpinnerEl ? holdSpinnerEl.querySelector('.spinner-ring') : null;

    const tick = (now) => {
      if (!pressState || pressState.card !== card) return;
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / deps.holdMs);

      card.style.setProperty('--progress', (progress * 100) + '%');

      if (ringEl) {
        ringEl.style.strokeDashoffset = String(SPINNER_CIRCUMFERENCE * (1 - progress));
      }

      if (progress >= 1) {
        const p = pressState.player;
        cancelPress();
        suppressClickUntil = Date.now() + 450;
        openPlayerMenu(p, x, y);
        return;
      }
      pressState.rafId = requestAnimationFrame(tick);
    };

    pressState = { card, player, startX: x, startY: y, rafId: requestAnimationFrame(tick) };
  }

  function cancelPress() {
    hideHoldSpinner();
    if (!pressState) return;
    cancelAnimationFrame(pressState.rafId);
    pressState.card.classList.remove('pressing');
    pressState.card.style.removeProperty('--progress');
    pressState = null;
  }

  function showHoldSpinner(x, y) {
    if (!holdSpinnerEl) return;
    holdSpinnerEl.style.left = x + 'px';
    holdSpinnerEl.style.top = y + 'px';

    const ringEl = holdSpinnerEl.querySelector('.spinner-ring');
    if (ringEl) {
      ringEl.style.transition = 'none';
      ringEl.style.strokeDashoffset = String(SPINNER_CIRCUMFERENCE);
    }

    holdSpinnerEl.style.display = 'block';
    void holdSpinnerEl.offsetWidth;
    holdSpinnerEl.classList.add('visible');
  }

  function hideHoldSpinner() {
    if (!holdSpinnerEl) return;
    holdSpinnerEl.classList.remove('visible');
    setTimeout(() => {
      if (holdSpinnerEl && !holdSpinnerEl.classList.contains('visible')) {
        holdSpinnerEl.style.display = 'none';
        const ringEl = holdSpinnerEl.querySelector('.spinner-ring');
        if (ringEl) ringEl.style.strokeDashoffset = String(SPINNER_CIRCUMFERENCE);
      }
    }, 200);
  }

  function closePlayerMenu() {
    if (!playerMenuEl) return;
    playerMenuEl.remove();
    playerMenuEl = null;
  }

  function cooldownInfo(player) {
    const start = Date.parse(player.lastSkillsResetAt);
    const days = Number(player.resetCooldownDays);
    if (!Number.isFinite(start) || !Number.isFinite(days) || days <= 0) {
      return { text: 'Cooldown sin fecha disponible', progress: 0, known: false };
    }
    const duration = days * 86400000;
    const remaining = Math.max(0, start + duration - Date.now());
    const progress = Math.max(0, Math.min(100, (Date.now() - start) / duration * 100));
    if (!remaining) return { text: 'Reinicio disponible (estimado)', progress, known: true };
    const totalHours = Math.ceil(remaining / 3600000);
    const leftDays = Math.floor(totalHours / 24);
    const leftHours = totalHours % 24;
    return { text: `Faltan aprox. ${leftDays} d ${leftHours} h`, progress, known: true };
  }

  function openPlayerMenu(player, x, y) {
    closePlayerMenu();
    const menu = document.createElement('div');
    menu.className = 'player-quick-menu';
    menu.setAttribute('role', 'dialog');
    menu.setAttribute('aria-label', `Ficha de ${player.name || 'jugador'}`);

    const top = document.createElement('div');
    top.className = 'player-quick-top';
    const avatar = document.createElement('img');
    avatar.className = 'player-quick-avatar';
    avatar.alt = player.name || 'Jugador';
    avatar.src = player.avatarUrl || '';
    const identity = document.createElement('div');
    identity.className = 'player-quick-identity';
    const name = document.createElement('strong');
    name.textContent = player.name || 'Jugador';
    const level = document.createElement('span');
    level.textContent = Number.isFinite(Number(player.level)) && Number(player.level) > 0
      ? `Nivel ${Math.floor(Number(player.level))}` : 'Nivel sin datos';
    identity.append(name, level);
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'player-quick-close';
    close.setAttribute('aria-label', 'Cerrar ficha');
    close.textContent = '×';
    close.addEventListener('click', closePlayerMenu);
    top.append(avatar, identity, close);

    const cooldown = cooldownInfo(player);
    const reset = document.createElement('div');
    reset.className = 'player-quick-reset';
    const resetLabel = document.createElement('span');
    resetLabel.textContent = 'Reinicio de habilidades';
    const resetTime = document.createElement('strong');
    resetTime.textContent = cooldown.text;
    const track = document.createElement('span');
    track.className = 'player-quick-track';
    const fill = document.createElement('span');
    fill.style.width = `${cooldown.progress}%`;
    track.append(fill);
    reset.append(resetLabel, resetTime);
    if (cooldown.known) reset.append(track);

    const camera = document.createElement('button');
    camera.type = 'button';
    camera.className = 'player-quick-camera';
    camera.setAttribute('aria-label', `Capturar ficha de ${player.name || 'jugador'}`);
    camera.innerHTML = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7h4l1.5-2h7L17 7h4v12H3z"/><circle cx="12" cy="13" r="3.5"/></svg><span>Capturar jugador</span>';
    camera.addEventListener('click', () => {
      closePlayerMenu();
      deps.copyPlayerCapture(player);
    });

    menu.append(top, reset, camera);
    document.body.append(menu);
    playerMenuEl = menu;
    const bounds = menu.getBoundingClientRect();
    const left = Math.max(10, Math.min(x + 12, window.innerWidth - bounds.width - 10));
    const topPx = Math.max(10, Math.min(y + 12, window.innerHeight - bounds.height - 10));
    menu.style.left = `${left}px`;
    menu.style.top = `${topPx}px`;
  }

  function isPressing() { return pressState !== null; }

  window.WareraPress = { init, initPressToCapture, cancelPress, isPressing };
})();
