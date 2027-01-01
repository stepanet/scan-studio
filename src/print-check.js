/**
 * Проверка модели перед 3D-печатью: число оболочек, минимальный Z,
 * эвристика самопересечений и тонких стенок.
 *
 * Модуль не зависит от DOM и рассчитан на запуск в Web Worker.
 * Алгоритмы эвристические: самопересечения ищутся по пересечениям рёбер
 * с треугольниками (неплоскостные пары), тонкие места — трассировкой луча
 * внутрь модели по нормали из вершин. Для больших сеток есть ограничители,
 * чтобы проверка не длилась бесконечно.
 */

const MAX_CANDIDATE_TESTS = 1500000;
const MAX_LARGE_SELF_TRIS = 400;
const MAX_THIN_SAMPLES = 1800;
const LARGE_CELL_LIMIT = 2048;

function buildVertexNormals(pos, index, triCount, vertexCount) {
  const normals = new Float32Array(vertexCount * 3);
  for (let t = 0; t < triCount; t++) {
    const ia = index[t * 3] * 3;
    const ib = index[t * 3 + 1] * 3;
    const ic = index[t * 3 + 2] * 3;
    const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
    const ux = pos[ib] - ax, uy = pos[ib + 1] - ay, uz = pos[ib + 2] - az;
    const vx = pos[ic] - ax, vy = pos[ic + 1] - ay, vz = pos[ic + 2] - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    normals[ia] += nx; normals[ia + 1] += ny; normals[ia + 2] += nz;
    normals[ib] += nx; normals[ib + 1] += ny; normals[ib + 2] += nz;
    normals[ic] += nx; normals[ic + 1] += ny; normals[ic + 2] += nz;
  }
  for (let i = 0; i < vertexCount; i++) {
    const o = i * 3;
    const len = Math.hypot(normals[o], normals[o + 1], normals[o + 2]);
    if (len > 1e-20) {
      normals[o] /= len;
      normals[o + 1] /= len;
      normals[o + 2] /= len;
    } else {
      normals[o] = 0;
      normals[o + 1] = 1;
      normals[o + 2] = 0;
    }
  }
  return normals;
}

function countShells(index, triCount, vertexCount) {
  const parent = new Int32Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) parent[i] = i;
  const find = (x) => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    while (parent[x] !== r) {
      const next = parent[x];
      parent[x] = r;
      x = next;
    }
    return r;
  };
  for (let t = 0; t < triCount; t++) {
    const a = find(index[t * 3]);
    const b = find(index[t * 3 + 1]);
    const c = find(index[t * 3 + 2]);
    if (a !== b) parent[b] = a;
    const ra = find(a);
    if (ra !== c) parent[c] = ra;
  }
  const roots = new Set();
  for (let t = 0; t < triCount; t++) roots.add(find(index[t * 3]));
  return roots.size;
}

function segTriIntersect(
  px, py, pz, qx, qy, qz,
  ax, ay, az, bx, by, bz, cx, cy, cz,
) {
  const dx = qx - px, dy = qy - py, dz = qz - pz;
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  const hx = dy * e2z - dz * e2y;
  const hy = dz * e2x - dx * e2z;
  const hz = dx * e2y - dy * e2x;
  const det = e1x * hx + e1y * hy + e1z * hz;
  if (Math.abs(det) < 1e-12) return -1; // параллельно (в т.ч. компланарно)
  const inv = 1 / det;
  const sx = px - ax, sy = py - ay, sz = pz - az;
  const u = (sx * hx + sy * hy + sz * hz) * inv;
  if (u < -1e-7 || u > 1 + 1e-7) return -1;
  const qx2 = sy * e1z - sz * e1y;
  const qy2 = sz * e1x - sx * e1z;
  const qz2 = sx * e1y - sy * e1x;
  const v = (dx * qx2 + dy * qy2 + dz * qz2) * inv;
  if (v < -1e-7 || u + v > 1 + 1e-7) return -1;
  const t = (e2x * qx2 + e2y * qy2 + e2z * qz2) * inv;
  if (t < -1e-7 || t > 1 + 1e-7) return -1;
  return t;
}

