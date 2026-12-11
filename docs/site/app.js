(() => {
  'use strict';

  const language = document.querySelector('#language');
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
  }
  language.hidden = false;
  language.onclick = () => {
    english = !english;
    document.documentElement.lang = english ? 'en' : 'tr';
    document.title = 'Siphra Alpha · ' + (english ? 'Download manager for Windows' : 'Windows indirme yöneticisi');
    language.textContent = english ? 'TR' : 'EN';
    language.lang = english ? 'tr' : 'en';
    language.setAttribute('aria-label', english ? 'Türkçe' : 'English');
    for (const [node, tr] of translations) node.textContent = english ? node.dataset.en : tr;
    updateControls();
  };

  // Each segment is a short piece of a lane, a packet trail or a transfer.
  // Both renderers consume the same coordinates in CSS pixels.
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

  let gpu = null;
  let attempted = false;
  async function enableWebGL() {
    if (attempted || !window.WebGL2RenderingContext || !navigator.onLine) return;
    attempted = true;
    const surface = document.createElement('canvas');
    surface.setAttribute('aria-hidden', 'true');
    let renderer, geometry, material;
    function fallback() {
      gpu = null;
      surface.remove();
      canvas.hidden = false;
      geometry?.dispose();
      material?.dispose();
      renderer?.dispose();
      drawCanvas();
    }
    try {
      const THREE = await import('https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js');
      if (reduced.matches || !visible || paused || document.hidden) {
        attempted = false;
        return;
      }
      const context = surface.getContext('webgl2', { antialias: true, alpha: false });
      if (!context) return;
      renderer = new THREE.WebGLRenderer({ canvas: surface, context, antialias: true });
      renderer.setClearColor(0x08090D);
      const scene = new THREE.Scene();
      const camera = new THREE.Camera();
      geometry = new THREE.InstancedBufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute([0,-1,0, 1,-1,0, 1,1,0, 0,1,0], 3));
      geometry.setIndex([0,1,2, 2,3,0]);
      const line = new THREE.InstancedBufferAttribute(endpoints, 4).setUsage(THREE.DynamicDrawUsage);
      const ink = new THREE.InstancedBufferAttribute(styles, 3).setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('line', line);
      geometry.setAttribute('ink', ink);
      const size = new THREE.Vector2();
      material = new THREE.ShaderMaterial({
        transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
        uniforms: { size: { value: size } },
        vertexShader: `
          attribute vec4 line;
          attribute vec3 ink;
          uniform vec2 size;
          varying vec4 tint;
          void main() {
            vec2 delta = line.zw - line.xy;
            vec2 normal = normalize(vec2(-delta.y, delta.x));
            vec2 p = mix(line.xy, line.zw, position.x) + normal * position.y * ink.x * .5;
            gl_Position = vec4((p / size * 2. - 1.) * vec2(1., -1.), 0., 1.);
            tint = vec4(mix(vec3(143.,211.,232.), vec3(236.,238.,243.), ink.z) / 255., ink.y);
          }`,
        fragmentShader: `
          varying vec4 tint;
          void main() { gl_FragColor = tint; }`
      });
      material.forceSinglePass = true;
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      scene.add(mesh);
      surface.addEventListener('webglcontextlost', fallback, { once: true });
      renderer.debug.onShaderError = () => { throw new Error('Stream shader unavailable'); };
      gpu = () => {
        if (size.x !== width || size.y !== height || renderer.getPixelRatio() !== dpr) {
          size.set(width, height);
          renderer.setPixelRatio(dpr);
          renderer.setSize(width, height, false);
        }
        line.needsUpdate = ink.needsUpdate = true;
        geometry.instanceCount = count;
        renderer.render(scene, camera);
      };
      gpu();
      canvas.hidden = true;
      canvas.after(surface);
    } catch {
      fallback();
    }
  }

  let visible = !('IntersectionObserver' in window);
  let frame = 0;
  let elapsed = 1.25;
  let last = 0;
  function draw() {
    compose(elapsed);
    if (gpu) gpu();
    else drawCanvas();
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
    enableWebGL();
    frame = requestAnimationFrame(tick);
  }
  function resize() {
    width = Math.max(1, figure.clientWidth);
    height = Math.max(1, figure.clientHeight);
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    draw();
  }
  pause.onclick = () => { paused = !paused; sync(); };
  reduced.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('online', sync);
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
