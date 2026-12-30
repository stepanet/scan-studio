import './help.css';
import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import demoUrl from '../samples/demo.stl?url';

const THEME_KEY = 'scan-studio-theme';
const root = document.documentElement;
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

/* ==========================================================================
   Theme
   ========================================================================== */

const hero = initHero();

function getTheme() {
  return root.dataset.theme === 'dark' ? 'dark' : 'light';
}

function syncThemeMeta(theme) {
  let meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  }
  meta.content = theme === 'dark' ? '#000000' : '#fbfbfd';
}

function setTheme(theme, persist = false) {
  const next = theme === 'dark' ? 'dark' : 'light';
  root.dataset.theme = next;
  if (persist) {
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // localStorage may be unavailable (private mode, file://)
    }
  }
  syncThemeMeta(next);
  hero?.applyTheme(next);

  const toggle = document.getElementById('themeToggle');
  if (toggle) {
    const isDark = next === 'dark';
    toggle.setAttribute('aria-label', isDark ? 'Включить светлую тему' : 'Включить тёмную тему');
    toggle.title = isDark ? 'Включить светлую тему' : 'Включить тёмную тему';
  }
}

setTheme(getTheme());

document.getElementById('themeToggle')?.addEventListener('click', () => {
  setTheme(getTheme() === 'dark' ? 'light' : 'dark', true);
});

window.addEventListener('storage', (event) => {
  if (event.key !== THEME_KEY) return;
  setTheme(event.newValue === 'dark' ? 'dark' : 'light');
});

/* ==========================================================================
   Nav state
   ========================================================================== */

const nav = document.querySelector('.global-nav');
if (nav) {
  const onScroll = () => nav.classList.toggle('is-scrolled', window.scrollY > 8);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });
}

/* ==========================================================================
   Scroll reveal
   ========================================================================== */

const revealEls = Array.from(document.querySelectorAll('.reveal'));

if ('IntersectionObserver' in window && !reduceMotion.matches) {
  const revealObserver = new IntersectionObserver(
    (entries, observer) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-visible');
        observer.unobserve(entry.target);
      }
    },
    { threshold: 0.1, rootMargin: '0px 0px -6% 0px' },
  );

  revealEls.forEach((el) => revealObserver.observe(el));
} else {
  revealEls.forEach((el) => el.classList.add('is-visible'));
}

/* ==========================================================================
   FAQ — smooth open / close
   ========================================================================== */

