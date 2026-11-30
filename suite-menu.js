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
    button.addEventListener('click', () => { location.href = destinations[button.dataset.target]; });
  });
})();