function rayTriIntersect(
  ox, oy, oz, dx, dy, dz,
  ax, ay, az, bx, by, bz, cx, cy, cz,
) {
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  const hx = dy * e2z - dz * e2y;
  const hy = dz * e2x - dx * e2z;
  const hz = dx * e2y - dy * e2x;
  const det = e1x * hx + e1y * hy + e1z * hz;
  if (Math.abs(det) < 1e-14) return -1;
  const inv = 1 / det;
  const sx = ox - ax, sy = oy - ay, sz = oz - az;
  const u = (sx * hx + sy * hy + sz * hz) * inv;
  if (u < -1e-7 || u > 1 + 1e-7) return -1;
  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < -1e-7 || u + v > 1 + 1e-7) return -1;
  return (e2x * qx + e2y * qy + e2z * qz) * inv;
}

function trianglesIntersect(t, s, index, pos, minX, minY, minZ, maxX, maxY, maxZ) {
  const t0 = index[t * 3], t1 = index[t * 3 + 1], t2 = index[t * 3 + 2];
  const s0 = index[s * 3], s1 = index[s * 3 + 1], s2 = index[s * 3 + 2];
  if (t0 === s0 || t0 === s1 || t0 === s2 || t1 === s0 || t1 === s1 || t1 === s2 || t2 === s0 || t2 === s1 || t2 === s2) {
    return false;
  }
  // AABB
  if (
    minX[t] > maxX[s] || minX[s] > maxX[t] ||
    minY[t] > maxY[s] || minY[s] > maxY[t] ||
    minZ[t] > maxZ[s] || minZ[s] > maxZ[t]
  ) return false;

  const a0 = t0 * 3, a1 = t1 * 3, a2 = t2 * 3;
  const b0 = s0 * 3, b1 = s1 * 3, b2 = s2 * 3;
  const ax0 = pos[a0], ay0 = pos[a0 + 1], az0 = pos[a0 + 2];
  const ax1 = pos[a1], ay1 = pos[a1 + 1], az1 = pos[a1 + 2];
  const ax2 = pos[a2], ay2 = pos[a2 + 1], az2 = pos[a2 + 2];
  const bx0 = pos[b0], by0 = pos[b0 + 1], bz0 = pos[b0 + 2];
  const bx1 = pos[b1], by1 = pos[b1 + 1], bz1 = pos[b1 + 2];
  const bx2 = pos[b2], by2 = pos[b2 + 1], bz2 = pos[b2 + 2];

  // Рёбра первого треугольника против второго.
  let hit = segTriIntersect(ax0, ay0, az0, ax1, ay1, az1, bx0, by0, bz0, bx1, by1, bz1, bx2, by2, bz2);
  if (hit >= 0) return true;
  hit = segTriIntersect(ax1, ay1, az1, ax2, ay2, az2, bx0, by0, bz0, bx1, by1, bz1, bx2, by2, bz2);
  if (hit >= 0) return true;
  hit = segTriIntersect(ax2, ay2, az2, ax0, ay0, az0, bx0, by0, bz0, bx1, by1, bz1, bx2, by2, bz2);
  if (hit >= 0) return true;
  // Рёбра второго против первого.
  hit = segTriIntersect(bx0, by0, bz0, bx1, by1, bz1, ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2);
  if (hit >= 0) return true;
  hit = segTriIntersect(bx1, by1, bz1, bx2, by2, bz2, ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2);
  if (hit >= 0) return true;
  hit = segTriIntersect(bx2, by2, bz2, bx0, by0, bz0, ax0, ay0, az0, ax1, ay1, az1, ax2, ay2, az2);
  return hit >= 0;
}

/**
 * @param {THREE.BufferGeometry} geometry
 * @param {{ minWall?: number, onProgress?: (fraction: number, label?: string) => void }} options
 */
