import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import {
  boundingSize,
  boundingDiagonal,
  countTriangles,
  cloneClean,
  analyzeMesh,
  removeTriangles,
  transformGeometry,
} from './geometry.js';
import {
  serializeGeometry,
  deserializeGeometry,
} from './mesh-transfer.js';
import { terminateGeometryWorker } from './worker-client.js';
import { runGeometryOp } from './geometry-ops.js';
import { blobToBytes, downloadBlob, canvasToPngBlob } from './download.js';
import { batchReportRow, buildBatchReportCsv } from './batch-report.js';
import { makeZip } from './exporters.js';
import { initTheme, getTheme } from './theme.js';
import { writeSessionCurrent, writeSessionOriginal, readSession, clearSession } from './session-store.js';

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
const canvas = $('canvas');
const viewport = $('viewport');
const labelsEl = $('labels');
const emptyState = $('emptyState');
const busyEl = $('busy');
const busyText = $('busyText');
const dropOverlay = $('dropOverlay');
const fileInput = $('fileInput');
const fileNameEl = $('fileName');

// ---------- Scene ----------
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x10141c);

const perspCamera = new THREE.PerspectiveCamera(40, 1, 0.1, 100000);
perspCamera.position.set(150, 120, 180);
const orthoCamera = new THREE.OrthographicCamera(-100, 100, 100, -100, 0.1, 100000);
orthoCamera.position.copy(perspCamera.position);
scene.add(perspCamera);
scene.add(orthoCamera);
let camera = perspCamera;
let projectionMode = 'perspective';

const hemiLight = new THREE.HemisphereLight(0xffffff, 0x334155, 1.1);
scene.add(hemiLight);

const keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
keyLight.position.set(1, 1.5, 2);
camera.add(keyLight);
const fillLight = new THREE.DirectionalLight(0x9ecbff, 0.7);
fillLight.position.set(-1.5, -0.5, -1);
camera.add(fillLight);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.screenSpacePanning = true;
controls.minZoom = 0.05;
controls.maxZoom = 40;

// Рендер по требованию: кадры рисуются только при изменениях сцены.
let frameHandle = 0;
let frameActive = false;
let needsRender = true;
function requestRender() {
  needsRender = true;
  if (!frameActive && !frameHandle) frameHandle = requestAnimationFrame(animate);
}
controls.addEventListener('change', requestRender);

const material = new THREE.MeshStandardMaterial({
  color: 0xc7d0dd,
  roughness: 0.8,
  metalness: 0.05,
  side: THREE.DoubleSide,
});

let mesh = null;
let grid = null;
let originalGeometry = null;
let currentGeometry = null;
let history = [];
const MAX_HISTORY = 5;
let fileNameBase = 'scan';
let sourceFormat = '';
let sourceName = 'scan';
let sourceSize = 0;
let lastMetrics = null;
let lastClosed = false;
let lastNonManifold = 0;
const SUPPORTED_EXTS = ['stl', 'obj', 'ply', 'glb', 'gltf'];
const BATCH_TARGET_TRIS = 100000;
const UNIT_KEY = 'scan-studio-unit';
const UNIT_FACTORS = { mm: 1, cm: 10, in: 25.4 };
const UNIT_SYMBOLS = { mm: 'мм', cm: 'см', in: 'in' };
const UNIT_AREA_SYMBOLS = { mm: 'мм²', cm: 'см²', in: 'in²' };
const UNIT_VOLUME_SYMBOLS = { mm: 'мм³', cm: 'см³', in: 'in³' };
let displayUnit = (() => {
  try {
    const saved = localStorage.getItem(UNIT_KEY);
    if (saved === 'mm' || saved === 'cm' || saved === 'in') return saved;
  } catch {
    // localStorage недоступен
  }
  return 'mm';
})();
let lastSizeAspect = { x: 1, y: 1, z: 1 };
let lastSizeEditedAxis = 'y';
const THEME_SCENE = {
  dark: {
    bg: 0x10141c,
    model: 0xc7d0dd,
    gridMajor: 0x3b4a63,
    gridMinor: 0x222b3a,
    gridOpacity: 0.35,
    hemiSky: 0xffffff,
    hemiGround: 0x334155,
    hemiIntensity: 1.1,
    key: 2.2,
    fill: 0.7,
    hole: 0xffb020,
    holeActive: 0x22d3ee,
    crop: 0x38bdf8,
  },
  light: {
    bg: 0xf5f5f7,
    model: 0x98a7bb,
    gridMajor: 0xb4b9c2,
    gridMinor: 0xd8dbe1,
    gridOpacity: 0.75,
    hemiSky: 0xffffff,
    hemiGround: 0xd9dee6,
    hemiIntensity: 1.2,
    key: 2.5,
    fill: 0.6,
    hole: 0xff8a00,
    holeActive: 0x0891b2,
    crop: 0x0071e3,
  },
};
let currentTheme = getTheme();

// ---------- Hole highlight ----------
const holeGroup = new THREE.Group();
holeGroup.visible = false;
scene.add(holeGroup);

// Толстые экранные линии (Line2) с мягким свечением: контур дырки
// остаётся хорошо заметным на любом масштабе модели.
const holeGlowMaterial = new LineMaterial({
  color: 0xff9500,
  linewidth: 12,
  transparent: true,
  opacity: 0.24,
  depthTest: true,
  depthWrite: false,
  polygonOffset: true,
  polygonOffsetFactor: -4,
  polygonOffsetUnits: -4,
});
holeGlowMaterial.toneMapped = false;

const holeLineMaterial = new LineMaterial({
  color: 0xff9500,
  linewidth: 2.6,
  transparent: false,
  depthTest: true,
  depthWrite: false,
  alphaToCoverage: true,
  polygonOffset: true,
  polygonOffsetFactor: -4,
  polygonOffsetUnits: -4,
});
holeLineMaterial.toneMapped = false;

const holeSelectMaterial = new LineMaterial({
  color: 0x22d3ee,
  linewidth: 5,
  transparent: false,
  depthTest: true,
  depthWrite: false,
  alphaToCoverage: true,
  polygonOffset: true,
  polygonOffsetFactor: -5,
  polygonOffsetUnits: -5,
});
holeSelectMaterial.toneMapped = false;

const MAX_HOLE_LABELS = 24;
let hasHoles = false;
let holeOutline = null; // { glow, line, geometry } — общий контур для всех дырок
let holeLoops = []; // { center, normal, pts, label, ... } — подписи и действия
let selectedHoleIndex = -1;
let selectedHoleLine = null;
const holeView = new THREE.Vector3();

// Плавный перелёт камеры к выбранному отверстию.
let cameraTween = null;
controls.addEventListener('start', () => {
  cameraTween = null;
});

// ---------- Measurements ----------
const raycaster = new THREE.Raycaster();
const measureGroup = new THREE.Group();
scene.add(measureGroup);

const markerGeometry = new THREE.SphereGeometry(1, 14, 14);
const markerMaterial = new THREE.MeshBasicMaterial({ color: 0x38bdf8, depthTest: false, transparent: true });
const lineMaterial = new THREE.LineBasicMaterial({ color: 0x38bdf8, depthTest: false, transparent: true });

let measureMode = false;
let pending = null; // { point, marker }
let measurements = [];
let measureId = 0;
let markerRadius = 1;

function clearMeasurements() {
  for (const m of measurements) {
    measureGroup.remove(m.line, ...m.markers);
    m.line.geometry.dispose();
    m.label.remove();
    m.item.remove();
  }
  measurements = [];
  if (pending) {
    measureGroup.remove(pending.marker);
    pending = null;
  }
  updateMeasureHint();
  updateCalibrationUi();
  requestRender();
}

function removeMeasurement(id) {
  const idx = measurements.findIndex((m) => m.id === id);
  if (idx === -1) return;
  const m = measurements[idx];
  measureGroup.remove(m.line, ...m.markers);
  m.line.geometry.dispose();
  m.label.remove();
  m.item.remove();
  measurements.splice(idx, 1);
  updateMeasureHint();
  updateCalibrationUi();
  requestRender();
}

function formatDistance(d) {
  const v = lengthValue(d);
  if (displayUnit === 'mm') {
    return `${d >= 100 ? d.toFixed(1) : d.toFixed(2)} мм`;
  }
  const digits = Math.abs(v) >= 100 ? 1 : Math.abs(v) >= 10 ? 2 : 3;
  return `${v.toFixed(digits)} ${UNIT_SYMBOLS[displayUnit]}`;
}

function refreshMeasurementDisplay({ syncTarget = false } = {}) {
  for (const m of measurements) {
    const text = formatDistance(m.distance);
    m.label.textContent = text;
    const span = m.item.querySelector('span');
    if (span) span.textContent = text;
  }
  updateCalibrationUi({ syncTarget });
}

function updateCalibrationUi({ syncTarget = true } = {}) {
  const box = $('calibrateBox');
  const select = $('calMeasureSelect');
  if (!box || !select) return;
  if (!measurements.length) {
    box.hidden = true;
    select.textContent = '';
    return;
  }
  box.hidden = false;
  const previous = select.value;
  select.textContent = '';
  measurements.forEach((m, i) => {
    const option = document.createElement('option');
    option.value = String(m.id);
    option.textContent = `Измерение ${i + 1} — ${formatDistance(m.distance)}`;
    select.appendChild(option);
  });
  const chosen = measurements.some((m) => String(m.id) === previous)
    ? previous
    : String(measurements[measurements.length - 1].id);
  select.value = chosen;
  if (syncTarget) {
    const m = measurements.find((x) => String(x.id) === chosen);
    $('calTargetSize').value = m ? String(Number(lengthValue(m.distance).toFixed(4))) : '';
  }
}

function applyCalibration() {
  if (!currentGeometry) return;
  const id = Number($('calMeasureSelect').value);
  const m = measurements.find((x) => x.id === id);
  if (!m) {
    toast('Сначала выберите измерение', true);
    return;
  }
  const targetMm = parseLengthInput($('calTargetSize').value);
  if (!Number.isFinite(targetMm) || targetMm <= 0) {
    toast('Введите положительный реальный размер', true);
    return;
  }
  const factor = targetMm / m.distance;
  if (!Number.isFinite(factor) || factor <= 0) {
    toast('Некорректный масштаб', true);
    return;
  }
  if (Math.abs(factor - 1) < 1e-9) {
    toast('Размер совпадает — масштаб 1');
    return;
  }
  const fromText = formatDistance(m.distance);
  const toText = formatLength(targetMm);
  const c = geometryCenter(currentGeometry);
  const matrix = new THREE.Matrix4()
    .makeTranslation(c.x, c.y, c.z)
    .multiply(new THREE.Matrix4().makeScale(factor, factor, factor))
    .multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
  applyMatrixTransform(matrix, `Масштаб по измерению: ${fromText} → ${toText} (×${fmtNum(factor)})`);
}

function updateMeasureHint() {
  const hint = $('measureHint');
  if (!mesh) {
    hint.textContent = 'Сначала загрузите скан.';
  } else if (!measureMode) {
    hint.textContent = 'Включите режим измерения и кликните две точки на модели.';
  } else if (pending) {
    hint.textContent = 'Точка A поставлена. Кликните вторую точку (B).';
  } else {
    hint.textContent = 'Кликните первую точку (A) на модели.';
  }
}

function addMarker(pos) {
  const marker = new THREE.Mesh(markerGeometry, markerMaterial);
  marker.position.copy(pos);
  marker.scale.setScalar(markerRadius);
  marker.renderOrder = 10;
  measureGroup.add(marker);
  return marker;
}

function addMeasurement(a, b) {
  const id = ++measureId;
  const distance = a.distanceTo(b);

  const lineGeo = new THREE.BufferGeometry().setFromPoints([a, b]);
  const line = new THREE.Line(lineGeo, lineMaterial);
  line.renderOrder = 9;

  const markers = [addMarker(a), addMarker(b)];
  measureGroup.add(line);

  const label = document.createElement('div');
  label.className = 'measure-label';
  label.textContent = formatDistance(distance);
  labelsEl.appendChild(label);

  const item = document.createElement('li');
  const text = document.createElement('span');
  text.textContent = formatDistance(distance);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.title = 'Удалить измерение';
  btn.textContent = '×';
  btn.addEventListener('click', () => removeMeasurement(id));
  item.append(text, btn);
  $('measureList').appendChild(item);

  measurements.push({ id, a: a.clone(), b: b.clone(), line, markers, label, item, distance });
  updateCalibrationUi();
  requestRender();
}

function handleMeasureClick(event) {
  if (!mesh || !measureMode) return;
  const rect = canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1,
  );
  raycaster.setFromCamera(ndc, camera);
  const hits = raycaster.intersectObject(mesh, false);
  if (!hits.length) return;
  const point = hits[0].point.clone();

  if (!pending) {
    const marker = addMarker(point);
    pending = { point, marker };
  } else {
    measureGroup.remove(pending.marker);
    const first = pending.point;
    pending = null;
    addMeasurement(first, point);
  }
  updateMeasureHint();
  requestRender();
}

// Клик отличается от вращения/панорамирования по смещению указателя.
let pointerDown = null;
canvas.addEventListener('pointerdown', (e) => {
  pointerDown = { x: e.clientX, y: e.clientY };
});
canvas.addEventListener('pointerup', (e) => {
  if (!pointerDown) return;
  const moved = Math.hypot(e.clientX - pointerDown.x, e.clientY - pointerDown.y);
  pointerDown = null;
  if (moved < 5) handleMeasureClick(e);
});

function updateLabels() {
  const w = viewport.clientWidth;
  const h = viewport.clientHeight;
  const v = new THREE.Vector3();
  for (const m of measurements) {
    v.copy(m.a).add(m.b).multiplyScalar(0.5).project(camera);
    const visible = v.z > -1 && v.z < 1;
    m.label.style.display = visible ? 'block' : 'none';
    if (visible) {
      const x = (v.x * 0.5 + 0.5) * w;
      const y = (-v.y * 0.5 + 0.5) * h;
      m.label.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
    }
  }

  // Подписи отверстий: без рейкастов по мешу — только проверка ориентации
  // контура на камеру (O(1) на дырку), чтобы вращение не тормозило.
  if (!holeLoops.length) return;
  const holesOn = hasHoles && holeGroup.visible;
  for (const loop of holeLoops) {
    let visible = false;
    if (holesOn) {
      holeView.copy(camera.position).sub(loop.center);
      if (loop.normal.dot(holeView) > 0) {
        v.copy(loop.center).project(camera);
        visible = v.z > -1 && v.z < 1 && Math.abs(v.x) < 1.06 && Math.abs(v.y) < 1.06;
        if (visible) {
          const x = Math.round((v.x * 0.5 + 0.5) * w);
          const y = Math.round((-v.y * 0.5 + 0.5) * h);
          if (x !== loop.x || y !== loop.y) {
            loop.x = x;
            loop.y = y;
            loop.label.style.transform = `translate(${x}px, ${y}px) translate(-50%, calc(-100% - 15px))`;
          }
        }
      }
    }
    if (visible !== loop.shown) {
      loop.shown = visible;
      loop.label.style.display = visible ? 'inline-flex' : 'none';
    }
  }
}

// ---------- Hole selection / focus ----------
function clearSelectedHoleLine() {
  if (selectedHoleLine) {
    holeGroup.remove(selectedHoleLine);
    selectedHoleLine.geometry.dispose();
    selectedHoleLine = null;
    requestRender();
  }
}

function clearHoleSelection() {
  if (selectedHoleIndex >= 0 && holeLoops[selectedHoleIndex]) {
    holeLoops[selectedHoleIndex].label.classList.remove('is-active');
  }
  selectedHoleIndex = -1;
  clearSelectedHoleLine();
  const card = $('holeCard');
  if (card) card.hidden = true;
}

function focusHole(loop) {
  const radius = Math.max(loop.radius || 1e-6, 1e-6);
  const dir = loop.normal.clone().normalize();
  let dist;
  if (projectionMode === 'ortho') {
    const aspect = viewportAspect();
    const halfH = Math.max(radius * 1.9, (radius * 1.9) / Math.max(aspect, 0.3));
    orthoCamera.top = halfH;
    orthoCamera.bottom = -halfH;
    orthoCamera.left = -halfH * aspect;
    orthoCamera.right = halfH * aspect;
    orthoCamera.zoom = 1;
    dist = Math.max(radius * 6, 1e-4);
    orthoCamera.near = Math.max(dist / 1000, 0.0001);
    orthoCamera.far = Math.max(dist * 1000, 1000);
    orthoCamera.updateProjectionMatrix();
  } else {
    const fov = THREE.MathUtils.degToRad(perspCamera.fov);
    dist = Math.max((radius / Math.sin(fov / 2)) * 1.9, radius * 2.2);
  }
  const toPos = loop.center.clone().addScaledVector(dir, dist);
  const near = Math.max(dist / 1000, 0.0001);
  const far = Math.max(dist * 1000, 1000);
  if (projectionMode !== 'ortho') {
    perspCamera.near = Math.min(perspCamera.near, near);
    perspCamera.far = Math.max(perspCamera.far, far);
    perspCamera.updateProjectionMatrix();
  }
  cameraTween = {
    fromPos: camera.position.clone(),
    toPos,
    fromTarget: controls.target.clone(),
    toTarget: loop.center.clone(),
    start: performance.now(),
    duration: 460,
    near,
    far,
  };
  requestRender();
}

