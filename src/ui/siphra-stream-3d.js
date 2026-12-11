// One visible surface, one finite pass. The local canvas also works fully offline.
(() => {
  'use strict';
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let current;
  let library;

  function loadThree() {
    if (window.THREE) return Promise.resolve(window.THREE);
    if (!navigator.onLine || !window.WebGLRenderingContext) return Promise.resolve(null);
    if (!library) library = new Promise(resolve => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.min.js';
      script.integrity = 'sha384-qOkzR5Ke/XkQxuGVJ9hpFEpDlcoLtWwVYhnJf06cLIZa2vaIptSqaubivErzmD5O';
      script.crossOrigin = 'anonymous';
      script.referrerPolicy = 'no-referrer';
      script.onload = script.onerror = () => {
        script.remove();
        resolve(window.THREE);
      };
      document.head.append(script);
    });
    return library;
  }

  const colors = ['#25303B', '#8FD3E8', '#ECEEF3', '#54889C'];

  function canvasSurface() {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    return {
      canvas,
      size(w, h) { canvas.width = w; canvas.height = h; },
      begin() { ctx.clearRect(0, 0, canvas.width, canvas.height); },
      line(x, y, endX, endY, color) {
        ctx.strokeStyle = colors[color];
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(endX, endY);
        ctx.stroke();
      },
      draw() {},
      dispose() { canvas.remove(); }
    };
  }

  function threeSurface(T) {
    const canvas = document.createElement('canvas');
    const renderer = new T.WebGLRenderer({ canvas, alpha: true, powerPreference: 'low-power', depth: false });
    const scene = new T.Scene();
    const camera = new T.OrthographicCamera(0, 1, 1, 0, 0.1, 2);
    camera.position.z = 1;
    // Three line segments per lane plus the transfer path and its pulse.
    const geometry = new T.BufferGeometry();
    const positions = new T.BufferAttribute(new Float32Array(64 * 6), 3);
    const inks = new T.BufferAttribute(new Float32Array(64 * 6), 3);
    geometry.setAttribute('position', positions);
    geometry.setAttribute('color', inks);
    const palette = colors.map(c => new T.Color(c));
    const material = new T.LineBasicMaterial({ vertexColors: true });
    const lines = new T.LineSegments(geometry, material);
    lines.frustumCulled = false;
    scene.add(lines);
    let n = 0;
    return {
      canvas,
      size(w, h) {
        renderer.setSize(w, h, false);
        camera.right = w;
        camera.bottom = h;
        camera.top = 0;
        camera.updateProjectionMatrix();
      },
      begin() { n = 0; },
      line(x, y, endX, endY, color) {
        positions.setXYZ(n, x, y, 0);
        positions.setXYZ(n + 1, endX, endY, 0);
        const ink = palette[color];
        inks.setXYZ(n++, ink.r, ink.g, ink.b);
        inks.setXYZ(n++, ink.r, ink.g, ink.b);
      },
      draw() {
        geometry.setDrawRange(0, n);
        positions.needsUpdate = inks.needsUpdate = true;
        renderer.render(scene, camera);
      },
      dispose() {
        geometry.dispose();
        material.dispose();
        renderer.dispose();
        renderer.forceContextLoss();
        canvas.remove();
      }
    };
  }

  function create(host) {
    const demo = host.id === 'ob-seg-bars';
    let surface, frame, start, update, width, height;
    let visible = false;
    let phase = 0.42;

    function paint() {
      if (!surface) return;
      const { line } = surface;
      const y = i => Math.floor((i + 1) * height / 17) + 0.5;
      const left = width * 0.045;
      const span = width - 2 * left;
      const x = t => left + t * span;
      const before = Math.min(1, phase / 0.42);
      const after = Math.max(0, (phase - 0.55) / 0.45);
      let total = 0;
      surface.begin();
      for (let i = 0; i < 16; i++) {
        const row = y(i);
        const base = i === 3 ? 1 : i === 10 ? 0.24 : 0.38 + ((i * 7) % 13) * 0.042;
        let done = base * before + (1 - base) * after;
        total += done;
        line(left, row, x(1), row, 0);
        if (i === 10 && phase >= 0.55) {
          // Lane 11 keeps [24%, 62%], lane 04 takes [62%, 100%].
          done = 0.24 + 0.38 * after;
          line(x(0.62), y(3), x(0.62 + 0.38 * after), y(3), 2);
        }
        line(left, row, x(done), row, i === 3 || i === 10 ? 1 : 3);
        line(x(Math.max(0, done - 0.022)), row, x(done), row, i % 3 ? 1 : 2);
      }
      if (phase >= 0.42 && phase < 0.88) {
        const t = Math.min(1, (phase - 0.42) / 0.13);
        const py = y(10) + (y(3) - y(10)) * t;
        line(x(0.62), y(10), x(0.62), y(3), 3);
        line(x(0.62), py, x(0.62), py + 4, 2);
      }
      surface.draw();
      update?.(Math.round(total * 100 / 16));
    }

    function resize() {
      if (!surface) return;
      const ratio = Math.min(devicePixelRatio || 1, 2);
      width = Math.max(1, Math.round(host.clientWidth * ratio));
      height = Math.max(1, Math.round(host.clientHeight * ratio));
      surface.size(width, height);
      paint();
    }

    function tick(now) {
      if (document.hidden) return stop();
      const end = demo ? 1 : 0.68;
      phase = Math.min(end, Math.max(0, (now - start) / 4200));
      paint();
      if (phase < end) frame = requestAnimationFrame(tick);
    }

    function play(run, callback) {
      cancelAnimationFrame(frame);
      update = callback;
      phase = run ? (motion.matches ? 1 : 0) : 0.42;
      start = performance.now();
      paint();
      if (visible && run && !motion.matches) frame = requestAnimationFrame(tick);
    }

    function stop() {
      visible = false;
      cancelAnimationFrame(frame);
      surface?.dispose();
      surface = null;
    }

    function show() {
      if (visible || document.hidden) return;
      visible = true;
      surface = canvasSurface();
      if (!surface) return;
      host.append(surface.canvas);
      resize();
      if (!demo && !motion.matches) play(true);
      else if (phase < 0.42) play(false, update);
      if (motion.matches) return;
      const fallback = surface;
      loadThree().then(T => {
        if (!T || surface !== fallback || document.hidden || !visible) return;
        let gpu;
        try {
          gpu = threeSurface(T);
          surface = gpu;
          resize();
          fallback.canvas.replaceWith(gpu.canvas);
        } catch {
          gpu?.dispose();
          surface = fallback;
          resize();
        }
      });
    }

    const observer = new IntersectionObserver(([entry]) => {
      if (current?.observer !== observer) return;
      if (entry.isIntersecting) show();
      else stop();
    });
    const sizes = new ResizeObserver(resize);
    sizes.observe(host);
    observer.observe(host);
    return {
      host, play, observer,
      dispose() {
        observer.disconnect();
        sizes.disconnect();
        stop();
      }
    };
  }

  function mount(host) {
    if (host === current?.host) return;
    current?.dispose();
    current = host ? create(host) : null;
  }

  window.SiphraStream = {
    mount,
    preview(run, callback) {
      if (current?.host.id !== 'ob-seg-bars') return false;
      current.play(run, callback);
      return true;
    }
  };
  motion.addEventListener('change', () => {
    const host = current?.host;
    mount(null);
    if (host && !document.hidden) mount(host);
  });
})();
