(function () {
  'use strict';

  // ==========================================
  // 1. CONFIGURACIÓN DE GUÍAS
  // ==========================================
  const TOPICS = {
    'modo-war': {
      title: 'Modo War',
      type: 'image',
      // Enlace RAW de GitHub (reemplaza la rama y el hash si es necesario)
      src: 'guias/Guia%20War.png',
      // Fallback: enlace de Imgur (álbum, puede no funcionar como imagen directa)
      fallback: 'https://imgur.com/a/e92kqhP'
    },
    'builds': {
      title: 'Builds',
      type: 'image',
      // Enlace RAW de GitHub
      src: 'guias/Guia%20Builds.png',
      // Fallback: enlace de Imgur
      fallback: 'https://imgur.com/a/8aUMcow'
    },
    'workforce': {
      title: 'WorkForce v0.27',
      type: 'html'
    }
  };

  // ==========================================
  // 2. LÓGICA DEL VISOR
  // ==========================================
  const topicBtns = document.querySelectorAll('.topic-btn');
  const viewerTitle = document.getElementById('viewerTitle');
  const imageContainer = document.getElementById('imageContainer');
  const guideImage = document.getElementById('guideImage');
  const loadingSpinner = document.getElementById('loadingSpinner');
  const workforceContent = document.getElementById('workforceContent');

  let loadSequence = 0;

  function loadTopic(topicId) {
    const topic = TOPICS[topicId];
    if (!topic) return;

    // Actualizar UI
    topicBtns.forEach(btn => btn.classList.remove('active'));
    const activeBtn = document.querySelector(`.topic-btn[data-topic="${topicId}"]`);
    if (activeBtn) activeBtn.classList.add('active');

    viewerTitle.textContent = topic.title;

    const isHtml = topic.type === 'html';
    if (imageContainer) imageContainer.hidden = isHtml;
    if (workforceContent) workforceContent.hidden = !isHtml;

    if (isHtml) {
      if (workforceContent && window.WareraWorkforce) {
        window.WareraWorkforce.render(workforceContent);
      }
      return;
    }

    // Mostrar spinner y ocultar imagen vieja
    guideImage.style.display = 'none';
    loadingSpinner.hidden = false;
    loadingSpinner.textContent = 'Cargando imagen...';
    loadingSpinner.style.color = '';

    const loadToken = ++loadSequence;
    let usingFallback = false;

    guideImage.alt = `Guía: ${topic.title}`;

    guideImage.onload = () => {
      if (loadToken !== loadSequence) return;
      loadingSpinner.hidden = true;
      guideImage.style.display = 'block';
    };

    guideImage.onerror = () => {
      if (loadToken !== loadSequence) return;

      if (!usingFallback && topic.fallback) {
        usingFallback = true;
        loadingSpinner.textContent = 'Cargando versión online...';
        guideImage.src = topic.fallback;
        return;
      }

      loadingSpinner.textContent = 'Error al cargar la imagen. Verifica la ruta.';
      loadingSpinner.style.color = '#ef4444';
      guideImage.style.display = 'none';
    };

    guideImage.src = topic.src;
  }

  // Eventos de los botones
  topicBtns.forEach(btn => {
    btn.addEventListener('click', () => loadTopic(btn.dataset.topic));
  });

  // Cargar el primer tema por defecto
  loadTopic('modo-war');

})();
