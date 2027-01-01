import * as THREE from 'three';
import { SimplifyModifier } from 'three/addons/modifiers/SimplifyModifier.js';

/** Размер ограничивающего бокса как Vector3. */
export function boundingSize(geometry) {
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  if (!box) return new THREE.Vector3();
  return new THREE.Vector3().subVectors(box.max, box.min);
}

/** Диагональ бокса — удобный масштаб для допусков. */
export function boundingDiagonal(geometry) {
  return boundingSize(geometry).length() || 1;
}

export function countTriangles(geometry) {
  const index = geometry.getIndex();
  const count = index ? index.count : geometry.getAttribute('position').count;
  return Math.floor(count / 3);
}

/**
 * Площадь поверхности и объём по теореме о дивергенции (сумма знаковых
 * объёмов тетраэдров от начала координат). Для незамкнутой модели объём
 * условный — вызывающий код должен показывать его только при watertight.
 */
export function computeMetrics(geometry) {
  const pos = geometry && geometry.getAttribute('position');
  if (!pos) return { area: 0, volume: 0, signedVolume: 0 };
  const index = geometry.getIndex();
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
  let area = 0;
  let signed6 = 0;
  for (let t = 0; t < triCount; t++) {
    const ia = index ? index.getX(t * 3) : t * 3;
    const ib = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const ic = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    const ax = pos.getX(ia), ay = pos.getY(ia), az = pos.getZ(ia);
    const bx = pos.getX(ib), by = pos.getY(ib), bz = pos.getZ(ib);
    const cx = pos.getX(ic), cy = pos.getY(ic), cz = pos.getZ(ic);
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    area += 0.5 * Math.hypot(nx, ny, nz);
    signed6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  const signedVolume = signed6 / 6;
  return { area, volume: Math.abs(signedVolume), signedVolume };
}

/** Копирует цветовой атрибут в обычный Float32 0..1 (или null). */
function readColors(geometry) {
  const attr = geometry.getAttribute('color');
  if (!attr) return null;
  const n = attr.count;
  const out = new Float32Array(n * 3);
  const norm = attr.normalized ? 1 / (attr.array instanceof Uint16Array ? 65535 : 255) : 1;
  for (let i = 0; i < n; i++) {
    out[i * 3] = attr.getX(i) * norm;
    out[i * 3 + 1] = attr.getY(i) * norm;
    out[i * 3 + 2] = attr.getZ(i) * norm;
  }
  return out;
}

/**
 * Сваривает вершины по координатам (с округлением до tolerance) и возвращает
 * индексированную геометрию с position (+ color, если был) и гладкими нормалями.
 * Для STL это склеивает одинаковые вершины соседних треугольников, чтобы
 * работали связность и сглаживание. Цвета усредняются по совпавшим вершинам.
 */
export function weldGeometry(geometry, tolerance) {
  const posAttr = geometry.getAttribute('position');
  const colorsIn = readColors(geometry);
  const diag = boundingDiagonal(geometry);
  const tol = tolerance || diag * 1e-6;
  const inv = tol > 1e-12 ? 1 / tol : 1;

  const index = geometry.getIndex();
  const sourceIndex = index ? index.array : null;
  const vertexCount = posAttr.count;
  if (!vertexCount) {
    const empty = new THREE.BufferGeometry();
    empty.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
    empty.setIndex([]);
    empty.computeBoundingBox();
    empty.computeBoundingSphere();
    return empty;
  }

  // Открытая адресация вместо Map со строковыми ключами: для STL на 1,5 млн
  // вершин это в разы быстрее и не создаёт миллионы временных строк.
  let tableSize = 16;
  while (tableSize < vertexCount * 2) tableSize <<= 1;
  const mask = tableSize - 1;
  const table = new Uint32Array(tableSize); // 0 — пусто, иначе индекс + 1
  const qxArr = new Int32Array(vertexCount);
  const qyArr = new Int32Array(vertexCount);
  const qzArr = new Int32Array(vertexCount);
  const positions = new Float32Array(vertexCount * 3);
  const colors = colorsIn ? new Float32Array(vertexCount * 3) : null;
  const weights = colorsIn ? new Float32Array(vertexCount) : null;
  const oldToNew = new Int32Array(vertexCount);

  let newVertexCount = 0;
  for (let i = 0; i < vertexCount; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const qx = Math.round(x * inv);
    const qy = Math.round(y * inv);
    const qz = Math.round(z * inv);
    let slot = (Math.imul(qx, 73856093) ^ Math.imul(qy, 19349663) ^ Math.imul(qz, 83492791)) & mask;
    let nv = -1;
    for (;;) {
      const entry = table[slot];
      if (entry === 0) break;
      const cand = entry - 1;
      if (qxArr[cand] === qx && qyArr[cand] === qy && qzArr[cand] === qz) {
        nv = cand;
        break;
      }
      slot = (slot + 1) & mask;
    }
    if (nv === -1) {
      nv = newVertexCount++;
      table[slot] = nv + 1;
      qxArr[nv] = qx;
      qyArr[nv] = qy;
      qzArr[nv] = qz;
      positions[nv * 3] = x;
      positions[nv * 3 + 1] = y;
      positions[nv * 3 + 2] = z;
      if (colorsIn) {
        colors[nv * 3] = colorsIn[i * 3];
        colors[nv * 3 + 1] = colorsIn[i * 3 + 1];
        colors[nv * 3 + 2] = colorsIn[i * 3 + 2];
        weights[nv] = 1;
      }
    } else if (colorsIn) {
      colors[nv * 3] += colorsIn[i * 3];
      colors[nv * 3 + 1] += colorsIn[i * 3 + 1];
      colors[nv * 3 + 2] += colorsIn[i * 3 + 2];
      weights[nv] += 1;
    }
    oldToNew[i] = nv;
  }

  const triCount = Math.floor((sourceIndex ? sourceIndex.length : vertexCount) / 3);
  const indices = new Uint32Array(triCount * 3);
  let kept = 0;
  for (let t = 0; t < triCount; t++) {
    const a = oldToNew[sourceIndex ? sourceIndex[t * 3] : t * 3];
    const b = oldToNew[sourceIndex ? sourceIndex[t * 3 + 1] : t * 3 + 1];
    const c = oldToNew[sourceIndex ? sourceIndex[t * 3 + 2] : t * 3 + 2];
    if (a === b || b === c || a === c) continue; // вырожденный треугольник
    indices[kept++] = a;
    indices[kept++] = b;
    indices[kept++] = c;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions.slice(0, newVertexCount * 3), 3));
  if (colorsIn) {
    const finalColors = new Float32Array(newVertexCount * 3);
    for (let i = 0; i < newVertexCount; i++) {
      const w = weights[i] || 1;
      finalColors[i * 3] = Math.min(1, colors[i * 3] / w);
      finalColors[i * 3 + 1] = Math.min(1, colors[i * 3 + 1] / w);
      finalColors[i * 3 + 2] = Math.min(1, colors[i * 3 + 2] / w);
    }
    out.setAttribute('color', new THREE.Float32BufferAttribute(finalColors, 3));
  }
  out.setIndex(new THREE.BufferAttribute(indices.slice(0, kept), 1));
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/** Возвращает копию геометрии с теми же атрибутами, но без лишних данных. */
export function cloneClean(geometry) {
  const out = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'uv', 'color']) {
    const attr = geometry.getAttribute(name);
    if (attr) out.setAttribute(name, attr.clone());
  }
  const index = geometry.getIndex();
  if (index) out.setIndex(index.clone());
  return out;
}

/** Пересобирает геометрию, оставляя только треугольники с индексами keptTriangles. */
function rebuildFromTriangles(geometry, keptTriangles) {
  const index = geometry.getIndex();
  const pos = geometry.getAttribute('position');
  const attrNames = Object.keys(geometry.attributes);

  const remap = new Int32Array(pos.count).fill(-1);
  const order = [];
  for (const t of keptTriangles) {
    for (let k = 0; k < 3; k++) {
      const v = index ? index.getX(t * 3 + k) : t * 3 + k;
      if (remap[v] === -1) {
        remap[v] = order.length;
        order.push(v);
      }
    }
  }

  const out = new THREE.BufferGeometry();
  for (const name of attrNames) {
    if (name === 'normal') continue; // пересчитаем ниже
    const attr = geometry.getAttribute(name);
    const itemSize = attr.itemSize;
    const norm = attr.normalized ? 1 / (attr.array instanceof Uint16Array ? 65535 : 255) : 1;
    const arr = new Float32Array(order.length * itemSize);
    for (let i = 0; i < order.length; i++) {
      const src = order[i];
      for (let k = 0; k < itemSize; k++) {
        arr[i * itemSize + k] = attr.array[src * itemSize + k] * norm;
      }
    }
    out.setAttribute(name, new THREE.BufferAttribute(arr, itemSize));
  }

  const indices = new Uint32Array(keptTriangles.length * 3);
  for (let i = 0; i < keptTriangles.length; i++) {
    const t = keptTriangles[i];
    for (let k = 0; k < 3; k++) {
      const v = index ? index.getX(t * 3 + k) : t * 3 + k;
      indices[i * 3 + k] = remap[v];
    }
  }
  out.setIndex(new THREE.BufferAttribute(indices, 1));

  // Нормали удобно пересчитать: после удаления часть вершин осталась без соседей.
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/**
 * Удаляет связные компоненты, размер которых меньше thresholdPct % от размера
 * крупнейшей компоненты. Для STL-сканов обычно убирает «мусор» и островки шума.
 */
export function removeSmallComponents(geometry, thresholdPct) {
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!index) return { geometry: cloneClean(geometry), removedTriangles: 0, parts: 1 };

  const n = pos.count;
  const parent = new Int32Array(n);
  const rank = new Uint8Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;

  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    let ra = find(a);
    let rb = find(b);
    if (ra === rb) return;
    if (rank[ra] < rank[rb]) [ra, rb] = [rb, ra];
    parent[rb] = ra;
    if (rank[ra] === rank[rb]) rank[ra]++;
  };

  const triCount = Math.floor(index.count / 3);
  const triRoot = new Int32Array(triCount);
  const compTris = new Map();

  for (let t = 0; t < triCount; t++) {
    const a = index.getX(t * 3);
    const b = index.getX(t * 3 + 1);
    const c = index.getX(t * 3 + 2);
    union(a, b);
    union(b, c);
  }
  // Второй проход: только после всех объединений корни компонент стабильны.
  for (let t = 0; t < triCount; t++) {
    const root = find(index.getX(t * 3));
    triRoot[t] = root;
    compTris.set(root, (compTris.get(root) || 0) + 1);
  }

  let largest = 0;
  for (const count of compTris.values()) if (count > largest) largest = count;
  const minTris = Math.max(1, Math.ceil((thresholdPct / 100) * largest));

  const kept = [];
  let removed = 0;
  for (let t = 0; t < triCount; t++) {
    if (compTris.get(triRoot[t]) >= minTris) kept.push(t);
    else removed++;
  }
  if (removed === 0) {
    return { geometry: cloneClean(geometry), removedTriangles: 0, parts: compTris.size };
  }
  return {
    geometry: rebuildFromTriangles(geometry, kept),
    removedTriangles: removed,
    parts: compTris.size,
  };
}

/** Лапласово сглаживание по соседям (топология должна быть индексированной). */
export function laplacianSmooth(geometry, iterations, strength) {
  const posAttr = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!index) return cloneClean(geometry);

  const n = posAttr.count;
  const positions = new Float32Array(posAttr.array);
  const neighborSets = Array.from({ length: n }, () => new Set());
  const triCount = Math.floor(index.count / 3);
  for (let t = 0; t < triCount; t++) {
    const a = index.getX(t * 3);
    const b = index.getX(t * 3 + 1);
    const c = index.getX(t * 3 + 2);
    neighborSets[a].add(b); neighborSets[a].add(c);
    neighborSets[b].add(a); neighborSets[b].add(c);
    neighborSets[c].add(a); neighborSets[c].add(b);
  }
  const neighbors = neighborSets.map((s) => Uint32Array.from(s));

  const src = new Float32Array(positions);
  const dst = new Float32Array(positions);
  for (let iter = 0; iter < iterations; iter++) {
    for (let i = 0; i < n; i++) {
      const ns = neighbors[i];
      const deg = ns.length;
      if (!deg) {
        dst[i * 3] = src[i * 3];
        dst[i * 3 + 1] = src[i * 3 + 1];
        dst[i * 3 + 2] = src[i * 3 + 2];
        continue;
      }
      let sx = 0, sy = 0, sz = 0;
      for (let k = 0; k < deg; k++) {
        const j = ns[k] * 3;
        sx += src[j]; sy += src[j + 1]; sz += src[j + 2];
      }
      const ax = sx / deg, ay = sy / deg, az = sz / deg;
      dst[i * 3] = src[i * 3] + (ax - src[i * 3]) * strength;
      dst[i * 3 + 1] = src[i * 3 + 1] + (ay - src[i * 3 + 1]) * strength;
      dst[i * 3 + 2] = src[i * 3 + 2] + (az - src[i * 3 + 2]) * strength;
    }
    src.set(dst);
  }

  const out = cloneClean(geometry);
  out.setAttribute('position', new THREE.BufferAttribute(src, 3));
  if (out.getAttribute('normal')) out.deleteAttribute('normal');
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/**
 * Триангулирует один замкнутый контур отверстия (ear clipping).
 * loop — вершины в порядке обхода, согласованном с будущей нормалью заливки.
 * Возвращает массив треугольников [a, b, c] (индексы вершин исходной геометрии).
 */