function selectHole(index) {
  const loop = holeLoops[index];
  if (!loop) return;
  if (selectedHoleIndex >= 0 && holeLoops[selectedHoleIndex]) {
    holeLoops[selectedHoleIndex].label.classList.remove('is-active');
  }
  clearSelectedHoleLine();
  selectedHoleIndex = index;
  loop.label.classList.add('is-active');

  // Отдельный яркий контур выбранного отверстия.
  const count = loop.pts.length / 3;
  const segments = [];
  for (let i = 0; i < count; i++) {
    const a = i * 3;
    const b = ((i + 1) % count) * 3;
    segments.push(
      loop.pts[a], loop.pts[a + 1], loop.pts[a + 2],
      loop.pts[b], loop.pts[b + 1], loop.pts[b + 2],
    );
  }
  const geo = new LineSegmentsGeometry();
  geo.setPositions(segments);
  selectedHoleLine = new LineSegments2(geo, holeSelectMaterial);
  selectedHoleLine.renderOrder = 13;
  selectedHoleLine.frustumCulled = false;
  holeGroup.add(selectedHoleLine);

  $('holeCardTitle').textContent = `Дырка ${index + 1}`;
  $('holeCardMeta').textContent = `Контур: ${loop.edges} рёбер · периметр ${formatLength(loop.perimeter)}`;
  $('holeCard').hidden = false;
  focusHole(loop);
  requestRender();
}

async function fillSelectedHole() {
  if (!currentGeometry || selectedHoleIndex < 0) return;
  const loop = holeLoops[selectedHoleIndex];
  if (!loop) return;
  const holeNumber = selectedHoleIndex + 1;
  const smooth = $('holeCardSmooth').checked;
  await withBusy('Зашивание отверстия…', async ({ signal }) => {
    const res = await runGeometryOp(
      'fillSingleHole',
      currentGeometry,
      { targetCenter: loop.center.toArray(), smoothPatch: smooth },
      { onProgress: (p, label) => setBusyProgress(p, label ? `Зашивание: ${label.toLowerCase()}` : undefined), signal },
    );
    if (!res.filled) {
      if (res.geometry) res.geometry.dispose();
      toast('Не удалось зашить это отверстие', true);
      return;
    }
    applyEdit(res.geometry, res.analysis);
    let msg = `Дырка ${holeNumber} зашита: +${res.trianglesAdded.toLocaleString('ru-RU')} тр.`;
    if (res.smoothed) msg += ', заплата сглажена';
    toast(msg);
  });
}

// ---------- Camera & grid ----------
function viewportAspect() {
  const w = viewport.clientWidth || 1;
  const h = viewport.clientHeight || 1;
  return Math.max(w / h, 0.05);
}

function setCameraAspect(aspect) {
  const a = Math.max(aspect || 1, 0.05);
  perspCamera.aspect = a;
  perspCamera.updateProjectionMatrix();
  const halfH = Math.max((orthoCamera.top - orthoCamera.bottom) / 2, 1e-6);
  orthoCamera.top = halfH;
  orthoCamera.bottom = -halfH;
  orthoCamera.left = -halfH * a;
  orthoCamera.right = halfH * a;
  orthoCamera.updateProjectionMatrix();
}

function fitDistanceForRadius(radius, aspect = viewportAspect()) {
  const fov = THREE.MathUtils.degToRad(perspCamera.fov);
  const fitHeight = radius / Math.sin(fov / 2);
  const fitWidth = fitHeight / Math.max(aspect, 0.3);
  return Math.max(fitHeight, fitWidth) * 1.15;
}

function fitOrthoFrustum(radius, aspect = viewportAspect()) {
  const halfH = Math.max(radius * 1.2, (radius * 1.2) / Math.max(aspect, 0.3));
  orthoCamera.top = halfH;
  orthoCamera.bottom = -halfH;
  orthoCamera.left = -halfH * aspect;
  orthoCamera.right = halfH * aspect;
  orthoCamera.zoom = 1;
  orthoCamera.updateProjectionMatrix();
  return halfH;
}