document.querySelectorAll('.faq details').forEach((details) => {
  const summary = details.querySelector('summary');
  const content = details.querySelector('p');
  if (!summary || !content) return;

  let lock = false;

  summary.addEventListener('click', (event) => {
    if (reduceMotion.matches || typeof content.animate !== 'function') return; // native toggle
    event.preventDefault();
    if (lock) return;

    if (details.open) {
      lock = true;
      const animation = content.animate(
        [
          { opacity: 1, transform: 'translateY(0)' },
          { opacity: 0, transform: 'translateY(-6px)' },
        ],
        { duration: 180, easing: 'cubic-bezier(0.4, 0, 1, 1)' },
      );
      const finish = () => {
        details.open = false;
        lock = false;
        content.style.opacity = '';
        content.style.transform = '';
      };
      animation.onfinish = finish;
      animation.oncancel = () => {
        lock = false;
      };
    } else {
      details.open = true;
      content.animate(
        [
          { opacity: 0, transform: 'translateY(-8px)' },
          { opacity: 1, transform: 'translateY(0)' },
        ],
        { duration: 340, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
      );
    }
  });
});

/* ==========================================================================
   Hero — live 3D showcase
   ========================================================================== */

function initHero() {
  const stage = document.querySelector('.hero-stage');
  const canvas = document.getElementById('heroCanvas');
  if (!stage || !canvas) return null;

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
  } catch {
    stage.classList.add('no-webgl');
    return null;
  }

  const HERO_THEMES = {
    light: {
      model: 0xb7c9e0,
      wire: 0x1a6fe0,
      wireOpacity: 0.09,
      key: 2.2,
      rimBlue: 2.2,
      rimPurple: 1.5,
      ambient: 0.2,
      env: 0.9,
      exposure: 1.02,
    },
    dark: {
      model: 0xa9bed8,
      wire: 0x7cc4ff,
      wireOpacity: 0.075,
      key: 2.6,
      rimBlue: 2.9,
      rimPurple: 1.9,
      ambient: 0.16,
      env: 0.85,
      exposure: 1.1,
    },
  };

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
  camera.position.set(0, 0.2, 9.4);

  const keyLight = new THREE.DirectionalLight(0xffffff, 2.3);
  keyLight.position.set(3.2, 4.2, 5);
  scene.add(keyLight);

  const rimBlue = new THREE.DirectionalLight(0x3d8bff, 1.9);
  rimBlue.position.set(-4.5, 1.5, -3);
  scene.add(rimBlue);

  const rimPurple = new THREE.DirectionalLight(0xc06bff, 1.2);
  rimPurple.position.set(2.8, -3.2, -2);
  scene.add(rimPurple);

  const ambient = new THREE.AmbientLight(0xffffff, 0.32);
  scene.add(ambient);

  // Studio reflections for a premium product-shot look.
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    const envTexture = pmrem.fromScene(room, 0.04).texture;
    scene.environment = envTexture;
    pmrem.dispose();
    room.traverse((obj) => {
      if (obj.isMesh) {
        obj.geometry?.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material?.dispose();
      }
    });
  } catch {
    // Environment map is a nice-to-have; direct lights still work.
  }

  const material = new THREE.MeshStandardMaterial({
    color: 0xdde6f2,
    roughness: 0.24,
    metalness: 0.72,
    envMapIntensity: 0.95,
  });

  const wireMaterial = new THREE.MeshBasicMaterial({
    color: 0x1a6fe0,
    wireframe: true,
    transparent: true,
    opacity: 0.085,
    depthWrite: false,
  });

  const group = new THREE.Group();
  group.rotation.set(0.3, -0.5, 0);
  scene.add(group);

  let width = 0;
  let height = 0;

  function resize() {
    const rect = stage.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (w === width && h === height) return;
    width = w;
    height = h;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    requestRender();
  }

  let rafId = null;
  let inView = true;
  let pointerX = 0;
  let pointerY = 0;
  let smoothX = 0;
  let smoothY = 0;
  let rotY = -0.5;
  let rotX = 0.3;
  let elapsed = 0;

  const clock = new THREE.Clock();

  function renderFrame() {
    rafId = null;
    const dt = Math.min(clock.getDelta(), 0.05);
    elapsed += dt;

    smoothX += (pointerX - smoothX) * Math.min(1, dt * 3);
    smoothY += (pointerY - smoothY) * Math.min(1, dt * 3);

    rotY += dt * 0.22;
    const targetX = 0.3 - smoothY * 0.3;
    rotX += (targetX - rotX) * Math.min(1, dt * 3.5);

    group.rotation.y = rotY + smoothX * 0.45;
    group.rotation.x = rotX + Math.sin(elapsed * 0.55) * 0.045;
    group.position.y = Math.sin(elapsed * 0.85) * 0.07;

    renderer.render(scene, camera);
    schedule();
  }

  function schedule() {
    if (rafId != null) return;
    if (reduceMotion.matches || !inView || document.hidden) return;
    rafId = requestAnimationFrame(renderFrame);
  }

  function requestRender() {
    if (rafId != null || reduceMotion.matches) {
      if (reduceMotion.matches || !inView || document.hidden) renderer.render(scene, camera);
      return;
    }
    schedule();
  }

  function normalizeGeometry(geometry) {
    geometry.computeBoundingSphere();
    const sphere = geometry.boundingSphere;
    if (!sphere || !Number.isFinite(sphere.radius) || sphere.radius <= 0) return geometry;

    const center = sphere.center.clone();
    geometry.translate(-center.x, -center.y, -center.z);
    const scale = 2.3 / sphere.radius;
    geometry.scale(scale, scale, scale);
    geometry.computeBoundingSphere();
    return geometry;
  }

  function mount(geometry) {
    normalizeGeometry(geometry);
    const mesh = new THREE.Mesh(geometry, material);
    const wire = new THREE.Mesh(geometry, wireMaterial);
    wire.scale.setScalar(1.0035);
    group.add(mesh, wire);
    requestRender();
  }

  function fallbackGeometry() {
    const geometry = new THREE.TorusKnotGeometry(1.55, 0.46, 240, 32, 2, 3);
    geometry.computeVertexNormals();
    mount(geometry);
  }

  new STLLoader().load(
    demoUrl,
    (raw) => {
      let geometry = raw;
      try {
        const merged = mergeVertices(raw, 1e-4);
        merged.computeVertexNormals();
        raw.dispose();
        geometry = merged;
      } catch {
        geometry.computeVertexNormals();
      }
      mount(geometry);
    },
    undefined,
    fallbackGeometry,
  );

  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(stage);
  resize();

  if ('IntersectionObserver' in window) {
    const viewObserver = new IntersectionObserver(
      (entries) => {
        inView = entries[0]?.isIntersecting ?? true;
        if (inView) schedule();
      },
      { threshold: 0.02 },
    );
    viewObserver.observe(stage);
  }

  stage.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'touch') return;
    const rect = stage.getBoundingClientRect();
    pointerX = ((event.clientX - rect.left) / rect.width - 0.5) * 2;
    pointerY = ((event.clientY - rect.top) / rect.height - 0.5) * 2;
  });

  stage.addEventListener('pointerleave', () => {
    pointerX = 0;
    pointerY = 0;
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      clock.getDelta();
      schedule();
    }
  });

  function applyTheme(theme) {
    const t = HERO_THEMES[theme === 'dark' ? 'dark' : 'light'];
    material.color.setHex(t.model);
    material.envMapIntensity = t.env;
    wireMaterial.color.setHex(t.wire);
    wireMaterial.opacity = t.wireOpacity;
    keyLight.intensity = t.key;
    rimBlue.intensity = t.rimBlue;
    rimPurple.intensity = t.rimPurple;
    ambient.intensity = t.ambient;
    renderer.toneMappingExposure = t.exposure;
    if (reduceMotion.matches || !inView || document.hidden) {
      renderer.render(scene, camera);
    }
  }

  return { applyTheme };
}