function triangulateLoop(loop, pos) {
  const m = loop.length;
  if (m < 3) return [];

  const p = (i) => new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i));
  const pts3 = loop.map(p);

  // Нормаль Ньюэлла
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < m; i++) {
    const a = pts3[i];
    const b = pts3[(i + 1) % m];
    nx += (a.y - b.y) * (a.z + b.z);
    ny += (a.z - b.z) * (a.x + b.x);
    nz += (a.x - b.x) * (a.y + b.y);
  }
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen < 1e-12) return [];
  const normal = new THREE.Vector3(nx / nLen, ny / nLen, nz / nLen);

  // Базис в плоскости контура
  const origin = pts3[0];
  let u = null;
  for (let i = 1; i < m; i++) {
    const d = pts3[i].clone().sub(origin);
    if (d.lengthSq() > 1e-24) {
      u = d.normalize();
      break;
    }
  }
  if (!u) return [];
  const v = new THREE.Vector3().crossVectors(normal, u).normalize();

  const pts = pts3.map((q) => {
    const d = q.clone().sub(origin);
    return { x: d.dot(u), y: d.dot(v) };
  });

  // Масштаб для допусков
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const q of pts) {
    if (q.x < minX) minX = q.x;
    if (q.x > maxX) maxX = q.x;
    if (q.y < minY) minY = q.y;
    if (q.y > maxY) maxY = q.y;
  }
  const span = Math.max(maxX - minX, maxY - minY, 1e-9);
  const eps = span * span * 1e-12;

  const signedArea = (arr) => {
    let s = 0;
    for (let i = 0; i < arr.length; i++) {
      const a = pts[arr[i]];
      const b = pts[arr[(i + 1) % arr.length]];
      s += a.x * b.y - b.x * a.y;
    }
    return s / 2;
  };
  const cross2 = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

  let work = Array.from({ length: m }, (_, i) => i);
  let flipped = false;
  if (signedArea(work) < 0) {
    work.reverse();
    flipped = true;
  }

  const triangulated = [];
  let guard = 0;
  while (work.length > 3 && guard++ < m * m) {
    let clipped = false;
    for (let i = 0; i < work.length; i++) {
      const ia = work[(i - 1 + work.length) % work.length];
      const ib = work[i];
      const ic = work[(i + 1) % work.length];
      const A = pts[ia], B = pts[ib], C = pts[ic];
      if (cross2(A, B, C) <= eps) continue; // не выпуклая вершина

      let contains = false;
      for (let j = 0; j < work.length; j++) {
        const jj = work[j];
        if (jj === ia || jj === ib || jj === ic) continue;
        const P = pts[jj];
        if (cross2(A, B, P) > eps && cross2(B, C, P) > eps && cross2(C, A, P) > eps) {
          contains = true;
          break;
        }
      }
      if (contains) continue;

      triangulated.push([loop[ia], loop[ib], loop[ic]]);
      work.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }

  if (work.length === 3) {
    triangulated.push([loop[work[0]], loop[work[1]], loop[work[2]]]);
  } else if (work.length > 3) {
    // Вырожденный/самопересекающийся контур: веером из первой вершины.
    for (let k = 1; k < work.length - 1; k++) {
      triangulated.push([loop[work[0]], loop[work[k]], loop[work[k + 1]]]);
    }
  }

  if (flipped) {
    for (const tri of triangulated) tri.reverse();
  }
  return triangulated;
}

/**
 * Закрывает отверстия в меше: находит граничные рёбра (принадлежащие ровно
 * одному треугольнику), собирает из них замкнутые контуры и зашивает каждый
 * контур, длина которого не превышает maxEdges рёбер.
 */
/** Находит граничные рёбра, неманифолдные рёбра и замкнутые контуры-дырки. */
function findBoundaryLoops(geometry) {
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!index) return { loops: [], boundaryEdges: 0, nonManifoldEdges: 0 };

  const n = pos.count;
  const triCount = Math.floor(index.count / 3);
  const keyOf = (a, b) => (a < b ? a * n + b : b * n + a);
  const edgeCounts = new Map();

  for (let t = 0; t < triCount; t++) {
    const a = index.getX(t * 3);
    const b = index.getX(t * 3 + 1);
    const c = index.getX(t * 3 + 2);
    for (const [x, y] of [[a, b], [b, c], [c, a]]) {
      const k = keyOf(x, y);
      edgeCounts.set(k, (edgeCounts.get(k) || 0) + 1);
    }
  }

  let nonManifoldEdges = 0;
  for (const count of edgeCounts.values()) {
    if (count > 2) nonManifoldEdges++;
  }

  // Направленные граничные рёбра в порядке обхода треугольников.
  const edges = [];
  const outgoing = new Map();
  for (let t = 0; t < triCount; t++) {
    const a = index.getX(t * 3);
    const b = index.getX(t * 3 + 1);
    const c = index.getX(t * 3 + 2);
    for (const [x, y] of [[a, b], [b, c], [c, a]]) {
      if (edgeCounts.get(keyOf(x, y)) !== 1) continue;
      const ei = edges.length;
      edges.push([x, y]);
      if (!outgoing.has(x)) outgoing.set(x, []);
      outgoing.get(x).push(ei);
    }
  }

  const used = new Uint8Array(edges.length);
  const loops = [];
  for (let start = 0; start < edges.length; start++) {
    if (used[start]) continue;
    used[start] = 1;
    const loop = [edges[start][0], edges[start][1]];
    let cur = edges[start][1];
    let steps = 0;
    while (cur !== loop[0] && steps++ <= edges.length) {
      const list = outgoing.get(cur);
      if (!list) break;
      let nextEi = -1;
      for (const ei of list) {
        if (!used[ei]) {
          nextEi = ei;
          break;
        }
      }
      if (nextEi === -1) break;
      used[nextEi] = 1;
      const nxt = edges[nextEi][1];
      if (nxt === loop[0]) {
        cur = nxt;
        break;
      }
      loop.push(nxt);
      cur = nxt;
    }
    if (cur !== loop[0]) continue; // незамкнутая цепочка — пропускаем
    if (loop.length >= 3) loops.push(loop);
  }

  return { loops, boundaryEdges: edges.length, nonManifoldEdges };
}

/**
 * Готовит данные для визуальной подсветки отверстий:
 * loops — координаты вершин каждого граничного контура (замкнутой цепочки
 * без повторения первой точки в конце), normals — усреднённая внешняя нормаль
 * контура (нужна для дешёвой проверки, видна ли дырка со стороны камеры).
 */
export function getHoleHighlight(geometry, boundaryData = null) {
  const result = { loops: [], normals: [], holes: 0 };
  if (!geometry) return result;
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!pos || !index) return result;

  const { loops } = boundaryData || findBoundaryLoops(geometry);
  if (!loops.length) return result;

  const normalAttr = geometry.getAttribute('normal');
  if (!geometry.boundingSphere) geometry.computeBoundingSphere();
  const modelCenter = geometry.boundingSphere?.center || null;
  const v = new THREE.Vector3();
  const out = new THREE.Vector3();

  for (const loop of loops) {
    const pts = new Float32Array(loop.length * 3);
    const normal = new THREE.Vector3();
    const center = new THREE.Vector3();

    for (let i = 0; i < loop.length; i++) {
      const vi = loop[i];
      const x = pos.getX(vi);
      const y = pos.getY(vi);
      const z = pos.getZ(vi);
      pts[i * 3] = x;
      pts[i * 3 + 1] = y;
      pts[i * 3 + 2] = z;
      center.x += x;
      center.y += y;
      center.z += z;
      if (normalAttr) {
        normal.x += normalAttr.getX(vi);
        normal.y += normalAttr.getY(vi);
        normal.z += normalAttr.getZ(vi);
      }
    }

    if (!normalAttr || normal.lengthSq() < 1e-12) {
      // Резерв: нормаль Ньюэлла по контуру + ориентация наружу от центра модели.
      normal.set(0, 0, 0);
      for (let i = 0; i < loop.length; i++) {
        const a = i * 3;
        const b = ((i + 1) % loop.length) * 3;
        normal.x += (pts[a + 1] - pts[b + 1]) * (pts[a + 2] + pts[b + 2]);
        normal.y += (pts[a + 2] - pts[b + 2]) * (pts[a] + pts[b]);
        normal.z += (pts[a] - pts[b]) * (pts[a + 1] + pts[b + 1]);
      }
      center.divideScalar(loop.length);
      if (modelCenter) {
        out.subVectors(center, modelCenter);
        if (normal.dot(out) < 0) normal.negate();
      }
    }

    if (normal.lengthSq() < 1e-12) {
      center.divideScalar(loop.length);
      if (modelCenter) normal.subVectors(center, modelCenter);
    }
    if (normal.lengthSq() < 1e-12) normal.set(0, 0, 1);
    normal.normalize();

    result.loops.push(pts);
    result.normals.push(normal);
  }

  result.holes = loops.length;
  return result;
}

/**
 * Строит заплатку для одного контура отверстия.
 * Для звёздчатых относительно центра контуров добавляет концентрические
 * кольца вершин, изгибает их по оценке кривизны (по нормалям граничных
 * вершин) и локально сглаживает внутренние вершины, оставляя край скана
 * неподвижным. Для сложных незвёздчатых контуров используется ear clipping.
 */