function syncProjectionUi() {
  for (const btn of document.querySelectorAll('[data-projection]')) {
    const active = btn.dataset.projection === projectionMode;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

function setProjectionMode(mode) {
  const next = mode === 'ortho' ? 'ortho' : 'perspective';
  if (next === projectionMode) {
    syncProjectionUi();
    return;
  }
  const target = controls.target.clone();
  const offset = camera.position.clone().sub(target);
  const dist = Math.max(offset.length(), 1e-6);
  const aspect = viewportAspect();
  if (next === 'ortho') {
    const fov = THREE.MathUtils.degToRad(perspCamera.fov);
    const halfH = Math.max(dist * Math.tan(fov / 2), 1e-5);
    orthoCamera.position.copy(perspCamera.position);
    orthoCamera.up.copy(perspCamera.up);
    orthoCamera.zoom = 1;
    orthoCamera.top = halfH;
    orthoCamera.bottom = -halfH;
    orthoCamera.left = -halfH * aspect;
    orthoCamera.right = halfH * aspect;
    orthoCamera.near = Math.max(dist / 1000, 0.0001);
    orthoCamera.far = Math.max(dist * 1000, 1000);
    orthoCamera.updateProjectionMatrix();
    camera = orthoCamera;
  } else {
    const orthoHalfH = Math.max((orthoCamera.top - orthoCamera.bottom) / 2, 1e-6);
    const zoom = orthoCamera.zoom || 1;
    const fov = THREE.MathUtils.degToRad(perspCamera.fov);
    const newDist = Math.max((orthoHalfH / zoom) / Math.tan(fov / 2), 1e-4);
    const dir = offset.normalize();
    perspCamera.position.copy(target).addScaledVector(dir, newDist);
    perspCamera.up.copy(orthoCamera.up);
    perspCamera.near = Math.max(newDist / 1000, 0.0001);
    perspCamera.far = Math.max(newDist * 1000, 1000);
    perspCamera.updateProjectionMatrix();
    camera = perspCamera;
  }
  controls.object = camera;
  controls.update();
  projectionMode = next;
  syncProjectionUi();
  requestRender();
}

function cameraViewDirection(view) {
  if (view === 'front') return new THREE.Vector3(0, 0, 1);
  if (view === 'top') return new THREE.Vector3(0, 1, 0.02).normalize();
  return new THREE.Vector3(1, 1, 1).normalize();
}

function setCameraView(view) {
  if (!currentGeometry) return;
  currentGeometry.computeBoundingBox();
  currentGeometry.computeBoundingSphere();
  const box = currentGeometry.boundingBox;
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(currentGeometry.boundingSphere.radius, 1e-6);
  const aspect = viewportAspect();
  const dir = cameraViewDirection(view);
  let distance;
  if (projectionMode === 'ortho') {
    fitOrthoFrustum(radius, aspect);
    distance = Math.max(radius * 4, 1e-4);
    orthoCamera.near = Math.max(distance / 1000, 0.0001);
    orthoCamera.far = Math.max(distance * 1000, 1000);
    orthoCamera.updateProjectionMatrix();
  } else {
    distance = fitDistanceForRadius(radius, aspect);
    perspCamera.near = Math.max(distance / 1000, 0.0001);
    perspCamera.far = Math.max(distance * 1000, 1000);
    perspCamera.updateProjectionMatrix();
  }
  const toPos = center.clone().addScaledVector(dir, distance);
  controls.minDistance = radius * 0.05;
  controls.maxDistance = distance * 20;
  cameraTween = {
    fromPos: camera.position.clone(),
    toPos,
    fromTarget: controls.target.clone(),
    toTarget: center.clone(),
    start: performance.now(),
    duration: 380,
    near: Math.max(distance / 1000, 0.0001),
    far: Math.max(distance * 1000, 1000),
  };
  requestRender();
}

function fitCamera() {
  if (!currentGeometry) return;
  cameraTween = null;
  currentGeometry.computeBoundingBox();
  currentGeometry.computeBoundingSphere();
  const box = currentGeometry.boundingBox;
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(currentGeometry.boundingSphere.radius, 1e-6);
  const aspect = viewportAspect();
  const dir = new THREE.Vector3(1, 0.65, 1.25).normalize();
  let distance;
  if (projectionMode === 'ortho') {
    fitOrthoFrustum(radius, aspect);
    distance = Math.max(radius * 4, 1e-4);
    orthoCamera.position.copy(center).addScaledVector(dir, distance);
    orthoCamera.near = Math.max(distance / 1000, 0.0001);
    orthoCamera.far = Math.max(distance * 1000, 1000);
    orthoCamera.updateProjectionMatrix();
  } else {
    distance = fitDistanceForRadius(radius, aspect);
    perspCamera.position.copy(center).addScaledVector(dir, distance);
    perspCamera.near = Math.max(distance / 1000, 0.0001);
    perspCamera.far = Math.max(distance * 1000, 1000);
    perspCamera.updateProjectionMatrix();
  }

  controls.target.copy(center);
  controls.minDistance = radius * 0.05;
  controls.maxDistance = distance * 20;
  controls.update();

  markerRadius = Math.max(radius * 0.008, 1e-5);
  requestRender();
}

function rebuildGrid() {
  if (grid) {
    scene.remove(grid);
    grid.geometry.dispose();
    grid.material.dispose();
    grid = null;
  }
  if (!currentGeometry) return;
  currentGeometry.computeBoundingBox();
  const box = currentGeometry.boundingBox;
  const size = boundingSize(currentGeometry);
  const maxDim = Math.max(size.x, size.z, size.y, 1e-6);
  const gridSize = maxDim * 2;
  const divisions = 20;
  const t = THEME_SCENE[currentTheme] || THEME_SCENE.dark;
  grid = new THREE.GridHelper(gridSize, divisions, t.gridMajor, t.gridMinor);
  grid.material.transparent = true;
  grid.material.opacity = t.gridOpacity;
  grid.position.set((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2);
  grid.visible = $('gridToggle').checked;
  scene.add(grid);
  requestRender();
}

function applySceneTheme(theme) {
  currentTheme = theme === 'light' ? 'light' : 'dark';
  const t = THEME_SCENE[currentTheme];
  scene.background = new THREE.Color(t.bg);
  material.color.setHex(t.model);
  hemiLight.color.setHex(t.hemiSky);
  hemiLight.groundColor.setHex(t.hemiGround);
  hemiLight.intensity = t.hemiIntensity;
  keyLight.intensity = t.key;
  fillLight.intensity = t.fill;
  holeLineMaterial.color.setHex(t.hole);
  holeGlowMaterial.color.setHex(t.hole);
  holeSelectMaterial.color.setHex(t.holeActive);
  if (cropPlaneMaterial) cropPlaneMaterial.color.setHex(t.crop);
  if (cropBorderMaterial) cropBorderMaterial.color.setHex(t.crop);
  if (cropArrowMaterial) cropArrowMaterial.color.setHex(t.crop);
  rebuildGrid();
  requestRender();
}

// ---------- Stats / UI ----------
function fmtNum(n) {
  const abs = Math.abs(n);
  const digits = abs >= 100 ? 1 : abs >= 10 ? 2 : 3;
  return Number(n.toFixed(digits)).toLocaleString('ru-RU');
}

function unitFactor(unit = displayUnit) {
  return UNIT_FACTORS[unit] || 1;
}

function lengthValue(mm, unit = displayUnit) {
  return mm / unitFactor(unit);
}

function formatLength(mm, unit = displayUnit) {
  return `${fmtNum(lengthValue(mm, unit))} ${UNIT_SYMBOLS[unit]}`;
}

function inputLengthValue(mm) {
  return String(Number(lengthValue(mm).toFixed(4)));
}

function parseLengthInput(value) {
  const n = parseFloat(String(value).replace(',', '.'));
  if (!Number.isFinite(n)) return NaN;
  return n * unitFactor();
}

function updateUnitsHint() {
  const symbol = UNIT_SYMBOLS[displayUnit];
  const hint = $('unitsHint');
  if (hint) {
    hint.textContent = `Габариты и измерения показываются в ${symbol}; геометрия и экспорт — в мм.`;
  }
  for (const el of document.querySelectorAll('.size-unit-label')) el.textContent = symbol;
  if ($('calUnitLabel')) $('calUnitLabel').textContent = symbol;
}

function formatArea(mm2) {
  if (!(mm2 > 0)) return '—';
  if (displayUnit === 'cm') return `${fmtNum(mm2 / 100)} см²`;
  if (displayUnit === 'in') return `${fmtNum(mm2 / 645.16)} in²`;
  if (mm2 >= 1000) return `${fmtNum(mm2 / 100)} см²`;
  return `${fmtNum(mm2)} мм²`;
}

function formatVolume(mm3) {
  if (!(mm3 > 0)) return '—';
  if (displayUnit === 'cm') return `${fmtNum(mm3 / 1000)} см³`;
  if (displayUnit === 'in') return `${fmtNum(mm3 / 16387.064)} in³`;
  if (mm3 >= 1000) return `${fmtNum(mm3 / 1000)} см³`;
  return `${fmtNum(mm3)} мм³`;
}

function formatMass(grams) {
  if (!(grams > 0)) return '—';
  if (grams >= 1000) return `≈ ${fmtNum(grams / 1000)} кг`;
  if (grams >= 1) return `≈ ${fmtNum(grams)} г`;
  return `≈ ${fmtNum(grams * 1000)} мг`;
}

function getDensity() {
  const raw = parseFloat($('materialDensity').value);
  if (!Number.isFinite(raw) || raw <= 0) return 1.24;
  return Math.min(30, Math.max(0.01, raw));
}

function renderMetricValues() {
  if (!currentGeometry || !lastMetrics) {
    $('statArea').textContent = '—';
    $('statVolume').textContent = '—';
    $('statMass').textContent = '—';
    return;
  }
  $('statArea').textContent = formatArea(lastMetrics.area);
  if (lastClosed) {
    $('statVolume').textContent = formatVolume(lastMetrics.volume);
    const volumeCm3 = lastMetrics.volume / 1000;
    $('statMass').textContent = formatMass(volumeCm3 * getDensity());
    $('volumeHint').textContent = lastNonManifold > 0
      ? 'Объём и масса — оценка для закрытой поверхности; неманифолдные рёбра могут немного искажать результат.'
      : 'Объём и масса — для замкнутой модели; плотность влияет только на оценку массы.';
  } else {
    $('statVolume').textContent = '—';
    $('statMass').textContent = '—';
    $('volumeHint').textContent = 'Объём и масса появятся, когда модель станет замкнутой (зашейте отверстия).';
  }
}

function renderHealth(info) {
  const statusEl = $('healthStatus');
  const badge = $('holeBadge');
  if (!currentGeometry || !info) {
    statusEl.className = 'health-status';
    $('healthStatusText').textContent = 'Загрузите модель';
    $('healthParts').textContent = '—';
    $('healthHoles').textContent = '—';
    $('healthNonManifold').textContent = '—';
    badge.hidden = true;
    return;
  }
  $('healthParts').textContent = info.components.toLocaleString('ru-RU');
  $('healthHoles').textContent = info.holes.toLocaleString('ru-RU');
  $('healthNonManifold').textContent = info.nonManifoldEdges.toLocaleString('ru-RU');
  badge.textContent = info.holes.toLocaleString('ru-RU');
  badge.hidden = info.holes === 0;

  if (info.watertight) {
    statusEl.className = 'health-status is-ok';
    $('healthStatusText').textContent = 'Замкнутая (герметичная)';
  } else if (info.nonManifoldEdges > 0) {
    statusEl.className = 'health-status is-bad';
    $('healthStatusText').textContent = 'Есть неманифолдные рёбра';
  } else if (info.boundaryEdges > 0) {
    statusEl.className = 'health-status is-warn';
    $('healthStatusText').textContent = 'Открытая: есть отверстия';
  } else {
    statusEl.className = 'health-status is-warn';
    $('healthStatusText').textContent = 'Проверьте геометрию';
  }
}

/** Синхронный запасной расчёт (используется, когда модель удалена). */
function updateHealth() {
  if (!currentGeometry) {
    renderHealth(null);
    return null;
  }
  const info = analyzeMesh(currentGeometry);
  renderHealth(info);
  return info;
}

function updateBasicStats() {
  if (!currentGeometry) return;
  const size = boundingSize(currentGeometry);
  $('statTriangles').textContent = countTriangles(currentGeometry).toLocaleString('ru-RU');
  $('statVertices').textContent = currentGeometry.getAttribute('position').count.toLocaleString('ru-RU');
  $('statSize').textContent = `${fmtNum(lengthValue(size.x))} × ${fmtNum(lengthValue(size.y))} × ${fmtNum(lengthValue(size.z))} ${UNIT_SYMBOLS[displayUnit]}`;
  $('statFormat').textContent = `${sourceFormat || '—'}${currentGeometry.getAttribute('color') ? ' · цвет' : ''}`;
  syncSizeInputs();
  updateBrushSizeHint();
}

/** Применяет готовый анализ из воркера: здоровье, метрики и подсветку дырок. */
function applyAnalysis(analysis) {
  if (!currentGeometry || !analysis) return;
  const info = analysis.info || null;
  lastMetrics = analysis.metrics || null;
  // Объём и масса считаются для любой закрытой поверхности (нет граничных
  // рёбер/отверстий). Неманифолдные рёбра, которые может оставить упрощение
  // или сшивка, не мешают расчёту — показываем значение как оценку.
  lastClosed = !!(info && info.triangles > 0 && info.boundaryEdges === 0 && info.holes === 0);
  lastNonManifold = info ? info.nonManifoldEdges : 0;
  renderHealth(info);
  renderMetricValues();
  rebuildHoleHighlight(analysis.highlight);
  updateBrushSizeHint();
  if (cropMode) updateCropPlane();
  requestRender();
}

let analysisSeq = 0;

/** Показывает «Анализ…» и просит воркер посчитать анализ в фоне. */
function setAnalysisPending(geometry) {
  const seq = ++analysisSeq;
  lastMetrics = null;
  lastClosed = false;
  lastNonManifold = 0;
  renderMetricValues();
  const statusEl = $('healthStatus');
  if (statusEl) statusEl.className = 'health-status';
  if ($('healthStatusText')) $('healthStatusText').textContent = 'Анализ модели…';
  if ($('healthParts')) $('healthParts').textContent = '…';
  if ($('healthHoles')) $('healthHoles').textContent = '…';
  if ($('healthNonManifold')) $('healthNonManifold').textContent = '…';
  clearHoleHighlight();
  runGeometryOp('analyze', geometry, {}, {}).then((res) => {
    if (seq !== analysisSeq || geometry !== currentGeometry) return;
    applyAnalysis(res.analysis);
  }).catch((err) => {
    if (err && err.name === 'AbortError') {
      // Воркер мог быть остановлен отменой другой операции — повторяем анализ.
      if (seq === analysisSeq && geometry === currentGeometry) {
        setTimeout(() => {
          if (seq === analysisSeq && geometry === currentGeometry) setAnalysisPending(geometry);
        }, 0);
      }
      return;
    }
    if (seq !== analysisSeq || geometry !== currentGeometry) return;
    console.warn('Не удалось проанализировать модель', err);
  });
}

function updateStats(analysis = null) {
  if (!currentGeometry) return;
  updateBasicStats();
  if (analysis) {
    analysisSeq++;
    applyAnalysis(analysis);
  } else {
    setAnalysisPending(currentGeometry);
  }
  requestRender();
}

function clearHoleHighlight() {
  clearHoleSelection();
  if (holeOutline) {
    holeGroup.remove(holeOutline.glow, holeOutline.line);
    holeOutline.geometry.dispose();
    holeOutline = null;
  }
  for (const loop of holeLoops) loop.label.remove();
  holeLoops = [];
  hasHoles = false;
  holeGroup.visible = false;
}

function rebuildHoleHighlight(highlight) {
  clearHoleHighlight();
  if (!currentGeometry || !highlight || !highlight.holes) return;
  const data = highlight;

  // Сортируем по периметру: крупные дырки получают подписи первыми,
  // а мелкие при большом количестве не перегружают DOM.
  const order = data.loops
    .map((pts, idx) => {
      let perimeter = 0;
      const count = pts.length / 3;
      for (let i = 0; i < count; i++) {
        const j = (i + 1) % count;
        const dx = pts[j * 3] - pts[i * 3];
        const dy = pts[j * 3 + 1] - pts[i * 3 + 1];
        const dz = pts[j * 3 + 2] - pts[i * 3 + 2];
        perimeter += Math.hypot(dx, dy, dz);
      }
      return { idx, perimeter };
    })
    .sort((a, b) => b.perimeter - a.perimeter);

  // Все контуры — в одну геометрию: два draw call (свечение + линия)
  // на любое количество отверстий.
  const segments = [];
  order.forEach(({ idx, perimeter }, rank) => {
    const pts = data.loops[idx];
    const count = pts.length / 3;
    for (let i = 0; i < count; i++) {
      const a = i * 3;
      const b = ((i + 1) % count) * 3;
      segments.push(pts[a], pts[a + 1], pts[a + 2], pts[b], pts[b + 1], pts[b + 2]);
    }

    if (rank >= MAX_HOLE_LABELS) return;
    const center = new THREE.Vector3();
    for (let i = 0; i < pts.length; i += 3) {
      center.x += pts[i];
      center.y += pts[i + 1];
      center.z += pts[i + 2];
    }
    center.divideScalar(count);

    let radius = 0;
    for (let i = 0; i < pts.length; i += 3) {
      const dx = pts[i] - center.x;
      const dy = pts[i + 1] - center.y;
      const dz = pts[i + 2] - center.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > radius) radius = d;
    }

    const label = document.createElement('button');
    label.type = 'button';
    label.className = 'hole-label';
    label.title = 'Приблизиться к отверстию и зашить только его';
    label.setAttribute('aria-label', `Дырка ${rank + 1}: приблизиться и зашить`);
    const pip = document.createElement('i');
    pip.className = 'hole-pip';
    const text = document.createElement('span');
    text.textContent = `Дырка ${rank + 1}`;
    label.append(pip, text);
    label.style.display = 'none';
    label.addEventListener('click', (e) => {
      e.stopPropagation();
      selectHole(rank);
    });
    labelsEl.appendChild(label);

    const n = data.normals[idx];
    holeLoops.push({
      center,
      normal: Array.isArray(n) ? new THREE.Vector3().fromArray(n) : (n ? n.clone() : new THREE.Vector3(0, 0, 1)),
      pts,
      perimeter,
      edges: count,
      radius,
      label,
      shown: false,
      x: NaN,
      y: NaN,
    });
  });

  const geo = new LineSegmentsGeometry();
  geo.setPositions(segments);
  const glow = new LineSegments2(geo, holeGlowMaterial);
  glow.renderOrder = 11;
  glow.frustumCulled = false;
  const line = new LineSegments2(geo, holeLineMaterial);
  line.renderOrder = 12;
  line.frustumCulled = false;
  holeGroup.add(glow, line);
  holeOutline = { glow, line, geometry: geo };

  hasHoles = true;
  holeGroup.visible = $('holesToggle').checked;
}

function updateUiState() {
  const hasModel = !!mesh;
  for (const btn of document.querySelectorAll('.sidebar button')) {
    if (btn.closest('.batch-panel')) continue;
    btn.disabled = !hasModel;
  }
  $('undoBtn').disabled = !hasModel || history.length === 0;
  for (const id of ['measureToggle', 'brushToggle', 'rotateToggle', 'holesToggle', 'cropToggle']) $(id).disabled = !hasModel;
  $('snapshotBtn').disabled = !hasModel;
  updateCompareUi();
  updateBatchUi();
}

function applyGeometry(geo, { clearHistory = false, analysis = null } = {}) {
  if (clearHistory) {
    for (const h of history) h.dispose();
    history = [];
  }
  // Любое изменение всегда показывается в режиме «Стало».
  comparePinned = false;
  compareHeld = false;
  showingOriginal = false;
  if (cropMode) setCropMode(false);
  if (rotateDrag) cancelRotateDrag();
  if (mesh) {
    mesh.position.set(0, 0, 0);
    mesh.quaternion.identity();
    mesh.scale.set(1, 1, 1);
    mesh.geometry = geo;
  } else {
    mesh = new THREE.Mesh(geo, material);
    scene.add(mesh);
  }
  currentGeometry = geo;
  cameraTween = null;
  material.vertexColors = !!geo.getAttribute('color');
  material.needsUpdate = true;
  clearMeasurements();
  clearBrushHighlight();
  if (brushRing) brushRing.visible = false;
  resetPrintCheck();
  rebuildGrid();
  updateStats(analysis);
  updateUiState();
  queueSessionSave();
  requestRender();
}

const HISTORY_TRIS_BUDGET = 2_000_000;

function applyEdit(newGeometry, analysis = null) {
  history.push(currentGeometry);
  // Ограничиваем историю и по числу шагов, и по суммарному объёму геометрии,
  // чтобы тяжёлые сканы не держали в памяти сотни мегабайт.
  let totalTris = 0;
  for (const g of history) totalTris += countTriangles(g);
  while (history.length > MAX_HISTORY || (history.length > 1 && totalTris > HISTORY_TRIS_BUDGET)) {
    const old = history.shift();
    totalTris -= countTriangles(old);
    if (old !== originalGeometry) old.dispose();
  }
  applyGeometry(newGeometry, { analysis });
}

// ---------- File parsing ----------
function readAttrColor(geometry) {
  const attr = geometry.getAttribute('color');
  if (!attr) return null;
  const norm = attr.normalized ? 1 / (attr.array instanceof Uint16Array ? 65535 : 255) : 1;
  return { attr, norm };
}

/** Склеивает все меши из Group (OBJ/GLB с несколькими объектами) в одну геометрию. */
function mergeGroup(group) {
  group.updateMatrixWorld(true);
  const positions = [];
  const colors = [];
  const v = new THREE.Vector3();
  const base = new THREE.Color();

  group.traverse((obj) => {
    if (!obj.isMesh) return;
    const geo = obj.geometry;
    const pos = geo.getAttribute('position');
    if (!pos) return;
    const index = geo.getIndex();
    const colorInfo = readAttrColor(geo);
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    base.setRGB(0.72, 0.76, 0.82);
    if (!colorInfo && mat && mat.color) base.copy(mat.color);

    const count = index ? index.count : pos.count;
    for (let i = 0; i < count; i++) {
      const vi = index ? index.getX(i) : i;
      v.fromBufferAttribute(pos, vi).applyMatrix4(obj.matrixWorld);
      positions.push(v.x, v.y, v.z);
      if (colorInfo) {
        colors.push(
          colorInfo.attr.getX(vi) * colorInfo.norm,
          colorInfo.attr.getY(vi) * colorInfo.norm,
          colorInfo.attr.getZ(vi) * colorInfo.norm,
        );
      } else {
        colors.push(base.r, base.g, base.b);
      }
    }
  });

  if (!positions.length) throw new Error('В файле не найдено геометрии');
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return out;
}

async function parseFile(file, buffer) {
  const ext = file.name.split('.').pop().toLowerCase();
  switch (ext) {
    case 'stl': {
      const geo = new STLLoader().parse(buffer);
      geo.deleteAttribute('normal');
      return { geo, format: 'STL' };
    }
    case 'ply': {
      const geo = new PLYLoader().parse(buffer);
      return { geo, format: 'PLY' };
    }
    case 'obj': {
      const text = new TextDecoder().decode(buffer);
      const group = new OBJLoader().parse(text);
      const geo = mergeGroup(group);
      return { geo, format: 'OBJ' };
    }
    case 'glb':
    case 'gltf': {
      const gltf = await new GLTFLoader().parseAsync(buffer, '');
      const geo = mergeGroup(gltf.scene);
      return { geo, format: ext.toUpperCase() };
    }
    default:
      throw new Error(`Неподдерживаемый формат .${ext}. Доступны: STL, OBJ, PLY, GLB, GLTF`);
  }
}

// ---------- Loading ----------
function fileExt(name) {
  return String(name || '').split('.').pop().toLowerCase();
}

function isSupportedFile(file) {
  return !!file && SUPPORTED_EXTS.includes(fileExt(file.name));
}

function fileLabel(name, format, bytes) {
  const parts = [name];
  if (format) parts.push(format);
  if (typeof bytes === 'number' && bytes > 0) parts.push(`${(bytes / 1024 / 1024).toFixed(2)} МБ`);
  return parts.join(' · ');
}

async function parseAndWeldFile(file, onProgress) {
  const buffer = await file.arrayBuffer();
  const { geo: raw, format } = await parseFile(file, buffer);
  const res = await runGeometryOp('weld', raw, {}, { onProgress });
  const welded = res.geometry;
  if (raw !== welded) raw.dispose();
  if (countTriangles(welded) === 0) {
    welded.dispose();
    throw new Error('Модель пустая или повреждена');
  }
  return { geo: welded, format, analysis: res.analysis || null };
}

let modelEpoch = 0;

async function loadFile(file) {
  if (!file) return;
  const ext = fileExt(file.name);
  if (!SUPPORTED_EXTS.includes(ext)) {
    toast(`Формат .${ext} не поддерживается`, true);
    return;
  }
  if (batchRunning) {
    toast('Дождитесь окончания пакетной обработки', true);
    return;
  }
  const epoch = ++modelEpoch;

  await withBusy('Загрузка и подготовка модели…', async () => {
    setBusyProgress(0.08, 'Загрузка и подготовка модели…');
    const { geo: welded, format, analysis } = await parseAndWeldFile(file, (p, label) => {
      if (epoch !== modelEpoch) return;
      setBusyProgress(0.15 + 0.25 * p, label ? `Загрузка: ${label.toLowerCase()}` : 'Загрузка и подготовка модели…');
    });
    // Пока файл читался и склеивался, мог быть запущен другой файл или сброс.
    if (epoch !== modelEpoch) {
      welded.dispose();
      return;
    }

    if (batchItems.length) clearBatch({ silent: true });

    if (rotateMode) setRotateMode(false);

    // Сброс прошлой модели
    clearMeasurements();
    for (const h of history) h.dispose();
    history = [];
    if (mesh) {
      scene.remove(mesh);
      mesh.geometry = null;
      mesh = null;
    }
    if (currentGeometry) {
      currentGeometry.dispose();
      currentGeometry = null;
    }
    if (originalGeometry) {
      originalGeometry.dispose();
      originalGeometry = null;
    }

    sourceFormat = format;
    sourceName = file.name;
    sourceSize = file.size || 0;
    comparePinned = false;
    compareHeld = false;
    showingOriginal = false;
    setBrushMode(false);
    setMeasureMode(false);
    if (cropMode) setCropMode(false);

    originalGeometry = cloneClean(welded);
    originalNeedsSave = true;
    $('holesToggle').checked = true;
    applyGeometry(welded, { analysis });
    mesh.name = file.name;

    fileNameBase = file.name.replace(/\.[^.]+$/, '') || 'scan';
    fileNameEl.textContent = fileLabel(file.name, format, sourceSize);
    emptyState.hidden = true;

    rebuildGrid();
    fitCamera();
    updateUiState();
    toast(`Загружено: ${file.name}`);
  });
}

function resetModel() {
  if (!originalGeometry) return;
  for (const h of history) h.dispose();
  history = [];
  if (currentGeometry) currentGeometry.dispose();
  mesh.geometry = null;
  const geo = cloneClean(originalGeometry);
  applyGeometry(geo);
  rebuildGrid();
  fitCamera();
  updateUiState();
  toast('Изменения сброшены');
}

function undo() {
  if (!history.length) return;
  const prev = history.pop();
  const old = currentGeometry;
  comparePinned = false;
  compareHeld = false;
  showingOriginal = false;
  if (cropMode) setCropMode(false);
  mesh.geometry = prev;
  currentGeometry = prev;
  cameraTween = null;
  old.dispose();
  material.vertexColors = !!prev.getAttribute('color');
  material.needsUpdate = true;
  clearMeasurements();
  clearBrushHighlight();
  brushRing.visible = false;
  resetPrintCheck();
  rebuildGrid();
  updateStats();
  updateUiState();
  queueSessionSave();
  requestRender();
}

// ---------- Print check ----------
let printCheckSeq = 0;

function resetPrintCheck() {
  printCheckSeq++;
  const result = $('printCheckResult');
  if (result) result.hidden = true;
  const notes = $('printNotes');
  if (notes) notes.textContent = '';
}

function renderPrintCheck(res) {
  const result = $('printCheckResult');
  if (!result) return;
  result.hidden = false;
  const notes = [];
  let hasBad = false;
  let hasWarn = false;

  const shells = res.shells || 0;
  $('printShells').textContent = shells.toLocaleString('ru-RU');
  if (shells > 1) {
    hasWarn = true;
    notes.push({ cls: 'is-warn', text: `Оболочек: ${shells}. Убедитесь, что все части нужны, или удалите лишние фрагменты.` });
  }

  $('printMinZ').textContent = formatLength(res.minZ);
  const tol = Math.max((res.height || 1) * 1e-4, 0.01);
  if (res.onBed) {
    notes.push({ cls: 'is-ok', text: 'Модель стоит на столе (минимальный Z ≈ 0).' });
  } else if (res.minZ < -tol) {
    hasWarn = true;
    notes.push({ cls: 'is-warn', text: `Модель ниже стола на ${formatLength(Math.abs(res.minZ))} — поднимите кнопкой «На пол (Y=0)».` });
  } else {
    hasWarn = true;
    notes.push({ cls: 'is-warn', text: `Модель висит над столом на ${formatLength(Math.max(0, res.minZ))} — опустите кнопкой «На пол (Y=0)».` });
  }

  const selfCount = res.selfIntersections || 0;
  $('printSelf').textContent = selfCount > 0 ? selfCount.toLocaleString('ru-RU') : 'не найдены';
  if (selfCount > 0) {
    hasBad = true;
    notes.push({ cls: 'is-bad', text: `Самопересечения: ${selfCount.toLocaleString('ru-RU')}. Слайсер может построить некорректные слои — попробуйте «Починить всё» или проверьте модель.` });
  }
  if (res.selfIntersectionLimited) {
    hasWarn = true;
    notes.push({ cls: 'is-warn', text: 'Проверка самопересечений остановлена из-за большого числа кандидатов — результат неполный.' });
  }

  const thinCount = res.thinPlaces || 0;
  if (thinCount > 0) {
    hasWarn = true;
    const minT = res.minThickness !== null && Number.isFinite(res.minThickness) ? `, мин. ${fmtNum(res.minThickness)} мм` : '';
    $('printThin').textContent = `${thinCount.toLocaleString('ru-RU')}${minT}`;
    notes.push({ cls: 'is-warn', text: `Тонкие места тоньше ${fmtNum(res.thinThreshold)} мм: ${thinCount.toLocaleString('ru-RU')} по эвристике${minT}. Проверьте прочность стенок.` });
  } else {
    $('printThin').textContent = 'не найдены';
  }

  const statusEl = $('printStatus');
  const statusText = $('printStatusText');
  if (hasBad) {
    statusEl.className = 'health-status is-bad';
    statusText.textContent = 'Есть замечания для печати';
  } else if (hasWarn) {
    statusEl.className = 'health-status is-warn';
    statusText.textContent = 'Есть предупреждения';
  } else {
    statusEl.className = 'health-status is-ok';
    statusText.textContent = 'Готово к печати';
    notes.push({ cls: 'is-ok', text: 'Самопересечений и тонких мест не найдено.' });
  }

  const list = $('printNotes');
  if (list) {
    list.textContent = '';
    for (const n of notes) {
      const li = document.createElement('li');
      li.className = n.cls || '';
      li.textContent = n.text;
      list.appendChild(li);
    }
  }
}

async function runPrintCheck() {
  if (!currentGeometry || busyEl.hidden === false) return;
  const rawWall = parseFloat(String($('printMinWall').value).replace(',', '.'));
  const minWall = Number.isFinite(rawWall) && rawWall > 0 ? Math.min(50, Math.max(0.05, rawWall)) : 0.8;
  $('printMinWall').value = String(Number(minWall.toFixed(3)));
  const seq = ++printCheckSeq;
  await withBusy('Проверка печати…', async () => {
    setBusyProgress(0.02, 'Проверка печати: анализ…');
    const res = await runGeometryOp('printCheck', currentGeometry, { minWall }, {
      onProgress: (p, label) => setBusyProgress(p, label ? `Печать: ${label.toLowerCase()}` : undefined),
    });
    if (seq !== printCheckSeq) return;
    renderPrintCheck(res);
    toast('Проверка печати завершена');
  });
}

function updateSnapshotBgUi() {
  const transparent = $('snapshotTransparent').checked;
  const input = $('snapshotBg');
  const field = $('snapshotBgField');
  if (input) input.disabled = transparent;
  if (field) field.classList.toggle('is-disabled', transparent);
}

// ---------- Full page reset ----------
function resetAllParameters() {
  $('materialSelect').value = '1.24';
  $('materialDensity').value = '1.24';
  displayUnit = 'mm';
  $('displayUnit').value = 'mm';
  try {
    localStorage.removeItem(UNIT_KEY);
  } catch {
    // localStorage недоступен
  }
  $('wireframeToggle').checked = false;
  $('gridToggle').checked = true;
  $('cleanThreshold').value = '1';
  $('fillMaxEdges').value = '500';
  $('fillSmoothToggle').checked = true;
  $('holeCardSmooth').checked = true;
  $('smoothIter').value = '3';
  $('smoothIterVal').textContent = '3';
  $('smoothStrength').value = '0.5';
  $('smoothStrengthVal').textContent = '0.50';
  $('simplifyPct').value = '50';
  $('simplifyPctVal').textContent = '50';
  $('brushSize').value = '3';
  $('cropCap').checked = true;
  $('cropPos').value = '50';
  $('cropPosVal').textContent = '50';
  cropAxis = 'x';
  for (const btn of document.querySelectorAll('[data-crop-axis]')) {
    btn.classList.toggle('is-active', btn.dataset.cropAxis === 'x');
  }
  $('cropToggle').checked = false;
  $('measureToggle').checked = false;
  $('brushToggle').checked = false;
  $('rotateToggle').checked = false;
  $('holesToggle').checked = true;
  $('sizeXInput').value = '';
  $('sizeYInput').value = '';
  $('sizeZInput').value = '';
  $('sizeSummary').textContent = '';
  $('sizeLock').checked = true;
  $('shiftX').value = '0';
  $('shiftY').value = '0';
  $('shiftZ').value = '0';
  $('scaleFactor').value = '1';
  $('fileUnitSelect').value = 'mm';
  $('stlEncoding').value = 'binary';
  $('snapshotTransparent').checked = false;
  $('snapshot2x').checked = false;
  $('snapshotBg').value = '#ffffff';
  $('printMinWall').value = '0.8';
  $('calTargetSize').value = '';
  lastSizeAspect = { x: 1, y: 1, z: 1 };
  lastSizeEditedAxis = 'y';
  updateSnapshotBgUi();
}

function openResetModal() {
  const modal = $('resetModal');
  if (!modal) return;
  modal.hidden = false;
  const cancel = $('resetCancelBtn');
  if (cancel) cancel.focus();
}

function closeResetModal() {
  const modal = $('resetModal');
  if (modal) modal.hidden = true;
}

async function resetPage() {
  closeResetModal();
  modelEpoch++;
  // Останавливаем фоновые задачи и пакет.
  terminateGeometryWorker('Страница сброшена');
  batchRunning = false;
  batchAbort = false;
  resetBatchProgress();
  cancelScheduledSessionSave();
  sessionPending = false;
  sessionSuppressed = true;
  originalNeedsSave = false;
  originalSavedRef = null;
  currentSavedRef = null;
  serializedCurrent = null;
  serializedCurrentRef = null;
  try {
    await clearSession();
  } catch {
    // IndexedDB может быть недоступен
  }

  // Выключаем режимы до удаления геометрии.
  if (rotateDrag) cancelRotateDrag();
  if (rotateMode) setRotateMode(false);
  if (brushMode) setBrushMode(false);
  if (measureMode) setMeasureMode(false);
  if (cropMode) setCropMode(false);
  resetCompare();
  clearHoleSelection();
  clearMeasurements();
  clearBrushHighlight();
  if (brushRing) brushRing.visible = false;
  cameraTween = null;

  for (const h of history) h.dispose();
  history = [];
  if (mesh) {
    scene.remove(mesh);
    mesh.geometry = null;
    mesh = null;
  }
  if (currentGeometry) {
    currentGeometry.dispose();
    currentGeometry = null;
  }
  if (originalGeometry) {
    originalGeometry.dispose();
    originalGeometry = null;
  }
  clearHoleHighlight();
  if (grid) {
    scene.remove(grid);
    grid.geometry.dispose();
    grid.material.dispose();
    grid = null;
  }
  for (const item of batchItems) {
    if (item.geometry) item.geometry.dispose();
    item.geometry = null;
  }
  batchItems = [];
  resetPrintCheck();

  resetAllParameters();
  if (projectionMode !== 'perspective') setProjectionMode('perspective');
  setCameraAspect(viewportAspect());
  perspCamera.position.set(150, 120, 180);
  perspCamera.near = 0.1;
  perspCamera.far = 100000;
  perspCamera.updateProjectionMatrix();
  orthoCamera.position.copy(perspCamera.position);
  controls.target.set(0, 0, 0);
  controls.update();

  fileNameBase = 'scan';
  sourceFormat = '';
  sourceName = 'scan';
  sourceSize = 0;
  lastMetrics = null;
  lastClosed = false;
  lastNonManifold = 0;
  fileNameEl.textContent = 'Файл не загружен';
  for (const id of ['statTriangles', 'statVertices', 'statSize', 'statArea', 'statVolume', 'statMass', 'statFormat']) {
    $(id).textContent = '—';
  }
  updateHealth();
  material.vertexColors = false;
  material.wireframe = false;
  material.needsUpdate = true;
  applySceneTheme(currentTheme);
  emptyState.hidden = false;
  updateBatchEmptyState(false);
  updateUnitsHint();
  updateMeasureHint();
  updateUiState();
  sessionSuppressed = false;
  setAutosaveHint('Автосохранение включено: модель восстановится после перезагрузки.');
  requestRender();
  toast('Страница сброшена к начальному состоянию');
}

// ---------- Session autosave (IndexedDB) ----------
// Оригинал модели хранится отдельным ключом и пишется один раз после загрузки;
// при редактировании сохраняется только текущая геометрия. Запись откладывается
// до простоя, чтобы не конкурировать с рендером и геометрическими операциями.
let sessionSaveTimer = null;
let sessionIdleHandle = null;
let sessionPending = false;
let sessionSuppressed = false;
let sessionSaveChain = Promise.resolve();
let originalSavedRef = null;
let currentSavedRef = null;
let serializedCurrent = null;
let serializedCurrentRef = null;
let originalNeedsSave = false;

function getSerializedCurrent() {
  if (serializedCurrentRef !== currentGeometry || !serializedCurrent) {
    serializedCurrent = serializeGeometry(currentGeometry);
    serializedCurrentRef = currentGeometry;
  }
  return serializedCurrent;
}

function cancelScheduledSessionSave() {
  if (sessionSaveTimer) {
    clearTimeout(sessionSaveTimer);
    sessionSaveTimer = null;
  }
  if (sessionIdleHandle && typeof cancelIdleCallback === 'function') {
    cancelIdleCallback(sessionIdleHandle);
  }
  sessionIdleHandle = null;
}

function setAutosaveHint(text) {
  const hint = $('autosaveHint');
  if (hint) hint.textContent = text;
}

function queueSessionSave(delay = 1200, { force = false } = {}) {
  if (!originalGeometry || !currentGeometry || sessionSuppressed) return;
  if (!force && !originalNeedsSave && originalSavedRef === originalGeometry && currentSavedRef === currentGeometry) {
    return;
  }
  sessionPending = true;
  cancelScheduledSessionSave();
  setAutosaveHint('Автосохранение: сохраняем…');
  sessionSaveTimer = setTimeout(() => {
    sessionSaveTimer = null;
    const run = () => {
      sessionIdleHandle = null;
      saveSessionNow();
    };
    if (typeof requestIdleCallback === 'function') {
      sessionIdleHandle = requestIdleCallback(run, { timeout: 1500 });
    } else {
      run();
    }
  }, delay);
}

function saveSessionNow() {
  if (!originalGeometry || !currentGeometry) return sessionSaveChain;
  const original = originalGeometry;
  const current = currentGeometry;
  const needsOriginal = originalNeedsSave || originalSavedRef !== original;
  const meta = {
    name: sourceName,
    base: fileNameBase,
    format: sourceFormat,
    size: sourceSize,
  };
  const cameraData = {
    position: camera.position.toArray(),
    target: controls.target.toArray(),
    projection: projectionMode,
  };
  const prefs = {
    density: getDensity(),
    material: $('materialSelect').value,
  };

  const task = async () => {
    try {
      if (sessionSuppressed || !originalGeometry || !currentGeometry) return;
      if (originalGeometry !== original && currentGeometry !== current) return;
      if (needsOriginal) {
        if (originalGeometry !== original) return;
        await writeSessionOriginal(serializeGeometry(original));
        if (originalGeometry === original) {
          originalNeedsSave = false;
          originalSavedRef = original;
        }
      }
      if (originalGeometry !== original || currentGeometry !== current) return;
      const serialized = serializedCurrentRef === current && serializedCurrent
        ? serializedCurrent
        : serializeGeometry(current);
      await writeSessionCurrent({ meta, camera: cameraData, prefs, current: serialized });
      if (currentGeometry === current && originalGeometry === original) {
        currentSavedRef = current;
        sessionPending = false;
        if (serializedCurrentRef === current) {
          serializedCurrent = null;
          serializedCurrentRef = null;
        }
      }
      const time = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
      setAutosaveHint(`Автосохранение: сохранено в ${time}`);
    } catch (err) {
      console.warn('Session autosave failed', err);
      setAutosaveHint('Автосохранение недоступно в этом браузере.');
    }
  };
  sessionSaveChain = sessionSaveChain.then(task, task);
  return sessionSaveChain;
}

function flushSessionSave() {
  // Досрочно сохраняем только при наличии реальных несохранённых изменений.
  if (!sessionPending && !originalNeedsSave) return;
  cancelScheduledSessionSave();
  saveSessionNow();
}

async function restoreSession() {
  const epochAtStart = modelEpoch;
  try {
    const data = await readSession();
    if (!data || !data.current || !data.original) return;
    if (modelEpoch !== epochAtStart || mesh || batchItems.length) return;
    const current = deserializeGeometry(data.current);
    const original = deserializeGeometry(data.original);
    if (!current || !original || countTriangles(current) === 0) {
      if (current) current.dispose();
      if (original) original.dispose();
      return;
    }

    originalGeometry = original;
    sourceFormat = data.meta?.format || '';
    sourceName = data.meta?.name || data.meta?.base || 'scan';
    sourceSize = Number.isFinite(data.meta?.size) ? data.meta.size : 0;
    fileNameBase = data.meta?.base || sourceName.replace(/\.[^.]+$/, '') || 'scan';

    const prefs = data.prefs || {};
    if (Number.isFinite(prefs.density) && prefs.density > 0) {
      const d = Math.min(30, Math.max(0.01, prefs.density));
      $('materialDensity').value = String(d);
      const match = Array.from($('materialSelect').options).find(
        (o) => Math.abs(parseFloat(o.value) - d) < 0.005,
      );
      if (match) $('materialSelect').value = match.value;
    }

    comparePinned = false;
    compareHeld = false;
    showingOriginal = false;
    setBrushMode(false);
    setMeasureMode(false);
    setRotateMode(false);
    if (cropMode) setCropMode(false);
    $('holesToggle').checked = true;
    sessionSuppressed = true;
    try {
      applyGeometry(current);
    } finally {
      sessionSuppressed = false;
    }
    originalNeedsSave = false;
    originalSavedRef = original;
    currentSavedRef = current;
    sessionPending = false;
    mesh.name = sourceName;
    fileNameEl.textContent = `${fileLabel(sourceName, sourceFormat, sourceSize)} · восстановлено`;
    emptyState.hidden = true;

    rebuildGrid();
    fitCamera();
    if (
      data.camera &&
      Array.isArray(data.camera.position) &&
      data.camera.position.length === 3 &&
      data.camera.position.every(Number.isFinite)
    ) {
      if (data.camera.projection === 'ortho') setProjectionMode('ortho');
      else if (projectionMode !== 'perspective') setProjectionMode('perspective');
      camera.position.fromArray(data.camera.position);
      if (
        Array.isArray(data.camera.target) &&
        data.camera.target.length === 3 &&
        data.camera.target.every(Number.isFinite)
      ) {
        controls.target.fromArray(data.camera.target);
      }
      controls.update();
    }
    updateUiState();
    setAutosaveHint('Автосохранение: сессия восстановлена из браузера.');
    toast('Сессия восстановлена из браузера');
  } catch (err) {
    console.warn('Session restore failed', err);
  }
}

window.addEventListener('pagehide', flushSessionSave);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushSessionSave();
});

