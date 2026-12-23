import * as THREE from './vendor/three.module.min.js';

(() => {
  'use strict';

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const maxDpr = () => Math.min(window.devicePixelRatio || 1, 2);

  // Palette constants — obsidian industrial luxury (no generic purple)
  const COL = {
    ground: 0x050608,
    obsidian: 0x0a0e16,
    titanium: 0x1a2230,
    titaniumHi: 0x2c3749,
    silver: 0xf4f5f7,
    cyan: 0x22d3ee,
    emerald: 0x10b981,
    amber: 0xf59e0b
  };

  let currentLangEn = document.documentElement.lang === 'en';

  // Bilingual copy for interactive 3D architecture inspector & HUD states
  const ARCH_LAYERS = [
    {
      id: 'optics',
      tag: '01 / ZEN .XPI · CHROMIUM MV3',
      titleTr: 'Tarayıcı Yakalayıcı Optik Halkası',
      titleEn: 'Browser Sniffer Optics Ring',
      metricTr: 'Shadow DOM · İzole Anahtar',
      metricEn: 'Shadow DOM · Per-Browser Token',
      descTr: 'Zen, Firefox ve Chromium sekmelerinden HLS/DASH ile doğrudan indirmeleri IDM tarzı onay penceresiyle yakalar.',
      descEn: 'Intercepts direct downloads and HLS/DASH streams from Zen, Firefox and Chromium via an isolated Shadow DOM dialog.'
    },
    {
      id: 'engine',
      tag: '02 / HTTP 16-LANE · YT-DLP',
      titleTr: 'Çok Kanallı HTTP & yt-dlp Motoru',
      titleEn: 'Multi-Thread HTTP & yt-dlp Engine',
      metricTr: '16 Kanal · Token-Bucket',
      metricEn: '16 Lanes · Token-Bucket',
      descTr: 'İş çalabilen 16 paralel bayt aralığı kanalı, canlı hız limitleyici ve FFmpeg birleştiriciyi tek boru hattında çalıştırır.',
      descEn: 'Runs 16 work-stealing byte-range lanes, live token-bucket throttling and FFmpeg muxing in one unified pipeline.'
    },
    {
      id: 'shell',
      tag: '03 / .NET 8 · WEBVIEW2',
      titleTr: 'Yerel C# WebView2 Kabuğu',
      titleEn: 'Native C# WebView2 Shell',
      metricTr: '127.0.0.1 · Sıfır Electron',
      metricEn: '127.0.0.1 · Zero Electron',
      descTr: 'Gömülü Chromium şişkinliği olmadan yalnızca 127.0.0.1 yerel adresinde çalışan ince Windows 10/11 yerel ana kabuğu.',
      descEn: 'Thin Windows 10/11 native host bound strictly to 127.0.0.1 loopback without bundled Electron multi-process bloat.'
    },
    {
      id: 'core',
      tag: '04 / FEATHERLIGHT CORE',
      titleTr: '29.95 MB Tüy Hafif Çekirdek',
      titleEn: '29.95 MB Featherlight Core',
      metricTr: '29.95 MB RAM · 0.0% Boşta CPU',
      metricEn: '29.95 MB RAM · 0.0% Idle CPU',
      descTr: 'Doğrulanmış 29.95 MB özel bellek (48.81 MB Working Set) ve 0.0% boşta CPU ile sistem tepsisinde sessiz kalır; tanılama yalnızca istendiğinde yüklenir.',
      descEn: 'Verified 29.95 MB private RAM (48.81 MB Working Set) and 0.0% idle CPU in tray standby; redacted diagnostics module lazy-loads on demand.'
    }
  ];

  // Shared GLSL helpers & shaders
  const PRISM_VERT = /* glsl */ `
    varying vec3 vWorldPos;
    varying vec3 vWorldNormal;
    varying vec3 vLocalPos;

    void main() {
      vLocalPos = position;
      vec4 worldPosition = modelMatrix * vec4(position, 1.0);
      vWorldPos = worldPosition.xyz;
      vWorldNormal = normalize(mat3(modelMatrix) * normal);
      gl_Position = projectionMatrix * viewMatrix * worldPosition;
    }
  `;

  const PRISM_FRAG = /* glsl */ `
    uniform float uTime;
    uniform float uPulse;
    uniform vec3 uCyan;
    uniform vec3 uEmerald;
    uniform vec3 uSilver;

    varying vec3 vWorldPos;
    varying vec3 vWorldNormal;
    varying vec3 vLocalPos;

    void main() {
      vec3 N = normalize(vWorldNormal);
      vec3 V = normalize(cameraPosition - vWorldPos);
      float ndotv = max(dot(N, V), 0.0);

      // Sharp glass Fresnel & subtle cyan-emerald iridescence across facets
      float fresnel = pow(1.0 - ndotv, 2.75);
      float rimFine = pow(1.0 - ndotv, 5.5);
      float iridWave = 0.5 + 0.5 * sin(vLocalPos.y * 3.1 + vLocalPos.x * 2.2 - uTime * 1.15);

      // Dual machined studio directional lights
      vec3 L1 = normalize(vec3(3.5, 4.8, 5.2));
      vec3 L2 = normalize(vec3(-4.2, -2.0, 3.0));
      vec3 H1 = normalize(L1 + V);
      vec3 H2 = normalize(L2 + V);

      float diff1 = max(dot(N, L1), 0.0);
      float diff2 = max(dot(N, L2), 0.0);
      float spec1 = pow(max(dot(N, H1), 0.0), 88.0);
      float spec2 = pow(max(dot(N, H2), 0.0), 52.0);

      // Internal dark obsidian crystal base
      vec3 obsidianBase = mix(vec3(0.018, 0.025, 0.042), vec3(0.055, 0.085, 0.125), diff1 * 0.7 + diff2 * 0.3);

      // Subtle internal volumetric caustic interference & scanline refraction
      float scan = exp(-pow((vLocalPos.y - sin(uTime * 0.85) * 1.15) * 4.2, 2.0));
      float cWave1 = sin(vLocalPos.x * 5.2 + vLocalPos.y * 3.8 - uTime * 1.6);
      float cWave2 = cos(vLocalPos.z * 5.6 - vLocalPos.y * 4.4 + uTime * 1.25);
      float caustic = pow(clamp(0.5 + 0.5 * cWave1 * cWave2, 0.0, 1.0), 4.0);
      vec3 iridColor = mix(uCyan, uEmerald, iridWave * 0.45);

      vec3 col = obsidianBase;
      col += iridColor * fresnel * (0.98 + 0.28 * uPulse);
      col += mix(uCyan, uEmerald, 0.35) * caustic * (0.28 + 0.55 * fresnel);
      col += uCyan * scan * 0.24 * (0.4 + fresnel);
      col += uSilver * spec1 * 1.18;
      col += uCyan * spec2 * 0.68;
      col += uSilver * rimFine * 0.42;

      float alpha = clamp(0.84 + fresnel * 0.16, 0.0, 0.98);
      gl_FragColor = vec4(col, alpha);
    }
  `;

  const CORE_CAUSTIC_VERT = /* glsl */ `
    varying vec3 vLocalPos;
    varying vec3 vWorldPos;
    varying vec3 vWorldNormal;

    void main() {
      vLocalPos = position;
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vWorldPos = wp.xyz;
      vWorldNormal = normalize(mat3(modelMatrix) * normal);
      gl_Position = projectionMatrix * viewMatrix * wp;
    }
  `;

  const CORE_CAUSTIC_FRAG = /* glsl */ `
    uniform float uTime;
    uniform float uPulse;
    uniform vec3 uPrimary;
    uniform vec3 uSecondary;
    uniform vec3 uSilver;

    varying vec3 vLocalPos;
    varying vec3 vWorldPos;
    varying vec3 vWorldNormal;

    void main() {
      vec3 N = normalize(vWorldNormal);
      vec3 V = normalize(cameraPosition - vWorldPos);
      float ndotv = max(dot(N, V), 0.0);
      float fresnel = pow(1.0 - ndotv, 1.8);

      // Multi-layered volumetric caustic interference inside the obsidian prism core
      vec3 p = vLocalPos * 4.8;
      float w1 = sin(p.x * 1.7 + uTime * 1.9 + cos(p.y * 2.1 - uTime * 1.3));
      float w2 = cos(p.y * 2.3 - uTime * 1.5 + sin(p.z * 2.0 + uTime * 1.7));
      float w3 = sin((p.x + p.z) * 1.5 - uTime * 2.2);
      float filament = pow(clamp(0.5 + 0.5 * (w1 * w2 + w3 * 0.35), 0.0, 1.0), 2.4);

      vec3 col = mix(uPrimary, uSecondary, 0.35 + 0.45 * filament);
      col += uSilver * pow(filament, 3.0) * (0.45 + 0.35 * uPulse);
      col *= (0.85 + 0.65 * fresnel + 0.25 * uPulse);

      float alpha = clamp(0.42 + filament * 0.46 + fresnel * 0.28, 0.0, 0.96);
      gl_FragColor = vec4(col, alpha);
    }
  `;

  const HERO_PARTICLE_VERT = /* glsl */ `
    attribute float aLane;
    attribute float aOffset;
    attribute float aRadius;
    attribute float aSpeed;
    attribute float aSteal;

    uniform float uTime;
    uniform float uPixelRatio;

    varying float vAlpha;
    varying float vSteal;
    varying float vCoreHot;

    void main() {
      float t = fract(aOffset + uTime * aSpeed);
      float laneAngle = (aLane / 16.0) * 6.2831853;

      vec3 pos;
      float alpha = 1.0;
      float coreHot = 0.0;

      if (t < 0.78) {
        // Accelerating 16-lane velocity tunnel converging into the obsidian prism
        float k = t / 0.78;
        float accel = k * k;
        float r = mix(3.45, 0.28, pow(k, 1.35)) + aRadius * (1.0 - k * 0.75);
        float twist = laneAngle + (1.0 - k) * 0.75 + uTime * 0.16;
        float z = mix(-10.5, 0.0, accel);
        pos = vec3(cos(twist) * r, sin(twist) * r * 0.82, z);
        alpha = smoothstep(0.0, 0.14, k) * (0.42 + 0.58 * k);
        coreHot = smoothstep(0.58, 0.78, t);
      } else {
        // Unified output beam shooting forward from prism apex
        float k = (t - 0.78) / 0.22;
        float r = (0.06 + aRadius * 0.18) * (1.0 + k * 0.65);
        float angle = laneAngle + k * 2.2;
        pos = vec3(cos(angle) * r, sin(angle) * r, mix(0.05, 4.4, k));
        alpha = (1.0 - smoothstep(0.55, 1.0, k)) * 0.95;
        coreHot = 1.0 - k * 0.5;
      }

      vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
      gl_Position = projectionMatrix * mvPosition;
      float size = mix(17.0, 30.0, coreHot) * uPixelRatio / max(-mvPosition.z, 1.2);
      gl_PointSize = clamp(size, 2.2, 20.0);

      vAlpha = alpha;
      vSteal = aSteal;
      vCoreHot = coreHot;
    }
  `;

  const SOFT_PARTICLE_FRAG = /* glsl */ `
    uniform vec3 uCyan;
    uniform vec3 uEmerald;
    uniform vec3 uSilver;

    varying float vAlpha;
    varying float vSteal;
    varying float vCoreHot;

    void main() {
      vec2 uv = gl_PointCoord - vec2(0.5);
      float d = length(uv);
      if (d > 0.5) discard;

      float core = smoothstep(0.5, 0.06, d);
      float glow = pow(core, 1.85);
      vec3 baseCol = mix(uCyan, uEmerald, vSteal);
      vec3 col = mix(baseCol, uSilver, vCoreHot * 0.52 + pow(core, 4.0) * 0.45);
      gl_FragColor = vec4(col, glow * vAlpha);
    }
  `;

  const FLOW_PARTICLE_VERT = /* glsl */ `
    attribute float aLane;
    attribute float aOffset;
    attribute float aSpeedMul;
    attribute float aSteal;
    attribute float aJitter;

    uniform float uFlowPhase;
    uniform float uActiveLanes;
    uniform float uAperture;
    uniform float uSurge;
    uniform float uPixelRatio;

    varying float vAlpha;
    varying float vSteal;
    varying float vPinch;

    void main() {
      float t = fract(aOffset + uFlowPhase * aSpeedMul);
      float x = mix(-5.2, 5.2, t);

      // 16 lanes distributed across a sleek curved 2-row conduit array
      float row = floor(aLane / 8.0);
      float colIdx = mod(aLane, 8.0) - 3.5;
      float baseY = (row == 0.0 ? 0.52 : -0.52) + aJitter * 0.06;
      float baseZ = colIdx * 0.36;

      // Physically pinch streams through the central throttle turbine iris at x = 0
      float pinchZone = exp(-x * x * 0.58);
      float radialScale = mix(1.0, 0.24 + 0.68 * uAperture, pinchZone);
      float y = baseY * radialScale;
      float z = baseZ * radialScale;

      // Active lane mask: exact 0..15 center-out symmetry (6 HLS, 8 YouTube, 16 ZIP)
      float colRaw = mod(aLane, 8.0);
      float colRank = floor(abs(colRaw - 3.5));
      float laneOrder = colRank * 4.0 + row * 2.0 + step(4.0, colRaw);
      float laneActive = 1.0 - smoothstep(uActiveLanes - 0.6, uActiveLanes + 0.1, laneOrder);

      // Edge fade
      float edgeFade = smoothstep(0.0, 0.09, t) * (1.0 - smoothstep(0.91, 1.0, t));

      vec4 mvPosition = modelViewMatrix * vec4(x, y, z, 1.0);
      gl_Position = projectionMatrix * mvPosition;
      float pt = mix(18.0, 30.0, pinchZone) * (1.0 + uSurge * 0.42) * uPixelRatio / max(-mvPosition.z, 1.4);
      gl_PointSize = clamp(pt, 2.4, 24.0);

      vAlpha = edgeFade * laneActive * (0.58 + 0.42 * pinchZone);
      vSteal = aSteal;
      vPinch = pinchZone;
    }
  `;

  const FLOW_PARTICLE_FRAG = /* glsl */ `
    uniform vec3 uCyan;
    uniform vec3 uEmerald;
    uniform vec3 uAmber;
    uniform vec3 uSilver;
    uniform float uThrottleMix;
    uniform float uPausedMix;
    uniform float uSurge;

    varying float vAlpha;
    varying float vSteal;
    varying float vPinch;

    void main() {
      if (vAlpha <= 0.01) discard;
      vec2 uv = gl_PointCoord - vec2(0.5);
      float d = length(uv);
      if (d > 0.5) discard;

      float core = smoothstep(0.5, 0.05, d);
      float glow = pow(core, 1.75);

      vec3 activeCol = mix(uCyan, uEmerald, vSteal);
      vec3 throttledCol = mix(activeCol, uAmber, uThrottleMix * (0.45 + 0.45 * vPinch));
      vec3 finalCol = mix(throttledCol, vec3(0.55, 0.60, 0.68), uPausedMix * 0.65);
      finalCol = mix(finalCol, uSilver, pow(core, 4.0) * 0.45 + uSurge * 0.36);

      gl_FragColor = vec4(finalCol, clamp(glow * vAlpha * (1.0 + uSurge * 0.45), 0.0, 1.0));
    }
  `;

  const LAYER_GLASS_FRAG = /* glsl */ `
    uniform vec3 uAccent;
    uniform float uFocus;
    uniform float uTime;

    varying vec3 vWorldPos;
    varying vec3 vWorldNormal;
    varying vec3 vLocalPos;

    void main() {
      vec3 N = normalize(vWorldNormal);
      vec3 V = normalize(cameraPosition - vWorldPos);
      float ndotv = max(dot(N, V), 0.0);
      float fresnel = pow(1.0 - ndotv, 2.4);

      vec3 L = normalize(vec3(3.0, 5.0, 4.0));
      vec3 H = normalize(L + V);
      float spec = pow(max(dot(N, H), 0.0), 64.0);

      float scan = 0.5 + 0.5 * sin(vLocalPos.x * 6.0 - uTime * 2.0);
      vec3 base = vec3(0.035, 0.05, 0.08);
      vec3 col = base + uAccent * (fresnel * (0.55 + 0.75 * uFocus) + scan * 0.08 * uFocus);
      col += vec3(0.95, 0.97, 1.0) * spec * (0.45 + 0.4 * uFocus);

      float alpha = clamp(0.42 + fresnel * 0.45 + uFocus * 0.14, 0.0, 0.92);
      gl_FragColor = vec4(col, alpha);
    }
  `;

  function createRenderer(canvas) {
    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance'
    });
    renderer.setPixelRatio(maxDpr());
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    return renderer;
  }

  function markFallback(stageEl) {
    if (!stageEl) return;
    stageEl.classList.remove('is-ready');
    stageEl.classList.add('is-fallback');
  }

  function markReady(stageEl) {
    if (!stageEl) return;
    stageEl.classList.remove('is-fallback');
    stageEl.classList.add('is-ready');
  }

  // Managed scene lifecycle (IntersectionObserver + ResizeObserver + reduced-motion)
  function createSceneController(stageEl, canvas, onResize, onFrame) {
    let visible = !('IntersectionObserver' in window);
    let rafId = 0;
    let lastTs = 0;
    let disposed = false;

    function resizeNow() {
      if (disposed) return;
      const rect = stageEl.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      onResize(w, h, maxDpr());
    }

    function renderOnce() {
      if (disposed) return;
      onFrame(0, performance.now() * 0.001, true);
    }

    function loop(ts) {
      if (disposed) return;
      if (!lastTs) lastTs = ts;
      const dt = Math.min(0.05, (ts - lastTs) / 1000);
      lastTs = ts;
      onFrame(dt, ts * 0.001, false);
      rafId = requestAnimationFrame(loop);
    }

    function sync() {
      cancelAnimationFrame(rafId);
      rafId = 0;
      lastTs = 0;
      if (disposed) return;
      if (reducedMotionQuery.matches) {
        renderOnce();
        return;
      }
      if (!visible || document.hidden) return;
      rafId = requestAnimationFrame(loop);
    }

    resizeNow();
    renderOnce();

    let ro = null;
    if ('ResizeObserver' in window) {
      ro = new ResizeObserver(() => {
        resizeNow();
        if (reducedMotionQuery.matches || !rafId) renderOnce();
      });
      ro.observe(stageEl);
    } else {
      window.addEventListener('resize', resizeNow, { passive: true });
    }

    let io = null;
    if ('IntersectionObserver' in window) {
      io = new IntersectionObserver(
        ([entry]) => {
          visible = Boolean(entry && entry.isIntersecting);
          sync();
        },
        { threshold: 0.04 }
      );
      io.observe(stageEl);
    }

    const onVis = () => sync();
    const onMotion = () => sync();
    document.addEventListener('visibilitychange', onVis);
    reducedMotionQuery.addEventListener('change', onMotion);

    canvas.addEventListener('webglcontextlost', e => {
      e.preventDefault();
      cancelAnimationFrame(rafId);
      markFallback(stageEl);
    });

    sync();

    return {
      renderOnce,
      sync,
      isRunning: () => rafId !== 0,
      dispose() {
        disposed = true;
        cancelAnimationFrame(rafId);
        if (ro) ro.disconnect();
        if (io) io.disconnect();
        document.removeEventListener('visibilitychange', onVis);
        reducedMotionQuery.removeEventListener('change', onMotion);
      }
    };
  }

  // ===========================================================================
  // SCENE 1: 3D HERO KINETIC PRISM & MULTI-THREAD VELOCITY TUNNEL
  // ===========================================================================
  function initHeroScene() {
    const canvas = document.querySelector('#hero-3d-canvas');
    const stageEl = document.querySelector('#hero-3d-stage');
    if (!canvas || !stageEl) return null;

    let renderer;
    try {
      renderer = createRenderer(canvas);
    } catch {
      markFallback(stageEl);
      return null;
    }

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 80);
    camera.position.set(0, 0.25, 8.35);
    let heroBaseZ = 8.35;

    // Studio industrial lighting rig
    scene.add(new THREE.AmbientLight(0x9fb3cc, 0.45));
    const keyLight = new THREE.DirectionalLight(0xf4f8ff, 2.4);
    keyLight.position.set(4.5, 6.0, 5.5);
    scene.add(keyLight);

    const cyanRim = new THREE.PointLight(COL.cyan, 14, 18, 1.5);
    cyanRim.position.set(-4.2, 1.8, 3.2);
    scene.add(cyanRim);

    const emeraldRim = new THREE.PointLight(COL.emerald, 10, 16, 1.5);
    emeraldRim.position.set(3.8, -2.6, 2.4);
    scene.add(emeraldRim);

    // Root rig for user drag orbit & parallax
    const rig = new THREE.Group();
    scene.add(rig);

    // 1. Faceted Obsidian Crystal Prism (non-indexed for razor-sharp facets)
    const prismGroup = new THREE.Group();
    rig.add(prismGroup);

    const rawPrismGeo = new THREE.OctahedronGeometry(1.36, 0);
    rawPrismGeo.scale(0.95, 1.38, 0.95);
    const prismGeo = rawPrismGeo.index ? rawPrismGeo.toNonIndexed() : rawPrismGeo;
    prismGeo.computeVertexNormals();
    if (prismGeo !== rawPrismGeo) rawPrismGeo.dispose();

    const prismUniforms = {
      uTime: { value: 0 },
      uPulse: { value: 0 },
      uCyan: { value: new THREE.Color(COL.cyan) },
      uEmerald: { value: new THREE.Color(COL.emerald) },
      uSilver: { value: new THREE.Color(COL.silver) }
    };

    const prismMat = new THREE.ShaderMaterial({
      vertexShader: PRISM_VERT,
      fragmentShader: PRISM_FRAG,
      uniforms: prismUniforms,
      transparent: true,
      side: THREE.DoubleSide
    });
    const prismMesh = new THREE.Mesh(prismGeo, prismMat);
    prismGroup.add(prismMesh);

    // Machined facet seam highlights
    const prismEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(prismGeo, 12),
      new THREE.LineBasicMaterial({ color: COL.cyan, transparent: true, opacity: 0.58 })
    );
    prismEdges.scale.setScalar(1.004);
    prismGroup.add(prismEdges);

    // Inner counter-rotating volumetric caustic energy core
    const innerCoreGeo = new THREE.OctahedronGeometry(0.56, 0);
    innerCoreGeo.scale(0.9, 1.32, 0.9);
    const innerCoreMat = new THREE.MeshBasicMaterial({
      color: COL.cyan,
      wireframe: true,
      transparent: true,
      opacity: 0.55
    });
    const innerCore = new THREE.Mesh(innerCoreGeo, innerCoreMat);
    prismGroup.add(innerCore);

    const coreUniforms = {
      uTime: { value: 1.4 },
      uPulse: { value: 0.5 },
      uPrimary: { value: new THREE.Color(COL.cyan) },
      uSecondary: { value: new THREE.Color(COL.emerald) },
      uSilver: { value: new THREE.Color(COL.silver) }
    };
    const coreCausticMat = new THREE.ShaderMaterial({
      vertexShader: CORE_CAUSTIC_VERT,
      fragmentShader: CORE_CAUSTIC_FRAG,
      uniforms: coreUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    const coreGlowMesh = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.42, 3),
      coreCausticMat
    );
    prismGroup.add(coreGlowMesh);

    const coreAuraMesh = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.68, 2),
      coreCausticMat
    );
    coreAuraMesh.scale.set(0.86, 1.24, 0.86);
    prismGroup.add(coreAuraMesh);

    // 2. Precision-machined counter-rotating dark titanium gimbal rings
    const titaniumMat = new THREE.MeshStandardMaterial({
      color: COL.titanium,
      metalness: 0.92,
      roughness: 0.24
    });
    const titaniumDarkMat = new THREE.MeshStandardMaterial({
      color: 0x101621,
      metalness: 0.88,
      roughness: 0.32
    });
    const cyanInlayMat = new THREE.MeshBasicMaterial({
      color: COL.cyan,
      transparent: true,
      opacity: 0.82
    });
    const emeraldInlayMat = new THREE.MeshBasicMaterial({
      color: COL.emerald,
      transparent: true,
      opacity: 0.85
    });

    // Outer 16-lane precision ring
    const outerRingGroup = new THREE.Group();
    outerRingGroup.rotation.set(0.42, -0.25, 0.14);
    rig.add(outerRingGroup);

    outerRingGroup.add(new THREE.Mesh(new THREE.TorusGeometry(2.26, 0.055, 16, 96), titaniumMat));
    outerRingGroup.add(new THREE.Mesh(new THREE.TorusGeometry(2.18, 0.011, 8, 96), cyanInlayMat));

    // 16 radial precision calibration ticks around outer ring
    const tickGeo = new THREE.BoxGeometry(0.14, 0.036, 0.075);
    const tickMesh = new THREE.InstancedMesh(tickGeo, titaniumMat, 16);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < 16; i++) {
      const ang = (i / 16) * Math.PI * 2;
      dummy.position.set(Math.cos(ang) * 2.34, Math.sin(ang) * 2.34, 0);
      dummy.rotation.set(0, 0, ang);
      dummy.updateMatrix();
      tickMesh.setMatrixAt(i, dummy.matrix);
    }
    outerRingGroup.add(tickMesh);

    // Mid gyro ring
    const midRingGroup = new THREE.Group();
    midRingGroup.rotation.set(-0.68, 0.52, -0.3);
    rig.add(midRingGroup);
    midRingGroup.add(new THREE.Mesh(new THREE.TorusGeometry(1.82, 0.042, 16, 84), titaniumDarkMat));
    midRingGroup.add(new THREE.Mesh(new THREE.TorusGeometry(1.86, 0.009, 8, 84), cyanInlayMat));

    // Inner work-stealing orbital ring with 3 emerald nodes
    const innerRingGroup = new THREE.Group();
    innerRingGroup.rotation.set(1.12, -0.35, 0.55);
    rig.add(innerRingGroup);
    innerRingGroup.add(new THREE.Mesh(new THREE.TorusGeometry(1.48, 0.014, 10, 72), emeraldInlayMat));
    const nodeGeo = new THREE.SphereGeometry(0.052, 12, 12);
    for (let i = 0; i < 3; i++) {
      const ang = (i / 3) * Math.PI * 2;
      const node = new THREE.Mesh(nodeGeo, emeraldInlayMat);
      node.position.set(Math.cos(ang) * 1.48, Math.sin(ang) * 1.48, 0);
      innerRingGroup.add(node);
    }

    // 3. Faint 16-lane velocity tunnel guide rails (reads crisply even in static reduced-motion frame)
    const railsGroup = new THREE.Group();
    rig.add(railsGroup);
    const stealLanes = new Set([2, 7, 13]);
    const heroRailMats = [];
    for (let lane = 0; lane < 16; lane++) {
      const pts = [];
      const laneAngle = (lane / 16) * Math.PI * 2;
      for (let s = 0; s <= 24; s++) {
        const k = s / 24;
        const r = lerp(3.45, 0.28, Math.pow(k, 1.35));
        const twist = laneAngle + (1 - k) * 0.75;
        const z = lerp(-10.5, 0.0, k * k);
        pts.push(new THREE.Vector3(Math.cos(twist) * r, Math.sin(twist) * r * 0.82, z));
      }
      const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
      const isSteal = stealLanes.has(lane);
      const lineMat = new THREE.LineBasicMaterial({
        color: isSteal ? COL.emerald : COL.cyan,
        transparent: true,
        opacity: isSteal ? 0.22 : 0.12
      });
      heroRailMats.push({ mat: lineMat, isSteal });
      railsGroup.add(new THREE.Line(lineGeo, lineMat));
    }

    // 4. 1,440 GPU-driven glowing multi-threaded stream particles (16 lanes x 90)
    const PARTICLE_COUNT = 1440;
    const positions = new Float32Array(PARTICLE_COUNT * 3);
    const aLane = new Float32Array(PARTICLE_COUNT);
    const aOffset = new Float32Array(PARTICLE_COUNT);
    const aRadius = new Float32Array(PARTICLE_COUNT);
    const aSpeed = new Float32Array(PARTICLE_COUNT);
    const aSteal = new Float32Array(PARTICLE_COUNT);

    // Deterministic seeded PRNG for crisp consistent distribution
    let seed = 133742;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const lane = i % 16;
      aLane[i] = lane;
      aOffset[i] = rand();
      aRadius[i] = (rand() - 0.5) * 0.24;
      aSpeed[i] = 0.22 + rand() * 0.14;
      aSteal[i] = stealLanes.has(lane) ? 1.0 : 0.0;
    }

    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    pGeo.setAttribute('aLane', new THREE.BufferAttribute(aLane, 1));
    pGeo.setAttribute('aOffset', new THREE.BufferAttribute(aOffset, 1));
    pGeo.setAttribute('aRadius', new THREE.BufferAttribute(aRadius, 1));
    pGeo.setAttribute('aSpeed', new THREE.BufferAttribute(aSpeed, 1));
    pGeo.setAttribute('aSteal', new THREE.BufferAttribute(aSteal, 1));
    pGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, -2), 14);

    const pUniforms = {
      uTime: { value: 1.4 },
      uPixelRatio: { value: maxDpr() },
      uCyan: { value: new THREE.Color(COL.cyan) },
      uEmerald: { value: new THREE.Color(COL.emerald) },
      uSilver: { value: new THREE.Color(COL.silver) }
    };

    const pMat = new THREE.ShaderMaterial({
      vertexShader: HERO_PARTICLE_VERT,
      fragmentShader: SOFT_PARTICLE_FRAG,
      uniforms: pUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });

    const particles = new THREE.Points(pGeo, pMat);
    particles.frustumCulled = false;
    rig.add(particles);

    // Hero 3D Accent Profiles (Cyan Velocity / Emerald Stealth / Amber Thermal)
    const HERO_PALETTES = {
      cyan: { primary: new THREE.Color(COL.cyan), secondary: new THREE.Color(COL.emerald) },
      emerald: { primary: new THREE.Color(COL.emerald), secondary: new THREE.Color(COL.cyan) },
      amber: { primary: new THREE.Color(COL.amber), secondary: new THREE.Color(COL.cyan) }
    };
    let activePalette = 'cyan';
    const curPrimary = HERO_PALETTES.cyan.primary.clone();
    const curSecondary = HERO_PALETTES.cyan.secondary.clone();
    const paletteBtns = [...document.querySelectorAll('.palette-btn[data-hero-palette]')];

    function setHeroPalette(name) {
      if (!HERO_PALETTES[name]) return;
      activePalette = name;
      stageEl.dataset.palette = name;
      for (const btn of paletteBtns) {
        const active = btn.dataset.heroPalette === name;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
      if (reducedMotionQuery.matches) controller.renderOnce();
    }

    for (const btn of paletteBtns) {
      btn.addEventListener('click', () => setHeroPalette(btn.dataset.heroPalette));
    }

    // Interaction state: drag orbit + hover parallax + spring-damped scroll choreography
    const heroSectionEl = stageEl.closest('.hero');
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let targetRotY = -0.26;
    let targetRotX = 0.12;
    let currentRotY = targetRotY;
    let currentRotX = targetRotX;
    let hoverX = 0;
    let hoverY = 0;
    let simTime = 1.4;
    let scrollTarget = 0;
    let scrollSpring = 0;
    let scrollVel = 0;

    function updateScrollTarget() {
      const span = heroSectionEl ? Math.max(460, heroSectionEl.offsetHeight * 0.92) : 640;
      scrollTarget = clamp(window.scrollY / span, 0, 1);
    }
    updateScrollTarget();
    window.addEventListener('scroll', updateScrollTarget, { passive: true });

    canvas.addEventListener('pointerdown', e => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      stageEl.classList.add('is-dragging');
      if (canvas.setPointerCapture) {
        try { canvas.setPointerCapture(e.pointerId); } catch {}
      }
    });

    window.addEventListener('pointermove', e => {
      if (dragging) {
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;
        targetRotY += dx * 0.0085;
        targetRotX = clamp(targetRotX + dy * 0.0065, -0.85, 0.85);
        if (reducedMotionQuery.matches) controller.renderOnce();
        return;
      }
      const rect = stageEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && e.clientY >= rect.top && e.clientY <= rect.bottom) {
        hoverX = clamp(((e.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
        hoverY = clamp(((e.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
      }
    }, { passive: true });

    const endDrag = () => {
      dragging = false;
      stageEl.classList.remove('is-dragging');
    };
    window.addEventListener('pointerup', endDrag, { passive: true });
    window.addEventListener('pointercancel', endDrag, { passive: true });

    const resetBtn = document.querySelector('#hero-3d-reset');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        targetRotY = -0.26;
        targetRotX = 0.12;
        if (reducedMotionQuery.matches) controller.renderOnce();
      });
    }

    const controller = createSceneController(
      stageEl,
      canvas,
      (w, h, dpr) => {
        renderer.setPixelRatio(dpr);
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        heroBaseZ = w / h < 1.15 ? 9.4 : 8.35;
        pUniforms.uPixelRatio.value = dpr;
      },
      (dt, _now, isStatic) => {
        if (!isStatic) simTime += dt;
        const motionAllowed = !isStatic && !reducedMotionQuery.matches;

        // Velvety critically-damped spring scroll choreography (respects prefers-reduced-motion)
        if (motionAllowed) {
          const stiffness = 28;
          const damping = 10.5;
          const acc = (scrollTarget - scrollSpring) * stiffness - scrollVel * damping;
          scrollVel += acc * dt;
          scrollSpring = clamp(scrollSpring + scrollVel * dt, 0, 1);
        } else {
          scrollSpring = 0;
          scrollVel = 0;
        }

        // Smooth accent palette morphing across prism, caustic core, rings, lights & particles
        const pal = HERO_PALETTES[activePalette] || HERO_PALETTES.cyan;
        const colorEase = isStatic ? 1 : 1 - Math.exp(-dt * 6.5);
        curPrimary.lerp(pal.primary, colorEase);
        curSecondary.lerp(pal.secondary, colorEase);

        prismUniforms.uCyan.value.copy(curPrimary);
        prismUniforms.uEmerald.value.copy(curSecondary);
        coreUniforms.uPrimary.value.copy(curPrimary);
        coreUniforms.uSecondary.value.copy(curSecondary);
        pUniforms.uCyan.value.copy(curPrimary);
        pUniforms.uEmerald.value.copy(curSecondary);
        prismEdges.material.color.copy(curPrimary);
        innerCoreMat.color.copy(curPrimary);
        cyanInlayMat.color.copy(curPrimary);
        emeraldInlayMat.color.copy(curSecondary);
        cyanRim.color.copy(curPrimary);
        emeraldRim.color.copy(curSecondary);
        for (let i = 0; i < heroRailMats.length; i++) {
          heroRailMats[i].mat.color.copy(heroRailMats[i].isSteal ? curSecondary : curPrimary);
        }

        // Smooth inertia damping
        const ease = isStatic ? 1 : 1 - Math.exp(-dt * 7.5);
        currentRotY = lerp(currentRotY, targetRotY + hoverX * 0.16 + scrollSpring * 0.52, ease);
        currentRotX = lerp(currentRotX, targetRotX + hoverY * 0.11 + scrollSpring * 0.24, ease);

        rig.rotation.y = currentRotY;
        rig.rotation.x = currentRotX;

        // Kinetic prism & counter-rotating titanium rings (open gracefully during scroll)
        const pulse = 0.5 + 0.5 * Math.sin(simTime * 2.1);
        prismGroup.rotation.y = simTime * 0.34;
        prismGroup.rotation.z = Math.sin(simTime * 0.55) * 0.08;
        innerCore.rotation.y = -simTime * 0.85;
        innerCore.rotation.x = simTime * 0.42;
        coreGlowMesh.rotation.y = simTime * 0.62;
        coreGlowMesh.scale.setScalar(0.92 + 0.16 * Math.sin(simTime * 2.4) + scrollSpring * 0.14);
        coreAuraMesh.rotation.y = -simTime * 0.38;

        outerRingGroup.rotation.z = 0.14 + simTime * 0.24;
        outerRingGroup.rotation.x = 0.42 + scrollSpring * 0.36;
        outerRingGroup.scale.setScalar(1 + scrollSpring * 0.08);
        midRingGroup.rotation.z = -0.3 - simTime * 0.42;
        midRingGroup.rotation.y = 0.52 + Math.sin(simTime * 0.35) * 0.14 + scrollSpring * 0.42;
        innerRingGroup.rotation.z = 0.55 + simTime * 0.68;

        // Choreographed camera arc & depth glide
        const goalCamX = Math.sin(scrollSpring * 1.15) * 1.35;
        const goalCamY = 0.25 + scrollSpring * 0.48;
        const goalCamZ = heroBaseZ - scrollSpring * 1.55;
        camera.position.x = lerp(camera.position.x, goalCamX, ease);
        camera.position.y = lerp(camera.position.y, goalCamY, ease);
        camera.position.z = lerp(camera.position.z, goalCamZ, ease);
        camera.lookAt(0, scrollSpring * 0.12, 0);

        prismUniforms.uTime.value = simTime;
        prismUniforms.uPulse.value = pulse;
        coreUniforms.uTime.value = simTime;
        coreUniforms.uPulse.value = pulse;
        pUniforms.uTime.value = simTime;

        renderer.render(scene, camera);
      }
    );

    markReady(stageEl);
    return {
      controller,
      particleCount: PARTICLE_COUNT,
      setPalette: setHeroPalette,
      getPalette: () => activePalette
    };
  }

  // ===========================================================================
  // SCENE 2: LIVE SPEED-LIMITER COUPLED 3D FLOW ENGINE
  // ===========================================================================
  function initSimFlowScene() {
    const canvas = document.querySelector('#sim-3d-canvas');
    const stageEl = document.querySelector('#sim-3d-stage');
    if (!canvas || !stageEl) return null;

    let renderer;
    try {
      renderer = createRenderer(canvas);
    } catch {
      markFallback(stageEl);
      return null;
    }

    const rpmEl = document.querySelector('#sim-3d-rpm');
    const irisEl = document.querySelector('#sim-3d-iris');
    const stateDotEl = document.querySelector('#sim-3d-dot');
    const stateLabelEl = document.querySelector('#sim-3d-status');

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(35, 2.6, 0.1, 60);
    // 3/4 industrial oblique angle so circular throttle turbine & articulated iris aperture read dramatically
    camera.position.set(3.45, 2.15, 6.15);
    camera.lookAt(-0.15, 0, 0);

    scene.add(new THREE.AmbientLight(0x9fb3cc, 0.55));
    const topLight = new THREE.DirectionalLight(0xf4f8ff, 2.3);
    topLight.position.set(2.5, 6.5, 4.5);
    scene.add(topLight);

    const turbineLight = new THREE.PointLight(COL.cyan, 12, 12, 1.5);
    turbineLight.position.set(0, 0.4, 2.2);
    scene.add(turbineLight);

    const rig = new THREE.Group();
    scene.add(rig);

    const titaniumMat = new THREE.MeshStandardMaterial({
      color: COL.titanium,
      metalness: 0.9,
      roughness: 0.25
    });
    const chassisMat = new THREE.MeshStandardMaterial({
      color: 0x0d121b,
      metalness: 0.85,
      roughness: 0.35
    });

    // 16 horizontal conduit rails (2 tiers x 8)
    const railMeshes = [];
    const railGeo = new THREE.CylinderGeometry(0.015, 0.015, 10.4, 8);
    railGeo.rotateZ(Math.PI * 0.5);

    for (let i = 0; i < 16; i++) {
      const row = Math.floor(i / 8);
      const colRaw = i % 8;
      const col = colRaw - 3.5;
      const laneOrder = Math.floor(Math.abs(col)) * 4 + row * 2 + (colRaw >= 4 ? 1 : 0);
      const mat = new THREE.MeshBasicMaterial({
        color: COL.cyan,
        transparent: true,
        opacity: 0.26
      });
      const rail = new THREE.Mesh(railGeo, mat);
      rail.position.set(0, row === 0 ? 0.52 : -0.52, col * 0.36);
      rig.add(rail);
      railMeshes.push({ mesh: rail, mat, laneOrder });
    }

    // Conduit end manifolds (left intake + right output)
    const manifoldGeo = new THREE.BoxGeometry(0.24, 1.72, 3.25);
    const leftManifold = new THREE.Mesh(manifoldGeo, chassisMat);
    leftManifold.position.set(-5.15, 0, 0);
    rig.add(leftManifold);

    const rightManifold = new THREE.Mesh(manifoldGeo, chassisMat);
    rightManifold.position.set(5.15, 0, 0);
    rig.add(rightManifold);

    // Central Throttle Turbine & Articulated Iris Assembly (x = 0)
    const turbineHousing = new THREE.Group();
    rig.add(turbineHousing);

    const statorRing = new THREE.Mesh(new THREE.TorusGeometry(1.62, 0.095, 16, 72), titaniumMat);
    statorRing.rotation.y = Math.PI * 0.5;
    turbineHousing.add(statorRing);

    const energyRingMat = new THREE.MeshBasicMaterial({
      color: COL.cyan,
      transparent: true,
      opacity: 0.9
    });
    const energyRing = new THREE.Mesh(new THREE.TorusGeometry(1.48, 0.024, 12, 72), energyRingMat);
    energyRing.rotation.y = Math.PI * 0.5;
    turbineHousing.add(energyRing);

    // Rotating 12-blade turbine rotor
    const rotorGroup = new THREE.Group();
    turbineHousing.add(rotorGroup);
    const bladeGeo = new THREE.BoxGeometry(0.18, 0.58, 0.045);
    for (let i = 0; i < 12; i++) {
      const ang = (i / 12) * Math.PI * 2;
      const blade = new THREE.Mesh(bladeGeo, titaniumMat);
      blade.position.set(0, Math.cos(ang) * 1.18, Math.sin(ang) * 1.18);
      blade.rotation.x = ang;
      blade.rotation.y = 0.38;
      rotorGroup.add(blade);
    }

    // 8 Articulated Throttle Iris Leaves (physically constrict when speed cap is lowered!)
    const irisLeaves = [];
    const leafGeo = new THREE.BoxGeometry(0.06, 0.42, 0.24);
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2;
      const leaf = new THREE.Mesh(leafGeo, titaniumMat);
      turbineHousing.add(leaf);
      irisLeaves.push({ mesh: leaf, ang });
    }

    // Inner iris glowing choke ring (scales with aperture)
    const chokeRingMat = new THREE.MeshBasicMaterial({
      color: COL.cyan,
      transparent: true,
      opacity: 0.78
    });
    const chokeRing = new THREE.Mesh(new THREE.TorusGeometry(1.0, 0.018, 10, 64), chokeRingMat);
    chokeRing.rotation.y = Math.PI * 0.5;
    turbineHousing.add(chokeRing);

    // 960 GPU Stream Particles flowing through the 16 conduit lanes
    const FLOW_PARTICLES = 960;
    const positions = new Float32Array(FLOW_PARTICLES * 3);
    const aLane = new Float32Array(FLOW_PARTICLES);
    const aOffset = new Float32Array(FLOW_PARTICLES);
    const aSpeedMul = new Float32Array(FLOW_PARTICLES);
    const aSteal = new Float32Array(FLOW_PARTICLES);
    const aJitter = new Float32Array(FLOW_PARTICLES);

    let seed = 882104;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    for (let i = 0; i < FLOW_PARTICLES; i++) {
      const lane = i % 16;
      aLane[i] = lane;
      aOffset[i] = rand();
      aSpeedMul[i] = 0.86 + rand() * 0.32;
      aSteal[i] = (lane === 2 || lane === 7 || lane === 13) ? 1.0 : 0.0;
      aJitter[i] = (rand() - 0.5) * 2.0;
    }

    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    pGeo.setAttribute('aLane', new THREE.BufferAttribute(aLane, 1));
    pGeo.setAttribute('aOffset', new THREE.BufferAttribute(aOffset, 1));
    pGeo.setAttribute('aSpeedMul', new THREE.BufferAttribute(aSpeedMul, 1));
    pGeo.setAttribute('aSteal', new THREE.BufferAttribute(aSteal, 1));
    pGeo.setAttribute('aJitter', new THREE.BufferAttribute(aJitter, 1));
    pGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 8);

    const pUniforms = {
      uFlowPhase: { value: 0.4 },
      uActiveLanes: { value: 16.0 },
      uAperture: { value: 1.0 },
      uSurge: { value: 0.0 },
      uPixelRatio: { value: maxDpr() },
      uCyan: { value: new THREE.Color(COL.cyan) },
      uEmerald: { value: new THREE.Color(COL.emerald) },
      uAmber: { value: new THREE.Color(COL.amber) },
      uSilver: { value: new THREE.Color(COL.silver) },
      uThrottleMix: { value: 0.0 },
      uPausedMix: { value: 0.0 }
    };

    const pMat = new THREE.ShaderMaterial({
      vertexShader: FLOW_PARTICLE_VERT,
      fragmentShader: FLOW_PARTICLE_FRAG,
      uniforms: pUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });

    const flowPoints = new THREE.Points(pGeo, pMat);
    flowPoints.frustumCulled = false;
    rig.add(flowPoints);

    // Coupled simulation targets from app.js
    const simTarget = {
      profileKey: 'zip',
      lanes: 16,
      stealLanes: [2, 7, 13],
      capKbps: 0,
      speedMBs: 48.2,
      paused: false
    };

    // Smoothed physical state
    let curSpeed = 48.2;
    let curLanes = 16;
    let curAperture = 1.0;
    let curThrottleMix = 0.0;
    let curPausedMix = 0.0;
    let surgeEnergy = 0.0;
    let flowPhase = 0.4;
    let rotorAngle = 0;
    let hoverX = 0;
    let hoverY = 0;
    let hudTimer = 0;

    const tmpColor = new THREE.Color();
    const cyanColor = new THREE.Color(COL.cyan);
    const emeraldColor = new THREE.Color(COL.emerald);
    const amberColor = new THREE.Color(COL.amber);
    const pausedColor = new THREE.Color(0x6b7485);

    function targetApertureForCap(capKbps) {
      if (capKbps <= 0) return 1.0;
      if (capKbps >= 5000) return 0.64;
      if (capKbps >= 2000) return 0.42;
      return 0.24;
    }

    function targetThrottleMixForCap(capKbps) {
      if (capKbps <= 0) return 0.0;
      if (capKbps >= 5000) return 0.45;
      if (capKbps >= 2000) return 0.78;
      return 1.0;
    }

    function laneOrderFor(lane) {
      const row = Math.floor(lane / 8);
      const colRaw = lane % 8;
      return Math.floor(Math.abs(colRaw - 3.5)) * 4 + row * 2 + (colRaw >= 4 ? 1 : 0);
    }

    function updateStealAttribute(stealList) {
      const set = new Set(stealList || []);
      const attr = pGeo.getAttribute('aSteal');
      for (let i = 0; i < FLOW_PARTICLES; i++) {
        attr.array[i] = set.has(laneOrderFor(i % 16)) ? 1.0 : 0.0;
      }
      attr.needsUpdate = true;
    }

    function updateSimHud() {
      const surgeBoost = 1 + surgeEnergy * 0.55;
      const rpm = simTarget.paused ? 0 : Math.round(curSpeed * 58 * surgeBoost);
      const irisPct = Math.round(curAperture * 100);
      if (rpmEl) rpmEl.textContent = rpm + ' RPM';
      if (irisEl) irisEl.textContent = irisPct + '%';
      if (stateDotEl) {
        stateDotEl.dataset.state = simTarget.paused
          ? 'paused'
          : simTarget.capKbps > 0
            ? 'throttled'
            : 'active';
      }
      if (stateLabelEl) {
        if (simTarget.paused) {
          stateLabelEl.textContent = currentLangEn ? 'FROZEN' : 'DURAKLATILDI';
        } else if (surgeEnergy > 0.22) {
          stateLabelEl.textContent = currentLangEn ? 'SNIFF SURGE' : 'HIZ PATLAMASI';
        } else if (simTarget.capKbps > 0) {
          stateLabelEl.textContent = currentLangEn ? 'THROTTLED' : 'KISITLANDI';
        } else {
          stateLabelEl.textContent = currentLangEn ? 'FULL FLOW' : 'TAM AKIŞ';
        }
      }
    }

    function triggerSurge(intensity) {
      surgeEnergy = clamp(Number(intensity) || 1.0, 0.35, 1.4);
      updateSimHud();
      if (reducedMotionQuery.matches) controller.renderOnce();
    }

    function applySimSnapshot(detail) {
      if (!detail) return;
      const nextSteal = Array.isArray(detail.stealLanes) ? detail.stealLanes : [2, 7, 13];
      const stealChanged = nextSteal.join(',') !== simTarget.stealLanes.join(',');
      const profileChanged = detail.profileKey && detail.profileKey !== simTarget.profileKey;
      simTarget.profileKey = detail.profileKey || simTarget.profileKey;
      simTarget.lanes = Number(detail.lanes) || 16;
      simTarget.stealLanes = nextSteal;
      simTarget.capKbps = Number(detail.capKbps) || 0;
      simTarget.speedMBs = Number.isFinite(detail.speedMBs) ? detail.speedMBs : simTarget.speedMBs;
      simTarget.paused = Boolean(detail.paused);

      if (profileChanged || stealChanged) {
        updateStealAttribute(simTarget.stealLanes);
      }
      updateSimHud();
      if (reducedMotionQuery.matches) controller.renderOnce();
    }

    stageEl.addEventListener('pointermove', e => {
      const rect = stageEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        hoverX = clamp(((e.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
        hoverY = clamp(((e.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
      }
    }, { passive: true });
    stageEl.addEventListener('pointerleave', () => {
      hoverX = 0;
      hoverY = 0;
    });

    const controller = createSceneController(
      stageEl,
      canvas,
      (w, h, dpr) => {
        renderer.setPixelRatio(dpr);
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        pUniforms.uPixelRatio.value = dpr;
      },
      (dt, _now, isStatic) => {
        const ease = isStatic ? 1 : 1 - Math.exp(-dt * 6.5);
        const goalSpeed = simTarget.paused ? 0 : Math.max(0.4, simTarget.speedMBs);
        const goalAperture = targetApertureForCap(simTarget.capKbps);
        const goalThrottle = targetThrottleMixForCap(simTarget.capKbps);
        const goalPaused = simTarget.paused ? 1 : 0;

        curSpeed = lerp(curSpeed, goalSpeed, ease);
        curLanes = lerp(curLanes, simTarget.lanes, ease);
        curAperture = lerp(curAperture, goalAperture, ease);
        curThrottleMix = lerp(curThrottleMix, goalThrottle, ease);
        curPausedMix = lerp(curPausedMix, goalPaused, ease);

        // Velocity-coupled flow integration (zero particle jumps on cap switch!)
        // Non-linear mapping so 500 KB/s visibly crawls while 48 MB/s surges
        const normalizedVel = curSpeed <= 0.01 ? 0 : 0.055 + Math.pow(curSpeed / 48.2, 0.62) * 0.92;
        if (!isStatic) {
          const surgeMult = 1 + surgeEnergy * 1.45;
          flowPhase += dt * normalizedVel * surgeMult;
          rotorAngle += dt * normalizedVel * 6.8 * surgeMult;
          surgeEnergy *= Math.exp(-dt * 1.65);
          if (surgeEnergy < 0.005) surgeEnergy = 0;
        }

        // Update turbine rotor & articulated iris leaves
        rotorGroup.rotation.x = rotorAngle;
        const irisRadius = 0.56 + curAperture * 0.78 + surgeEnergy * 0.08;
        chokeRing.scale.setScalar(irisRadius);
        energyRing.scale.setScalar(1 + surgeEnergy * 0.045);
        for (let i = 0; i < irisLeaves.length; i++) {
          const item = irisLeaves[i];
          const r = irisRadius + 0.16;
          item.mesh.position.set(0, Math.cos(item.ang) * r, Math.sin(item.ang) * r);
          item.mesh.rotation.x = item.ang + (1 - curAperture) * 0.52;
        }

        // Accent color shifts: cyan (uncapped) -> amber (throttled) -> slate (paused)
        const baseAccent = simTarget.profileKey === 'hls' ? emeraldColor : cyanColor;
        tmpColor.copy(baseAccent).lerp(amberColor, curThrottleMix).lerp(pausedColor, curPausedMix * 0.72);
        energyRingMat.color.copy(tmpColor);
        chokeRingMat.color.copy(tmpColor);
        turbineLight.color.copy(tmpColor);
        turbineLight.intensity = lerp(13, 4.5, curPausedMix) + surgeEnergy * 12;

        // Update 16 conduit rail highlights based on active lane count & work-stealing
        const stealSet = new Set(simTarget.stealLanes);
        for (let i = 0; i < railMeshes.length; i++) {
          const r = railMeshes[i];
          const active = r.laneOrder < curLanes - 0.1;
          if (!active) {
            r.mat.color.setHex(0x1f2836);
            r.mat.opacity = 0.16;
          } else if (stealSet.has(r.laneOrder)) {
            r.mat.color.copy(emeraldColor).lerp(amberColor, curThrottleMix * 0.55);
            r.mat.opacity = 0.44;
          } else {
            r.mat.color.copy(tmpColor);
            r.mat.opacity = 0.28;
          }
        }

        // Subtle interactive camera parallax
        rig.rotation.y = lerp(rig.rotation.y, hoverX * 0.14, ease);
        rig.rotation.x = lerp(rig.rotation.x, hoverY * 0.08, ease);

        pUniforms.uFlowPhase.value = flowPhase;
        pUniforms.uActiveLanes.value = curLanes;
        pUniforms.uAperture.value = curAperture;
        pUniforms.uSurge.value = surgeEnergy;
        pUniforms.uThrottleMix.value = curThrottleMix;
        pUniforms.uPausedMix.value = curPausedMix;

        hudTimer += dt;
        if (isStatic || hudTimer >= 0.14) {
          hudTimer = 0;
          updateSimHud();
        }

        renderer.render(scene, camera);
      }
    );

    if (window.__siphraState) {
      applySimSnapshot(window.__siphraState);
    }
    window.addEventListener('siphra:sim-update', e => applySimSnapshot(e.detail));
    window.addEventListener('siphra:sim-surge', e => triggerSurge(e.detail && e.detail.intensity));
    window.addEventListener('siphra:lang-change', () => updateSimHud());

    markReady(stageEl);
    return { controller, applySimSnapshot, triggerSurge, particleCount: FLOW_PARTICLES };
  }

  // ===========================================================================
  // SCENE 3: INTERACTIVE 3D NATIVE ARCHITECTURE CUTAWAY
  // ===========================================================================
  function initEngineCutawayScene() {
    const canvas = document.querySelector('#engine-3d-canvas');
    const stageEl = document.querySelector('#engine-3d-stage');
    if (!canvas || !stageEl) return null;

    let renderer;
    try {
      renderer = createRenderer(canvas);
    } catch {
      markFallback(stageEl);
      return null;
    }

    const layerBtns = [...document.querySelectorAll('.arch-layer-btn')];
    const infoTagEl = document.querySelector('#arch-info-tag');
    const infoTitleEl = document.querySelector('#arch-info-title');
    const infoMetricEl = document.querySelector('#arch-info-metric');
    const infoDescEl = document.querySelector('#arch-info-desc');

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, 1.3, 0.1, 70);
    camera.position.set(0, 1.7, 9.65);
    camera.lookAt(0, 0, 0);

    scene.add(new THREE.AmbientLight(0xa3b7d1, 0.55));
    const keyLight = new THREE.DirectionalLight(0xf4f8ff, 2.3);
    keyLight.position.set(5, 8, 6);
    scene.add(keyLight);

    const cyanLight = new THREE.PointLight(COL.cyan, 12, 16, 1.5);
    cyanLight.position.set(-4, 2.5, 3.5);
    scene.add(cyanLight);

    const emeraldLight = new THREE.PointLight(COL.emerald, 10, 16, 1.5);
    emeraldLight.position.set(3.5, -3.0, 3.0);
    scene.add(emeraldLight);

    const stackRig = new THREE.Group();
    scene.add(stackRig);

    const titaniumMat = new THREE.MeshStandardMaterial({
      color: COL.titanium,
      metalness: 0.9,
      roughness: 0.25
    });
    const darkPlateMat = new THREE.MeshStandardMaterial({
      color: 0x0e1420,
      metalness: 0.85,
      roughness: 0.34
    });

    // Vertical luminous data spine threading all 4 layers
    const spine = new THREE.Mesh(
      new THREE.CylinderGeometry(0.032, 0.032, 4.8, 12),
      new THREE.MeshBasicMaterial({ color: COL.cyan, transparent: true, opacity: 0.38 })
    );
    stackRig.add(spine);

    // Rising telemetry pulse beads along the central spine
    const spinePulses = [];
    const pulseGeo = new THREE.SphereGeometry(0.068, 10, 10);
    for (let i = 0; i < 6; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: i % 2 === 0 ? COL.cyan : COL.emerald,
        transparent: true,
        opacity: 0.85
      });
      const bead = new THREE.Mesh(pulseGeo, mat);
      stackRig.add(bead);
      spinePulses.push({ mesh: bead, phase: i / 6 });
    }

    const layers = [];
    const hitMeshes = [];

    function makeGlassShader(hexColor) {
      return new THREE.ShaderMaterial({
        vertexShader: PRISM_VERT,
        fragmentShader: LAYER_GLASS_FRAG,
        uniforms: {
          uAccent: { value: new THREE.Color(hexColor) },
          uFocus: { value: 0.0 },
          uTime: { value: 0.0 }
        },
        transparent: true,
        side: THREE.DoubleSide
      });
    }

    // --- LAYER 0 (Top): Browser Sniffer Optics Ring ---
    {
      const group = new THREE.Group();
      const glassMat = makeGlassShader(COL.cyan);
      const bezel = new THREE.Mesh(new THREE.TorusGeometry(1.52, 0.095, 16, 64), titaniumMat);
      bezel.rotation.x = Math.PI * 0.5;
      group.add(bezel);

      const lens = new THREE.Mesh(new THREE.CylinderGeometry(1.38, 1.38, 0.14, 32), glassMat);
      group.add(lens);

      const accentRingMat = new THREE.MeshBasicMaterial({ color: COL.cyan, transparent: true, opacity: 0.65 });
      const accentRing = new THREE.Mesh(new THREE.TorusGeometry(1.66, 0.018, 10, 64), accentRingMat);
      accentRing.rotation.x = Math.PI * 0.5;
      group.add(accentRing);

      // 12 optical prism notches around the bezel
      const notchGeo = new THREE.BoxGeometry(0.14, 0.16, 0.08);
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        const notch = new THREE.Mesh(notchGeo, titaniumMat);
        notch.position.set(Math.cos(a) * 1.52, 0.06, Math.sin(a) * 1.52);
        notch.rotation.y = -a;
        group.add(notch);
      }

      // Two browser pairing beacons (Zen .xpi cyan + Chromium MV3 emerald)
      const beaconPivot = new THREE.Group();
      const zenBeacon = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.12, 0),
        new THREE.MeshBasicMaterial({ color: COL.cyan })
      );
      zenBeacon.position.set(1.88, 0.12, 0);
      beaconPivot.add(zenBeacon);

      const chromeBeacon = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.12, 0),
        new THREE.MeshBasicMaterial({ color: COL.emerald })
      );
      chromeBeacon.position.set(-1.88, 0.12, 0);
      beaconPivot.add(chromeBeacon);
      group.add(beaconPivot);

      const hit = new THREE.Mesh(
        new THREE.CylinderGeometry(1.75, 1.75, 0.45, 16),
        new THREE.MeshBasicMaterial({ visible: false })
      );
      hit.userData.layerIndex = 0;
      group.add(hit);
      hitMeshes.push(hit);

      stackRig.add(group);
      layers.push({ index: 0, baseY: 1.65, group, glassMat, accentRingMat, spinNode: beaconPivot });
    }

    // --- LAYER 1: Multi-Thread HTTP / yt-dlp Engine ---
    {
      const group = new THREE.Group();
      const glassMat = makeGlassShader(COL.emerald);

      const plate = new THREE.Mesh(new THREE.CylinderGeometry(1.62, 1.68, 0.16, 8), darkPlateMat);
      group.add(plate);

      const manifold = new THREE.Mesh(new THREE.CylinderGeometry(1.32, 1.32, 0.2, 8), glassMat);
      group.add(manifold);

      // 16 radial parallel bus bars
      const busGeo = new THREE.BoxGeometry(0.62, 0.055, 0.06);
      const busCyan = new THREE.MeshBasicMaterial({ color: COL.cyan, transparent: true, opacity: 0.78 });
      const busEmerald = new THREE.MeshBasicMaterial({ color: COL.emerald, transparent: true, opacity: 0.88 });
      const stealSet = new Set([2, 7, 13]);
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const bar = new THREE.Mesh(busGeo, stealSet.has(i) ? busEmerald : busCyan);
        bar.position.set(Math.cos(a) * 1.18, 0.11, Math.sin(a) * 1.18);
        bar.rotation.y = -a;
        group.add(bar);
      }

      const accentRingMat = new THREE.MeshBasicMaterial({ color: COL.emerald, transparent: true, opacity: 0.65 });
      const accentRing = new THREE.Mesh(new THREE.TorusGeometry(1.74, 0.018, 10, 8), accentRingMat);
      accentRing.rotation.x = Math.PI * 0.5;
      group.add(accentRing);

      const hit = new THREE.Mesh(
        new THREE.CylinderGeometry(1.8, 1.8, 0.45, 16),
        new THREE.MeshBasicMaterial({ visible: false })
      );
      hit.userData.layerIndex = 1;
      group.add(hit);
      hitMeshes.push(hit);

      stackRig.add(group);
      layers.push({ index: 1, baseY: 0.55, group, glassMat, accentRingMat, spinNode: null });
    }

    // --- LAYER 2: Native C# WebView2 Shell ---
    {
      const group = new THREE.Group();
      const glassMat = makeGlassShader(COL.cyan);

      // Ultra-thin machined square titanium wafer frame
      const wafer = new THREE.Mesh(new THREE.BoxGeometry(2.68, 0.11, 2.68), darkPlateMat);
      group.add(wafer);

      const innerGlass = new THREE.Mesh(new THREE.BoxGeometry(2.16, 0.14, 2.16), glassMat);
      group.add(innerGlass);

      // 4 machined corner mounting posts
      const postGeo = new THREE.BoxGeometry(0.24, 0.24, 0.24);
      const corners = [[-1.22, -1.22], [1.22, -1.22], [-1.22, 1.22], [1.22, 1.22]];
      for (const [cx, cz] of corners) {
        const post = new THREE.Mesh(postGeo, titaniumMat);
        post.position.set(cx, 0.04, cz);
        group.add(post);
      }

      const frameLines = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(2.74, 0.13, 2.74)),
        new THREE.LineBasicMaterial({ color: COL.cyan, transparent: true, opacity: 0.55 })
      );
      group.add(frameLines);

      const hit = new THREE.Mesh(
        new THREE.BoxGeometry(2.9, 0.45, 2.9),
        new THREE.MeshBasicMaterial({ visible: false })
      );
      hit.userData.layerIndex = 2;
      group.add(hit);
      hitMeshes.push(hit);

      stackRig.add(group);
      layers.push({ index: 2, baseY: -0.55, group, glassMat, accentRingMat: frameLines.material, spinNode: null });
    }

    // --- LAYER 3 (Bottom): 29.95 MB Featherlight Core ---
    {
      const group = new THREE.Group();
      const glassMat = makeGlassShader(COL.emerald);

      const coreGeo = new THREE.OctahedronGeometry(0.68, 0);
      coreGeo.scale(1.15, 0.72, 1.15);
      const coreMesh = new THREE.Mesh(coreGeo, glassMat);
      group.add(coreMesh);

      const coreEdges = new THREE.LineSegments(
        new THREE.EdgesGeometry(coreGeo),
        new THREE.LineBasicMaterial({ color: COL.emerald, transparent: true, opacity: 0.8 })
      );
      group.add(coreEdges);

      const cryoRing = new THREE.Group();
      const cryoTorus = new THREE.Mesh(new THREE.TorusGeometry(1.18, 0.048, 14, 64), titaniumMat);
      cryoTorus.rotation.x = Math.PI * 0.5;
      cryoRing.add(cryoTorus);

      const accentRingMat = new THREE.MeshBasicMaterial({ color: COL.emerald, transparent: true, opacity: 0.8 });
      const halo = new THREE.Mesh(new THREE.TorusGeometry(1.32, 0.016, 10, 64), accentRingMat);
      halo.rotation.x = Math.PI * 0.5;
      cryoRing.add(halo);
      group.add(cryoRing);

      const hit = new THREE.Mesh(
        new THREE.CylinderGeometry(1.45, 1.45, 0.65, 16),
        new THREE.MeshBasicMaterial({ visible: false })
      );
      hit.userData.layerIndex = 3;
      group.add(hit);
      hitMeshes.push(hit);

      stackRig.add(group);
      layers.push({ index: 3, baseY: -1.65, group, glassMat, accentRingMat, spinNode: cryoRing });
    }

    // Selection, Raycaster & Orbit state
    let selectedIndex = 3; // Highlight 29.95 MB Featherlight Core by default (matches footprint section!)
    let hoveredIndex = -1;
    let dragging = false;
    let movedDuringDrag = false;
    let lastX = 0;
    let lastY = 0;
    let targetYaw = 0.52;
    let targetPitch = 0.24;
    let curYaw = targetYaw;
    let curPitch = targetPitch;
    let simTime = 0.8;

    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();

    function updateLayerInspector() {
      const info = ARCH_LAYERS[selectedIndex] || ARCH_LAYERS[0];
      if (infoTagEl) infoTagEl.textContent = info.tag;
      if (infoTitleEl) infoTitleEl.textContent = currentLangEn ? info.titleEn : info.titleTr;
      if (infoMetricEl) infoMetricEl.textContent = currentLangEn ? info.metricEn : info.metricTr;
      if (infoDescEl) infoDescEl.textContent = currentLangEn ? info.descEn : info.descTr;

      for (const btn of layerBtns) {
        const active = Number(btn.dataset.archLayer) === selectedIndex;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
    }

    function selectLayer(index) {
      if (index < 0 || index >= layers.length) return;
      selectedIndex = index;
      updateLayerInspector();
      if (reducedMotionQuery.matches) controller.renderOnce();
    }

    for (const btn of layerBtns) {
      btn.addEventListener('click', () => selectLayer(Number(btn.dataset.archLayer)));
    }

    function pickLayer(clientX, clientY) {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return -1;
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(hitMeshes, false);
      if (hits.length > 0 && typeof hits[0].object.userData.layerIndex === 'number') {
        return hits[0].object.userData.layerIndex;
      }
      return -1;
    }

    canvas.addEventListener('pointerdown', e => {
      dragging = true;
      movedDuringDrag = false;
      lastX = e.clientX;
      lastY = e.clientY;
      stageEl.classList.add('is-dragging');
      if (canvas.setPointerCapture) {
        try { canvas.setPointerCapture(e.pointerId); } catch {}
      }
    });

    canvas.addEventListener('pointermove', e => {
      if (dragging) {
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        if (Math.abs(dx) + Math.abs(dy) > 3) movedDuringDrag = true;
        lastX = e.clientX;
        lastY = e.clientY;
        targetYaw += dx * 0.009;
        targetPitch = clamp(targetPitch + dy * 0.006, -0.45, 0.72);
        if (reducedMotionQuery.matches) controller.renderOnce();
        return;
      }
      const hitIdx = pickLayer(e.clientX, e.clientY);
      hoveredIndex = hitIdx;
      canvas.style.cursor = hitIdx >= 0 ? 'pointer' : 'grab';
    });

    canvas.addEventListener('pointerup', e => {
      if (dragging && !movedDuringDrag) {
        const hitIdx = pickLayer(e.clientX, e.clientY);
        if (hitIdx >= 0) selectLayer(hitIdx);
      }
      dragging = false;
      stageEl.classList.remove('is-dragging');
    });

    canvas.addEventListener('pointerleave', () => {
      hoveredIndex = -1;
      if (!dragging) canvas.style.cursor = 'grab';
    });

    const controller = createSceneController(
      stageEl,
      canvas,
      (w, h, dpr) => {
        renderer.setPixelRatio(dpr);
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      },
      (dt, _now, isStatic) => {
        if (!isStatic) {
          simTime += dt;
          if (!dragging) targetYaw += dt * 0.16;
        }
        const ease = isStatic ? 1 : 1 - Math.exp(-dt * 7.2);

        curYaw = lerp(curYaw, targetYaw, ease);
        curPitch = lerp(curPitch, targetPitch, ease);
        stackRig.rotation.y = curYaw;
        stackRig.rotation.x = curPitch;

        // Explode stack slightly around the selected layer & animate focus glow
        for (const layer of layers) {
          const isSelected = layer.index === selectedIndex;
          const isHovered = layer.index === hoveredIndex;
          const delta = layer.index - selectedIndex;
          const explodeOffset = delta === 0 ? 0 : Math.sign(delta) * 0.24;
          const goalY = layer.baseY - explodeOffset + Math.sin(simTime * 1.4 + layer.index) * (isStatic ? 0 : 0.035);
          layer.group.position.y = lerp(layer.group.position.y, goalY, ease);

          const goalScale = isSelected ? 1.07 : isHovered ? 1.03 : 0.96;
          const s = lerp(layer.group.scale.x, goalScale, ease);
          layer.group.scale.setScalar(s);

          const focusVal = isSelected ? 1.0 : isHovered ? 0.58 : 0.15;
          layer.glassMat.uniforms.uFocus.value = lerp(layer.glassMat.uniforms.uFocus.value, focusVal, ease);
          layer.glassMat.uniforms.uTime.value = simTime;

          if (layer.accentRingMat) {
            layer.accentRingMat.opacity = lerp(layer.accentRingMat.opacity, isSelected ? 0.95 : isHovered ? 0.65 : 0.25, ease);
          }
          if (layer.spinNode && !isStatic) {
            layer.spinNode.rotation.y += dt * (layer.index === 0 ? 0.55 : -0.65);
          }
        }

        // Camera smoothly biases vertical look target toward the selected layer
        const selectedLayer = layers[selectedIndex];
        const targetLookY = selectedLayer ? selectedLayer.baseY * 0.2 : 0;
        camera.position.y = lerp(camera.position.y, 1.68 + targetLookY * 0.55, ease);
        camera.lookAt(0, targetLookY, 0);

        // Animate vertical fiber spine telemetry pulses
        for (const p of spinePulses) {
          const t = (p.phase + simTime * 0.28) % 1;
          p.mesh.position.y = lerp(-2.2, 2.2, t);
        }

        renderer.render(scene, camera);
      }
    );

    updateLayerInspector();
    window.addEventListener('siphra:lang-change', () => updateLayerInspector());

    markReady(stageEl);
    return { controller, selectLayer, getSelectedLayer: () => selectedIndex };
  }

  // Listen for language toggle events from app.js
  window.addEventListener('siphra:lang-change', e => {
    currentLangEn = Boolean(e.detail && e.detail.english);
  });

  // Boot all 3 WebGL scenes
  const hero = initHeroScene();
  const sim = initSimFlowScene();
  const engine = initEngineCutawayScene();

  // Expose diagnostic handle for verification & QA
  window.__siphra3d = {
    ready: Boolean(hero || sim || engine),
    webglSupported: Boolean(hero && sim && engine),
    scenes: {
      hero: Boolean(hero),
      sim: Boolean(sim),
      engine: Boolean(engine)
    },
    setHeroPalette: name => hero && hero.setPalette(name),
    getHeroPalette: () => (hero ? hero.getPalette() : 'cyan'),
    triggerSimSurge: intensity => sim && sim.triggerSurge(intensity),
    selectLayer: idx => engine && engine.selectLayer(idx),
    getActiveLayer: () => (engine ? engine.getSelectedLayer() : -1)
  };
})();