export function analyzePrint(geometry, options = {}) {
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
  const report = (p, label) => {
    if (onProgress) {
      try {
        onProgress(p, label);
      } catch {
        // прогресс не должен ломать проверку
      }
    }
  };
  const minWall = Number.isFinite(options.minWall) && options.minWall > 0 ? options.minWall : 0.8;

  const posAttr = geometry && geometry.getAttribute('position');
  const indexAttr = geometry && geometry.getIndex();
  if (!posAttr || !indexAttr) {
    return {
      triangles: 0,
      vertices: posAttr ? posAttr.count : 0,
      shells: 0,
      minZ: 0,
      maxZ: 0,
      height: 0,
      onBed: false,
      selfIntersections: 0,
      selfIntersectionLimited: false,
      thinPlaces: 0,
      thinSamples: 0,
      minThickness: null,
      thinThreshold: minWall,
      candidateTests: 0,
      size: { x: 0, y: 0, z: 0 },
      overhangArea: 0,
      overhangRatio: 0,
      overhangTriangles: new Uint32Array(0),
      overhangLimited: false,
      overhangThresholdDeg: 45,
    };
  }

  const pos = posAttr.array;
  const index = indexAttr.array;
  const vertexCount = posAttr.count;
  const triCount = Math.floor(indexAttr.count / 3);
  if (!triCount) {
    return {
      triangles: 0,
      vertices: vertexCount,
      shells: 0,
      minZ: 0,
      maxZ: 0,
      height: 0,
      onBed: false,
      selfIntersections: 0,
      selfIntersectionLimited: false,
      thinPlaces: 0,
      thinSamples: 0,
      minThickness: null,
      thinThreshold: minWall,
      candidateTests: 0,
      size: { x: 0, y: 0, z: 0 },
      overhangArea: 0,
      overhangRatio: 0,
      overhangTriangles: new Uint32Array(0),
      overhangLimited: false,
      overhangThresholdDeg: 45,
    };
  }

  report(0.02, 'Габариты и оболочки…');

  let minPX = Infinity, minPY = Infinity, minPZ = Infinity;
  let maxPX = -Infinity, maxPY = -Infinity, maxPZ = -Infinity;
  for (let i = 0; i < vertexCount; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    if (x < minPX) minPX = x; if (x > maxPX) maxPX = x;
    if (y < minPY) minPY = y; if (y > maxPY) maxPY = y;
    if (z < minPZ) minPZ = z; if (z > maxPZ) maxPZ = z;
  }
  const diag = Math.hypot(maxPX - minPX, maxPY - minPY, maxPZ - minPZ) || 1;
  const epsilon = diag * 1e-6;

  // ---- Нависания: грани, смотрящие вниз круче порога (по умолчанию 45°) ----
  const overhangThresholdDeg =
    Number.isFinite(options.overhangAngle) && options.overhangAngle > 0 && options.overhangAngle < 90
      ? options.overhangAngle
      : 45;
  const overhangCos = Math.cos((overhangThresholdDeg * Math.PI) / 180);
  const overhangGuard = Math.max((maxPY - minPY) * 1e-3, diag * 1e-4);
  const MAX_OVERHANG_TRIS = 160000;
  let overhangArea = 0;
  let totalSurfaceArea = 0;
  let overhangLimited = false;
  const overhangList = [];
  for (let t = 0; t < triCount; t++) {
    const ia = index[t * 3] * 3;
    const ib = index[t * 3 + 1] * 3;
    const ic = index[t * 3 + 2] * 3;
    const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
    const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
    const cx = pos[ic], cy = pos[ic + 1], cz = pos[ic + 2];
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-16) continue;
    const triArea = len * 0.5;
    totalSurfaceArea += triArea;
    const nY = ny / len;
    if (nY >= -overhangCos) continue;
    const centroidY = (ay + by + cy) / 3;
    if (centroidY <= minPY + overhangGuard) continue;
    overhangArea += triArea;
    if (overhangList.length < MAX_OVERHANG_TRIS) overhangList.push(t);
    else overhangLimited = true;
  }

  // AABB треугольников.
  const minX = new Float32Array(triCount);
  const minY = new Float32Array(triCount);
  const minZ = new Float32Array(triCount);
  const maxX = new Float32Array(triCount);
  const maxY = new Float32Array(triCount);
  const maxZ = new Float32Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const a = index[t * 3] * 3;
    const b = index[t * 3 + 1] * 3;
    const c = index[t * 3 + 2] * 3;
    let x0 = pos[a], y0 = pos[a + 1], z0 = pos[a + 2];
    let x1 = pos[b], y1 = pos[b + 1], z1 = pos[b + 2];
    let x2 = pos[c], y2 = pos[c + 1], z2 = pos[c + 2];
    if (x1 < x0) { const tmp = x0; x0 = x1; x1 = tmp; }
    if (x2 < x0) x0 = x2; if (x2 > x1) x1 = x2;
    if (y1 < y0) { const tmp = y0; y0 = y1; y1 = tmp; }
    if (y2 < y0) y0 = y2; if (y2 > y1) y1 = y2;
    if (z1 < z0) { const tmp = z0; z0 = z1; z1 = tmp; }
    if (z2 < z0) z0 = z2; if (z2 > z1) z1 = z2;
    minX[t] = x0; minY[t] = y0; minZ[t] = z0;
    maxX[t] = x1; maxY[t] = y1; maxZ[t] = z1;
  }

  const shells = countShells(index, triCount, vertexCount);
  report(0.06, 'Самопересечения…');

  // Пространственная сетка.
  const cellSize = Math.max(diag / 80, 1e-6);
  const nx = Math.max(1, Math.min(128, Math.ceil((maxPX - minPX) / cellSize) || 1));
  const ny = Math.max(1, Math.min(128, Math.ceil((maxPY - minPY) / cellSize) || 1));
  const nz = Math.max(1, Math.min(128, Math.ceil((maxPZ - minPZ) / cellSize) || 1));
  const invCell = 1 / cellSize;
  const cells = new Map();
  const large = [];
  const originX = minPX, originY = minPY, originZ = minPZ;

  const cellKey = (ix, iy, iz) => ix + nx * (iy + ny * iz);
  const rangeFor = (t) => {
    let ix0 = Math.floor((minX[t] - originX) * invCell);
    let iy0 = Math.floor((minY[t] - originY) * invCell);
    let iz0 = Math.floor((minZ[t] - originZ) * invCell);
    let ix1 = Math.floor((maxX[t] - originX) * invCell);
    let iy1 = Math.floor((maxY[t] - originY) * invCell);
    let iz1 = Math.floor((maxZ[t] - originZ) * invCell);
    if (ix0 < 0) ix0 = 0; if (ix1 >= nx) ix1 = nx - 1;
    if (iy0 < 0) iy0 = 0; if (iy1 >= ny) iy1 = ny - 1;
    if (iz0 < 0) iz0 = 0; if (iz1 >= nz) iz1 = nz - 1;
    return [ix0, iy0, iz0, ix1, iy1, iz1];
  };
  const insertTri = (t, rng) => {
    const [ix0, iy0, iz0, ix1, iy1, iz1] = rng;
    for (let iz = iz0; iz <= iz1; iz++) {
      for (let iy = iy0; iy <= iy1; iy++) {
        for (let ix = ix0; ix <= ix1; ix++) {
          const key = cellKey(ix, iy, iz);
          let list = cells.get(key);
          if (!list) {
            list = [];
            cells.set(key, list);
          }
          list.push(t);
        }
      }
    }
  };

  // ---- Самопересечения ----
  let selfIntersections = 0;
  let selfIntersectionLimited = false;
  let candidateTests = 0;
  const testedPairs = new Set();
  const maxPairKey = triCount > 0 ? triCount : 1;
  let lastProgress = 0;
  const aabbOverlap = (a, b, eps) =>
    minX[a] <= maxX[b] + eps && minX[b] <= maxX[a] + eps &&
    minY[a] <= maxY[b] + eps && minY[b] <= maxY[a] + eps &&
    minZ[a] <= maxZ[b] + eps && minZ[b] <= maxZ[a] + eps;

  for (let t = 0; t < triCount; t++) {
    const rng = rangeFor(t);
    const area = (rng[3] - rng[0] + 1) * (rng[4] - rng[1] + 1) * (rng[5] - rng[2] + 1);
    if (area > LARGE_CELL_LIMIT) {
      large.push(t);
      continue;
    }
    // Сравниваем с уже добавленными треугольниками в тех же ячейках.
    const [ix0, iy0, iz0, ix1, iy1, iz1] = rng;
    let stop = false;
    for (let iz = iz0; iz <= iz1 && !stop; iz++) {
      for (let iy = iy0; iy <= iy1 && !stop; iy++) {
        for (let ix = ix0; ix <= ix1; ix++) {
          const list = cells.get(cellKey(ix, iy, iz));
          if (!list) continue;
          for (let k = 0; k < list.length; k++) {
            const s = list[k];
            const pairKey = s * maxPairKey + t;
            if (testedPairs.has(pairKey)) continue;
            testedPairs.add(pairKey);
            if (!aabbOverlap(t, s, epsilon)) continue;
            candidateTests++;
            if (candidateTests > MAX_CANDIDATE_TESTS) {
              selfIntersectionLimited = true;
              stop = true;
              break;
            }
            if (trianglesIntersect(t, s, index, pos, minX, minY, minZ, maxX, maxY, maxZ)) {
              selfIntersections++;
            }
          }
          if (stop) break;
        }
      }
    }
    if (stop) break;
    insertTri(t, rng);
    if ((t & 4095) === 0) {
      const f = 0.06 + 0.54 * (t / triCount);
      if (f - lastProgress > 0.02) {
        lastProgress = f;
        report(f, 'Самопересечения…');
      }
    }
  }

  // Крупные треугольники (например, грани CAD-деталей) проверяем отдельно.
  if (!selfIntersectionLimited && large.length && large.length <= MAX_LARGE_SELF_TRIS) {
    for (let li = 0; li < large.length && !selfIntersectionLimited; li++) {
      const t = large[li];
      for (let s = 0; s < triCount; s++) {
        if (s === t) continue;
        const pairKey = (s < t ? s * maxPairKey + t : t * maxPairKey + s);
        if (testedPairs.has(pairKey)) continue;
        testedPairs.add(pairKey);
        if (!aabbOverlap(t, s, epsilon)) continue;
        candidateTests++;
        if (candidateTests > MAX_CANDIDATE_TESTS) {
          selfIntersectionLimited = true;
          break;
        }
        if (trianglesIntersect(t, s, index, pos, minX, minY, minZ, maxX, maxY, maxZ)) {
          selfIntersections++;
        }
      }
    }
  } else if (large.length > MAX_LARGE_SELF_TRIS) {
    selfIntersectionLimited = true;
  }

  report(0.62, 'Тонкие места…');

  // ---- Тонкие стенки (эвристика по нормалям) ----
  const normals = buildVertexNormals(pos, index, triCount, vertexCount);
  let thinPlaces = 0;
  let thinSamples = 0;
  let minThickness = null;
  const maxDist = minWall;
  const epsRay = Math.max(diag * 1e-5, 1e-6);
  const stride = Math.max(1, Math.floor(vertexCount / MAX_THIN_SAMPLES));
  const largeLimitForRays = large.length <= 2048 ? large : [];
  const nearEdge = 1e-7;

  const testTriAt = (tri, ox, oy, oz, dx, dy, dz, best) => {
    const ia = index[tri * 3];
    const ib = index[tri * 3 + 1];
    const ic = index[tri * 3 + 2];
    const fa = ia * 3, fb = ib * 3, fc = ic * 3;
    const hit = rayTriIntersect(
      ox, oy, oz, dx, dy, dz,
      pos[fa], pos[fa + 1], pos[fa + 2],
      pos[fb], pos[fb + 1], pos[fb + 2],
      pos[fc], pos[fc + 1], pos[fc + 2],
    );
    if (hit > epsRay * 2 && hit < best) return hit;
    return best;
  };

  for (let v = 0; v < vertexCount; v += stride) {
    const o = v * 3;
    const nxv = normals[o], nyv = normals[o + 1], nzv = normals[o + 2];
    if (Math.abs(nxv) + Math.abs(nyv) + Math.abs(nzv) < 1e-6) continue;
    // Луч идёт внутрь поверхности — противоположная стенка окажется на толщине.
    const dx = -nxv, dy = -nyv, dz = -nzv;
    const ox = pos[o] - nxv * epsRay;
    const oy = pos[o + 1] - nyv * epsRay;
    const oz = pos[o + 2] - nzv * epsRay;
    thinSamples++;

    let best = Infinity;
    // Сначала крупные треугольники.
    for (let li = 0; li < largeLimitForRays.length; li++) {
      const tri = largeLimitForRays[li];
      const a = index[tri * 3], b = index[tri * 3 + 1], c = index[tri * 3 + 2];
      if (a === v || b === v || c === v) continue;
      const hit = rayTriIntersect(
        ox, oy, oz, dx, dy, dz,
        pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2],
        pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2],
        pos[c * 3], pos[c * 3 + 1], pos[c * 3 + 2],
      );
      if (hit > epsRay * 2 && hit < best) best = hit;
    }

    // DDA по сетке ячеек.
    let ix = Math.floor((ox - originX) * invCell);
    let iy = Math.floor((oy - originY) * invCell);
    let iz = Math.floor((oz - originZ) * invCell);
    if (ix < 0) ix = 0; else if (ix >= nx) ix = nx - 1;
    if (iy < 0) iy = 0; else if (iy >= ny) iy = ny - 1;
    if (iz < 0) iz = 0; else if (iz >= nz) iz = nz - 1;

    let stepX = 0, stepY = 0, stepZ = 0;
    let tDeltaX = Infinity, tDeltaY = Infinity, tDeltaZ = Infinity;
    let tMaxX = Infinity, tMaxY = Infinity, tMaxZ = Infinity;
    if (dx > 1e-12) {
      stepX = 1;
      tDeltaX = cellSize / dx;
      tMaxX = (originX + (ix + 1) * cellSize - ox) / dx;
    } else if (dx < -1e-12) {
      stepX = -1;
      tDeltaX = -cellSize / dx;
      tMaxX = (originX + ix * cellSize - ox) / dx;
    }
    if (dy > 1e-12) {
      stepY = 1;
      tDeltaY = cellSize / dy;
      tMaxY = (originY + (iy + 1) * cellSize - oy) / dy;
    } else if (dy < -1e-12) {
      stepY = -1;
      tDeltaY = -cellSize / dy;
      tMaxY = (originY + iy * cellSize - oy) / dy;
    }
    if (dz > 1e-12) {
      stepZ = 1;
      tDeltaZ = cellSize / dz;
      tMaxZ = (originZ + (iz + 1) * cellSize - oz) / dz;
    } else if (dz < -1e-12) {
      stepZ = -1;
      tDeltaZ = -cellSize / dz;
      tMaxZ = (originZ + iz * cellSize - oz) / dz;
    }

    if (tMaxX < 0) tMaxX = 0;
    if (tMaxY < 0) tMaxY = 0;
    if (tMaxZ < 0) tMaxZ = 0;

    let steps = 0;
    while (steps++ < 256) {
      const list = cells.get(cellKey(ix, iy, iz));
      if (list) {
        for (let k = 0; k < list.length; k++) {
          const tri = list[k];
          const a = index[tri * 3], b = index[tri * 3 + 1], c = index[tri * 3 + 2];
          if (a === v || b === v || c === v) continue;
          best = testTriAt(tri, ox, oy, oz, dx, dy, dz, best);
        }
      }
      const tNext = Math.min(tMaxX, tMaxY, tMaxZ);
      if (tNext > maxDist) break;
      if (best <= tNext + nearEdge) break;
      if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
        ix += stepX;
        tMaxX += tDeltaX;
        if (ix < 0 || ix >= nx) break;
      } else if (tMaxY <= tMaxX && tMaxY <= tMaxZ) {
        iy += stepY;
        tMaxY += tDeltaY;
        if (iy < 0 || iy >= ny) break;
      } else {
        iz += stepZ;
        tMaxZ += tDeltaZ;
        if (iz < 0 || iz >= nz) break;
      }
    }

    if (best < minWall) {
      thinPlaces++;
      if (minThickness === null || best < minThickness) minThickness = best;
    }

    if (((v / stride) & 63) === 0) {
      report(0.62 + 0.36 * (v / vertexCount), 'Тонкие места…');
    }
  }

  const tolBed = Math.max(diag * 1e-4, 0.01);
  const bboxMinZ = minPY;
  const bboxMaxZ = maxPY;
  report(1, 'Готово');

  return {
    triangles: triCount,
    vertices: vertexCount,
    shells,
    minZ: bboxMinZ,
    maxZ: bboxMaxZ,
    height: bboxMaxZ - bboxMinZ,
    onBed: Math.abs(bboxMinZ) <= tolBed,
    selfIntersections,
    selfIntersectionLimited,
    thinPlaces,
    thinSamples,
    minThickness,
    thinThreshold: minWall,
    candidateTests,
    size: { x: maxPX - minPX, y: maxPY - minPY, z: maxPZ - minPZ },
    overhangArea,
    overhangRatio: totalSurfaceArea > 0 ? overhangArea / totalSurfaceArea : 0,
    overhangTriangles: Uint32Array.from(overhangList),
    overhangLimited,
    overhangThresholdDeg,
  };
}