// ---------- Batch mode ----------
let batchItems = [];
let batchItemSeq = 0;
let batchRunning = false;
let batchAbort = false;

function updateBatchProgress(fraction, text) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
  const wrap = $('batchProgress');
  const bar = $('batchProgressBar');
  const label = $('batchProgressText');
  const cancel = $('batchCancelBtn');
  if (wrap) wrap.hidden = false;
  if (bar) bar.style.width = `${Math.round(clamped * 100)}%`;
  if (label && text) label.textContent = text;
  if (cancel) cancel.disabled = false;
  setBusyProgress(clamped, text);
}

function resetBatchProgress() {
  const wrap = $('batchProgress');
  const bar = $('batchProgressBar');
  const label = $('batchProgressText');
  const cancel = $('batchCancelBtn');
  if (wrap) wrap.hidden = true;
  if (bar) bar.style.width = '0%';
  if (label) label.textContent = 'Обработка…';
  if (cancel) cancel.disabled = false;
}

function cancelBatch() {
  if (!batchRunning) return;
  batchAbort = true;
  terminateGeometryWorker('Пакетная обработка отменена');
  const cancel = $('batchCancelBtn');
  if (cancel) cancel.disabled = true;
  toast('Отмена пакетной обработки…');
}

function batchStatusText(item) {
  if (item.status === 'queued') return 'В очереди';
  if (item.status === 'processing') return 'Обработка…';
  if (item.status === 'error') return `Ошибка: ${item.error || 'не удалось обработать'}`;
  const parts = [
    `${item.originalTris.toLocaleString('ru-RU')} → ${item.finalTris.toLocaleString('ru-RU')} тр.`,
  ];
  if (item.holesFilled) parts.push(`дырок: ${item.holesFilled}`);
  if (item.removedTris) parts.push(`шум: −${item.removedTris.toLocaleString('ru-RU')}`);
  if (item.simplified) parts.push('облегчено для веба');
  if (!item.holesFilled && !item.removedTris && !item.simplified) parts.push('без изменений');
  return parts.join(' · ');
}

