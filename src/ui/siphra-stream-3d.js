// One visible surface, one finite pass. The local canvas also works fully offline.
(() => {
  'use strict';
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let current;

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