function buildHolePatch(geometry, loop, newVertexBase, smoothPatch) {
  const pos = geometry.getAttribute('position');
  const normalAttr = geometry.getAttribute('normal');
  const colorAttr = geometry.getAttribute('color');
  const uvAttr = geometry.getAttribute('uv');
  const m = loop.length;

  const result = {
    triangles: [], // плоский массив глобальных индексов вершин
    positions: [], // координаты новых вершин (x, y, z, ...)
    colors: [],
    uvs: [],
    addedVertices: 0,
    smoothed: false,
    curved: false,
  };

  if (m < 3) return result;

  const pts = new Array(m);
  for (let i = 0; i < m; i++) {
    const vi = loop[i];
    pts[i] = new THREE.Vector3(pos.getX(vi), pos.getY(vi), pos.getZ(vi));
  }

  // Нормаль Ньюэлла исходного контура (обход граничных рёбер скана).
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < m; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % m];
    nx += (a.y - b.y) * (a.z + b.z);
    ny += (a.z - b.z) * (a.x + b.x);
    nz += (a.x - b.x) * (a.y + b.y);
  }
  // Заливка ориентируется противоположно обходу граничных рёбер скана —
  // так же, как triangulateLoop(loop.reverse()).
  const desired = new THREE.Vector3(-nx, -ny, -nz);
  const desiredLen = desired.length();
  const hasPlaneNormal = desiredLen > 1e-12;
  if (hasPlaneNormal) desired.divideScalar(desiredLen);

  const center = new THREE.Vector3();
  for (const p of pts) center.add(p);
  center.divideScalar(m);

  const baseColors = colorAttr ? readColors(geometry) : null;
  const avgColor = [0, 0, 0];
  if (baseColors) {
    for (let i = 0; i < m; i++) {
      const vi = loop[i];
      avgColor[0] += baseColors[vi * 3];
      avgColor[1] += baseColors[vi * 3 + 1];
      avgColor[2] += baseColors[vi * 3 + 2];
    }
    avgColor[0] /= m;
    avgColor[1] /= m;
    avgColor[2] /= m;
  }

  // Проверяем, звездчатый ли контур относительно центроида: для этого
  // центроид должен лежать по одну сторону от каждого ребра в плоскости контура.
  let starShaped = false;
  if (hasPlaneNormal && m <= 4000) {
    const e1 = new THREE.Vector3();
    const tmp = new THREE.Vector3();
    // Базис в плоскости контура.
    tmp.set(1, 0, 0);
    if (Math.abs(desired.x) > 0.9) tmp.set(0, 1, 0);
    e1.crossVectors(desired, tmp).normalize();
    const e2 = new THREE.Vector3().crossVectors(desired, e1).normalize();
    const p2 = pts.map((p) => {
      tmp.subVectors(p, center);
      return [tmp.dot(e1), tmp.dot(e2)];
    });
    let sign = 0;
    let ok = true;
    const eps = 1e-9;
    for (let i = 0; i < m; i++) {
      const a = p2[i];
      const b = p2[(i + 1) % m];
      // Центроид в базисе — (0, 0).
      const cross = (b[0] - a[0]) * (0 - a[1]) - (b[1] - a[1]) * (0 - a[0]);
      if (Math.abs(cross) < eps) continue;
      const s = Math.sign(cross);
      if (sign === 0) sign = s;
      else if (s !== sign) {
        ok = false;
        break;
      }
    }
    starShaped = ok && sign !== 0;
  }

  if (!starShaped) {
    const tris = triangulateLoop(loop.slice().reverse(), pos);
    for (const tri of tris) {
      result.triangles.push(tri[0], tri[1], tri[2]);
      result.addedVertices += 0;
    }
    return result;
  }

  // Оценка кривизны по нормалям граничных вершин: для сферы радиальная
  // составляющая нормали равна sin(theta), где theta — угол контура.
  const normal = new THREE.Vector3();
  let nSum = new THREE.Vector3();
  const vertexNormals = new Array(m);
  for (let i = 0; i < m; i++) {
    const vi = loop[i];
    if (normalAttr) {
      normal.set(normalAttr.getX(vi), normalAttr.getY(vi), normalAttr.getZ(vi));
      if (normal.lengthSq() > 1e-12) normal.normalize();
      else normal.set(0, 0, 0);
    } else {
      normal.set(0, 0, 0);
    }
    vertexNormals[i] = normal.clone();
    nSum.add(normal);
  }
  if (nSum.lengthSq() < 1e-12) nSum.copy(desired);
  else nSum.normalize();
  if (hasPlaneNormal && nSum.dot(desired) < 0) nSum.negate();
  const N = nSum;

  const radial = new Array(m);
  const radii = new Float32Array(m);
  const heights = new Float32Array(m);
  const sinThetas = new Float32Array(m);
  const tangent = new THREE.Vector3();
  let sinSum = 0;
  let sinWeight = 0;
  for (let i = 0; i < m; i++) {
    tangent.subVectors(pts[i], center);
    heights[i] = tangent.dot(N);
    tangent.addScaledVector(N, -heights[i]);
    const r = tangent.length();
    radii[i] = r;
    if (r > 1e-12) {
      radial[i] = tangent.clone().divideScalar(r);
      // Нормаль сферы наклонена наружу от центра отверстия: n · u > 0.
      const s = THREE.MathUtils.clamp(vertexNormals[i].dot(radial[i]), -0.85, 0.85);
      // Деформированные/несогласованные нормали не должны давать огромный купол.
      const use = Math.abs(s) < 0.04 ? 0 : s;
      sinThetas[i] = use;
      sinSum += use * r;
      sinWeight += r;
    } else {
      radial[i] = new THREE.Vector3();
      sinThetas[i] = 0;
    }
  }
  const avgSin = sinWeight > 1e-12 ? THREE.MathUtils.clamp(sinSum / sinWeight, -0.85, 0.85) : 0;

  const bulgeAt = (i, s) => {
    const ri = radii[i];
    const sinT = sinThetas[i];
    if (ri < 1e-12 || Math.abs(sinT) < 0.04) return 0;
    const absSin = Math.min(0.85, Math.abs(sinT));
    // Высота сферического сегмента: R * (sqrt(1/sin² - s²) - cot(theta)).
    const cot = Math.sqrt(1 - absSin * absSin) / absSin;
    const ys = Math.sqrt(Math.max(0, 1 / (absSin * absSin) - s * s));
    return ri * Math.sign(sinT) * Math.max(0, ys - cot);
  };

  const rings = (m >= 120 ? 4 : m >= 36 ? 3 : m >= 12 ? 2 : 1);
  const ringCount = rings + 1;
  const localCount = m * ringCount + 1;
  const localPos = new Float32Array(localCount * 3);
  const localIds = new Int32Array(localCount);

  // Кольцо 0 — существующие граничные вершины (неподвижны).
  for (let i = 0; i < m; i++) {
    localPos[i * 3] = pts[i].x;
    localPos[i * 3 + 1] = pts[i].y;
    localPos[i * 3 + 2] = pts[i].z;
    localIds[i] = loop[i];
  }

  // Внутренние кольца, сжатые к центру с изгибом по кривизне.
  for (let j = 1; j <= rings; j++) {
    const s = 1 - j / (rings + 1);
    for (let i = 0; i < m; i++) {
      const li = j * m + i;
      const sBu = s * heights[i] + bulgeAt(i, s);
      localPos[li * 3] = center.x + radial[i].x * s * radii[i] + N.x * sBu;
      localPos[li * 3 + 1] = center.y + radial[i].y * s * radii[i] + N.y * sBu;
      localPos[li * 3 + 2] = center.z + radial[i].z * s * radii[i] + N.z * sBu;
      localIds[li] = newVertexBase + (li - m);
    }
  }

  // Центральная вершина.
  let centerBulge = 0;
  for (let i = 0; i < m; i++) centerBulge += bulgeAt(i, 0) * radii[i];
  centerBulge /= Math.max(sinWeight, 1e-12);
  if (!Number.isFinite(centerBulge)) centerBulge = 0;
  const centerLocal = m * ringCount;
  localPos[centerLocal * 3] = center.x + N.x * centerBulge;
  localPos[centerLocal * 3 + 1] = center.y + N.y * centerBulge;
  localPos[centerLocal * 3 + 2] = center.z + N.z * centerBulge;
  localIds[centerLocal] = newVertexBase + (centerLocal - m);

  // Топология: квады между кольцами + веер к центру.
  const localTris = [];
  for (let j = 1; j <= rings; j++) {
    const outer = (j - 1) * m;
    const inner = j * m;
    for (let i = 0; i < m; i++) {
      const i1 = (i + 1) % m;
      const a = outer + i;
      const b = outer + i1;
      const c = inner + i1;
      const d = inner + i;
      localTris.push(a, b, c, a, c, d);
    }
  }
  const lastRing = rings * m;
  for (let i = 0; i < m; i++) {
    const i1 = (i + 1) % m;
    localTris.push(lastRing + i, lastRing + i1, centerLocal);
  }

  // Ориентируем все треугольники заплатки по нужной нормали.
  if (hasPlaneNormal && localTris.length >= 3) {
    const a = localTris[0] * 3;
    const b = localTris[1] * 3;
    const c = localTris[2] * 3;
    const ux = localPos[b] - localPos[a];
    const uy = localPos[b + 1] - localPos[a + 1];
    const uz = localPos[b + 2] - localPos[a + 2];
    const vx = localPos[c] - localPos[a];
    const vy = localPos[c + 1] - localPos[a + 1];
    const vz = localPos[c + 2] - localPos[a + 2];
    const fnx = uy * vz - uz * vy;
    const fny = uz * vx - ux * vz;
    const fnz = ux * vy - uy * vx;
    if (fnx * desired.x + fny * desired.y + fnz * desired.z < 0) {
      for (let t = 0; t < localTris.length; t += 3) {
        const tmp = localTris[t + 1];
        localTris[t + 1] = localTris[t + 2];
        localTris[t + 2] = tmp;
      }
    }
  }

  // Локальное сглаживание (Laplacian) только новых внутренних вершин.
  const hasCurvature = Math.abs(avgSin) >= 0.04;
  result.curved = hasCurvature;
  if (smoothPatch) {
    const neighborSets = Array.from({ length: localCount }, () => new Set());
    for (let t = 0; t < localTris.length; t += 3) {
      const a = localTris[t];
      const b = localTris[t + 1];
      const c = localTris[t + 2];
      neighborSets[a].add(b); neighborSets[a].add(c);
      neighborSets[b].add(a); neighborSets[b].add(c);
      neighborSets[c].add(a); neighborSets[c].add(b);
    }
    const neighbors = neighborSets.map((set) => Int32Array.from(set));
    let src = new Float32Array(localPos);
    let dst = new Float32Array(localPos.length);
    const iterations = hasCurvature ? 3 : 2;
    const strength = hasCurvature ? 0.35 : 0.3;
    for (let iter = 0; iter < iterations; iter++) {
      dst.set(src);
      for (let v = m; v < localCount; v++) {
        const ns = neighbors[v];
        const deg = ns.length;
        if (!deg) continue;
        let sx = 0, sy = 0, sz = 0;
        for (let k = 0; k < deg; k++) {
          const j = ns[k] * 3;
          sx += src[j]; sy += src[j + 1]; sz += src[j + 2];
        }
        dst[v * 3] = src[v * 3] + (sx / deg - src[v * 3]) * strength;
        dst[v * 3 + 1] = src[v * 3 + 1] + (sy / deg - src[v * 3 + 1]) * strength;
        dst[v * 3 + 2] = src[v * 3 + 2] + (sz / deg - src[v * 3 + 2]) * strength;
      }
      const tmp = src;
      src = dst;
      dst = tmp;
    }
    localPos.set(src);
    result.smoothed = true;
  }

  // Записываем новые вершины и треугольники.
  const newCount = localCount - m;
  for (let k = 0; k < newCount; k++) {
    const li = (m + k) * 3;
    result.positions.push(localPos[li], localPos[li + 1], localPos[li + 2]);
    if (baseColors) result.colors.push(avgColor[0], avgColor[1], avgColor[2]);
    if (uvAttr) {
      const bi = localTris.length ? (k % m) : 0;
      const vi = loop[bi];
      result.uvs.push(uvAttr.getX(vi), uvAttr.getY(vi));
    }
  }
  result.addedVertices = newCount;
  for (let t = 0; t < localTris.length; t += 3) {
    result.triangles.push(localIds[localTris[t]], localIds[localTris[t + 1]], localIds[localTris[t + 2]]);
  }
  return result;
}

/** Добавляет заплатки для набора контуров в копию геометрии. */
function fillLoopsWithPatches(geometry, loops, smoothPatch) {
  const pos = geometry.getAttribute('position');
  const oldPos = pos.array;
  const baseVertex = pos.count;
  const allPositions = [];
  const allColors = [];
  const allUvs = [];
  const allTriangles = [];
  let patches = 0;
  let addedVertices = 0;
  let smoothed = false;

  for (const loop of loops) {
    const patch = buildHolePatch(geometry, loop, baseVertex + addedVertices, smoothPatch);
    if (!patch.triangles.length) continue;
    patches++;
    for (let i = 0; i < patch.positions.length; i++) allPositions.push(patch.positions[i]);
    for (let i = 0; i < patch.colors.length; i++) allColors.push(patch.colors[i]);
    for (let i = 0; i < patch.uvs.length; i++) allUvs.push(patch.uvs[i]);
    for (let i = 0; i < patch.triangles.length; i++) allTriangles.push(patch.triangles[i]);
    addedVertices += patch.addedVertices;
    if (patch.smoothed) smoothed = true;
  }

  if (!patches) {
    return {
      geometry: cloneClean(geometry),
      patches: 0,
      trianglesAdded: 0,
      verticesAdded: 0,
      smoothed: false,
    };
  }

  const out = cloneClean(geometry);
  const outPos = new Float32Array(oldPos.length + allPositions.length);
  outPos.set(oldPos);
  outPos.set(allPositions, oldPos.length);
  out.setAttribute('position', new THREE.BufferAttribute(outPos, 3));

  const colorAttr = out.getAttribute('color');
  if (colorAttr && allColors.length) {
    const old = colorAttr.array;
    const merged = new Float32Array(old.length + allColors.length);
    merged.set(old);
    merged.set(allColors, old.length);
    out.setAttribute('color', new THREE.BufferAttribute(merged, 3));
  }
  const uvAttr = out.getAttribute('uv');
  if (uvAttr && allUvs.length) {
    const old = uvAttr.array;
    const merged = new Float32Array(old.length + allUvs.length);
    merged.set(old);
    merged.set(allUvs, old.length);
    out.setAttribute('uv', new THREE.BufferAttribute(merged, 2));
  }

  const oldIndex = out.getIndex();
  const indices = new Uint32Array(oldIndex.count + allTriangles.length);
  indices.set(oldIndex.array);
  indices.set(allTriangles, oldIndex.count);
  out.setIndex(new THREE.BufferAttribute(indices, 1));
  if (out.getAttribute('normal')) out.deleteAttribute('normal');
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();

  return {
    geometry: out,
    patches,
    trianglesAdded: allTriangles.length / 3,
    verticesAdded: addedVertices,
    smoothed,
  };
}

export function fillHoles(geometry, maxEdges = 500, smoothPatch = true) {
  const index = geometry.getIndex();
  if (!index) {
    return { geometry: cloneClean(geometry), holesFilled: 0, holesSkipped: 0, trianglesAdded: 0 };
  }

  const { loops } = findBoundaryLoops(geometry);
  if (!loops.length) {
    return { geometry: cloneClean(geometry), holesFilled: 0, holesSkipped: 0, trianglesAdded: 0 };
  }

  const accepted = [];
  let holesSkipped = 0;
  for (const loop of loops) {
    if (loop.length > maxEdges) holesSkipped++;
    else accepted.push(loop);
  }
  if (!accepted.length) {
    return {
      geometry: cloneClean(geometry),
      holesFilled: 0,
      holesSkipped,
      trianglesAdded: 0,
    };
  }

  const res = fillLoopsWithPatches(geometry, accepted, smoothPatch);
  holesSkipped += accepted.length - res.patches;
  return {
    geometry: res.geometry,
    holesFilled: res.patches,
    holesSkipped,
    trianglesAdded: res.trianglesAdded,
    verticesAdded: res.verticesAdded,
    smoothed: res.smoothed,
  };
}

/**
 * Зашивает только одно отверстие — ближайшее к точке targetCenter.
 * Заплатка по умолчанию локально сглаживается, сохраняя край скана.
 */
export function fillSingleHole(geometry, targetCenter, smoothPatch = true) {
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!pos || !index) {
    return {
      geometry: cloneClean(geometry),
      filled: false,
      trianglesAdded: 0,
      verticesAdded: 0,
      loopEdges: 0,
      smoothed: false,
    };
  }
  const { loops } = findBoundaryLoops(geometry);
  if (!loops.length) {
    return {
      geometry: cloneClean(geometry),
      filled: false,
      trianglesAdded: 0,
      verticesAdded: 0,
      loopEdges: 0,
      smoothed: false,
    };
  }
  let best = null;
  let bestDist = Infinity;
  for (const loop of loops) {
    let cx = 0, cy = 0, cz = 0;
    for (const vi of loop) {
      cx += pos.getX(vi);
      cy += pos.getY(vi);
      cz += pos.getZ(vi);
    }
    cx /= loop.length; cy /= loop.length; cz /= loop.length;
    const dx = cx - targetCenter.x;
    const dy = cy - targetCenter.y;
    const dz = cz - targetCenter.z;
    const d = dx * dx + dy * dy + dz * dz;
    if (d < bestDist) {
      bestDist = d;
      best = loop;
    }
  }
  if (!best) {
    return {
      geometry: cloneClean(geometry),
      filled: false,
      trianglesAdded: 0,
      verticesAdded: 0,
      loopEdges: 0,
      smoothed: false,
    };
  }
  const res = fillLoopsWithPatches(geometry, [best], smoothPatch);
  return {
    geometry: res.geometry,
    filled: res.patches > 0,
    trianglesAdded: res.trianglesAdded,
    verticesAdded: res.verticesAdded,
    loopEdges: best.length,
    smoothed: res.smoothed,
  };
}

/**
 * Удаляет заданные треугольники (Set индексов) и сжимает оставшиеся вершины.
 * Возвращает geometry: null, если были удалены все треугольники.
 */
export function removeTriangles(geometry, trianglesToRemove) {
  const index = geometry.getIndex();
  if (!index) return { geometry: cloneClean(geometry), removedTriangles: 0, remainingTriangles: 0 };
  const triCount = Math.floor(index.count / 3);
  const kept = [];
  let removed = 0;
  for (let t = 0; t < triCount; t++) {
    if (trianglesToRemove.has(t)) removed++;
    else kept.push(t);
  }
  if (!removed) {
    return { geometry: cloneClean(geometry), removedTriangles: 0, remainingTriangles: triCount };
  }
  if (!kept.length) {
    return { geometry: null, removedTriangles: removed, remainingTriangles: 0 };
  }
  return {
    geometry: rebuildFromTriangles(geometry, kept),
    removedTriangles: removed,
    remainingTriangles: kept.length,
  };
}