function updateBatchUi() {
  const panel = $('batchPanel');
  if (!panel) return;
  const hasItems = batchItems.length > 0;
  panel.hidden = !hasItems;

  const doneCount = batchItems.filter((it) => it.status === 'done').length;
  const errCount = batchItems.filter((it) => it.status === 'error').length;
  const pendingCount = batchItems.filter((it) => it.status === 'queued' || it.status === 'processing').length;
  $('batchSummary').textContent = hasItems
    ? `Файлов: ${batchItems.length} · готово: ${doneCount}${pendingCount ? ` · в очереди: ${pendingCount}` : ''}${errCount ? ` · ошибок: ${errCount}` : ''}`
    : 'Файлов: 0';

  $('batchAllBtn').disabled = !hasItems || batchRunning;
  $('batchProcessBtn').disabled = !hasItems || batchRunning;
  $('batchExportBtn').disabled = !hasItems || batchRunning || doneCount === 0;
  $('batchClearBtn').disabled = !hasItems || batchRunning;
  if (!batchRunning && $('batchProgress')) $('batchProgress').hidden = true;

  const list = $('batchList');
  list.textContent = '';
  for (const item of batchItems) {
    const li = document.createElement('li');
    li.className = `batch-item is-${item.status}`;

    const main = document.createElement('div');
    main.className = 'batch-item-main';
    const name = document.createElement('span');
    name.className = 'batch-item-name';
    name.textContent = item.name;
    name.title = item.name;
    const meta = document.createElement('span');
    meta.className = 'batch-item-meta';
    meta.textContent = `${item.format} · ${((item.size || 0) / 1024 / 1024).toFixed(2)} МБ`;
    const status = document.createElement('span');
    status.className = 'batch-item-status';
    status.textContent = batchStatusText(item);
    main.append(name, meta, status);

    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'batch-open-btn';
    open.textContent = 'Открыть';
    open.dataset.batchOpen = String(item.id);
    open.disabled = batchRunning || item.status === 'processing';
    open.addEventListener('click', () => openBatchItem(item.id));

    li.append(main, open);
    list.appendChild(li);
  }
  updateBatchEmptyState(hasItems && !mesh);
}

function updateBatchEmptyState(active) {
  const h3 = emptyState.querySelector('h3');
  const p = emptyState.querySelector('p');
  const openBtn = $('emptyOpenBtn');
  if (!h3 || !p || !openBtn) return;
  if (active) {
    emptyState.hidden = false;
    h3.textContent = 'Файлы добавлены в пакет';
    p.textContent = 'Нажмите «Обработать и экспортировать» в панели «Пакетный режим» — исправление, облегчение для веба и экспорт одним нажатием.';
    openBtn.hidden = true;
  } else if (!mesh) {
    emptyState.hidden = false;
    h3.textContent = 'Перетащите 3D-скан сюда';
    p.textContent = 'STL, OBJ, PLY, GLB · несколько файлов сразу — пакетная обработка · всё локально в браузере';
    openBtn.hidden = false;
  }
}

function addBatchFiles(files) {
  if (batchRunning) {
    toast('Дождитесь окончания пакетной обработки', true);
    return;
  }
  const list = Array.from(files || []);
  const accepted = [];
  const rejected = [];
  for (const file of list) {
    if (isSupportedFile(file)) accepted.push(file);
    else rejected.push(file.name);
  }
  if (!accepted.length) {
    toast('Среди файлов нет поддерживаемых сканов (STL, OBJ, PLY, GLB, GLTF)', true);
    return;
  }
  for (const file of accepted) {
    const ext = fileExt(file.name);
    batchItems.push({
      id: ++batchItemSeq,
      file,
      name: file.name,
      baseName: file.name.replace(/\.[^.]+$/, '') || 'scan',
      format: ext.toUpperCase(),
      size: file.size || 0,
      status: 'queued',
      originalTris: 0,
      finalTris: 0,
      removedTris: 0,
      holesFilled: 0,
      simplified: false,
      error: '',
      geometry: null,
    });
  }
  updateBatchUi();
  const panel = $('batchPanel');
  panel.hidden = false;
  const sidebar = document.querySelector('.sidebar');
  if (sidebar) {
    if (window.matchMedia('(max-width: 820px)').matches) {
      const delta = panel.getBoundingClientRect().left - sidebar.getBoundingClientRect().left;
      sidebar.scrollTo({ left: sidebar.scrollLeft + delta - 12, top: 0, behavior: 'smooth' });
    } else {
      sidebar.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }
  let msg = `В пакет добавлено файлов: ${accepted.length}`;
  if (rejected.length) msg += ` · пропущено: ${rejected.length}`;
  toast(msg);
}

function clearBatch({ silent = false } = {}) {
  if (batchRunning) return;
  for (const item of batchItems) {
    if (item.geometry) item.geometry.dispose();
    item.geometry = null;
    item.analysis = null;
  }
  batchItems = [];
  updateBatchUi();
  if (!silent) toast('Пакет очищен');
}

function openBatchItem(id) {
  if (batchRunning) return;
  const item = batchItems.find((it) => it.id === id);
  if (!item) return;
  loadFile(item.file);
}

async function processBatch({ exportAfter = false } = {}) {
  if (batchRunning || !batchItems.length) return;
  const pending = batchItems.filter((item) => item.status !== 'done');
  if (!pending.length && !exportAfter) {
    toast('Все файлы уже обработаны');
    return;
  }
  if (!pending.length && exportAfter && !batchItems.some((it) => it.status === 'done' && it.geometry)) {
    toast('Нет готовых файлов для экспорта', true);
    return;
  }

  batchRunning = true;
  batchAbort = false;
  updateBatchUi();
  let ok = 0;
  let failed = 0;
  let exported = 0;
  let cancelled = false;
  try {
    await withBusy('Пакетная обработка…', async () => {
      for (let i = 0; i < pending.length; i++) {
        if (batchAbort) break;
        const item = pending[i];
        item.status = 'processing';
        item.error = '';
        updateBatchUi();
        const setProgress = (local, text) => {
          const global = (i + Math.max(0, Math.min(1, local))) / pending.length;
          updateBatchProgress(
            global,
            text || `Пакетная обработка ${i + 1} из ${pending.length}: ${item.name}`,
          );
        };
        setProgress(0.02, `Пакетная обработка ${i + 1} из ${pending.length}: ${item.name}`);
        await nextPaint();
        try {
          const { geo: welded, analysis: weldedAnalysis } = await parseAndWeldFile(item.file, (p, label) => {
            setProgress(0.05 + 0.18 * p, label ? `Файл ${i + 1}/${pending.length}: ${item.name} — ${label.toLowerCase()}` : undefined);
          });
          if (batchAbort) throw Object.assign(new Error('Отменено'), { name: 'AbortError' });
          const originalTris = countTriangles(welded);
          setProgress(0.25, `Файл ${i + 1}/${pending.length}: ${item.name} — исправление…`);
          const fix = await runGeometryOp('autoFix', welded, {}, {
            onProgress: (p, label) => setProgress(
              0.25 + 0.4 * p,
              `Файл ${i + 1}/${pending.length}: ${item.name}${label ? ` — ${label.toLowerCase()}` : ''}`,
            ),
          });
          if (batchAbort) throw Object.assign(new Error('Отменено'), { name: 'AbortError' });
          let working = fix.changed ? fix.geometry : welded;
          let analysis = fix.changed ? fix.analysis : weldedAnalysis;
          if (fix.changed && working !== welded) welded.dispose();
          let simplified = false;
          const beforeWeb = countTriangles(working);
          if (beforeWeb > BATCH_TARGET_TRIS) {
            setProgress(0.68, `Файл ${i + 1}/${pending.length}: ${item.name} — облегчение для веба…`);
            const simp = await runGeometryOp('simplify', working, { keepFraction: BATCH_TARGET_TRIS / beforeWeb }, {
              onProgress: (p, label) => setProgress(
                0.68 + 0.3 * p,
                `Файл ${i + 1}/${pending.length}: ${item.name}${label ? ` — ${label.toLowerCase()}` : ''}`,
              ),
            });
            if (batchAbort) {
              if (simp.geometry) simp.geometry.dispose();
              throw Object.assign(new Error('Отменено'), { name: 'AbortError' });
            }
            working.dispose();
            working = simp.geometry;
            analysis = simp.analysis;
            simplified = true;
          }
          if (item.geometry) item.geometry.dispose();
          item.geometry = working;
          item.analysis = analysis;
          item.originalTris = originalTris;
          item.finalTris = countTriangles(working);
          item.removedTris = fix.removedTris;
          item.holesFilled = fix.holesFilled;
          item.simplified = simplified;
          item.status = 'done';
          ok++;
          setProgress(Math.min(1, 0.99), `Файл ${i + 1}/${pending.length} готов: ${item.name}`);
        } catch (err) {
          if (batchAbort || (err && err.name === 'AbortError')) {
            cancelled = true;
            item.status = 'queued';
            item.error = '';
            updateBatchUi();
            break;
          }
          console.error('Batch item failed', item.name, err);
          item.status = 'error';
          item.error = err && err.message ? err.message : String(err);
          failed++;
        }
        updateBatchUi();
        await nextPaint();
      }
      if (batchAbort) {
        cancelled = true;
      } else if (exportAfter) {
        setBusyProgress(0.99, 'Экспорт пакета…');
        busyText.textContent = 'Экспорт пакета…';
        await nextPaint();
        exported = await exportBatchItems({ base: 0.99, span: 0.01 });
        if (batchAbort) cancelled = true;
      }
    }, {
      cancelable: true,
      onCancel: cancelBatch,
    });
  } finally {
    batchRunning = false;
    batchAbort = false;
    resetBatchProgress();
    updateBatchUi();
  }

  if (cancelled) {
    toast(pending.length ? 'Пакетная обработка отменена' : 'Экспорт отменён');
    return;
  }
  if (exportAfter) {
    if (pending.length) {
      toast(`Пакет: обработано ${ok}${failed ? `, ошибок ${failed}` : ''}, в ZIP ${exported} файл(ов) + отчёт`);
    } else if (exported) {
      toast(`ZIP сохранён: ${exported} файл(ов) + report.csv`);
    }
  } else if (pending.length) {
    toast(`Пакет обработан: готово ${ok}${failed ? `, ошибок ${failed}` : ''}`);
  }
}

async function exportBatchItems({ base = 0, span = 1 } = {}) {
  const format = $('batchFormat').value || 'stl';
  const done = batchItems.filter((item) => item.status === 'done' && item.geometry);
  if (!done.length) {
    toast('Нет готовых файлов для экспорта', true);
    return 0;
  }
  const entries = [];
  const rows = [];
  const usedNames = new Set();
  let exported = 0;
  let failed = 0;
  let index = 0;
  for (const item of done) {
    if (batchAbort) return 0;
    index++;
    updateBatchProgress(base + span * ((index - 1) / done.length), `Экспорт ${index} из ${done.length}: ${item.name}`);
    try {
      const file = await buildExportBlob(format, item.geometry, item.baseName);
      let savedName = `${item.baseName}_edited.${file.ext}`;
      let k = 2;
      while (usedNames.has(savedName.toLowerCase())) {
        savedName = `${item.baseName}_edited_${k++}.${file.ext}`;
      }
      usedNames.add(savedName.toLowerCase());
      entries.push({ name: savedName, data: await blobToBytes(file.data) });
      rows.push(batchReportRow(item, savedName, 'ок', getDensity()));
      exported++;
    } catch (err) {
      console.error('Batch export failed', item.name, err);
      failed++;
      const text = err && err.message ? err.message : String(err);
      rows.push(batchReportRow(item, '', `ошибка: ${text}`, getDensity()));
    }
  }
  if (batchAbort) return 0;
  if (!entries.length) {
    toast('Не удалось экспортировать ни один файл', true);
    return 0;
  }
  const csv = buildBatchReportCsv(rows);
  entries.push({ name: 'report.csv', data: csv });
  const zip = makeZip(entries);
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  downloadBlob(zip, `scan-studio_${stamp}.zip`, 'application/zip');
  if (failed) toast(`Экспортировано ${exported}, ошибок ${failed} — подробности в report.csv`, true);
  return exported;
}

async function exportBatch() {
  if (batchRunning || !batchItems.length) return;
  const done = batchItems.filter((item) => item.status === 'done' && item.geometry);
  if (!done.length) {
    toast('Сначала обработайте файлы пакета', true);
    return;
  }
  batchRunning = true;
  batchAbort = false;
  updateBatchUi();
  let cancelled = false;
  try {
    await withBusy('Экспорт пакета…', async () => {
      const n = await exportBatchItems({ base: 0, span: 1 });
      if (batchAbort) {
        cancelled = true;
        return;
      }
      if (n) toast(`ZIP сохранён: ${n} файл(ов) + report.csv`);
    }, {
      cancelable: true,
      onCancel: cancelBatch,
    });
  } finally {
    batchRunning = false;
    batchAbort = false;
    resetBatchProgress();
    updateBatchUi();
  }
  if (cancelled) toast('Экспорт отменён');
}

// ---------- Export ----------
async function buildExportBlob(kind, geometry, title) {
  if (kind === 'glb') {
    // GLTFExporter использует DOM/canvas, поэтому GLB собираем на главном потоке.
    const exportMesh = new THREE.Mesh(geometry, material.clone());
    try {
      const data = await new GLTFExporter().parseAsync(exportMesh, { binary: true });
      return { data, ext: 'glb', mime: 'model/gltf-binary' };
    } finally {
      exportMesh.material.dispose();
    }
  }
  // STL/OBJ/PLY/3MF сериализуются в Web Worker, не блокируя интерфейс.
  const options = {
    format: kind,
    title: title || fileNameBase || 'Scan Studio',
  };
  if (kind === 'stl') options.ascii = $('stlEncoding').value === 'ascii';
  const res = await runGeometryOp('export', geometry, options, {});
  return { data: res.data, ext: res.ext, mime: res.mime };
}

async function exportModel(kind) {
  if (!mesh || !currentGeometry) return;
  await withBusy('Экспорт…', async () => {
    const file = await buildExportBlob(kind, currentGeometry, fileNameBase);
    const base = `${fileNameBase}_edited`;
    downloadBlob(file.data, `${base}.${file.ext}`, file.mime);
    let extra = '';
    if (kind === 'stl') {
      extra = ` (${$('stlEncoding').value === 'ascii' ? 'ASCII' : 'бинарный'})`;
    }
    toast(`Файл ${base}.${file.ext}${extra} сохранён`);
  });
}

// ---------- Busy & toast ----------
function nextPaint() {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

let busyCancelHandler = null;

function setBusyProgress(fraction, label) {
  const wrap = $('busyProgress');
  const bar = $('busyProgressBar');
  const pct = $('busyProgressPct');
  if (!wrap || !bar) return;
  const clamped = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
  wrap.hidden = false;
  bar.style.width = `${Math.round(clamped * 100)}%`;
  if (pct) pct.textContent = `${Math.round(clamped * 100)}%`;
  if (label && busyText) busyText.textContent = label;
}

function resetBusyUi() {
  const wrap = $('busyProgress');
  const bar = $('busyProgressBar');
  const cancel = $('busyCancelBtn');
  if (wrap) wrap.hidden = true;
  if (bar) bar.style.width = '0%';
  if (cancel) cancel.hidden = true;
  busyCancelHandler = null;
}

async function withBusy(text, fn, options = {}) {
  busyText.textContent = text;
  resetBusyUi();
  let controller = null;
  if (options.cancelable) {
    controller = new AbortController();
    const cancel = $('busyCancelBtn');
    if (cancel) cancel.hidden = false;
    busyCancelHandler = options.onCancel || (() => controller.abort());
  }
  busyEl.hidden = false;
  document.body.classList.add('is-busy');
  await nextPaint();
  try {
    await fn({ signal: controller ? controller.signal : undefined });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      toast(err.message || 'Операция отменена');
    } else {
      console.error(err);
      toast(err && err.message ? err.message : String(err), true);
    }
  } finally {
    busyEl.hidden = true;
    document.body.classList.remove('is-busy');
    resetBusyUi();
  }
}

let toastTimer = null;
function toast(message, isError = false) {
  let el = document.querySelector('.toast');
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.classList.toggle('toast-error', isError);
  el.classList.add('toast-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('toast-visible'), 3200);
}

// ---------- Brush erase ----------
const brushRing = new THREE.Mesh(
  new THREE.RingGeometry(0.9, 1, 40),
  new THREE.MeshBasicMaterial({
    color: 0xfb923c,
    transparent: true,
    opacity: 0.95,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
  }),
);
brushRing.visible = false;
brushRing.renderOrder = 20;
scene.add(brushRing);

const highlightMaterial = new THREE.MeshBasicMaterial({
  color: 0xff5a3c,
  transparent: true,
  opacity: 0.6,
  side: THREE.DoubleSide,
  depthTest: true,
  depthWrite: false,
  polygonOffset: true,
  polygonOffsetFactor: -2,
  polygonOffsetUnits: -2,
});

let brushMode = false;
let brushPercent = 3;
let brushWorldRadius = 1;
let highlightMesh = null;
const pointerNdc = new THREE.Vector2();
let pointerDirty = false;
let pointerInside = false;
let strokeActive = false;
let strokePointerId = null;
let strokeTris = null;
const ringNormalAxis = new THREE.Vector3(0, 0, 1);
const ringNormal = new THREE.Vector3();

function updateBrushSizeHint() {
  const pct = parseFloat($('brushSize').value);
  brushPercent = Number.isFinite(pct) ? pct : 3;
  $('brushSizeVal').textContent = String(brushPercent);
  const mmEl = $('brushSizeMm');
  if (currentGeometry) {
    brushWorldRadius = boundingDiagonal(currentGeometry) * (brushPercent / 100);
    mmEl.textContent = `≈ ${formatLength(brushWorldRadius)}`;
  } else {
    mmEl.textContent = '';
  }
}

function clearBrushHighlight() {
  if (highlightMesh) {
    scene.remove(highlightMesh);
    highlightMesh.geometry.dispose();
    highlightMesh = null;
  }
}

function rebuildBrushHighlight() {
  clearBrushHighlight();
  if (!strokeTris || !strokeTris.size || !currentGeometry) return;
  const index = currentGeometry.getIndex();
  const pos = currentGeometry.getAttribute('position');
  const positions = new Float32Array(strokeTris.size * 9);
  const arr = pos.array;
  let o = 0;
  for (const t of strokeTris) {
    for (let k = 0; k < 3; k++) {
      const vi = index.getX(t * 3 + k) * 3;
      positions[o++] = arr[vi];
      positions[o++] = arr[vi + 1];
      positions[o++] = arr[vi + 2];
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  highlightMesh = new THREE.Mesh(geo, highlightMaterial);
  highlightMesh.renderOrder = 15;
  scene.add(highlightMesh);
}

/** Добавляет в набор треугольники, у которых хотя бы одна вершина в шаре кисти. */
function collectBrushTriangles(point, radius, target) {
  const index = currentGeometry.getIndex();
  const pos = currentGeometry.getAttribute('position');
  if (!index || !pos) return false;
  const arr = pos.array;
  const r2 = radius * radius;
  const px = point.x;
  const py = point.y;
  const pz = point.z;
  const triCount = Math.floor(index.count / 3);
  let added = false;
  for (let t = 0; t < triCount; t++) {
    if (target.has(t)) continue;
    let hit = false;
    for (let k = 0; k < 3; k++) {
      const vi = index.getX(t * 3 + k) * 3;
      const dx = arr[vi] - px;
      const dy = arr[vi + 1] - py;
      const dz = arr[vi + 2] - pz;
      if (dx * dx + dy * dy + dz * dz <= r2) {
        hit = true;
        break;
      }
    }
    if (hit) {
      target.add(t);
      added = true;
    }
  }
  return added;
}

function processBrushFrame() {
  if (!mesh || !brushMode) return;
  if (!pointerInside) {
    brushRing.visible = false;
    return;
  }
  raycaster.setFromCamera(pointerNdc, camera);
  const hits = raycaster.intersectObject(mesh, false);
  if (!hits.length) {
    brushRing.visible = false;
    return;
  }
  const hit = hits[0];
  brushRing.visible = true;
  brushRing.position.copy(hit.point);
  ringNormal.copy(hit.face.normal).transformDirection(mesh.matrixWorld).normalize();
  brushRing.quaternion.setFromUnitVectors(ringNormalAxis, ringNormal);
  brushRing.scale.setScalar(brushWorldRadius);
  if (strokeActive && strokeTris) {
    const added = collectBrushTriangles(hit.point, brushWorldRadius, strokeTris);
    if (added) rebuildBrushHighlight();
  }
}

function finishBrushStroke(commit) {
  if (!strokeActive) return;
  strokeActive = false;
  if (strokePointerId !== null) {
    try {
      canvas.releasePointerCapture(strokePointerId);
    } catch {
      // указатель мог быть уже отпущен
    }
    strokePointerId = null;
  }
  controls.enabled = true;
  pointerDirty = true;
  if (commit && strokeTris && strokeTris.size && currentGeometry) {
    const res = removeTriangles(currentGeometry, new Set(strokeTris));
    if (!res.geometry) {
      toast('Нельзя удалить всю модель', true);
    } else if (res.removedTriangles > 0) {
      applyEdit(res.geometry);
      toast(`Удалено треугольников: ${res.removedTriangles.toLocaleString('ru-RU')}`);
    } else {
      res.geometry.dispose();
    }
  }
  strokeTris = null;
  clearBrushHighlight();
  requestRender();
}

function setMeasureMode(enabled) {
  if (enabled) {
    if (brushMode) setBrushMode(false);
    if (rotateMode) setRotateMode(false);
    if (cropMode) setCropMode(false);
    resetCompare();
  }
  measureMode = enabled;
  $('measureToggle').checked = enabled;
  if (!enabled && pending) {
    measureGroup.remove(pending.marker);
    pending = null;
  }
  updateMeasureHint();
  requestRender();
}

function setBrushMode(enabled) {
  if (enabled === brushMode) {
    $('brushToggle').checked = enabled;
    return;
  }
  if (enabled) {
    if (measureMode) setMeasureMode(false);
    if (rotateMode) setRotateMode(false);
    if (cropMode) setCropMode(false);
    resetCompare();
  }
  if (!enabled && strokeActive) finishBrushStroke(false);
  brushMode = enabled;
  $('brushToggle').checked = enabled;
  controls.mouseButtons.RIGHT = enabled ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
  canvas.style.cursor = enabled ? 'crosshair' : '';
  if (!enabled) {
    brushRing.visible = false;
    clearBrushHighlight();
  } else {
    updateBrushSizeHint();
  }
  requestRender();
}

// Кисть перехватывает ЛКМ до OrbitControls (capture + stopImmediatePropagation).
canvas.addEventListener(
  'pointerdown',
  (e) => {
    if (!mesh || !brushMode || e.button !== 0) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    pointerNdc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    pointerDirty = true;
    pointerInside = true;
    controls.enabled = false;
    strokeActive = true;
    strokePointerId = e.pointerId;
    strokeTris = new Set();
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    requestRender();
  },
  true,
);

canvas.addEventListener(
  'pointermove',
  (e) => {
    if (!mesh || !brushMode) return;
    const rect = canvas.getBoundingClientRect();
    pointerNdc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    pointerDirty = true;
    pointerInside = true;
    requestRender();
  },
  true,
);

canvas.addEventListener('pointerleave', () => {
  if (!strokeActive) {
    pointerInside = false;
    pointerDirty = true;
    requestRender();
  }
});

canvas.addEventListener(
  'pointerup',
  (e) => {
    if (!strokeActive) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    finishBrushStroke(true);
  },
  true,
);

canvas.addEventListener(
  'pointercancel',
  (e) => {
    if (!strokeActive) return;
    e.stopImmediatePropagation();
    finishBrushStroke(false);
  },
  true,
);

// Ручной поворот перехватывает ЛКМ/касание до OrbitControls.
canvas.addEventListener(
  'pointerdown',
  (e) => {
    beginRotateDrag(e);
  },
  true,
);
canvas.addEventListener(
  'pointermove',
  (e) => {
    updateRotateDrag(e);
  },
  true,
);
canvas.addEventListener(
  'pointerup',
  (e) => {
    if (!rotateDrag || e.pointerId !== rotateDrag.pointerId) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    finishRotateDrag(true);
  },
  true,
);
canvas.addEventListener(
  'pointercancel',
  (e) => {
    if (!rotateDrag || e.pointerId !== rotateDrag.pointerId) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    finishRotateDrag(false);
  },
  true,
);

// ---------- Compare (Было / Стало) ----------
let comparePinned = false;
let compareHeld = false;
let showingOriginal = false;

function updateCompareUi() {
  const sw = $('compareSwitch');
  if (!sw) return;
  sw.hidden = !(mesh && originalGeometry);
  const before = showingOriginal;
  const afterBtn = sw.querySelector('[data-compare="after"]');
  const beforeBtn = sw.querySelector('[data-compare="before"]');
  if (afterBtn) {
    afterBtn.classList.toggle('is-active', !before);
    afterBtn.setAttribute('aria-pressed', String(!before));
  }
  if (beforeBtn) {
    beforeBtn.classList.toggle('is-active', before);
    beforeBtn.setAttribute('aria-pressed', String(before));
  }
}

function applyCompareView() {
  const want = !!(mesh && originalGeometry && (comparePinned || compareHeld));
  if (want) {
    if (brushMode) setBrushMode(false);
    if (measureMode) setMeasureMode(false);
    if (rotateMode) setRotateMode(false);
    if (cropMode) setCropMode(false);
    if (selectedHoleIndex >= 0) clearHoleSelection();
    if (hasHoles) holeGroup.visible = false;
  } else if (hasHoles) {
    holeGroup.visible = $('holesToggle').checked;
  }
  if (mesh) {
    const geo = want ? originalGeometry : currentGeometry;
    if (geo && mesh.geometry !== geo) {
      mesh.geometry = geo;
      material.vertexColors = !!geo.getAttribute('color');
      material.needsUpdate = true;
    }
  }
  showingOriginal = want;
  updateCompareUi();
  requestRender();
}

function resetCompare() {
  if (!comparePinned && !compareHeld && !showingOriginal) return;
  comparePinned = false;
  compareHeld = false;
  applyCompareView();
}

function setComparePinned(pinned) {
  comparePinned = pinned;
  applyCompareView();
}

function setCompareHeld(held) {
  if (compareHeld === held) return;
  compareHeld = held;
  applyCompareView();
}

// ---------- Crop plane ----------
const cropGroup = new THREE.Group();
cropGroup.visible = false;
scene.add(cropGroup);
const cropFrame = new THREE.Group();
cropGroup.add(cropFrame);

const cropPlaneMaterial = new THREE.MeshBasicMaterial({
  color: 0x0071e3,
  transparent: true,
  opacity: 0.16,
  side: THREE.DoubleSide,
  depthWrite: false,
  toneMapped: false,
});
const cropBorderMaterial = new THREE.LineBasicMaterial({
  color: 0x0071e3,
  transparent: true,
  opacity: 0.9,
  toneMapped: false,
});
const cropArrowMaterial = new THREE.MeshBasicMaterial({
  color: 0x0071e3,
  depthTest: false,
  depthWrite: false,
  toneMapped: false,
});

const cropPlaneMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), cropPlaneMaterial);
cropPlaneMesh.renderOrder = 14;
const cropBorder = new THREE.LineLoop(
  new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-0.5, -0.5, 0),
    new THREE.Vector3(0.5, -0.5, 0),
    new THREE.Vector3(0.5, 0.5, 0),
    new THREE.Vector3(-0.5, 0.5, 0),
  ]),
  cropBorderMaterial,
);
cropBorder.renderOrder = 15;
const cropArrow = new THREE.Group();
const cropArrowShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.13, 12), cropArrowMaterial);
cropArrowShaft.rotation.x = Math.PI / 2;
cropArrowShaft.position.z = 0.065;
cropArrowShaft.renderOrder = 16;
const cropArrowCone = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.08, 18), cropArrowMaterial);
cropArrowCone.rotation.x = Math.PI / 2;
cropArrowCone.position.z = 0.17;
cropArrowCone.renderOrder = 16;
cropArrow.add(cropArrowShaft, cropArrowCone);
cropFrame.add(cropPlaneMesh, cropBorder, cropArrow);

