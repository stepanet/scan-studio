import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  analyzeGeometry,
  analyzeMesh,
  boundingSize,
  computeMetrics,
  computeSmartOrientation,
  countTriangles,
  cropByPlane,
  fillHoles,
  transformGeometry,
  weldGeometry,
} from '../src/geometry.js';

test('weldGeometry склеивает совпадающие вершины и убирает вырожденные грани', () => {
  const box = new THREE.BoxGeometry(10, 20, 30).toNonIndexed();
  const rawCount = box.getAttribute('position').count;
  assert.equal(rawCount, 36);
  const welded = weldGeometry(box, 1e-4);
  assert.equal(welded.getAttribute('position').count, 8);
  assert.equal(countTriangles(welded), 12);
  const size = boundingSize(welded);
  assert.ok(Math.abs(size.x - 10) < 1e-5);
  assert.ok(Math.abs(size.y - 20) < 1e-5);
  assert.ok(Math.abs(size.z - 30) < 1e-5);
  assert.equal(box.getAttribute('position').count, rawCount, 'исходная геометрия не мутируется');
});

test('weldGeometry сохраняет усреднённый цвет вершин', () => {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0.0000001], 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute([1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
  const welded = weldGeometry(geo, 1e-3);
  assert.equal(welded.getAttribute('position').count, 3);
  const color = welded.getAttribute('color');
  assert.ok(color);
  // Первая вершина встречается дважды с цветами (1,0,0) и (0,1,0) → (0.5, 0.5, 0)
  assert.ok(Math.abs(color.getX(0) - 0.5) < 1e-6);
  assert.ok(Math.abs(color.getY(0) - 0.5) < 1e-6);
});

test('analyzeGeometry находит замкнутый бокс и считает объём', () => {
  const box = weldGeometry(new THREE.BoxGeometry(10, 10, 10).toNonIndexed(), 1e-4);
  const analysis = analyzeGeometry(box);
  assert.equal(analysis.info.watertight, true);
  assert.equal(analysis.info.holes, 0);
  assert.equal(analysis.info.components, 1);
  assert.equal(analysis.highlight.holes, 0);
  assert.ok(Math.abs(analysis.metrics.volume - 1000) < 1e-2);
  assert.ok(analysis.metrics.area > 590 && analysis.metrics.area < 610);
});

test('analyzeGeometry находит отверстие у открытой плоскости', () => {
  const plane = new THREE.PlaneGeometry(2, 2, 1, 1);
  const analysis = analyzeGeometry(plane);
  assert.equal(analysis.info.watertight, false);
  assert.equal(analysis.info.holes, 1);
  assert.equal(analysis.info.boundaryEdges, 4);
  assert.equal(analysis.highlight.loops.length, 1);
  assert.equal(analysis.highlight.normals.length, 1);
  assert.ok(Array.isArray(analysis.highlight.normals[0]));
  // Данные сериализуемы (передаются из воркера)
  assert.doesNotThrow(() => JSON.stringify(analysis));
});

test('fillHoles закрывает отверстие плоскости', () => {
  const plane = new THREE.PlaneGeometry(2, 2, 1, 1);
  const res = fillHoles(plane, 100, false);
  assert.equal(res.holesFilled, 1);
  assert.ok(res.geometry);
  const info = analyzeMesh(res.geometry);
  assert.equal(info.watertight, true);
});

test('cropByPlane обрезает модель по плоскости и сохраняет валидную геометрию', () => {
  const box = weldGeometry(new THREE.BoxGeometry(10, 10, 10).toNonIndexed(), 1e-4);
  const res = cropByPlane(box, 'x', 0, true);
  assert.ok(res.keptTriangles > 0);
  assert.ok(res.removedTriangles > 0);
  const size = boundingSize(res.geometry);
  assert.ok(size.x <= 5.0001);
  const pos = res.geometry.getAttribute('position');
  for (let i = 0; i < res.geometry.getIndex().count; i++) {
    const vi = res.geometry.getIndex().getX(i);
    assert.ok(pos.getX(vi) >= -1e-3, 'оставлены только точки с x >= 0');
  }
});

test('transformGeometry масштабирует и переносит геометрию', () => {
  const box = weldGeometry(new THREE.BoxGeometry(2, 2, 2).toNonIndexed(), 1e-4);
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(5, 0, 0),
    new THREE.Quaternion(),
    new THREE.Vector3(2, 1, 1),
  );
  const out = transformGeometry(box, m);
  const size = boundingSize(out);
  assert.ok(Math.abs(size.x - 4) < 1e-4);
  assert.ok(Math.abs(size.y - 2) < 1e-4);
  out.computeBoundingBox();
  assert.ok(Math.abs(out.boundingBox.min.x - 3) < 1e-4);
  const metrics = computeMetrics(out);
  assert.ok(metrics.volume > 0);
});

test('computeSmartOrientation ставит модель на самую крупную плоскую грань', () => {
  // Брус 20×4×4 поставить вертикально (длинная ось — вверх): самая большая
  // грань 20×4 должна лечь на пол, то есть высота станет 4, а не 20.
  const box = weldGeometry(new THREE.BoxGeometry(20, 4, 4).toNonIndexed(), 1e-4);
  const standing = transformGeometry(box, new THREE.Matrix4().makeRotationZ(Math.PI / 2));
  assert.ok(Math.abs(boundingSize(standing).y - 20) < 1e-4);

  const res = computeSmartOrientation(standing);
  const aligned = transformGeometry(standing, res.matrix);
  const size = boundingSize(aligned);
  const footprint = [size.x, size.z].map((v) => +v.toFixed(3)).sort((a, b) => a - b);
  assert.ok(Math.abs(size.y - 4) < 1e-3, `высота после установки: ${size.y}`);
  assert.ok(Math.abs(footprint[0] - 4) < 1e-3 && Math.abs(footprint[1] - 20) < 1e-3, `подошва: ${footprint}`);
  aligned.computeBoundingBox();
  assert.ok(Math.abs(aligned.boundingBox.min.y) < 1e-3, 'модель стоит на полу');
  assert.ok(Math.abs((aligned.boundingBox.min.x + aligned.boundingBox.max.x) / 2) < 1e-3, 'центр по X');
  assert.ok(Math.abs((aligned.boundingBox.min.z + aligned.boundingBox.max.z) / 2) < 1e-3, 'центр по Z');
});

test('computeSmartOrientation не ломается на гладкой модели без плоскости', () => {
  const sphere = weldGeometry(new THREE.SphereGeometry(5, 24, 16).toNonIndexed(), 1e-4);
  const res = computeSmartOrientation(sphere);
  const aligned = transformGeometry(sphere, res.matrix);
  aligned.computeBoundingBox();
  assert.ok(Number.isFinite(res.matrix.determinant()) && res.matrix.determinant() > 0);
  assert.ok(Math.abs(aligned.boundingBox.min.y) < 1e-2);
  const s = boundingSize(aligned);
  assert.ok(s.x > 9 && s.x < 10.5 && Math.abs(s.x - s.y) < 0.5, `габариты сферы: ${s.toArray()}`);
});