/**
 * Проверка качества сетки: связные части, отверстия (граничные контуры),
 * открытые и неманифолдные рёбра, герметичность.
 */
export function analyzeMesh(geometry, boundaryData = null) {
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex();
  const triCount = index ? Math.floor(index.count / 3) : 0;
  const empty = {
    triangles: triCount,
    vertices: pos ? pos.count : 0,
    components: 0,
    holes: 0,
    boundaryEdges: 0,
    nonManifoldEdges: 0,
    watertight: false,
  };
  if (!index || !pos) return empty;

  const { loops, boundaryEdges, nonManifoldEdges } = boundaryData || findBoundaryLoops(geometry);

  const n = pos.count;
  const parent = new Int32Array(n);
  const rank = new Uint8Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    let ra = find(a);
    let rb = find(b);
    if (ra === rb) return;
    if (rank[ra] < rank[rb]) [ra, rb] = [rb, ra];
    parent[rb] = ra;
    if (rank[ra] === rank[rb]) rank[ra]++;
  };

  for (let t = 0; t < triCount; t++) {
    const a = index.getX(t * 3);
    union(a, index.getX(t * 3 + 1));
    union(a, index.getX(t * 3 + 2));
  }
  const roots = new Set();
  for (let t = 0; t < triCount; t++) roots.add(find(index.getX(t * 3)));

  return {
    triangles: triCount,
    vertices: n,
    components: roots.size,
    holes: loops.length,
    boundaryEdges,
    nonManifoldEdges,
    watertight: triCount > 0 && boundaryEdges === 0 && nonManifoldEdges === 0,
  };
}

/**
 * Полный анализ геометрии за один проход по граничным рёбрам:
 * здоровье сетки, площадь/объём и данные для подсветки отверстий.
 * Возвращает данные, пригодные для передачи из Web Worker.
 */
export function analyzeGeometry(geometry) {
  if (!geometry) return null;
  const boundary = findBoundaryLoops(geometry);
  const info = analyzeMesh(geometry, boundary);
  const metrics = computeMetrics(geometry);
  const highlight = getHoleHighlight(geometry, boundary);
  return {
    info,
    metrics,
    highlight: {
      holes: highlight.holes,
      loops: highlight.loops,
      normals: highlight.normals.map((n) => [n.x, n.y, n.z]),
    },
  };
}

/**
 * Удаляет вырожденные (нулевой площади / с повторяющимися вершинами) и
 * дублирующиеся треугольники (совпадает неупорядоченная тройка вершин).
 * Если ничего не изменено, возвращает исходную geometry и changed: false.
 */
export function removeDegenerateAndDuplicateTriangles(geometry) {
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!pos || !index) {
    return { geometry, changed: false, removedDegenerate: 0, removedDuplicates: 0 };
  }
  const triCount = Math.floor(index.count / 3);
  const diag = boundingDiagonal(geometry);
  const crossEps = diag * diag * 1e-12;
  const crossEpsSq = crossEps * crossEps;
  const kept = [];
  const seen = new Set();
  let removedDegenerate = 0;
  let removedDuplicates = 0;

  for (let t = 0; t < triCount; t++) {
    const a = index.getX(t * 3);
    const b = index.getX(t * 3 + 1);
    const c = index.getX(t * 3 + 2);
    if (a === b || b === c || c === a) {
      removedDegenerate++;
      continue;
    }
    const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
    const bx = pos.getX(b), by = pos.getY(b), bz = pos.getZ(b);
    const cx = pos.getX(c), cy = pos.getY(c), cz = pos.getZ(c);
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    if (nx * nx + ny * ny + nz * nz <= crossEpsSq) {
      removedDegenerate++;
      continue;
    }
    let i1 = a, i2 = b, i3 = c;
    if (i1 > i2) [i1, i2] = [i2, i1];
    if (i2 > i3) [i2, i3] = [i3, i2];
    if (i1 > i2) [i1, i2] = [i2, i1];
    const key = `${i1}_${i2}_${i3}`;
    if (seen.has(key)) {
      removedDuplicates++;
      continue;
    }
    seen.add(key);
    kept.push(t);
  }

  if (removedDegenerate === 0 && removedDuplicates === 0) {
    return { geometry, changed: false, removedDegenerate, removedDuplicates };
  }
  return {
    geometry: rebuildFromTriangles(geometry, kept),
    changed: true,
    removedDegenerate,
    removedDuplicates,
  };
}

/**
 * Убирает лишние треугольники на рёбрах, принадлежащих более чем двум граням.
 * Из всех граней на таком ребре оставляет две (по возможности с противоположным
 * направлением обхода и наибольшей площадью), остальные удаляет. Возникшие
 * отверстия потом можно закрыть через fillHoles / repairMesh.
 */
export function removeNonManifoldTriangles(geometry) {
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!pos || !index) return { geometry, changed: false, removedTriangles: 0 };
  const triCount = Math.floor(index.count / 3);
  const n = pos.count;
  const keyOf = (a, b) => (a < b ? a * n + b : b * n + a);
  // half-edge occurrence: e = t * 3 + localEdge
  const headMap = new Map();
  const nextOcc = new Int32Array(triCount * 3).fill(-1);
  for (let t = 0; t < triCount; t++) {
    const a = index.getX(t * 3);
    const b = index.getX(t * 3 + 1);
    const c = index.getX(t * 3 + 2);
    const pairs = [[a, b], [b, c], [c, a]];
    for (let k = 0; k < 3; k++) {
      const e = t * 3 + k;
      const key = keyOf(pairs[k][0], pairs[k][1]);
      const prev = headMap.get(key);
      nextOcc[e] = prev === undefined ? -1 : prev;
      headMap.set(key, e);
    }
  }
  const dirOf = (e) => {
    const t = Math.floor(e / 3);
    const k = e % 3;
    const x = index.getX(t * 3 + k);
    const y = index.getX(t * 3 + ((k + 1) % 3));
    return x < y ? 0 : 1;
  };
  const areaOf = (t) => {
    const a = index.getX(t * 3);
    const b = index.getX(t * 3 + 1);
    const c = index.getX(t * 3 + 2);
    const ux = pos.getX(b) - pos.getX(a);
    const uy = pos.getY(b) - pos.getY(a);
    const uz = pos.getZ(b) - pos.getZ(a);
    const vx = pos.getX(c) - pos.getX(a);
    const vy = pos.getY(c) - pos.getY(a);
    const vz = pos.getZ(c) - pos.getZ(a);
    return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  };

  const removeSet = new Set();
  for (const head of headMap.values()) {
    const occ = [];
    for (let e = head; e !== -1; e = nextOcc[e]) occ.push(e);
    if (occ.length <= 2) continue;
    const items = occ.map((e) => ({ t: Math.floor(e / 3), dir: dirOf(e), area: areaOf(Math.floor(e / 3)) }));
    let best = -1;
    let bestI = -1;
    let bestJ = -1;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        if (items[i].t === items[j].t) continue;
        const opposite = items[i].dir !== items[j].dir ? 1e12 : 0;
        const score = opposite + items[i].area + items[j].area;
        if (score > best) {
          best = score;
          bestI = i;
          bestJ = j;
        }
      }
    }
    if (bestI === -1) continue;
    const keepA = items[bestI].t;
    const keepB = items[bestJ].t;
    for (const it of items) {
      if (it.t !== keepA && it.t !== keepB) removeSet.add(it.t);
    }
  }

  if (!removeSet.size) return { geometry, changed: false, removedTriangles: 0 };
  const kept = [];
  for (let t = 0; t < triCount; t++) if (!removeSet.has(t)) kept.push(t);
  return {
    geometry: rebuildFromTriangles(geometry, kept),
    changed: true,
    removedTriangles: removeSet.size,
  };
}

/**
 * Согласует обход треугольников в связных компонентах и разворачивает
 * инвертированные замкнутые оболочки наружу (по знаковому объёму).
 * Для открытых компонент ориентация выбирается эвристикой по нормалям.
 */
export function fixMeshNormals(geometry) {
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!pos || !index) {
    return { geometry, changed: false, flippedTriangles: 0, flippedComponents: 0 };
  }
  const triCount = Math.floor(index.count / 3);
  if (triCount === 0) {
    return { geometry, changed: false, flippedTriangles: 0, flippedComponents: 0 };
  }
  const n = pos.count;
  const keyOf = (a, b) => (a < b ? a * n + b : b * n + a);
  const headMap = new Map();
  const nextOcc = new Int32Array(triCount * 3).fill(-1);
  for (let t = 0; t < triCount; t++) {
    const a = index.getX(t * 3);
    const b = index.getX(t * 3 + 1);
    const c = index.getX(t * 3 + 2);
    const pairs = [[a, b], [b, c], [c, a]];
    for (let k = 0; k < 3; k++) {
      const e = t * 3 + k;
      const key = keyOf(pairs[k][0], pairs[k][1]);
      const prev = headMap.get(key);
      nextOcc[e] = prev === undefined ? -1 : prev;
      headMap.set(key, e);
    }
  }
  const dirOf = (e) => {
    const t = Math.floor(e / 3);
    const k = e % 3;
    const x = index.getX(t * 3 + k);
    const y = index.getX(t * 3 + ((k + 1) % 3));
    return x < y ? 0 : 1;
  };

  const openTri = new Uint8Array(triCount);
  const adjHead = new Int32Array(triCount).fill(-1);
  const adjTo = new Int32Array(triCount * 3);
  const adjNext = new Int32Array(triCount * 3);
  const adjRel = new Uint8Array(triCount * 3);
  let adjCount = 0;
  const addAdj = (from, to, rel) => {
    adjTo[adjCount] = to;
    adjRel[adjCount] = rel;
    adjNext[adjCount] = adjHead[from];
    adjHead[from] = adjCount++;
  };

  for (const head of headMap.values()) {
    const first = head;
    const second = nextOcc[first];
    if (second === -1) {
      openTri[Math.floor(first / 3)] = 1;
      continue;
    }
    const third = nextOcc[second];
    if (third !== -1) {
      for (let e = head; e !== -1; e = nextOcc[e]) openTri[Math.floor(e / 3)] = 1;
      continue;
    }
    const t1 = Math.floor(first / 3);
    const t2 = Math.floor(second / 3);
    if (t1 === t2) continue;
    const rel = dirOf(first) === dirOf(second) ? 1 : 0;
    addAdj(t1, t2, rel);
    addAdj(t2, t1, rel);
  }

  const flip = new Int8Array(triCount).fill(-1);
  const compOf = new Int32Array(triCount).fill(-1);
  const queue = new Int32Array(triCount);
  const comps = [];
  for (let start = 0; start < triCount; start++) {
    if (flip[start] !== -1) continue;
    const compId = comps.length;
    const tris = [];
    let head = 0;
    let tail = 0;
    flip[start] = 0;
    compOf[start] = compId;
    queue[tail++] = start;
    let open = false;
    while (head < tail) {
      const cur = queue[head++];
      tris.push(cur);
      if (openTri[cur]) open = true;
      for (let a = adjHead[cur]; a !== -1; a = adjNext[a]) {
        const nb = adjTo[a];
        if (flip[nb] === -1) {
          flip[nb] = flip[cur] ^ adjRel[a];
          compOf[nb] = compId;
          queue[tail++] = nb;
        }
      }
    }
    comps.push({ tris, open });
  }

  let globalFlips = 0;
  const compFlip = new Uint8Array(comps.length);
  const diag = boundingDiagonal(geometry);
  const volEps = Math.pow(diag, 3) * 1e-12;
  for (let ci = 0; ci < comps.length; ci++) {
    const comp = comps[ci];
    let signed6 = 0;
    let sumNx = 0, sumNy = 0, sumNz = 0;
    let sumNC = 0;
    let sumArea = 0;
    let sumCx = 0, sumCy = 0, sumCz = 0;
    for (const t of comp.tris) {
      const ia = index.getX(t * 3);
      let ib = index.getX(t * 3 + 1);
      let ic = index.getX(t * 3 + 2);
      if (flip[t]) [ib, ic] = [ic, ib];
      const ax = pos.getX(ia), ay = pos.getY(ia), az = pos.getZ(ia);
      const bx = pos.getX(ib), by = pos.getY(ib), bz = pos.getZ(ib);
      const cx = pos.getX(ic), cy = pos.getY(ic), cz = pos.getZ(ic);
      signed6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const area = 0.5 * Math.hypot(nx, ny, nz);
      if (!(area > 0)) continue;
      const mx = (ax + bx + cx) / 3;
      const my = (ay + by + cy) / 3;
      const mz = (az + bz + cz) / 3;
      sumNx += nx; sumNy += ny; sumNz += nz;
      sumNC += nx * mx + ny * my + nz * mz;
      sumArea += area;
      sumCx += mx * area; sumCy += my * area; sumCz += mz * area;
    }
    let inverted;
    if (!comp.open && Math.abs(signed6 / 6) > volEps) {
      inverted = signed6 < 0;
    } else if (sumArea > 0) {
      const dot = sumNC - (sumCx / sumArea) * sumNx - (sumCy / sumArea) * sumNy - (sumCz / sumArea) * sumNz;
      inverted = dot < 0;
    } else {
      inverted = false;
    }
    if (inverted) {
      compFlip[ci] = 1;
      globalFlips++;
    }
  }

  let flippedTriangles = 0;
  const finalFlip = new Uint8Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const f = flip[t] ^ compFlip[compOf[t]];
    finalFlip[t] = f;
    if (f) flippedTriangles++;
  }
  if (flippedTriangles === 0) {
    return { geometry, changed: false, flippedTriangles: 0, flippedComponents: 0 };
  }

  const out = cloneClean(geometry);
  const oldIndex = out.getIndex();
  const newIndex = new Uint32Array(oldIndex.count);
  for (let t = 0; t < triCount; t++) {
    const a = oldIndex.getX(t * 3);
    const b = oldIndex.getX(t * 3 + 1);
    const c = oldIndex.getX(t * 3 + 2);
    if (finalFlip[t]) {
      newIndex[t * 3] = a;
      newIndex[t * 3 + 1] = c;
      newIndex[t * 3 + 2] = b;
    } else {
      newIndex[t * 3] = a;
      newIndex[t * 3 + 1] = b;
      newIndex[t * 3 + 2] = c;
    }
  }
  out.setIndex(new THREE.BufferAttribute(newIndex, 1));
  if (out.getAttribute('normal')) out.deleteAttribute('normal');
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return {
    geometry: out,
    changed: true,
    flippedTriangles,
    flippedComponents: globalFlips,
  };
}