let cropMode = false;
let cropAxis = 'x';
let cropValue = 0;
const cropNormal = new THREE.Vector3();
const cropCenter = new THREE.Vector3();

function updateCropPlane() {
  if (!cropMode || !currentGeometry) {
    cropGroup.visible = false;
    requestRender();
    return;
  }
  currentGeometry.computeBoundingBox();
  const box = currentGeometry.boundingBox;
  if (!box) return;
  const axisIdx = cropAxis === 'x' ? 0 : cropAxis === 'y' ? 1 : 2;
  const min = axisIdx === 0 ? box.min.x : axisIdx === 1 ? box.min.y : box.min.z;
  const max = axisIdx === 0 ? box.max.x : axisIdx === 1 ? box.max.y : box.max.z;
  const t = THREE.MathUtils.clamp(parseFloat($('cropPos').value) / 100, 0, 1);
  cropValue = min + (max - min) * t;
  box.getCenter(cropCenter);
  if (axisIdx === 0) cropCenter.x = cropValue;
  else if (axisIdx === 1) cropCenter.y = cropValue;
  else cropCenter.z = cropValue;

  cropNormal.set(axisIdx === 0 ? 1 : 0, axisIdx === 1 ? 1 : 0, axisIdx === 2 ? 1 : 0);
  cropFrame.position.copy(cropCenter);
  cropFrame.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), cropNormal);

  const size = box.getSize(new THREE.Vector3());
  const crossA = axisIdx === 0 ? size.y : size.x;
  const crossB = axisIdx === 2 ? size.y : size.z;
  const planeSize = Math.max(crossA, crossB, 1e-6) * 1.2;
  cropPlaneMesh.scale.set(planeSize, planeSize, 1);
  cropBorder.scale.set(planeSize, planeSize, 1);
  cropArrow.scale.setScalar(planeSize);
  cropArrow.position.set(0, -0.36 * planeSize, 0);
  cropGroup.visible = true;
  $('cropHint').textContent = `Плоскость ${cropAxis.toUpperCase()} = ${formatLength(cropValue)}. Стрелка указывает «эту часть».`;
  requestRender();
}

function setCropMode(enabled) {
  if (enabled && !currentGeometry) enabled = false;
  if (enabled === cropMode) {
    $('cropToggle').checked = enabled;
    return;
  }
  if (enabled) {
    if (brushMode) setBrushMode(false);
    if (measureMode) setMeasureMode(false);
    if (rotateMode) setRotateMode(false);
    resetCompare();
  }
  cropMode = enabled;
  $('cropToggle').checked = enabled;
  $('cropControls').hidden = !enabled;
  if (enabled) {
    $('cropPos').value = 50;
    $('cropPosVal').textContent = '50';
    updateCropPlane();
  } else {
    cropGroup.visible = false;
    $('cropHint').textContent = '';
  }
  requestRender();
}

function setCropAxis(axis) {
  if (axis !== 'x' && axis !== 'y' && axis !== 'z') return;
  cropAxis = axis;
  for (const btn of document.querySelectorAll('[data-crop-axis]')) {
    btn.classList.toggle('is-active', btn.dataset.cropAxis === axis);
  }
  if (cropMode) {
    $('cropPos').value = 50;
    $('cropPosVal').textContent = '50';
    updateCropPlane();
  }
}

async function applyCrop(keepPositive) {
  if (!currentGeometry || !cropMode) return;
  const axis = cropAxis;
  const value = cropValue;
  await withBusy('Обрезка плоскостью…', async ({ signal }) => {
    const cap = $('cropCap') && $('cropCap').checked;
    const res = await runGeometryOp(
      'crop',
      currentGeometry,
      { axis, value, keepPositive, cap },
      { onProgress: (p, label) => setBusyProgress(p, label ? `Разрез: ${label.toLowerCase()}` : undefined), signal },
    );
    if (!res.geometry) {
      toast('Нельзя удалить всю модель — сдвиньте плоскость', true);
      return;
    }
    if (res.removedTriangles === 0 && res.keptTriangles === res.totalTriangles) {
      res.geometry.dispose();
      toast('Плоскость не отсекает часть модели');
      return;
    }
    const kept = res.keptTriangles;
    const finalGeo = res.geometry;
    const capped = res.capped || 0;
    setCropMode(false);
    applyEdit(finalGeo, res.analysis);
    rebuildGrid();
    fitCamera();
    let msg = `Разрез ${axis.toUpperCase()}: осталось ${kept.toLocaleString('ru-RU')} тр.`;
    if (capped) msg += ' · срез зашит';
    toast(msg);
  }, { cancelable: true });
}

// ---------- Transforms ----------
function geometryCenter(geo) {
  geo.computeBoundingBox();
  return geo.boundingBox.getCenter(new THREE.Vector3());
}

function applyMatrixTransform(matrix, message) {
  if (!currentGeometry) return;
  const geo = transformGeometry(currentGeometry, matrix);
  applyEdit(geo);
  rebuildGrid();
  fitCamera();
  toast(message);
}

function rotate90(axis) {
  if (!currentGeometry) return;
  const c = geometryCenter(currentGeometry);
  const v = new THREE.Vector3(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0);
  const m = new THREE.Matrix4()
    .makeTranslation(c.x, c.y, c.z)
    .multiply(new THREE.Matrix4().makeRotationAxis(v, Math.PI / 2))
    .multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
  applyMatrixTransform(m, `Поворот ${axis.toUpperCase()} на 90°`);
}

// ---------- Manual rotation ----------
let rotateMode = false;
let rotateDrag = null;
const ROTATE_RAD_PER_PX = 0.01;

function setRotateMode(enabled) {
  if (enabled && !currentGeometry) enabled = false;
  if ($('rotateToggle')) $('rotateToggle').checked = enabled;
  if (enabled === rotateMode) return;
  if (enabled) {
    if (brushMode) setBrushMode(false);
    if (measureMode) setMeasureMode(false);
    if (cropMode) setCropMode(false);
    resetCompare();
  } else if (rotateDrag) {
    finishRotateDrag(false);
  }
  rotateMode = enabled;
  if (rotateMode) {
    controls.mouseButtons.RIGHT = THREE.MOUSE.ROTATE;
    canvas.style.cursor = 'grab';
    toast('Ручной поворот: тяните модель левой кнопкой мыши');
  } else {
    controls.mouseButtons.RIGHT = brushMode ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
    if (!brushMode) canvas.style.cursor = '';
  }
}

function resetRotatePreview() {
  if (mesh) {
    mesh.position.set(0, 0, 0);
    mesh.quaternion.identity();
    mesh.updateMatrixWorld(true);
  }
  requestRender();
}

function cancelRotateDrag() {
  if (!rotateDrag) return;
  const drag = rotateDrag;
  rotateDrag = null;
  try {
    canvas.releasePointerCapture(drag.pointerId);
  } catch {
    // указатель мог быть уже отпущен
  }
  resetRotatePreview();
  holeGroup.visible = drag.prevHoleVisible;
  measureGroup.visible = drag.prevMeasureVisible;
  if (rotateMode) canvas.style.cursor = 'grab';
}

