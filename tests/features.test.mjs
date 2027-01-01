import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  boundingSize,
  computeSmartOrientation,
  countTriangles,
  cropByPlane,
  hollowGeometry,
  splitByPlane,
  transformGeometry,
  weldGeometry,
} from '../src/geometry.js';
import { analyzePrint as analyzePrintCheck } from '../src/print-check.js';
import { encodeGeometryBinary, decodeGeometryBinary } from '../src/mesh-transfer.js';
import { makeZip, readZipEntries } from '../src/exporters.js';

function cube(size = 10) {
  return weldGeometry(new THREE.BoxGeometry(size, size, size).toNonIndexed(), 1e-4);
}

test('computeSmartOrientation с учётом устойчивости ставит брус на широкую грань', () => {
  const box = weldGeometry(new THREE.BoxGeometry(20, 4, 4).toNonIndexed(), 1e-4);
  const standing = transformGeometry(box, new THREE.Matrix4().makeRotationZ(Math.PI / 2));
  const res = computeSmartOrientation(standing, { stability: true });
  const aligned = transformGeometry(standing, res.matrix);
  const size = boundingSize(aligned);
  assert.ok(Math.abs(size.y - 4) < 1e-3);
  assert.ok(res.stable === true);
  assert.ok(Number.isFinite(res.overhangRatio));
});

test('splitByPlane делит модель на две части с крышками', () => {
  const box = cube(10);
  const res = splitByPlane(box, 'x', 0, { cap: true });
  assert.ok(res.positive.geometry && res.negative.geometry);
  const sp = boundingSize(res.positive.geometry);
  const sn = boundingSize(res.negative.geometry);
  assert.ok(Math.abs(sp.x - 5) < 1e-3 && Math.abs(sn.x - 5) < 1e-3);
  assert.ok(res.positive.geometry.getIndex().count > 12 * 3, 'срез зашит крышкой');
  res.positive.geometry.dispose();
  res.negative.geometry.dispose();
});

test('hollowGeometry делает полость и вырезает дренаж', () => {
  const box = cube(20);
  const res = hollowGeometry(box, { thickness: 2, drainHoles: 1 });
  assert.ok(countTriangles(res.geometry) > countTriangles(box), 'полость добавляет внутреннюю оболочку');
  assert.ok(res.removedOuter >= 1 && res.removedInner >= 1);
  const size = boundingSize(res.geometry);
  assert.ok(Math.abs(size.x - 20) < 1e-3 && Math.abs(size.y - 20) < 1e-3);
  assert.throws(() => hollowGeometry(box, { thickness: 20 }), /слишком велика/);
});

test('analyzePrintCheck считает габариты и нависания', () => {
  const flat = cube(10);
  const flatRes = analyzePrintCheck(flat, { minWall: 0.8 });
  assert.ok(Math.abs(flatRes.size.x - 10) < 1e-3);
  assert.equal(flatRes.overhangArea, 0);
  const tilted = cube(10);
  tilted.rotateX(Math.PI / 6);
  const tiltedRes = analyzePrintCheck(tilted, { minWall: 0.8 });
  assert.ok(tiltedRes.overhangArea > 0, `нависания: ${tiltedRes.overhangArea}`);
  assert.ok(tiltedRes.overhangTriangles.length > 0);
  assert.ok(tiltedRes.overhangRatio > 0 && tiltedRes.overhangRatio <= 1);
});

test('бинарная геометрия .scanproj кодируется и декодируется без потерь', () => {
  const box = cube(12);
  const bytes = encodeGeometryBinary(box);
  const restored = decodeGeometryBinary(bytes);
  assert.equal(countTriangles(restored), countTriangles(box));
  const a = boundingSize(box);
  const b = boundingSize(restored);
  assert.ok(Math.abs(a.x - b.x) < 1e-5 && Math.abs(a.y - b.y) < 1e-5 && Math.abs(a.z - b.z) < 1e-5);
  const idx = restored.getIndex();
  assert.ok(idx && idx.count === box.getIndex().count);
});

test('ZIP проекта читается обратно', () => {
  const zip = makeZip([
    { name: 'project.json', data: JSON.stringify({ format: 'scan-studio-project' }) },
    { name: 'bin', data: new Uint8Array([1, 2, 3, 4]) },
  ]);
  const entries = readZipEntries(zip);
  assert.equal(JSON.parse(new TextDecoder().decode(entries.get('project.json'))).format, 'scan-studio-project');
  assert.deepEqual(Array.from(entries.get('bin')), [1, 2, 3, 4]);
});

test('cropByPlane и splitByPlane работают с наклонной плоскостью', () => {
  const box = cube(10);
  const n = [1, 1, 1];
  const len = Math.hypot(...n);
  const normal = n.map((v) => v / len);
  const point = [3, 3, 3];
  const crop = cropByPlane(box, { normal, point }, undefined, true);
  assert.ok(crop.geometry, 'наклонная плоскость отсекает часть');
  assert.ok(crop.keptTriangles > 0 && crop.keptTriangles < crop.totalTriangles);
  crop.geometry.dispose();

  const split = splitByPlane(box, { normal, point }, undefined, { cap: true });
  assert.ok(split.positive.geometry && split.negative.geometry);
  assert.ok(split.positive.keptTriangles > 0 && split.negative.keptTriangles > 0);
  assert.ok(split.positive.capped + split.negative.capped >= 1, 'наклонный срез зашит крышкой');
  split.positive.geometry.dispose();
  split.negative.geometry.dispose();

  // Плоскость через центр по диагонали делит куб на две равные части.
  const diag = splitByPlane(box, { normal: [Math.SQRT1_2, Math.SQRT1_2, 0], point: [0, 0, 0] }, undefined, { cap: true });
  assert.ok(diag.positive.geometry && diag.negative.geometry);
  assert.ok(diag.positive.capped >= 1 && diag.negative.capped >= 1);
  assert.ok(Math.abs(diag.positive.keptTriangles - diag.negative.keptTriangles) <= 1);
  diag.positive.geometry.dispose();
  diag.negative.geometry.dispose();
});