/**
 * Полноценная починка меша:
 * вырожденные/дублирующиеся грани → лишние грани на неманифолдных рёбрах →
 * согласование и разворот нормалей → мелкий шум → отверстия → сглаживание.
 * Исходную geometry не освобождает. Если ничего не изменилось, возвращает
 * changed: false и ту же geometry.
 */
export function repairMesh(geometry, options = {}) {
  const {
    removeDegenerate = true,
    removeDuplicates = true,
    fixNonManifold = true,
    normalizeNormals = true,
    removeNoise = true,
    noiseThresholdPct = 1,
    fillHoles: doFillHoles = true,
    fillMaxEdges = 500,
    smoothPatch = true,
    smooth = true,
  } = options;
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
  const report = (fraction, label) => {
    if (!onProgress) return;
    try {
      onProgress(fraction, label);
    } catch {
      // прогресс не должен прерывать обработку
    }
  };

  const stats = {
    degenerate: 0,
    duplicates: 0,
    nonManifold: 0,
    normalsFlipped: 0,
    normalsComponents: 0,
    noise: 0,
    holesFilled: 0,
    holesSkipped: 0,
    smoothed: false,
  };
  report(0.03, 'Починка: грани и дубликаты…');
  const temps = [];
  let working = geometry;
  let changed = false;
  const adopt = (res) => {
    if (res.changed) {
      working = res.geometry;
      temps.push(working);
      changed = true;
      return true;
    }
    return false;
  };

  if (removeDegenerate || removeDuplicates) {
    const res = removeDegenerateAndDuplicateTriangles(working);
    stats.degenerate = res.removedDegenerate;
    stats.duplicates = res.removedDuplicates;
    adopt(res);
  }
  report(0.28, 'Починка: неманифолдные рёбра…');
  if (fixNonManifold) {
    const res = removeNonManifoldTriangles(working);
    stats.nonManifold = res.removedTriangles;
    adopt(res);
  }
  report(0.46, 'Починка: нормали…');
  if (normalizeNormals) {
    const res = fixMeshNormals(working);
    stats.normalsFlipped = res.flippedTriangles;
    stats.normalsComponents = res.flippedComponents;
    adopt(res);
  }
  report(0.62, 'Починка: шум…');
  if (removeNoise) {
    const res = removeSmallComponents(working, noiseThresholdPct);
    if (res.removedTriangles > 0) {
      stats.noise = res.removedTriangles;
      working = res.geometry;
      temps.push(working);
      changed = true;
    } else {
      res.geometry.dispose();
    }
  }
  report(0.76, 'Починка: отверстия…');
  if (doFillHoles) {
    const res = fillHoles(working, fillMaxEdges, smoothPatch);
    if (res.holesFilled > 0) {
      stats.holesFilled = res.holesFilled;
      stats.holesSkipped = res.holesSkipped;
      working = res.geometry;
      temps.push(working);
      changed = true;
    } else {
      stats.holesSkipped = res.holesSkipped;
      res.geometry.dispose();
    }
  }
  report(0.94, 'Починка: сглаживание…');
  if (smooth && changed) {
    const smoothed = laplacianSmooth(working, 1, 0.3);
    working = smoothed;
    temps.push(smoothed);
    stats.smoothed = true;
  }

  report(1, 'Готово');
  if (!changed) {
    return { geometry, changed: false, stats };
  }
  // working — последний элемент temps; остальные промежуточные освобождаем.
  temps.pop();
  for (const g of temps) g.dispose();
  return { geometry: working, changed: true, stats };
}

/**
 * Приводит описание плоскости к единичной нормали и точке на плоскости.
 * axis: 'x' | 'y' | 'z' + value (координата) ИЛИ объект
 * { normal: [nx, ny, nz], point: [px, py, pz] } для произвольного наклона.
 */
function resolvePlaneSpec(axisOrPlane, value) {
  let nx = 0, ny = 0, nz = 0, px = 0, py = 0, pz = 0;
  if (axisOrPlane && typeof axisOrPlane === 'object') {
    const n = axisOrPlane.normal || axisOrPlane.n || {};
    if (Array.isArray(n)) {
      nx = Number(n[0]) || 0; ny = Number(n[1]) || 0; nz = Number(n[2]) || 0;
    } else {
      nx = Number(n.x) || 0; ny = Number(n.y) || 0; nz = Number(n.z) || 0;
    }
    const len = Math.hypot(nx, ny, nz);
    if (!(len > 1e-12)) throw new Error('Некорректная нормаль плоскости');
    nx /= len; ny /= len; nz /= len;
    const p = axisOrPlane.point || axisOrPlane.p;
    if (Array.isArray(p) && p.length >= 3 && p.every((v) => Number.isFinite(Number(v)))) {
      px = Number(p[0]); py = Number(p[1]); pz = Number(p[2]);
    } else if (p && typeof p === 'object' && Number.isFinite(Number(p.x))) {
      px = Number(p.x); py = Number(p.y); pz = Number(p.z);
    } else {
      const off = Number.isFinite(Number(axisOrPlane.value)) ? Number(axisOrPlane.value)
        : Number.isFinite(Number(value)) ? Number(value) : 0;
      px = nx * off; py = ny * off; pz = nz * off;
    }
    return { nx, ny, nz, px, py, pz };
  }
  const axisIdx = axisOrPlane === 'x' ? 0 : axisOrPlane === 'y' ? 1 : 2;
  nx = axisIdx === 0 ? 1 : 0;
  ny = axisIdx === 1 ? 1 : 0;
  nz = axisIdx === 2 ? 1 : 0;
  const off = Number.isFinite(Number(value)) ? Number(value) : 0;
  px = nx * off; py = ny * off; pz = nz * off;
  return { nx, ny, nz, px, py, pz };
}

/**
 * Зашивает плоской крышкой контуры-срезы, лежащие на плоскости axis = value
 * (например, после cropByPlane). Остальные отверстия не затрагивает.
 */
export function capCutPlane(geometry, axis, value, tolerance) {
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!pos || !index) {
    return { geometry: cloneClean(geometry), holesFilled: 0, trianglesAdded: 0 };
  }
  const { loops } = findBoundaryLoops(geometry);
  if (!loops.length) {
    return { geometry: cloneClean(geometry), holesFilled: 0, trianglesAdded: 0 };
  }
  const plane = resolvePlaneSpec(axis, value);
  const eps = tolerance !== undefined ? tolerance : Math.max(boundingDiagonal(geometry) * 1e-5, 1e-9);
  const distToPlane = (vi) =>
    (pos.getX(vi) - plane.px) * plane.nx
    + (pos.getY(vi) - plane.py) * plane.ny
    + (pos.getZ(vi) - plane.pz) * plane.nz;
  const cutLoops = loops.filter((loop) => loop.every((vi) => Math.abs(distToPlane(vi)) <= eps));
  if (!cutLoops.length) {
    return { geometry: cloneClean(geometry), holesFilled: 0, trianglesAdded: 0 };
  }
  const added = [];
  let filled = 0;
  for (const loop of cutLoops) {
    // Заливка ориентируется противоположно обходу граничных рёбер поверхности.
    const tris = triangulateLoop(loop.slice().reverse(), pos);
    if (!tris.length) continue;
    filled++;
    for (const tri of tris) added.push(tri[0], tri[1], tri[2]);
  }
  if (!added.length) {
    return { geometry: cloneClean(geometry), holesFilled: 0, trianglesAdded: 0 };
  }
  const out = cloneClean(geometry);
  const oldIndex = out.getIndex();
  const indices = new Uint32Array(oldIndex.count + added.length);
  indices.set(oldIndex.array);
  indices.set(added, oldIndex.count);
  out.setIndex(new THREE.BufferAttribute(indices, 1));
  if (out.getAttribute('normal')) out.deleteAttribute('normal');
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return {
    geometry: out,
    holesFilled: filled,
    trianglesAdded: added.length / 3,
  };
}