function finishRotateDrag(commit) {
  if (!rotateDrag) return;
  const drag = rotateDrag;
  rotateDrag = null;
  try {
    canvas.releasePointerCapture(drag.pointerId);
  } catch {
    // указатель мог быть уже отпущен
  }
  if (rotateMode) canvas.style.cursor = 'grab';
  resetRotatePreview();
  holeGroup.visible = drag.prevHoleVisible;
  measureGroup.visible = drag.prevMeasureVisible;
  if (!commit || !drag.moved || !currentGeometry) return;
  const q = drag.q.clone();
  const angle = 2 * Math.acos(Math.min(1, Math.abs(q.w)));
  if (angle < 1e-5) return;
  const pivot = drag.pivot;
  const matrix = new THREE.Matrix4()
    .makeTranslation(pivot.x, pivot.y, pivot.z)
    .multiply(new THREE.Matrix4().makeRotationFromQuaternion(q))
    .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
  const geo = transformGeometry(currentGeometry, matrix);
  applyEdit(geo);
  rebuildGrid();
  toast(`Поворот модели: ${fmtNum((angle * 180) / Math.PI)}°`);
}

function updateRotateDrag(e) {
  if (!rotateDrag || e.pointerId !== rotateDrag.pointerId) return false;
  e.stopImmediatePropagation();
  e.preventDefault();
  const dx = e.clientX - rotateDrag.startX;
  const dy = e.clientY - rotateDrag.startY;
  if (!rotateDrag.moved && Math.hypot(dx, dy) < 2) return true;
  rotateDrag.moved = true;
  camera.updateMatrixWorld();
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize();
  const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).normalize();
  const qUp = new THREE.Quaternion().setFromAxisAngle(up, dx * ROTATE_RAD_PER_PX);
  const qRight = new THREE.Quaternion().setFromAxisAngle(right, dy * ROTATE_RAD_PER_PX);
  const q = qUp.multiply(qRight);
  rotateDrag.q.copy(q);
  const pivot = rotateDrag.pivot;
  mesh.quaternion.copy(q);
  mesh.position.copy(pivot).sub(pivot.clone().applyQuaternion(q));
  mesh.updateMatrixWorld(true);
  requestRender();
  return true;
}

function beginRotateDrag(e) {
  if (!mesh || !currentGeometry || !rotateMode) return false;
  if (e.pointerType === 'mouse' && e.button !== 0) return false;
  if (e.pointerType === 'touch' && e.button !== 0) return false;
  e.stopImmediatePropagation();
  e.preventDefault();
  if (rotateDrag) return true;
  if (e.pointerType === 'touch' && !e.isPrimary) return true;
  rotateDrag = {
    pointerId: e.pointerId,
    startX: e.clientX,
    startY: e.clientY,
    moved: false,
    pivot: geometryCenter(currentGeometry),
    q: new THREE.Quaternion(),
    prevHoleVisible: holeGroup.visible,
    prevMeasureVisible: measureGroup.visible,
  };
  holeGroup.visible = false;
  measureGroup.visible = false;
  canvas.style.cursor = 'grabbing';
  try {
    canvas.setPointerCapture(e.pointerId);
  } catch {
    // ignore
  }
  return true;
}

function centerModel() {
  if (!currentGeometry) return;
  const c = geometryCenter(currentGeometry);
  applyMatrixTransform(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z), 'Модель центрирована');
}

function floorModel() {
  if (!currentGeometry) return;
  currentGeometry.computeBoundingBox();
  const dy = -currentGeometry.boundingBox.min.y;
  applyMatrixTransform(new THREE.Matrix4().makeTranslation(0, dy, 0), 'Модель опущена на Y=0');
}

function scaleModel() {
  if (!currentGeometry) return;
  const factor = parseFloat($('scaleFactor').value);
  if (!Number.isFinite(factor) || factor <= 0) {
    toast('Введите положительный коэффициент масштаба', true);
    return;
  }
  if (Math.abs(factor - 1) < 1e-9) {
    toast('Масштаб 1 — изменений нет');
    return;
  }
  const c = geometryCenter(currentGeometry);
  const m = new THREE.Matrix4()
    .makeTranslation(c.x, c.y, c.z)
    .multiply(new THREE.Matrix4().makeScale(factor, factor, factor))
    .multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
  applyMatrixTransform(m, `Масштаб ×${factor}`);
}

function syncSizeInputs() {
  if (!currentGeometry) {
    lastSizeAspect = { x: 1, y: 1, z: 1 };
    for (const id of ['sizeXInput', 'sizeYInput', 'sizeZInput']) {
      if ($(id)) $(id).value = '';
    }
    return;
  }
  const size = boundingSize(currentGeometry);
  lastSizeAspect = {
    x: size.x > 1e-9 ? size.x : 1,
    y: size.y > 1e-9 ? size.y : 1,
    z: size.z > 1e-9 ? size.z : 1,
  };
  const map = { x: 'sizeXInput', y: 'sizeYInput', z: 'sizeZInput' };
  for (const axis of ['x', 'y', 'z']) {
    const el = $(map[axis]);
    if (!el) continue;
    if (document.activeElement !== el) el.value = inputLengthValue(size[axis]);
  }
  if ($('sizeSummary')) $('sizeSummary').textContent = 'экспорт в мм';
}

function onSizeInput(axis) {
  lastSizeEditedAxis = axis;
  if (!$('sizeLock') || !$('sizeLock').checked || !currentGeometry) return;
  const map = { x: 'sizeXInput', y: 'sizeYInput', z: 'sizeZInput' };
  const edited = parseLengthInput($(map[axis]).value);
  if (!Number.isFinite(edited) || edited <= 0) return;
  const base = lastSizeAspect[axis] || 1;
  const factor = edited / base;
  for (const other of ['x', 'y', 'z']) {
    if (other === axis) continue;
    $(map[other]).value = String(Number(lengthValue(lastSizeAspect[other] * factor).toFixed(4)));
  }
}

function applySizes() {
  if (!currentGeometry) return;
  const size = boundingSize(currentGeometry);
  const map = { x: 'sizeXInput', y: 'sizeYInput', z: 'sizeZInput' };
  const vals = {};
  for (const axis of ['x', 'y', 'z']) {
    const mm = parseLengthInput($(map[axis]).value);
    if (!Number.isFinite(mm) || mm <= 0) {
      toast('Введите положительные габариты модели', true);
      return;
    }
    vals[axis] = mm;
  }
  const cur = { x: Math.max(size.x, 1e-9), y: Math.max(size.y, 1e-9), z: Math.max(size.z, 1e-9) };
  const lock = $('sizeLock') && $('sizeLock').checked;
  let sx = vals.x / cur.x;
  let sy = vals.y / cur.y;
  let sz = vals.z / cur.z;
  if (lock) {
    let chosen = lastSizeEditedAxis;
    const diff = (a) => Math.abs(vals[a] - cur[a]) / Math.max(cur[a], 1e-9);
    const changed = ['x', 'y', 'z'].filter((a) => diff(a) > 1e-6);
    if (changed.length) {
      chosen = changed.reduce((best, a) => (diff(a) > diff(best) ? a : best), changed[0]);
    }
    const uniform = vals[chosen] / cur[chosen];
    sx = sy = sz = uniform;
  }
  const eps = 1e-7;
  if (Math.abs(sx - 1) < eps && Math.abs(sy - 1) < eps && Math.abs(sz - 1) < eps) {
    toast('Размер не изменился');
    return;
  }
  const c = geometryCenter(currentGeometry);
  const m = new THREE.Matrix4()
    .makeTranslation(c.x, c.y, c.z)
    .multiply(new THREE.Matrix4().makeScale(sx, sy, sz))
    .multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
  const msg = `Размер: ${fmtNum(lengthValue(vals.x))} × ${fmtNum(lengthValue(vals.y))} × ${fmtNum(lengthValue(vals.z))} ${UNIT_SYMBOLS[displayUnit]}`;
  applyMatrixTransform(m, msg);
}

function shiftModel() {
  if (!currentGeometry) return;
  const map = { x: 'shiftX', y: 'shiftY', z: 'shiftZ' };
  const mm = {};
  for (const axis of ['x', 'y', 'z']) {
    const v = parseLengthInput($(map[axis]).value);
    if (!Number.isFinite(v)) {
      toast('Введите сдвиг по каждой оси (можно 0)', true);
      return;
    }
    mm[axis] = v;
  }
  if (Math.abs(mm.x) < 1e-9 && Math.abs(mm.y) < 1e-9 && Math.abs(mm.z) < 1e-9) {
    toast('Сдвиг 0 — изменений нет');
    return;
  }
  const m = new THREE.Matrix4().makeTranslation(mm.x, mm.y, mm.z);
  const parts = ['x', 'y', 'z']
    .filter((a) => Math.abs(mm[a]) >= 1e-9)
    .map((a) => `${a.toUpperCase()} ${formatLength(mm[a])}`);
  applyMatrixTransform(m, `Сдвиг: ${parts.join(', ')}`);
  for (const axis of ['x', 'y', 'z']) $(map[axis]).value = '0';
}

function convertFileUnit() {
  if (!currentGeometry) return;
  const unit = $('fileUnitSelect').value;
  const factors = { mm: 1, cm: 10, m: 1000, in: 25.4 };
  const factor = factors[unit] || 1;
  if (Math.abs(factor - 1) < 1e-9) {
    toast('Файл уже в миллиметрах — пересчёт не нужен');
    return;
  }
  const labels = { cm: 'см', m: 'м', in: 'дюймы' };
  const c = geometryCenter(currentGeometry);
  const m = new THREE.Matrix4()
    .makeTranslation(c.x, c.y, c.z)
    .multiply(new THREE.Matrix4().makeScale(factor, factor, factor))
    .multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
  applyMatrixTransform(m, `Пересчёт: ${labels[unit] || unit} → мм (×${fmtNum(factor)})`);
  $('fileUnitSelect').value = 'mm';
}

async function smartOrientModel() {
  if (!currentGeometry) return;
  await withBusy('Подбор ровной ориентации…', async ({ signal }) => {
    const res = await runGeometryOp('smartOrient', currentGeometry, {}, {
      onProgress: (p, label) => setBusyProgress(p, label ? `Ориентация: ${label.toLowerCase()}` : undefined),
      signal,
    });
    const matrix = new THREE.Matrix4().fromArray(res.matrix);
    const e = matrix.elements;
    const diag = boundingDiagonal(currentGeometry);
    const eps = 1e-6;
    let identity =
      Math.abs(e[13]) < diag * eps &&
      Math.abs(e[12]) < diag * eps &&
      Math.abs(e[14]) < diag * eps &&
      Math.abs(e[0] - 1) < 1e-4 &&
      Math.abs(e[5] - 1) < 1e-4 &&
      Math.abs(e[10] - 1) < 1e-4 &&
      Math.abs(e[1]) < 1e-4 &&
      Math.abs(e[2]) < 1e-4 &&
      Math.abs(e[4]) < 1e-4 &&
      Math.abs(e[6]) < 1e-4 &&
      Math.abs(e[8]) < 1e-4 &&
      Math.abs(e[9]) < 1e-4;
    if (identity) {
      toast('Модель уже стоит ровно');
      return;
    }
    let msg = `Поставлено ровно: ${fmtNum(res.size.x)} × ${fmtNum(res.size.y)} × ${fmtNum(res.size.z)} мм`;
    if (res.volumeBefore > 0 && res.volumeAfter < res.volumeBefore * 0.995) {
      const pct = Math.round((1 - res.volumeAfter / res.volumeBefore) * 100);
      if (pct >= 1) msg += ` · бокс −${pct}%`;
    }
    applyMatrixTransform(matrix, msg);
  }, { cancelable: true });
}

// ---------- Quick actions ----------
async function autoFixScan() {
  if (!currentGeometry) return;
  await withBusy('Автоисправление скана…', async ({ signal }) => {
    const res = await runGeometryOp('autoFix', currentGeometry, {}, {
      onProgress: (p, label) => setBusyProgress(p, label ? `Исправление: ${label.toLowerCase()}` : undefined),
      signal,
    });
    if (!res.changed) {
      toast('Модель уже в порядке: шума и отверстий не найдено');
      return;
    }
    applyEdit(res.geometry, res.analysis);
    let msg = 'Исправлено:';
    if (res.removedTris) msg += ` шум — ${res.removedTris.toLocaleString('ru-RU')} тр.;`;
    if (res.holesFilled) msg += ` дырок — ${res.holesFilled};`;
    if (res.holesSkipped) msg += ` пропущено крупных — ${res.holesSkipped};`;
    msg += ' сглажено';
    toast(msg);
  }, { cancelable: true });
}

async function repairAllScan() {
  if (!currentGeometry) return;
  await withBusy('Полная починка модели…', async ({ signal }) => {
    const res = await runGeometryOp('repair', currentGeometry, {
      removeDegenerate: true,
      removeDuplicates: true,
      fixNonManifold: true,
      normalizeNormals: true,
      removeNoise: true,
      noiseThresholdPct: 1,
      fillHoles: true,
      fillMaxEdges: 500,
      smoothPatch: true,
      smooth: false,
    }, {
      onProgress: (p, label) => setBusyProgress(p, label ? `Починка: ${label.replace(/^Починка:\s*/i, '').toLowerCase()}` : undefined),
      signal,
    });
    if (!res.changed) {
      toast('Модель уже в порядке: дубликатов, неманифолдных рёбер и отверстий не найдено');
      return;
    }
    applyEdit(res.geometry, res.analysis);
    const s = res.stats;
    const parts = [];
    if (s.duplicates) parts.push(`дубликатов удалено: ${s.duplicates.toLocaleString('ru-RU')}`);
    if (s.degenerate) parts.push(`вырожденных удалено: ${s.degenerate.toLocaleString('ru-RU')}`);
    if (s.nonManifold) parts.push(`неманифолдных граней убрано: ${s.nonManifold.toLocaleString('ru-RU')}`);
    if (s.normalsFlipped) parts.push(`нормалей исправлено: ${s.normalsFlipped.toLocaleString('ru-RU')}`);
    if (s.noise) parts.push(`шум: −${s.noise.toLocaleString('ru-RU')}`);
    if (s.holesFilled) parts.push(`дырок зашито: ${s.holesFilled}`);
    if (s.holesSkipped) parts.push(`крупных пропущено: ${s.holesSkipped}`);
    if (s.smoothed) parts.push('сглажено');
    if (!parts.length) parts.push('исправлена ориентация');
    toast(`Починено: ${parts.join(' · ')}`);
  }, { cancelable: true });
}

async function optimizeForWeb() {
  if (!currentGeometry) return;
  const before = countTriangles(currentGeometry);
  const target = 100000;
  if (before <= target) {
    toast(`Модель уже лёгкая: ${before.toLocaleString('ru-RU')} треугольников`);
    return;
  }
  await withBusy('Оптимизация для веба…', async ({ signal }) => {
    setBusyProgress(0.05, 'Оптимизация для веба…');
    const res = await runGeometryOp('simplify', currentGeometry, { keepFraction: target / before }, {
      onProgress: (p, label) => setBusyProgress(p, label ? `Оптимизация: ${label.toLowerCase()}` : undefined),
      signal,
    });
    const geo = res.geometry;
    applyEdit(geo, res.analysis);
    toast(
      `Готово для веба: ${before.toLocaleString('ru-RU')} → ${countTriangles(geo).toLocaleString('ru-RU')} треугольников`,
    );
  }, { cancelable: true });
}

async function saveSnapshot() {
  if (!mesh) return;
  const scale = $('snapshot2x').checked ? 2 : 1;
  const transparent = $('snapshotTransparent').checked;
  const w = Math.max(1, viewport.clientWidth);
  const h = Math.max(1, viewport.clientHeight);
  const prevPixelRatio = renderer.getPixelRatio();
  const prevSize = renderer.getSize(new THREE.Vector2());
  const prevClearColor = renderer.getClearColor(new THREE.Color()).getHex();
  const prevClearAlpha = renderer.getClearAlpha();
  const wasRingVisible = brushRing.visible;
  const wasGridVisible = grid ? grid.visible : false;
  const wasHoleVisible = holeGroup.visible;
  const wasCropVisible = cropGroup.visible;
  const wasBackground = scene.background;
  let blob = null;

  try {
    brushRing.visible = false;
    renderer.setPixelRatio(1);
    renderer.setSize(Math.round(w * scale), Math.round(h * scale), false);
    setCameraAspect(w / h);
    if (transparent) {
      scene.background = null;
      renderer.setClearColor(0x000000, 0);
      if (grid) grid.visible = false;
      holeGroup.visible = false;
      cropGroup.visible = false;
    } else {
      const bgInput = $('snapshotBg');
      const bgColor = bgInput && /^#[0-9a-f]{6}$/i.test(bgInput.value) ? bgInput.value : '#ffffff';
      scene.background = new THREE.Color(bgColor);
      renderer.setClearColor(bgColor, 1);
    }
    renderer.render(scene, camera);
    blob = await canvasToPngBlob(canvas);
  } catch (err) {
    console.error('Snapshot failed', err);
  } finally {
    brushRing.visible = wasRingVisible;
    if (grid) grid.visible = wasGridVisible;
    holeGroup.visible = wasHoleVisible;
    cropGroup.visible = wasCropVisible;
    scene.background = wasBackground;
    renderer.setClearColor(prevClearColor, prevClearAlpha);
    renderer.setPixelRatio(prevPixelRatio);
    renderer.setSize(prevSize.x, prevSize.y, false);
    setCameraAspect(w / h);
    renderer.render(scene, camera);
    requestRender();
  }

  if (!blob) {
    toast('Не удалось сохранить снимок', true);
    return;
  }
  const suffix = scale === 2 ? '@2x' : '';
  downloadBlob(blob, `${fileNameBase}_snapshot${suffix}.png`, 'image/png');
  toast(
    transparent
      ? `Снимок PNG ${scale}× с прозрачным фоном сохранён`
      : `Снимок PNG ${scale}× сохранён`,
  );
}

