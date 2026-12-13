(() => {
  'use strict';

  const language = document.querySelector('#language');
  const menu = document.querySelector('#menu');
  const nav = document.querySelector('#navigation');
  const compact = matchMedia('(max-width: 620px)');
  const navLabel = nav.getAttribute('aria-label');
  const menuOpen = () => menu.getAttribute('aria-expanded') === 'true';
  const closeMenu = () => menu.setAttribute('aria-expanded', 'false');
  menu.hidden = false;
  menu.onclick = () => menu.setAttribute('aria-expanded', String(!menuOpen()));
  compact.addEventListener('change', closeMenu);
  document.addEventListener('click', event => {
    if (!menu.contains(event.target)) closeMenu();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (menuOpen()) {
      closeMenu();
      menu.focus();
      return;
    }
    const details = event.target.closest('details[open]');
    if (details) {
      details.open = false;
      details.querySelector('summary').focus();
    }
  });
  const pause = document.querySelector('#pause');
  const figure = document.querySelector('#stream');
  const canvas = figure.querySelector('canvas');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let english = false;
  let paused = false;

  const translations = [...document.querySelectorAll('[data-en]')].map(node => [node, node.textContent]);
  function updateControls() {
    pause.hidden = reduced.matches;
    pause.textContent = english ? (paused ? 'Play' : 'Pause') : (paused ? 'Oynat' : 'Duraklat');
    pause.setAttribute('aria-label', english
      ? (paused ? 'Play transfer simulation' : 'Pause transfer simulation')
      : (paused ? 'Oynat, indirme simülasyonu' : 'Duraklat, indirme simülasyonu'));
  }
  language.hidden = false;
  function setLanguage(en) {
    english = en;
    document.documentElement.lang = english ? 'en' : 'tr';
    document.title = 'Siphra Alpha · ' + (english ? 'Download manager for Windows' : 'Windows indirme yöneticisi');
    language.textContent = english ? 'TR' : 'EN';
    language.lang = english ? 'tr' : 'en';
    language.setAttribute('aria-label', english ? 'TR · Türkçe' : 'EN · English');
    nav.setAttribute('aria-label', english ? nav.dataset.labelEn : navLabel);
    for (const [node, tr] of translations) node.textContent = english ? node.dataset.en : tr;
    updateControls();
  }
  language.onclick = () => {
    setLanguage(!english);
    try { localStorage.setItem('siphra_site_lang', document.documentElement.lang); } catch {}
  };
  try { setLanguage(localStorage.getItem('siphra_site_lang') === 'en'); } catch { setLanguage(false); }

  // Draw the transfer demo locally with the browser's Canvas API.
  const lanes = 16;
  const steps = 144;
  const capacity = lanes * steps + 512;
  const endpoints = new Float32Array(capacity * 4);
  const styles = new Float32Array(capacity * 3);
  let count = 0;
  let width, height, dpr;
  function segment(x, y, u, v, weight, opacity, white) {
    const j = count * 4;
    endpoints[j] = x;
    endpoints[j + 1] = y;
    endpoints[j + 2] = u;
    endpoints[j + 3] = v;
    const k = count++ * 3;
    styles[k] = weight;
    styles[k + 1] = opacity;
    styles[k + 2] = white;
  }

  function laneY(i, x, time) {
    const offset = (i - 7.5) / 7.5;
    const spread = .065 + .265 * Math.sin(Math.PI * x) ** 2;
    const bend = .105 * Math.sin(6.28 * x + .36 * Math.sin(time * .35));
    const twist = .045 * Math.sin(7 * x + offset * 2 + time * .44);
    return height * (.47 + bend + offset * spread + twist);
  }

  function compose(time) {
    count = 0;
    for (let i = 0; i < lanes; i++) {
      const speed = .058 + .009 * ((i * 7) % 9);
      const phase = time * speed + i * .618;
      let y = laneY(i, 0, time);
      for (let j = 1; j <= steps; j++) {
        const x = j / steps;
        const next = laneY(i, x, time);
        const fade = Math.min(1, x * 7, (1 - x) * 10);
        const distance = ((phase - x + 1) * 3) % 1;
        const trail = Math.max(0, 1 - distance * 4) ** 2;
        const head = distance < .046;
        segment((j - 1) * width / steps, y, x * width, next,
          head ? 2.7 : 1 + trail, fade * (.21 + .79 * trail), head || i % 5 === 0 ? 1 : 0);
        y = next;
      }
    }
    // A free connection takes the tail of a slower lane's range.
    for (let k = 0; k < 3; k++) {
      const cycle = time / 4 + k * .37;
      const donor = k * 5 + 1;
      const helper = donor + 3;
      const progress = cycle % 1;
      let previous;
      for (let j = 0; j <= 44; j++) {
        const t = j / 44;
        const x = .22 + k * .14 + .29 * t;
        const blend = t * t * (3 - 2 * t);
        const y = laneY(donor, x, time) * (1 - blend) + laneY(helper, x, time) * blend;
        const tail = progress - t;
        if (previous && tail >= 0 && tail < .32) {
          segment(previous[0], previous[1], x * width, y, 2, (1 - tail / .32) * Math.sin(Math.PI * t), 1);
        }
        previous = [x * width, y];
      }
    }
  }

  const ctx = canvas.getContext('2d');
  function drawCanvas() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.lineCap = 'round';
    for (let i = 0; i < count; i++) {
      const j = i * 4;
      const k = i * 3;
      ctx.strokeStyle = styles[k + 2] ? '#ECEEF3' : '#8FD3E8';
      ctx.globalAlpha = styles[k + 1];
      ctx.lineWidth = styles[k];
      ctx.beginPath();
      ctx.moveTo(endpoints[j], endpoints[j + 1]);
      ctx.lineTo(endpoints[j + 2], endpoints[j + 3]);
      ctx.stroke();
    }
  }



  let visible = !('IntersectionObserver' in window);
  let frame = 0;
  let elapsed = 1.25;
  let last = 0;
  function draw() {
    compose(elapsed);
    drawCanvas();
  }
  function tick(now) {
    if (now - last >= 1000 / 30) {
      if (last) elapsed += Math.min(.1, (now - last) / 1000);
      last = now;
      draw();
    }
    frame = requestAnimationFrame(tick);
  }
  function sync() {
    cancelAnimationFrame(frame);
    last = 0;
    updateControls();
    if (!visible || document.hidden || paused || reduced.matches) return;
    frame = requestAnimationFrame(tick);
  }
  function resize() {
    width = Math.max(1, canvas.clientWidth);
    height = Math.max(1, canvas.clientHeight);
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    draw();
  }
  pause.onclick = () => { paused = !paused; sync(); };
  reduced.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('resize', resize);
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    }).observe(figure);
  }
  resize();
  sync();
})();