/** Применяет матрицу 4×4 к геометрии (с пересчётом нормалей и бокса). */
export function transformGeometry(geometry, matrix) {
  const out = cloneClean(geometry);
  out.applyMatrix4(matrix);
  // Отрицательный определитель (отражение) инвертирует обход треугольников.
  if (matrix.determinant() < 0 && out.getIndex()) {
    const idx = out.getIndex();
    const arr = idx.array;
    for (let t = 0; t < arr.length; t += 3) {
      const tmp = arr[t + 1];
      arr[t + 1] = arr[t + 2];
      arr[t + 2] = tmp;
    }
    idx.needsUpdate = true;
  }
  if (out.getAttribute('normal')) out.deleteAttribute('normal');
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/**
 * Обрезка плоскостью. axis — 'x' | 'y' | 'z' + координата value либо
 * объект { normal: [nx, ny, nz], point: [px, py, pz] } для произвольного
 * наклона. keepPositive=true оставляет часть со стороны нормали (distance >= 0),
 * иначе — с противоположной. Пересекающиеся треугольники аккуратно
 * разрезаются по плоскости (с интерполяцией цвета и UV).
 */
export function cropByPlane(geometry, axis, value, keepPositive = true) {
  const pos = geometry.getAttribute('position');
  if (!pos) {
    return { geometry: cloneClean(geometry), removedTriangles: 0, keptTriangles: 0, totalTriangles: 0 };
  }
  const index = geometry.getIndex();
  const plane = resolvePlaneSpec(axis, value);
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
  const diag = boundingDiagonal(geometry);
  const eps = Math.max(diag * 1e-9, 1e-12);
  const colors = readColors(geometry);
  const colorAttr = geometry.getAttribute('color');
  const uvAttr = geometry.getAttribute('uv');
  const uvNorm = uvAttr && uvAttr.normalized ? 1 / (uvAttr.array instanceof Uint16Array ? 65535 : 255) : 1;
  const useColor = !!(colors && colorAttr);
  const useUv = !!uvAttr;

  const outPos = [];
  const outCol = [];
  const outUv = [];
  const outIndex = [];
  const records = new Map();

  const distToPlane = (vi) =>
    (pos.getX(vi) - plane.px) * plane.nx
    + (pos.getY(vi) - plane.py) * plane.ny
    + (pos.getZ(vi) - plane.pz) * plane.nz;

  const addRecord = (key, x, y, z, viA, viB, t) => {
    const rec = { x, y, z, out: -1 };
    if (useColor) {
      const ax = colors[viA * 3];
      const ay = colors[viA * 3 + 1];
      const az = colors[viA * 3 + 2];
      if (viB === undefined) {
        rec.c = [ax, ay, az];
      } else {
        rec.c = [
          ax + (colors[viB * 3] - ax) * t,
          ay + (colors[viB * 3 + 1] - ay) * t,
          az + (colors[viB * 3 + 2] - az) * t,
        ];
      }
    }
    if (useUv) {
      const au = uvAttr.getX(viA) * uvNorm;
      const av = uvAttr.getY(viA) * uvNorm;
      if (viB === undefined) {
        rec.uv = [au, av];
      } else {
        const bu = uvAttr.getX(viB) * uvNorm;
        const bv = uvAttr.getY(viB) * uvNorm;
        rec.uv = [au + (bu - au) * t, av + (bv - av) * t];
      }
    }
    records.set(key, rec);
    return rec;
  };

  const sourceRecord = (vi) => {
    const key = `v${vi}`;
    const cached = records.get(key);
    if (cached) return cached;
    return addRecord(key, pos.getX(vi), pos.getY(vi), pos.getZ(vi), vi);
  };

  const edgeRecord = (a, b, da, db) => {
    // Пересечение ребра с плоскостью: одна запись на ребро, чтобы соседние
    // треугольники использовали общую вершину и сетка осталась сшитой.
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    const key = `e${lo}_${hi}`;
    const cached = records.get(key);
    if (cached) return cached;
    const t = THREE.MathUtils.clamp(da / (da - db), 0, 1);
    const x = pos.getX(a) + (pos.getX(b) - pos.getX(a)) * t;
    const y = pos.getY(a) + (pos.getY(b) - pos.getY(a)) * t;
    const z = pos.getZ(a) + (pos.getZ(b) - pos.getZ(a)) * t;
    return addRecord(key, x, y, z, a, b, t);
  };

  const emitRecord = (rec) => {
    if (rec.out !== -1) return rec.out;
    rec.out = outPos.length / 3;
    outPos.push(rec.x, rec.y, rec.z);
    if (useColor) outCol.push(rec.c[0], rec.c[1], rec.c[2]);
    if (useUv) outUv.push(rec.uv[0], rec.uv[1]);
    return rec.out;
  };

  let removedTriangles = 0;
  const sgn = keepPositive ? 1 : -1;
  // Переиспользуемые буферы: никаких массивов на каждый треугольник.
  const tri = new Int32Array(3);
  const d = new Float64Array(3);
  const inside = new Uint8Array(3);
  const poly = [null, null, null, null];
  const idxAttr = index || null;
  for (let t = 0; t < triCount; t++) {
    if (idxAttr) {
      tri[0] = idxAttr.getX(t * 3);
      tri[1] = idxAttr.getX(t * 3 + 1);
      tri[2] = idxAttr.getX(t * 3 + 2);
    } else {
      tri[0] = t * 3;
      tri[1] = t * 3 + 1;
      tri[2] = t * 3 + 2;
    }
    d[0] = distToPlane(tri[0]);
    d[1] = distToPlane(tri[1]);
    d[2] = distToPlane(tri[2]);
    // inside с допуском: точки на плоскости считаем внутри.
    inside[0] = d[0] * sgn >= -eps ? 1 : 0;
    inside[1] = d[1] * sgn >= -eps ? 1 : 0;
    inside[2] = d[2] * sgn >= -eps ? 1 : 0;
    let polyLen = 0;
    for (let k = 0; k < 3; k++) {
      const kn = k === 2 ? 0 : k + 1;
      const ia = tri[k];
      const ib = tri[kn];
      const da = d[k];
      const db = d[kn];
      const ina = inside[k];
      const inb = inside[kn];
      if (ina) poly[polyLen++] = sourceRecord(ia);
      if (ina !== inb) {
        if (Math.abs(da) <= eps || Math.abs(db) <= eps) {
          // Пересечение приходится на существующую вершину — она уже
          // добавлена (или будет добавлена) как sourceRecord.
          continue;
        }
        poly[polyLen++] = edgeRecord(ia, ib, da, db);
      }
    }
    if (polyLen < 3) {
      removedTriangles++;
      continue;
    }
    const i0 = emitRecord(poly[0]);
    for (let k = 1; k < polyLen - 1; k++) {
      const i1 = emitRecord(poly[k]);
      const i2 = emitRecord(poly[k + 1]);
      if (i0 !== i1 && i1 !== i2 && i0 !== i2) outIndex.push(i0, i1, i2);
    }
  }

  if (!outIndex.length) {
    return {
      geometry: null,
      removedTriangles: triCount,
      keptTriangles: 0,
      totalTriangles: triCount,
    };
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  if (useColor) out.setAttribute('color', new THREE.Float32BufferAttribute(outCol, 3));
  if (useUv) out.setAttribute('uv', new THREE.Float32BufferAttribute(outUv, 2));
  out.setIndex(outIndex);
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return {
    geometry: out,
    removedTriangles,
    keptTriangles: outIndex.length / 3,
    totalTriangles: triCount,
  };
}

/**
 * Разрезает модель плоскостью на две части (положительную и отрицательную
 * сторону) и по желанию зашивает срезы плоскими крышками.
 */
export function splitByPlane(geometry, axis, value, options = {}) {
  const cap = options.cap !== false;
  const makePart = (keepPositive) => {
    const res = cropByPlane(geometry, axis, value, keepPositive);
    if (!res.geometry) return { geometry: null, keptTriangles: 0, capped: 0 };
    let geo = res.geometry;
    let capped = 0;
    if (cap) {
      const capRes = capCutPlane(geo, axis, value);
      if (capRes.holesFilled > 0) {
        geo.dispose();
        geo = capRes.geometry;
        capped = capRes.holesFilled;
      } else {
        capRes.geometry.dispose();
      }
    }
    return { geometry: geo, keptTriangles: res.keptTriangles, capped };
  };
  const positive = makePart(true);
  const negative = makePart(false);
  return { positive, negative };
}

/**
 * Делает модель полой: строит внутреннюю оболочку со смещением вдоль
 * нормалей на толщину стенки и (по желанию) вырезает дренажные отверстия
 * в нижней части внешней и внутренней поверхностей.
 * Результат эвристический — для печати проверяйте модель в слайсере.
 */
export function hollowGeometry(geometry, options = {}) {
  const thickness = Number.isFinite(options.thickness) && options.thickness > 0 ? options.thickness : 2;
  const drainHoles = Math.max(0, Math.min(6, Math.round(options.drainHoles ?? 1)));
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!pos || !index) throw new Error('Для создания полости нужна индексированная геометрия');
  const vCount = pos.count;
  const triCount = Math.floor(index.count / 3);
  if (!vCount || !triCount) throw new Error('Модель пустая');

  const size = boundingSize(geometry);
  const minDim = Math.min(size.x, size.y, size.z);
  const diag = boundingDiagonal(geometry) || 1;
  if (thickness >= minDim * 0.49) {
    throw new Error(`Толщина стенки ${thickness.toFixed(2)} мм слишком велика: минимум модели ${minDim.toFixed(2)} мм`);
  }

  const posArr = pos.array;
  const idxArr = index.array;
  const normals = new Float64Array(vCount * 3);
  for (let t = 0; t < triCount; t++) {
    const ia = idxArr[t * 3], ib = idxArr[t * 3 + 1], ic = idxArr[t * 3 + 2];
    const ax = posArr[ia * 3], ay = posArr[ia * 3 + 1], az = posArr[ia * 3 + 2];
    const e1x = posArr[ib * 3] - ax, e1y = posArr[ib * 3 + 1] - ay, e1z = posArr[ib * 3 + 2] - az;
    const e2x = posArr[ic * 3] - ax, e2y = posArr[ic * 3 + 1] - ay, e2z = posArr[ic * 3 + 2] - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    for (const vi of [ia, ib, ic]) {
      normals[vi * 3] += nx; normals[vi * 3 + 1] += ny; normals[vi * 3 + 2] += nz;
    }
  }
  for (let i = 0; i < vCount; i++) {
    const nx = normals[i * 3], ny = normals[i * 3 + 1], nz = normals[i * 3 + 2];
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-14) {
      normals[i * 3] = nx / len; normals[i * 3 + 1] = ny / len; normals[i * 3 + 2] = nz / len;
    } else {
      normals[i * 3] = 0; normals[i * 3 + 1] = 0; normals[i * 3 + 2] = 0;
    }
  }

  const totalVerts = vCount * 2;
  const outPos = new Float32Array(totalVerts * 3);
  let minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < vCount; i++) {
    const o = i * 3;
    const px = posArr[o], py = posArr[o + 1], pz = posArr[o + 2];
    outPos[o] = px;
    outPos[o + 1] = py;
    outPos[o + 2] = pz;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
    const innerO = (vCount + i) * 3;
    outPos[innerO] = px - normals[o] * thickness;
    outPos[innerO + 1] = py - normals[o + 1] * thickness;
    outPos[innerO + 2] = pz - normals[o + 2] * thickness;
  }

  const colorAttr = geometry.getAttribute('color');
  const uvAttr = geometry.getAttribute('uv');
  const outColor = colorAttr ? new Float32Array(totalVerts * 3) : null;
  const outUv = uvAttr ? new Float32Array(totalVerts * 2) : null;
  if (outColor) {
    const ca = colorAttr.array;
    const cn = colorAttr.normalized ? 1 / (ca instanceof Uint16Array ? 65535 : 255) : 1;
    for (let i = 0; i < vCount; i++) {
      for (let k = 0; k < 3; k++) {
        const val = ca[i * 3 + k] * cn;
        outColor[i * 3 + k] = val;
        outColor[(vCount + i) * 3 + k] = val;
      }
    }
  }
  if (outUv) {
    const ua = uvAttr.array;
    const un = uvAttr.normalized ? 1 / (ua instanceof Uint16Array ? 65535 : 255) : 1;
    for (let i = 0; i < vCount; i++) {
      for (let k = 0; k < 2; k++) {
        const val = ua[i * 2 + k] * un;
        outUv[i * 2 + k] = val;
        outUv[(vCount + i) * 2 + k] = val;
      }
    }
  }

  // Находим нижние грани для дренажных отверстий.
  const outerBottom = [];
  const innerBottom = [];
  const bottomTol = Math.max(diag * 1e-4, thickness * 0.08);
  for (let t = 0; t < triCount; t++) {
    const ia = idxArr[t * 3], ib = idxArr[t * 3 + 1], ic = idxArr[t * 3 + 2];
    const ay = posArr[ia * 3 + 1], by = posArr[ib * 3 + 1], cy = posArr[ic * 3 + 1];
    // Нижняя грань: все вершины на дне; нормаль смотрит вниз (проверяем по
    // геометрии грани, а не по усреднённым нормалям вершин, которые на
    // острых рёбрах направлены по диагонали).
    if (Math.max(ay, by, cy) > minY + bottomTol) continue;
    const nx = normals[ia * 3] + normals[ib * 3] + normals[ic * 3];
    const ny = normals[ia * 3 + 1] + normals[ib * 3 + 1] + normals[ic * 3 + 1];
    const nz = normals[ia * 3 + 2] + normals[ib * 3 + 2] + normals[ic * 3 + 2];
    if (ny >= -Math.hypot(nx, nz) * 0.7) continue;
    const ocx = (posArr[ia * 3] + posArr[ib * 3] + posArr[ic * 3]) / 3;
    const ocz = (posArr[ia * 3 + 2] + posArr[ib * 3 + 2] + posArr[ic * 3 + 2]) / 3;
    outerBottom.push({ t, cx: ocx, cz: ocz });
    const icx = (outPos[(vCount + ia) * 3] + outPos[(vCount + ib) * 3] + outPos[(vCount + ic) * 3]) / 3;
    const icz = (outPos[(vCount + ia) * 3 + 2] + outPos[(vCount + ib) * 3 + 2] + outPos[(vCount + ic) * 3 + 2]) / 3;
    innerBottom.push({ t, cx: icx, cz: icz });
  }
  const removedOuter = new Set();
  const removedInner = new Set();
  if (drainHoles > 0) {
    let cx = 0, cz = 0;
    if (outerBottom.length) {
      for (const item of outerBottom) { cx += item.cx; cz += item.cz; }
      cx /= outerBottom.length;
      cz /= outerBottom.length;
    }
    const pick = (list, count, targetSet) => {
      const sorted = list.slice().sort(
        (a, b) => Math.hypot(a.cx - cx, a.cz - cz) - Math.hypot(b.cx - cx, b.cz - cz),
      );
      for (let i = 0; i < Math.min(count, sorted.length); i++) targetSet.add(sorted[i].t);
    };
    pick(outerBottom, drainHoles, removedOuter);
    pick(innerBottom, drainHoles, removedInner);
  }

  const outIndex = [];
  for (let t = 0; t < triCount; t++) {
    if (removedOuter.has(t)) continue;
    outIndex.push(idxArr[t * 3], idxArr[t * 3 + 1], idxArr[t * 3 + 2]);
  }
  for (let t = 0; t < triCount; t++) {
    if (removedInner.has(t)) continue;
    // Внутренняя оболочка смотрит внутрь полости — разворачиваем обход.
    outIndex.push(
      vCount + idxArr[t * 3],
      vCount + idxArr[t * 3 + 2],
      vCount + idxArr[t * 3 + 1],
    );
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  if (outColor) out.setAttribute('color', new THREE.BufferAttribute(outColor, 3));
  if (outUv) out.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));
  out.setIndex(outIndex);
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return {
    geometry: out,
    thickness,
    drainHoles,
    removedOuter: removedOuter.size,
    removedInner: removedInner.size,
    triangles: outIndex.length / 3,
  };
}

// ---------- Умная ориентация (минимальный описанный бокс) ----------

/** Собственные векторы симметричной матрицы 3×3 (метод Якоби). */
function eigenSym3(mIn) {
  const a = [
    [mIn[0], mIn[1], mIn[2]],
    [mIn[3], mIn[4], mIn[5]],
    [mIn[6], mIn[7], mIn[8]],
  ];
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 24; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) off += a[p][q] * a[p][q];
    if (off < 1e-24) break;
    for (let p = 0; p < 3; p++) {
      for (let q = p + 1; q < 3; q++) {
        if (Math.abs(a[p][q]) < 1e-18) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < 3; k++) {
          const akp = a[k][p];
          const akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k++) {
          const apk = a[p][k];
          const aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k++) {
          const vkp = v[k][p];
          const vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
    }
  }
  const items = [0, 1, 2].map((i) => ({
    value: a[i][i],
    vec: new THREE.Vector3(v[0][i], v[1][i], v[2][i]),
  }));
  items.sort((x, y) => y.value - x.value);
  return items;
}

function orthonormalFrame(a, b, c) {
  const x = a.clone();
  if (x.lengthSq() < 1e-18) x.set(1, 0, 0);
  x.normalize();
  let y = b ? b.clone() : new THREE.Vector3(0, 1, 0);
  y.addScaledVector(x, -y.dot(x));
  if (y.lengthSq() < 1e-12) {
    y.set(1, 0, 0);
    if (Math.abs(x.x) > 0.9) y.set(0, 0, 1);
    y.addScaledVector(x, -y.dot(x));
  }
  y.normalize();
  let z;
  if (c) {
    z = c.clone();
    z.addScaledVector(x, -z.dot(x));
    z.addScaledVector(y, -z.dot(y));
  } else {
    z = new THREE.Vector3().crossVectors(x, y);
  }
  if (z.lengthSq() < 1e-12) z.crossVectors(x, y);
  z.normalize();
  return [x, y, z];
}

/**
 * Подбирает поворот с минимальным объёмом описанного бокса (кандидаты:
 * оси PCA, нормали крупных плоских граней и направления их рёбер, затем
 * локальное уточнение) и возвращает матрицу, которая выравнивает модель по
 * осям и ставит её на пол (min Y = 0, центр по X/Z в нуле).
 * Используется как запасной вариант, если у модели нет выраженной плоской опоры.
 */