// ---------- Events ----------
$('openBtn').addEventListener('click', () => fileInput.click());
$('emptyOpenBtn').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const files = Array.from(fileInput.files || []);
  fileInput.value = '';
  if (!files.length) return;
  if (!busyEl.hidden) {
    toast('Дождитесь окончания текущей операции', true);
    return;
  }
  if (files.length > 1) addBatchFiles(files);
  else loadFile(files[0]);
});

// Drag & drop
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) return;
  e.preventDefault();
  dragDepth++;
  dropOverlay.hidden = false;
});
window.addEventListener('dragover', (e) => {
  if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault();
});
window.addEventListener('dragleave', (e) => {
  if (!dropOverlay.hidden) {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.hidden = true;
  }
});
window.addEventListener('drop', (e) => {
  if (!e.dataTransfer) return;
  e.preventDefault();
  dragDepth = 0;
  dropOverlay.hidden = true;
  const files = Array.from(e.dataTransfer.files || []);
  if (!files.length) return;
  if (!busyEl.hidden) {
    toast('Дождитесь окончания текущей операции', true);
    return;
  }
  const supported = files.filter(isSupportedFile);
  if (!supported.length) {
    toast('Формат файлов не поддерживается. Доступны: STL, OBJ, PLY, GLB, GLTF', true);
    return;
  }
  if (supported.length > 1) addBatchFiles(supported);
  else loadFile(supported[0]);
});

$('wireframeToggle').addEventListener('change', (e) => {
  material.wireframe = e.target.checked;
  requestRender();
});
for (const btn of document.querySelectorAll('[data-camera-view]')) {
  btn.addEventListener('click', () => setCameraView(btn.dataset.cameraView));
}
for (const btn of document.querySelectorAll('[data-projection]')) {
  btn.addEventListener('click', () => setProjectionMode(btn.dataset.projection));
}
$('printCheckBtn').addEventListener('click', runPrintCheck);
$('snapshotTransparent').addEventListener('change', updateSnapshotBgUi);
$('busyCancelBtn').addEventListener('click', () => {
  if (busyCancelHandler) busyCancelHandler();
});
$('batchCancelBtn').addEventListener('click', cancelBatch);
$('pageResetBtn').addEventListener('click', openResetModal);
$('resetCancelBtn').addEventListener('click', closeResetModal);
$('resetConfirmBtn').addEventListener('click', resetPage);
$('resetModal').addEventListener('click', (e) => {
  if (e.target === $('resetModal')) closeResetModal();
});
$('gridToggle').addEventListener('change', (e) => {
  if (grid) grid.visible = e.target.checked;
  requestRender();
});
$('measureToggle').addEventListener('change', (e) => {
  setMeasureMode(e.target.checked);
});
$('brushToggle').addEventListener('change', (e) => {
  setBrushMode(e.target.checked);
});
$('rotateToggle').addEventListener('change', (e) => {
  setRotateMode(e.target.checked);
});
$('holesToggle').addEventListener('change', (e) => {
  holeGroup.visible = hasHoles && e.target.checked && !showingOriginal;
  if (!e.target.checked) clearHoleSelection();
  requestRender();
});
$('holeCardClose').addEventListener('click', clearHoleSelection);
$('holeFitBtn').addEventListener('click', () => {
  clearHoleSelection();
  fitCamera();
});
$('holeFillBtn').addEventListener('click', fillSelectedHole);
$('holeCardSmooth').addEventListener('change', (e) => {
  $('fillSmoothToggle').checked = e.target.checked;
});
$('fillSmoothToggle').addEventListener('change', (e) => {
  $('holeCardSmooth').checked = e.target.checked;
});

for (const btn of document.querySelectorAll('[data-compare]')) {
  btn.addEventListener('click', () => {
    setComparePinned(btn.dataset.compare === 'before');
  });
}

$('cropToggle').addEventListener('change', (e) => setCropMode(e.target.checked));
$('cropPos').addEventListener('input', (e) => {
  $('cropPosVal').textContent = e.target.value;
  updateCropPlane();
});
for (const btn of document.querySelectorAll('[data-crop-axis]')) {
  btn.addEventListener('click', () => setCropAxis(btn.dataset.cropAxis));
}
$('cropKeepBtn').addEventListener('click', () => applyCrop(true));
$('cropRemoveBtn').addEventListener('click', () => applyCrop(false));
$('smartOrientBtn').addEventListener('click', smartOrientModel);

$('brushSize').addEventListener('input', () => {
  updateBrushSizeHint();
  brushRing.scale.setScalar(brushWorldRadius);
  requestRender();
});
$('clearMeasuresBtn').addEventListener('click', clearMeasurements);
$('calMeasureSelect').addEventListener('change', () => updateCalibrationUi());
$('calApplyBtn').addEventListener('click', applyCalibration);
$('fitBtn').addEventListener('click', fitCamera);
$('resetBtn').addEventListener('click', resetModel);
$('undoBtn').addEventListener('click', undo);

$('autoFixBtn').addEventListener('click', autoFixScan);
$('repairAllBtn').addEventListener('click', repairAllScan);
$('webOptimizeBtn').addEventListener('click', optimizeForWeb);

$('displayUnit').addEventListener('change', (e) => {
  const next = e.target.value;
  if (next !== 'mm' && next !== 'cm' && next !== 'in') return;
  const prev = displayUnit;
  const targetEl = $('calTargetSize');
  let targetMm = NaN;
  if (targetEl && targetEl.value !== '') {
    const raw = parseFloat(String(targetEl.value).replace(',', '.'));
    if (Number.isFinite(raw)) targetMm = raw * unitFactor(prev);
  }
  displayUnit = next;
  try {
    localStorage.setItem(UNIT_KEY, displayUnit);
  } catch {
    // localStorage может быть недоступен
  }
  updateUnitsHint();
  refreshMeasurementDisplay();
  if (Number.isFinite(targetMm) && targetEl) {
    targetEl.value = String(Number(lengthValue(targetMm).toFixed(4)));
  }
  if (currentGeometry) {
    updateBasicStats();
    renderMetricValues();
    updateBrushSizeHint();
  } else {
    updateMeasureHint();
  }
  if (cropMode) updateCropPlane();
  requestRender();
});

for (const [axis, id] of [
  ['x', 'sizeXInput'],
  ['y', 'sizeYInput'],
  ['z', 'sizeZInput'],
]) {
  $(id).addEventListener('input', () => onSizeInput(axis));
}
$('applySizeBtn').addEventListener('click', applySizes);
$('shiftBtn').addEventListener('click', shiftModel);
$('convertUnitBtn').addEventListener('click', convertFileUnit);
$('snapshotBtn').addEventListener('click', saveSnapshot);
$('snapshotPanelBtn').addEventListener('click', saveSnapshot);

$('materialSelect').addEventListener('change', (e) => {
  const value = parseFloat(e.target.value);
  if (Number.isFinite(value) && value > 0) $('materialDensity').value = value.toFixed(2);
  renderMetricValues();
  queueSessionSave(600, { force: true });
});
$('materialDensity').addEventListener('input', () => {
  renderMetricValues();
  queueSessionSave(900, { force: true });
});
$('materialDensity').addEventListener('change', () => {
  $('materialDensity').value = String(getDensity());
  renderMetricValues();
  queueSessionSave(600, { force: true });
});

$('batchAllBtn').addEventListener('click', () => processBatch({ exportAfter: true }));
$('batchProcessBtn').addEventListener('click', () => processBatch({ exportAfter: false }));
$('batchExportBtn').addEventListener('click', exportBatch);
$('batchClearBtn').addEventListener('click', () => clearBatch());

$('centerBtn').addEventListener('click', centerModel);
$('floorBtn').addEventListener('click', floorModel);
$('scaleBtn').addEventListener('click', scaleModel);
for (const btn of document.querySelectorAll('[data-rotate]')) {
  btn.addEventListener('click', () => rotate90(btn.dataset.rotate));
}

// Горячие клавиши
window.addEventListener('keydown', (e) => {
  const tag = e.target && e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Escape' && $('resetModal') && !$('resetModal').hidden) {
    closeResetModal();
    return;
  }
  if (!busyEl.hidden) return;
  const key = e.key.toLowerCase();
  const code = e.code;
  if (code === 'Escape' || key === 'escape') {
    if (strokeActive) finishBrushStroke(false);
    if (rotateDrag) finishRotateDrag(false);
    if (brushMode) setBrushMode(false);
    if (rotateMode) setRotateMode(false);
    if (measureMode) setMeasureMode(false);
    if (cropMode) setCropMode(false);
    if (compareHeld || comparePinned) resetCompare();
    if (selectedHoleIndex >= 0) clearHoleSelection();
    return;
  }
  if (!mesh) return;
  if (code === 'KeyC' || key === 'c' || key === 'с') {
    e.preventDefault();
    if (!e.repeat) setCompareHeld(true);
    return;
  }
  if (code === 'KeyF' || key === 'f') {
    e.preventDefault();
    fitCamera();
  } else if (code === 'KeyB' || key === 'b' || key === 'и') {
    e.preventDefault();
    setBrushMode(!brushMode);
  } else if (code === 'KeyM' || key === 'm' || key === 'ь') {
    e.preventDefault();
    setMeasureMode(!measureMode);
  } else if (code === 'KeyR' || key === 'r' || key === 'к') {
    e.preventDefault();
    setRotateMode(!rotateMode);
  } else if (code === 'KeyU' || key === 'u' || key === 'г') {
    e.preventDefault();
    if (!strokeActive && !rotateDrag) undo();
  } else if ((code === 'KeyW' || key === 'w' || key === 'ц') && !e.repeat) {
    e.preventDefault();
    const toggle = $('wireframeToggle');
    toggle.checked = !toggle.checked;
    material.wireframe = toggle.checked;
    requestRender();
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'KeyC' || e.key.toLowerCase() === 'c' || e.key.toLowerCase() === 'с') {
    setCompareHeld(false);
  }
});

window.addEventListener('blur', () => {
  if (compareHeld) setCompareHeld(false);
  if (rotateDrag) finishRotateDrag(false);
});

$('smoothIter').addEventListener('input', (e) => {
  $('smoothIterVal').textContent = e.target.value;
});
$('smoothStrength').addEventListener('input', (e) => {
  $('smoothStrengthVal').textContent = Number(e.target.value).toFixed(2);
});
$('simplifyPct').addEventListener('input', (e) => {
  $('simplifyPctVal').textContent = e.target.value;
});

$('cleanBtn').addEventListener('click', async () => {
  if (!currentGeometry) return;
  const pct = Math.min(50, Math.max(0.01, parseFloat($('cleanThreshold').value) || 1));
  await withBusy('Удаление шума…', async ({ signal }) => {
    const res = await runGeometryOp('clean', currentGeometry, { thresholdPct: pct }, {
      onProgress: (p, label) => setBusyProgress(p, label ? `Шум: ${label.toLowerCase()}` : undefined),
      signal,
    });
    if (res.removedTriangles === 0) {
      res.geometry.dispose();
      toast('Мелких несвязанных фрагментов не найдено');
      return;
    }
    applyEdit(res.geometry, res.analysis);
    toast(`Удалено треугольников: ${res.removedTriangles.toLocaleString('ru-RU')}`);
  }, { cancelable: true });
});

$('fillBtn').addEventListener('click', async () => {
  if (!currentGeometry) return;
  let maxEdges = parseInt($('fillMaxEdges').value, 10);
  if (!Number.isFinite(maxEdges) || maxEdges < 3) maxEdges = 3;
  const smoothPatch = $('fillSmoothToggle').checked;
  await withBusy('Закрытие отверстий…', async ({ signal }) => {
    const res = await runGeometryOp('fillHoles', currentGeometry, { maxEdges, smoothPatch }, {
      onProgress: (p, label) => setBusyProgress(p, label ? `Отверстия: ${label.toLowerCase()}` : undefined),
      signal,
    });
    if (res.holesFilled === 0) {
      res.geometry.dispose();
      if (res.holesSkipped > 0) {
        toast(`Закрыто 0: пропущено контуров крупнее ${maxEdges} рёбер`, true);
      } else {
        toast('Отверстий не найдено');
      }
      return;
    }
    applyEdit(res.geometry, res.analysis);
    let msg = `Закрыто дырок: ${res.holesFilled}, добавлено треугольников: ${res.trianglesAdded.toLocaleString('ru-RU')}`;
    if (res.smoothed) msg += ', заплаты сглажены';
    if (res.holesSkipped > 0) msg += `; пропущено крупных: ${res.holesSkipped}`;
    toast(msg);
  }, { cancelable: true });
});

$('smoothBtn').addEventListener('click', async () => {
  if (!currentGeometry) return;
  const iterations = parseInt($('smoothIter').value, 10);
  const strength = parseFloat($('smoothStrength').value);
  await withBusy('Сглаживание…', async ({ signal }) => {
    setBusyProgress(0.08, 'Сглаживание…');
    const res = await runGeometryOp('smooth', currentGeometry, { iterations, strength }, {
      onProgress: (p, label) => setBusyProgress(p, label ? `Сглаживание: ${label.toLowerCase()}` : undefined),
      signal,
    });
    applyEdit(res.geometry, res.analysis);
    toast(`Сглаживание: ${iterations} итер., сила ${strength}`);
  }, { cancelable: true });
});

$('simplifyBtn').addEventListener('click', async () => {
  if (!currentGeometry) return;
  const pct = parseInt($('simplifyPct').value, 10);
  const before = countTriangles(currentGeometry);
  if (before < 100) {
    toast('Модель уже слишком простая для упрощения', true);
    return;
  }
  await withBusy('Упрощение модели…', async ({ signal }) => {
    setBusyProgress(0.08, 'Упрощение модели…');
    const res = await runGeometryOp('simplify', currentGeometry, { keepFraction: pct / 100 }, {
      onProgress: (p, label) => setBusyProgress(p, label ? `Упрощение: ${label.toLowerCase()}` : undefined),
      signal,
    });
    const geo = res.geometry;
    applyEdit(geo, res.analysis);
    toast(`Треугольников: ${before.toLocaleString('ru-RU')} → ${countTriangles(geo).toLocaleString('ru-RU')}`);
  }, { cancelable: true });
});

for (const btn of document.querySelectorAll('[data-export]')) {
  btn.addEventListener('click', () => exportModel(btn.dataset.export));
}

// ---------- PWA: установка и офлайн ----------
let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  if ($('installBtn')) $('installBtn').hidden = false;
});
if ($('installBtn')) {
  $('installBtn').addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    let outcome = '';
    try {
      const choice = await deferredInstallPrompt.userChoice;
      outcome = choice && choice.outcome ? choice.outcome : '';
    } catch {
      // пользователь закрыл подсказку
    }
    deferredInstallPrompt = null;
    $('installBtn').hidden = true;
    toast(outcome === 'accepted' ? 'Scan Studio установлен' : 'Установка отменена');
  });
}
window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  if ($('installBtn')) $('installBtn').hidden = true;
  toast('Scan Studio установлен — приложение работает офлайн');
});
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    const swUrl = new URL('./sw.js', document.baseURI).href;
    const scope = new URL('./', document.baseURI).href;
    navigator.serviceWorker.register(swUrl, { scope }).catch((err) => {
      console.warn('Service Worker не зарегистрирован', err);
    });
  });
}

// ---------- Resize & render loop ----------
function resize() {
  const w = viewport.clientWidth;
  const h = viewport.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  setCameraAspect(w / h);
  requestRender();
}
new ResizeObserver(resize).observe(viewport);
resize();

function animate() {
  // Кадр рисуется только при изменениях (камера, анимация, кисть,
  // геометрия, тема) — в покое GPU и батарея не расходуются.
  frameHandle = 0;
  frameActive = true;
  needsRender = false;
  let active = false;
  if (cameraTween) {
    const t = Math.min(1, (performance.now() - cameraTween.start) / cameraTween.duration);
    const k = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    camera.position.lerpVectors(cameraTween.fromPos, cameraTween.toPos, k);
    controls.target.lerpVectors(cameraTween.fromTarget, cameraTween.toTarget, k);
    if (t >= 1) {
      camera.near = Math.min(camera.near, cameraTween.near);
      camera.far = Math.max(camera.far, cameraTween.far);
      camera.updateProjectionMatrix();
      cameraTween = null;
    }
    active = true;
  }
  if (controls.update()) active = true;
  if (brushMode && pointerDirty) {
    pointerDirty = false;
    processBrushFrame();
    active = true;
  }
  updateLabels();
  renderer.render(scene, camera);
  frameActive = false;
  if (needsRender || active || cameraTween) {
    needsRender = false;
    if (!frameHandle) frameHandle = requestAnimationFrame(animate);
  }
}

$('displayUnit').value = displayUnit;
updateUnitsHint();
updateMeasureHint();
updateSnapshotBgUi();
syncProjectionUi();
updateUiState();
initTheme({ onChange: applySceneTheme });
requestRender();
restoreSession();
