// Синтетический бенчмарк больших моделей: печать, ориентация, BVH.
// Запуск: npm run benchmark
import * as THREE from 'three';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast, MeshBVH } from 'three-mesh-bvh';
import {
  analyzeGeometry,
  computeSmartOrientation,
  countTriangles,
  transformGeometry,
  weldGeometry,
} from '../src/geometry.js';
import { analyzePrint } from '../src/print-check.js';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

function makeSphere(segments) {
  const geo = new THREE.SphereGeometry(80, segments, Math.floor(segments / 2));
  // Добавляем высокочастотный шум, чтобы модель была ближе к реальному скану.
  const pos = geo.getAttribute('position');
  const arr = pos.array;
  for (let i = 0; i < arr.length; i += 3) {
    const k = 1 + 0.03 * Math.sin(arr[i] * 0.7) * Math.cos(arr[i + 2] * 0.9);
    arr[i] *= k; arr[i + 1] *= k; arr[i + 2] *= k;
  }
  pos.needsUpdate = true;
  return geo;
}

function bench(name, fn) {
  const t0 = performance.now();
  const result = fn();
  const ms = performance.now() - t0;
  console.log(`${name}: ${ms.toFixed(1)} мс`);
  return { result, ms };
}

const segments = Number(process.argv[2] || 180);
const raw = makeSphere(segments);
const geo = weldGeometry(raw, 1e-4);
const tris = countTriangles(geo);
console.log(`Модель: ${tris.toLocaleString('ru-RU')} треугольников, ${geo.getAttribute('position').count.toLocaleString('ru-RU')} вершин`);

bench('weldGeometry + анализ', () => analyzeGeometry(geo));
bench('Проверка печати (оболочки/стенки/нависания)', () => analyzePrint(geo, { minWall: 0.8, overhangAngle: 45 }));
bench('Умная ориентация (по умолчанию)', () => computeSmartOrientation(geo));
bench('Умная ориентация (устойчивость)', () => computeSmartOrientation(geo, { stability: true }));

const bvhGeo = geo.clone();
bench('Построение BVH', () => {
  bvhGeo.boundsTree = new MeshBVH(bvhGeo);
  return bvhGeo.boundsTree;
});
const mesh = new THREE.Mesh(bvhGeo, new THREE.MeshBasicMaterial());
mesh.updateMatrixWorld(true);
const raycaster = new THREE.Raycaster();
const hits = [];
bench('1000 raycast по BVH', () => {
  for (let i = 0; i < 1000; i++) {
    const a = (i / 1000) * Math.PI * 2;
    const z = ((i * 37) % 100) / 100 - 0.5;
    raycaster.set(new THREE.Vector3(Math.cos(a) * 200, z * 200, Math.sin(a) * 200), new THREE.Vector3(0, 0, 0).sub(new THREE.Vector3(Math.cos(a) * 200, z * 200, Math.sin(a) * 200)).normalize());
    hits.length = mesh.raycast(raycaster, hits) || hits.length;
  }
  return hits.length;
});

const moved = transformGeometry(geo, new THREE.Matrix4().makeTranslation(10, 20, 30));
bench('transformGeometry', () => moved);
geo.dispose();
bvhGeo.dispose();
moved.dispose();