function computeMinimalBoxOrientation(geometry) {
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!pos || !pos.count) {
    const m = new THREE.Matrix4();
    return { matrix: m, size: new THREE.Vector3(), volumeBefore: 0, volumeAfter: 0 };
  }
  const vertexCount = pos.count;
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(vertexCount / 3);

  geometry.computeBoundingBox();
  const beforeSize = new THREE.Vector3().subVectors(geometry.boundingBox.max, geometry.boundingBox.min);
  const volumeBefore = beforeSize.x * beforeSize.y * beforeSize.z;

  // Выборка вершин для быстрой оценки кандидатов.
  const maxSamples = 3000;
  const stride = Math.max(1, Math.floor(vertexCount / maxSamples));
  const sample = [];
  for (let i = 0; i < vertexCount; i += stride) {
    sample.push([pos.getX(i), pos.getY(i), pos.getZ(i)]);
  }
  if (!sample.length) sample.push([pos.getX(0), pos.getY(0), pos.getZ(0)]);

  // Ковариационная матрица и оси PCA.
  let mx = 0, my = 0, mz = 0;
  for (const p of sample) {
    mx += p[0]; my += p[1]; mz += p[2];
  }
  mx /= sample.length; my /= sample.length; mz /= sample.length;
  const cov = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const p of sample) {
    const x = p[0] - mx, y = p[1] - my, z = p[2] - mz;
    cov[0] += x * x; cov[1] += x * y; cov[2] += x * z;
    cov[3] += x * y; cov[4] += y * y; cov[5] += y * z;
    cov[6] += x * z; cov[7] += y * z; cov[8] += z * z;
  }
  for (let i = 0; i < 9; i++) cov[i] /= sample.length;
  const eig = eigenSym3(cov);
  const pca = orthonormalFrame(eig[0].vec, eig[1].vec, eig[2].vec);
  const pcaMajor = eig[0].vec.clone().normalize();

  const evalFrame = (frame) => {
    const [ax, ay, az] = frame;
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    for (const p of sample) {
      const x = p[0] * ax.x + p[1] * ax.y + p[2] * ax.z;
      const y = p[0] * ay.x + p[1] * ay.y + p[2] * ay.z;
      const z = p[0] * az.x + p[1] * az.y + p[2] * az.z;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    const dx = maxX - minX, dy = maxY - minY, dz = maxZ - minZ;
    return dx * dy * dz;
  };

  let bestFrame = pca;
  let bestVolume = evalFrame(pca);

  const testFrame = (frame) => {
    const vol = evalFrame(frame);
    if (vol < bestVolume) {
      bestVolume = vol;
      bestFrame = frame;
    }
  };

  // Мировые оси — на случай, если модель уже выровнена.
  testFrame([new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)]);

  // Крупные плоские грани: нормаль + направление длинного ребра.
  const topFaces = [];
  const MAX_FACES = 16;
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), fn = new THREE.Vector3();
  const edgeDir = new THREE.Vector3();
  for (let t = 0; t < triCount; t++) {
    const ia = index ? index.getX(t * 3) : t * 3;
    const ib = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const ic = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    e1.set(pos.getX(ib) - pos.getX(ia), pos.getY(ib) - pos.getY(ia), pos.getZ(ib) - pos.getZ(ia));
    e2.set(pos.getX(ic) - pos.getX(ia), pos.getY(ic) - pos.getY(ia), pos.getZ(ic) - pos.getZ(ia));
    fn.crossVectors(e1, e2);
    const len = fn.length();
    if (len < 1e-14) continue;
    const area = len * 0.5;
    fn.divideScalar(len);
    let duplicate = false;
    for (const f of topFaces) {
      if (Math.abs(f.normal.dot(fn)) > 0.995) {
        duplicate = true;
        if (area > f.area) {
          f.area = area;
          f.normal.copy(fn);
          const l1 = e1.lengthSq();
          const l2 = e2.lengthSq();
          const e3 = new THREE.Vector3().subVectors(e1, e2);
          const l3 = e3.lengthSq();
          if (l1 >= l2 && l1 >= l3) f.edge.copy(e1);
          else if (l2 >= l3) f.edge.copy(e2);
          else f.edge.copy(e3);
        }
        break;
      }
    }
    if (duplicate) continue;
    const l1 = e1.lengthSq();
    const l2 = e2.lengthSq();
    const e3 = new THREE.Vector3().subVectors(e1, e2);
    const l3 = e3.lengthSq();
    if (l1 >= l2 && l1 >= l3) edgeDir.copy(e1);
    else if (l2 >= l3) edgeDir.copy(e2);
    else edgeDir.copy(e3);
    if (topFaces.length < MAX_FACES) {
      topFaces.push({ area, normal: fn.clone(), edge: edgeDir.clone() });
    } else {
      let minIdx = 0;
      for (let i = 1; i < topFaces.length; i++) {
        if (topFaces[i].area < topFaces[minIdx].area) minIdx = i;
      }
      if (area > topFaces[minIdx].area) {
        topFaces[minIdx] = { area, normal: fn.clone(), edge: edgeDir.clone() };
      }
    }
  }

  for (const face of topFaces) {
    const n = face.normal;
    // Вариант 1: ось вдоль длинного ребра грани.
    const u1 = face.edge.clone().addScaledVector(n, -face.edge.dot(n));
    if (u1.lengthSq() > 1e-12) {
      testFrame(orthonormalFrame(u1, n, new THREE.Vector3().crossVectors(n, u1)));
    }
    // Вариант 2: ось вдоль проекции главной оси PCA.
    const u2 = pcaMajor.clone().addScaledVector(n, -pcaMajor.dot(n));
    if (u2.lengthSq() > 1e-8) {
      const f2 = orthonormalFrame(u2, n, new THREE.Vector3().crossVectors(n, u2));
      // Не проверяем почти совпавший с u1 вариант.
      if (!u1.lengthSq() || Math.abs(f2[0].dot(u1.normalize())) < 0.98) testFrame(f2);
    }
  }

  // Локальное уточнение лучшего кадра малыми поворотами.
  const axes = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
  const angles = [THREE.MathUtils.degToRad(4), THREE.MathUtils.degToRad(2), THREE.MathUtils.degToRad(1), THREE.MathUtils.degToRad(0.4)];
  for (const deg of angles) {
    let improved = true;
    let guard = 0;
    while (improved && guard++ < 8) {
      improved = false;
      for (const axis of axes) {
        for (const sign of [1, -1]) {
          const rot = new THREE.Matrix4().makeRotationAxis(axis, deg * sign);
          const cand = bestFrame.map((v) => v.clone().applyMatrix4(rot));
          const frame = orthonormalFrame(cand[0], cand[1], cand[2]);
          const vol = evalFrame(frame);
          if (vol < bestVolume * (1 - 1e-7)) {
            bestVolume = vol;
            bestFrame = frame;
            improved = true;
          }
        }
      }
    }
  }

  // Выбираем, какая ось бокса станет вертикалью: ближайшая к текущему верху.
  const frame = orthonormalFrame(bestFrame[0], bestFrame[1], bestFrame[2]);
  let upIdx = 0;
  let upDot = -Infinity;
  for (let i = 0; i < 3; i++) {
    const d = Math.abs(frame[i].y);
    if (d > upDot) {
      upDot = d;
      upIdx = i;
    }
  }
  const yAxis = frame[upIdx].clone();
  if (yAxis.y < 0) yAxis.negate();
  const rem = [];
  for (let i = 0; i < 3; i++) if (i !== upIdx) rem.push(frame[i]);
  const xAxis = rem[0].clone().normalize();
  const zAxis = new THREE.Vector3().crossVectors(xAxis, yAxis).normalize();
  // На всякий случай приводим x к перпендикуляру y.
  xAxis.crossVectors(yAxis, zAxis).normalize();

  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < vertexCount; i++) {
    const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
    const x = px * xAxis.x + py * xAxis.y + pz * xAxis.z;
    const y = px * yAxis.x + py * yAxis.y + pz * yAxis.z;
    const z = px * zAxis.x + py * zAxis.y + pz * zAxis.z;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const size = new THREE.Vector3(maxX - minX, maxY - minY, maxZ - minZ);
  const tx = -(minX + maxX) / 2;
  const ty = -minY;
  const tz = -(minZ + maxZ) / 2;
  const rot = new THREE.Matrix4()
    .set(
      xAxis.x, xAxis.y, xAxis.z, 0,
      yAxis.x, yAxis.y, yAxis.z, 0,
      zAxis.x, zAxis.y, zAxis.z, 0,
      0, 0, 0, 1,
    );
  const matrix = new THREE.Matrix4().makeTranslation(tx, ty, tz).multiply(rot);
  return {
    matrix,
    size,
    volumeBefore,
    volumeAfter: size.x * size.y * size.z,
  };
}

/**
 * Ищет самую крупную плоскую опору модели: связную копланарную область
 * треугольников максимальной площади и ставит модель на неё (нормаль опоры
 * смотрит вниз, длинная сторона — вдоль X). Возвращает null, если выраженной
 * плоской грани нет — тогда вызывающий код использует минимальный бокс.
 */
