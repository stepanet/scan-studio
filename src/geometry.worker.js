import * as THREE from 'three';
import * as G from './geometry.js';
import { analyzePrint } from './print-check.js';
import { serializeGeometry, deserializeGeometry, collectTransferables } from './mesh-transfer.js';

const geometryResult = (res) => {
  if (res && res.geometry) res.geometry = serializeGeometry(res.geometry);
  return res;
};

function autoFixGeometry(geometry, report) {
  const temps = [];
  let working = geometry;
  let removedTris = 0;
  let holesFilled = 0;
  let holesSkipped = 0;

  report(0.08, 'Удаление шума…');
  const cleanRes = G.removeSmallComponents(working, 1);
  if (cleanRes.removedTriangles > 0) {
    working = cleanRes.geometry;
    temps.push(working);
    removedTris = cleanRes.removedTriangles;
  } else {
    cleanRes.geometry.dispose();
  }

  report(0.4, 'Закрытие отверстий…');
  const fillRes = G.fillHoles(working, 500, true);
  if (fillRes.holesFilled > 0) {
    working = fillRes.geometry;
    temps.push(working);
    holesFilled = fillRes.holesFilled;
    holesSkipped = fillRes.holesSkipped;
  } else {
    holesSkipped = fillRes.holesSkipped;
    fillRes.geometry.dispose();
  }

  if (!removedTris && !holesFilled) {
    for (const g of temps) g.dispose();
    report(1, 'Готово');
    return { changed: false, removedTris, holesFilled, holesSkipped };
  }

  report(0.78, 'Сглаживание…');
  const smoothed = G.laplacianSmooth(working, 1, 0.3);
  for (const g of temps) g.dispose();
  report(1, 'Готово');
  return {
    changed: true,
    geometry: serializeGeometry(smoothed),
    removedTris,
    holesFilled,
    holesSkipped,
  };
}

async function runOp(op, payload, report) {
  const geo = () => deserializeGeometry(payload.geometry);
  switch (op) {
    case 'weld': {
      const raw = geo();
      if (!raw) throw new Error('Некорректная геометрия');
      const diag = G.boundingDiagonal(raw) || 1;
      report(0.1, 'Склейка вершин…');
      const welded = G.weldGeometry(raw, diag * 1e-6);
      report(1, 'Готово');
      return { geometry: serializeGeometry(welded) };
    }
    case 'clean': {
      report(0.05, 'Поиск мелких фрагментов…');
      const res = geometryResult(G.removeSmallComponents(geo(), payload.options?.thresholdPct ?? 1));
      report(1, 'Готово');
      return res;
    }
    case 'fillHoles': {
      report(0.05, 'Поиск отверстий…');
      const res = geometryResult(G.fillHoles(geo(), payload.options?.maxEdges ?? 500, payload.options?.smoothPatch !== false));
      report(1, 'Готово');
      return res;
    }
    case 'fillSingleHole': {
      report(0.05, 'Поиск отверстия…');
      const center = new THREE.Vector3().fromArray(payload.options?.targetCenter || [0, 0, 0]);
      const res = geometryResult(G.fillSingleHole(geo(), center, payload.options?.smoothPatch !== false));
      report(1, 'Готово');
      return res;
    }
    case 'smooth': {
      const opts = payload.options || {};
      const iterations = Math.max(1, opts.iterations || 1);
      report(0.05, 'Сглаживание…');
      const out = G.laplacianSmooth(geo(), iterations, opts.strength ?? 0.5);
      report(1, 'Готово');
      return { geometry: serializeGeometry(out) };
    }
    case 'simplify': {
      const keepFraction = payload.options?.keepFraction ?? 0.5;
      report(0.08, 'Упрощение…');
      const out = await G.simplifyGeometry(geo(), keepFraction);
      report(1, 'Готово');
      return { geometry: serializeGeometry(out) };
    }
    case 'repair': {
      const options = { ...(payload.options || {}) };
      const res = G.repairMesh(geo(), { ...options, onProgress: report });
      return geometryResult(res);
    }
    case 'autoFix': {
      const res = autoFixGeometry(geo(), report);
      return res;
    }
    case 'crop': {
      const opts = payload.options || {};
      report(0.05, 'Обрезка…');
      const res = G.cropByPlane(geo(), opts.axis || 'x', opts.value || 0, opts.keepPositive !== false);
      report(0.75, 'Обработка среза…');
      const out = {
        keptTriangles: res.keptTriangles,
        removedTriangles: res.removedTriangles,
        totalTriangles: res.totalTriangles,
        geometry: null,
        capped: 0,
      };
      if (res.geometry) {
        let finalGeo = res.geometry;
        if (opts.cap) {
          const cap = G.capCutPlane(finalGeo, opts.axis || 'x', opts.value || 0);
          if (cap.holesFilled > 0) {
            finalGeo.dispose();
            finalGeo = cap.geometry;
            out.capped = cap.holesFilled;
          } else {
            cap.geometry.dispose();
          }
        }
        out.geometry = serializeGeometry(finalGeo);
      }
      report(1, 'Готово');
      return out;
    }
    case 'smartOrient': {
      report(0.05, 'Подбор ориентации…');
      const res = G.computeSmartOrientation(geo());
      report(1, 'Готово');
      return {
        matrix: res.matrix.toArray(),
        size: { x: res.size.x, y: res.size.y, z: res.size.z },
        volumeBefore: res.volumeBefore,
        volumeAfter: res.volumeAfter,
      };
    }
    case 'printCheck': {
      const opts = payload.options || {};
      const res = analyzePrint(geo(), {
        minWall: opts.minWall,
        onProgress: report,
      });
      return res;
    }
    default:
      throw new Error(`Неизвестная операция: ${op}`);
  }
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  const { id, op, payload } = msg;
  const report = (fraction, label) => {
    self.postMessage({ id, type: 'progress', progress: fraction, label: label || '' });
  };
  try {
    const result = await runOp(op, payload || {}, report);
    const transfer = [...collectTransferables(result)];
    self.postMessage({ id, type: 'result', result }, transfer);
  } catch (err) {
    self.postMessage({
      id,
      type: 'error',
      message: err && err.message ? err.message : String(err),
    });
  }
};