function computePlanarSupportOrientation(geometry, options = {}) {
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!pos || !pos.count || !index) return null;
  const triCount = Math.floor(index.count / 3);
  const vertexCount = pos.count;
  if (triCount < 1 || vertexCount < 3) return null;

  geometry.computeBoundingBox();
  const beforeSize = new THREE.Vector3().subVectors(geometry.boundingBox.max, geometry.boundingBox.min);
  const volumeBefore = beforeSize.x * beforeSize.y * beforeSize.z;
  const diag = beforeSize.length();
  if (!(diag > 0)) return null;

  const idx = index.array;
  const planeTol = diag * 0.0015;
  const supportTol = diag * 0.01;
  const cosTol = Math.cos(THREE.MathUtils.degToRad(7));

  const triN = new Float64Array(triCount * 3);
  const triArea = new Float64Array(triCount);
  const triCx = new Float64Array(triCount);
  const triCy = new Float64Array(triCount);
  const triCz = new Float64Array(triCount);
  const edgeMap = new Map();
  const edgeKey = (a, b) => (a < b ? a * vertexCount + b : b * vertexCount + a);
  const addEdge = (a, b, t) => {
    const key = edgeKey(a, b);
    const cur = edgeMap.get(key);
    if (cur === undefined) edgeMap.set(key, t);
    else if (typeof cur === 'number') edgeMap.set(key, [cur, t]);
    else cur.push(t);
  };

  let totalArea = 0;
  for (let t = 0; t < triCount; t++) {
    const ia = idx[t * 3];
    const ib = idx[t * 3 + 1];
    const ic = idx[t * 3 + 2];
    const ax = pos.getX(ia), ay = pos.getY(ia), az = pos.getZ(ia);
    const bx = pos.getX(ib), by = pos.getY(ib), bz = pos.getZ(ib);
    const cx = pos.getX(ic), cy = pos.getY(ic), cz = pos.getZ(ic);
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-16) continue;
    const area = len * 0.5;
    triArea[t] = area;
    totalArea += area;
    const inv = 1 / len;
    triN[t * 3] = nx * inv;
    triN[t * 3 + 1] = ny * inv;
    triN[t * 3 + 2] = nz * inv;
    triCx[t] = (ax + bx + cx) / 3;
    triCy[t] = (ay + by + cy) / 3;
    triCz[t] = (az + bz + cz) / 3;
    addEdge(ia, ib, t);
    addEdge(ib, ic, t);
    addEdge(ic, ia, t);
  }
  if (!(totalArea > 0)) return null;

  const minClusterArea = totalArea * 0.005;
  const visited = new Uint8Array(triCount);
  const clusters = [];
  const stack = [];

  const pushEdgeDir = (list, x, y, z, len) => {
    if (len < 1e-12) return;
    const ix = x / len, iy = y / len, iz = z / len;
    let shortest = -1;
    let shortestLen = Infinity;
    for (let i = 0; i < list.length; i++) {
      const d = list[i];
      if (Math.abs(d.x * ix + d.y * iy + d.z * iz) > 0.9998) return;
      if (d.len < shortestLen) { shortestLen = d.len; shortest = i; }
    }
    const item = { x: ix, y: iy, z: iz, len };
    if (list.length < 12) list.push(item);
    else if (shortest >= 0 && len > shortestLen) list[shortest] = item;
  };

  for (let seed = 0; seed < triCount; seed++) {
    if (visited[seed] || triArea[seed] <= 0) continue;
    const snx = triN[seed * 3], sny = triN[seed * 3 + 1], snz = triN[seed * 3 + 2];
    const sdx = snx * triCx[seed] + sny * triCy[seed] + snz * triCz[seed];
    visited[seed] = 1;
    stack.length = 0;
    stack.push(seed);
    let area = 0;
    let nx = 0, ny = 0, nz = 0;
    let ccx = 0, ccy = 0, ccz = 0;
    let wsum = 0, mx = 0, my = 0, mz = 0;
    let mxx = 0, myy = 0, mzz = 0, mxy = 0, mxz = 0, myz = 0;
    const edgeDirs = [];

    const tryAdd = (nb) => {
      if (visited[nb] || triArea[nb] <= 0) return;
      const dn = triN[nb * 3] * snx + triN[nb * 3 + 1] * sny + triN[nb * 3 + 2] * snz;
      if (Math.abs(dn) < cosTol) return;
      const a0 = idx[nb * 3], a1 = idx[nb * 3 + 1], a2 = idx[nb * 3 + 2];
      const d0 = snx * pos.getX(a0) + sny * pos.getY(a0) + snz * pos.getZ(a0) - sdx;
      if (Math.abs(d0) > planeTol) return;
      const d1 = snx * pos.getX(a1) + sny * pos.getY(a1) + snz * pos.getZ(a1) - sdx;
      if (Math.abs(d1) > planeTol) return;
      const d2 = snx * pos.getX(a2) + sny * pos.getY(a2) + snz * pos.getZ(a2) - sdx;
      if (Math.abs(d2) > planeTol) return;
      visited[nb] = 1;
      stack.push(nb);
    };

    while (stack.length) {
      const t = stack.pop();
      const a = triArea[t];
      area += a;
      const tnx = triN[t * 3], tny = triN[t * 3 + 1], tnz = triN[t * 3 + 2];
      const sgn = tnx * snx + tny * sny + tnz * snz >= 0 ? 1 : -1;
      nx += tnx * a * sgn; ny += tny * a * sgn; nz += tnz * a * sgn;
      ccx += triCx[t] * a; ccy += triCy[t] * a; ccz += triCz[t] * a;

      const ia = idx[t * 3], ib = idx[t * 3 + 1], ic = idx[t * 3 + 2];
      const ax = pos.getX(ia), ay = pos.getY(ia), az = pos.getZ(ia);
      const bx = pos.getX(ib), by = pos.getY(ib), bz = pos.getZ(ib);
      const cx = pos.getX(ic), cy = pos.getY(ic), cz = pos.getZ(ic);

      const w = a / 3;
      wsum += a;
      mx += (ax + bx + cx) * w; my += (ay + by + cy) * w; mz += (az + bz + cz) * w;
      mxx += (ax * ax + bx * bx + cx * cx) * w;
      myy += (ay * ay + by * by + cy * cy) * w;
      mzz += (az * az + bz * bz + cz * cz) * w;
      mxy += (ax * ay + bx * by + cx * cy) * w;
      mxz += (ax * az + bx * bz + cx * cz) * w;
      myz += (ay * az + by * bz + cy * cz) * w;

      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      pushEdgeDir(edgeDirs, e1x, e1y, e1z, Math.hypot(e1x, e1y, e1z));
      const e2x = cx - bx, e2y = cy - by, e2z = cz - bz;
      pushEdgeDir(edgeDirs, e2x, e2y, e2z, Math.hypot(e2x, e2y, e2z));
      const e3x = ax - cx, e3y = ay - cy, e3z = az - cz;
      pushEdgeDir(edgeDirs, e3x, e3y, e3z, Math.hypot(e3x, e3y, e3z));

      const entries = [edgeMap.get(edgeKey(ia, ib)), edgeMap.get(edgeKey(ib, ic)), edgeMap.get(edgeKey(ic, ia))];
      for (const entry of entries) {
        if (entry === undefined) continue;
        if (typeof entry === 'number') tryAdd(entry);
        else for (let k = 0; k < entry.length; k++) tryAdd(entry[k]);
      }
    }

    if (area < minClusterArea) continue;
    const nlen = Math.hypot(nx, ny, nz);
    if (nlen < 1e-12) continue;
    const invW = 1 / wsum;
    const meanx = mx * invW, meany = my * invW, meanz = mz * invW;
    const cov = [
      mxx * invW - meanx * meanx, mxy * invW - meanx * meany, mxz * invW - meanx * meanz,
      mxy * invW - meanx * meany, myy * invW - meany * meany, myz * invW - meany * meanz,
      mxz * invW - meanx * meanz, myz * invW - meany * meanz, mzz * invW - meanz * meanz,
    ];
    clusters.push({
      area,
      normal: new THREE.Vector3(nx / nlen, ny / nlen, nz / nlen),
      point: new THREE.Vector3(ccx / area, ccy / area, ccz / area),
      cov,
      edgeDirs,
      outward: null,
      supporting: false,
    });
  }
  if (!clusters.length) return null;

  let gx = 0, gy = 0, gz = 0;
  for (let i = 0; i < vertexCount; i++) {
    gx += pos.getX(i); gy += pos.getY(i); gz += pos.getZ(i);
  }
  const centroid = new THREE.Vector3(gx / vertexCount, gy / vertexCount, gz / vertexCount);

  let maxAreaAll = 0;
  for (const c of clusters) if (c.area > maxAreaAll) maxAreaAll = c.area;

  for (const c of clusters) {
    const n = c.normal.clone();
    if (n.dot(centroid) - n.dot(c.point) > 0) n.negate();
    c.outward = n;
    let maxDist = -Infinity;
    for (let i = 0; i < vertexCount; i++) {
      const d = n.x * (pos.getX(i) - c.point.x) + n.y * (pos.getY(i) - c.point.y) + n.z * (pos.getZ(i) - c.point.z);
      if (d > maxDist) maxDist = d;
      if (maxDist > supportTol) break;
    }
    c.supporting = maxDist <= supportTol;
  }

  // Центр масс: по объёму для замкнутой модели, иначе по площади поверхности.
  geometry.computeBoundingBox();
  const ref = geometry.boundingBox.getCenter(new THREE.Vector3());
  let vol6 = 0;
  let vcx = 0, vcy = 0, vcz = 0;
  let areaSum = 0;
  let acx = 0, acy = 0, acz = 0;
  for (let t = 0; t < triCount; t++) {
    if (triArea[t] <= 0) continue;
    const ia = idx[t * 3], ib = idx[t * 3 + 1], ic = idx[t * 3 + 2];
    const ax = pos.getX(ia), ay = pos.getY(ia), az = pos.getZ(ia);
    const bx = pos.getX(ib), by = pos.getY(ib), bz = pos.getZ(ib);
    const cx = pos.getX(ic), cy = pos.getY(ic), cz = pos.getZ(ic);
    const arx = ax - ref.x, ary = ay - ref.y, arz = az - ref.z;
    const brx = bx - ref.x, bry = by - ref.y, brz = bz - ref.z;
    const crx = cx - ref.x, cry = cy - ref.y, crz = cz - ref.z;
    const signed6 = arx * (bry * crz - brz * cry) + ary * (brz * crx - brx * crz) + arz * (brx * cry - bry * crx);
    vol6 += signed6;
    vcx += signed6 * (ref.x + ax + bx + cx);
    vcy += signed6 * (ref.y + ay + by + cy);
    vcz += signed6 * (ref.z + az + bz + cz);
    const a = triArea[t];
    areaSum += a;
    acx += triCx[t] * a; acy += triCy[t] * a; acz += triCz[t] * a;
  }
  let massCenter;
  if (Math.abs(vol6) > Math.pow(diag, 3) * 1e-9) {
    const k = 1 / (4 * vol6);
    massCenter = new THREE.Vector3(vcx * k, vcy * k, vcz * k);
  } else if (areaSum > 0) {
    massCenter = new THREE.Vector3(acx / areaSum, acy / areaSum, acz / areaSum);
  } else {
    massCenter = centroid.clone();
  }

  const goodSupport = clusters.filter((c) => c.supporting && c.area >= maxAreaAll * 0.5);
  const pool = goodSupport.length ? goodSupport : clusters;
  let poolMax = 0;
  for (const c of pool) if (c.area > poolMax) poolMax = c.area;

  const fitBase = (base) => {
    const yAxis = base.outward.clone().negate().normalize();
    const candDirs = [];
    const addDir = (v) => {
      const p = v.clone().addScaledVector(yAxis, -v.dot(yAxis));
      const len = p.length();
      if (len < 1e-5) return;
      p.divideScalar(len);
      for (const d of candDirs) if (Math.abs(d.dot(p)) > 0.9995) return;
      candDirs.push(p);
    };
    const eig = eigenSym3(base.cov);
    addDir(eig[0].vec);
    addDir(eig[1].vec);
    for (const e of base.edgeDirs) addDir(new THREE.Vector3(e.x, e.y, e.z));
    if (!candDirs.length) {
      addDir(Math.abs(yAxis.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1));
    }

    let bestFit = null;
    const xTmp = new THREE.Vector3();
    const zTmp = new THREE.Vector3();
    for (const dir of candDirs) {
      for (const sign of [1, -1]) {
        xTmp.copy(dir).multiplyScalar(sign);
        zTmp.crossVectors(xTmp, yAxis).normalize();
        let minX = Infinity, maxX = -Infinity;
        let minY = Infinity, maxY = -Infinity;
        let minZ = Infinity, maxZ = -Infinity;
        for (let i = 0; i < vertexCount; i++) {
          const px0 = pos.getX(i), py0 = pos.getY(i), pz0 = pos.getZ(i);
          const x = px0 * xTmp.x + py0 * xTmp.y + pz0 * xTmp.z;
          const y = px0 * yAxis.x + py0 * yAxis.y + pz0 * yAxis.z;
          const z = px0 * zTmp.x + py0 * zTmp.y + pz0 * zTmp.z;
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
          if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
        }
        const sx = maxX - minX, sy = maxY - minY, sz = maxZ - minZ;
        const volume = sx * sy * sz;
        const trace = xTmp.x + yAxis.y + zTmp.z;
        const angle = Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2)));
        if (
          !bestFit ||
          volume < bestFit.volume * (1 - 1e-3) ||
          (Math.abs(volume - bestFit.volume) <= bestFit.volume * 1e-3 && angle < bestFit.angle)
        ) {
          bestFit = {
            x: xTmp.clone(),
            y: yAxis.clone(),
            z: zTmp.clone(),
            size: new THREE.Vector3(sx, sy, sz),
            volume,
            angle,
            minX, maxX, minY, maxY, minZ, maxZ,
          };
        }
      }
    }
    return bestFit;
  };

  // Оценка устойчивости и нависаний для готовой ориентации.
  const scoreFit = (base, fit) => {
    if (!fit) return { score: Infinity, overhangRatio: 1, stable: false };
    const yAxis = fit.y;
    const normalYLimit = -Math.SQRT1_2; // нависание круче 45° от вертикали
    let overhangArea = 0;
    const yGuard = Math.max((fit.maxY - fit.minY) * 1e-3, diag * 1e-4);
    for (let t = 0; t < triCount; t++) {
      if (triArea[t] <= 0) continue;
      const nY = triN[t * 3] * yAxis.x + triN[t * 3 + 1] * yAxis.y + triN[t * 3 + 2] * yAxis.z;
      if (nY >= normalYLimit) continue;
      const cy0 = triCx[t] * yAxis.x + triCy[t] * yAxis.y + triCz[t] * yAxis.z;
      if (cy0 > fit.minY + yGuard) overhangArea += triArea[t];
    }
    // Проекция центра масс на опорную грань (по габариту вершин на плоскости опоры).
    let supMinX = Infinity, supMaxX = -Infinity, supMinZ = Infinity, supMaxZ = -Infinity;
    const planeTol2 = planeTol * 2;
    for (let i = 0; i < vertexCount; i++) {
      const px0 = pos.getX(i), py0 = pos.getY(i), pz0 = pos.getZ(i);
      const d = base.outward.x * (px0 - base.point.x) + base.outward.y * (py0 - base.point.y) + base.outward.z * (pz0 - base.point.z);
      if (Math.abs(d) > planeTol2) continue;
      const x = px0 * fit.x.x + py0 * fit.x.y + pz0 * fit.x.z;
      const z = px0 * fit.z.x + py0 * fit.z.y + pz0 * fit.z.z;
      if (x < supMinX) supMinX = x; if (x > supMaxX) supMaxX = x;
      if (z < supMinZ) supMinZ = z; if (z > supMaxZ) supMaxZ = z;
    }
    if (!(supMaxX > supMinX)) {
      supMinX = fit.minX; supMaxX = fit.maxX;
      supMinZ = fit.minZ; supMaxZ = fit.maxZ;
    }
    const comX = massCenter.x * fit.x.x + massCenter.y * fit.x.y + massCenter.z * fit.x.z;
    const comZ = massCenter.x * fit.z.x + massCenter.y * fit.z.y + massCenter.z * fit.z.z;
    const halfX = Math.max((supMaxX - supMinX) / 2, diag * 1e-6);
    const halfZ = Math.max((supMaxZ - supMinZ) / 2, diag * 1e-6);
    const dx = (comX - (supMinX + supMaxX) / 2) / halfX;
    const dz = (comZ - (supMinZ + supMaxZ) / 2) / halfZ;
    const comDist = Math.hypot(dx, dz);
    const stable = comDist <= 1.02;
    const overhangRatio = totalArea > 0 ? overhangArea / totalArea : 0;
    const heightRatio = (fit.maxY - fit.minY) / Math.max(diag, 1e-9);
    const areaPenalty = 1 - Math.min(1, base.area / Math.max(maxAreaAll, 1e-12));
    const score =
      overhangRatio * 2.5 +
      (stable ? 0 : 3 + comDist) +
      comDist * 0.08 +
      heightRatio * 0.08 +
      areaPenalty * 0.12;
    return { score, overhangRatio, stable, comDist, overhangArea };
  };

  let chosenBase = pool[0];
  let best = null;
  if (options && options.stability) {
    const candidates = pool.slice().sort((a, b) => b.area - a.area).slice(0, 12);
    let bestScore = null;
    for (const cand of candidates) {
      const fit = fitBase(cand);
      if (!fit) continue;
      const q = scoreFit(cand, fit);
      if (!bestScore || q.score < bestScore.score) {
        chosenBase = cand;
        best = fit;
        bestScore = q;
      }
    }
    if (best && bestScore) best.quality = bestScore;
  } else {
    const tied = pool.filter((c) => c.area >= poolMax * 0.97);
    tied.sort((a, b) => {
      if (a.supporting !== b.supporting) return a.supporting ? -1 : 1;
      if (Math.abs(a.outward.y - b.outward.y) > 1e-4) return a.outward.y - b.outward.y;
      return b.area - a.area;
    });
    chosenBase = tied[0] || pool[0];
    best = fitBase(chosenBase);
    if (best) best.quality = scoreFit(chosenBase, best);
  }
  if (!best) return null;

  const tx = -(best.minX + best.maxX) / 2;
  const ty = -best.minY;
  const tz = -(best.minZ + best.maxZ) / 2;
  const rot = new THREE.Matrix4().set(
    best.x.x, best.x.y, best.x.z, 0,
    best.y.x, best.y.y, best.y.z, 0,
    best.z.x, best.z.y, best.z.z, 0,
    0, 0, 0, 1,
  );
  const matrix = new THREE.Matrix4().makeTranslation(tx, ty, tz).multiply(rot);
  return {
    matrix,
    size: best.size,
    volumeBefore,
    volumeAfter: best.volume,
    supportArea: chosenBase.area,
    overhangRatio: best.quality ? best.quality.overhangRatio : 0,
    stable: best.quality ? best.quality.stable : true,
  };
}

/**
 * Выбирает ориентацию «поставить ровно»: ставит модель на самую крупную
 * плоскую грань (по площади), а для органических моделей без выраженной
 * плоскости — на минимальный описанный бокс. Результат — матрица, которая
 * выравнивает модель и кладёт её на пол (min Y = 0, центр по X/Z в нуле).
 */
export function computeSmartOrientation(geometry, options = {}) {
  const planar = computePlanarSupportOrientation(geometry, options);
  if (planar) return planar;
  return computeMinimalBoxOrientation(geometry);
}

/**
 * Упрощение меша через meshoptimizer (quadric-подобное collapse).
 * keepFraction — доля оставляемых вершин/треугольников (0..1).
 */
export async function simplifyGeometry(geometry, keepFraction) {
  const modifier = new SimplifyModifier();
  const pos = geometry.getAttribute('position');
  const removeCount = Math.max(1, Math.floor(pos.count * (1 - keepFraction)));
  let out;
  try {
    out = await modifier.modify(geometry, removeCount);
  } catch (err) {
    console.error('SimplifyModifier failed', err);
    throw new Error('Не удалось упростить модель');
  }
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}
