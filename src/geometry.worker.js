import * as THREE from 'three';
import * as G from './geometry.js';
import { analyzePrint } from './print-check.js';
import { serializeGeometry, deserializeGeometry, collectTransferables } from './mesh-transfer.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import { PLYExporter } from 'three/addons/exporters/PLYExporter.js';
import { build3MF } from './exporters.js';

/**
 * Сериализует геометрию и прикладывает к результату полный анализ
 * (здоровье сетки, метрики, контуры отверстий), чтобы главный поток
 * не делал повторные обходы всех треугольников.
 */
function geometryResult(res) {
  if (res && res.geometry) {
    res.analysis = G.analyzeGeometry(res.geometry);
    res.geometry = serializeGeometry(res.geometry);
  }
  return res;
}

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
    geometry: smoothed,
    removedTris,
    holesFilled,
    holesSkipped,
  };
}

async function runExport(geometry, opts) {
  const format = opts.format;
  if (format === '3mf') {
    const data = build3MF(geometry, opts.title || 'Scan Studio model');
    return { data, ext: '3mf', mime: 'model/3mf' };
  }
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
  if (format === 'stl') {
    const ascii = !!opts.ascii;
    const data = new STLExporter().parse(mesh, { binary: !ascii });
    return { data, ext: 'stl', mime: ascii ? 'text/plain' : 'model/stl' };
  }
  if (format === 'obj') {
    return { data: new OBJExporter().parse(mesh), ext: 'obj', mime: 'text/plain' };
  }
  if (format === 'ply') {
    const data = await new Promise((resolve) => {
      new PLYExporter().parse(mesh, resolve, { binary: true });
    });
    return { data, ext: 'ply', mime: 'application/octet-stream' };
  }
  throw new Error(`Неизвестный формат экспорта: ${format}`);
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
      return geometryResult({ geometry: welded });
    }
    case 'analyze': {
      report(0.1, 'Анализ модели…');
      const analysis = G.analyzeGeometry(geo());
      report(1, 'Готово');
      return { analysis };
    }
    case 'transform': {
      report(0.05, 'Трансформация…');
      const matrix = new THREE.Matrix4().fromArray(payload.options?.matrix || []);
      return geometryResult({ geometry: G.transformGeometry(geo(), matrix) });
    }
    case 'export': {
      report(0.05, 'Подготовка экспорта…');
      const res = await runExport(geo(), payload.options || {});
      report(1, 'Готово');
      return res;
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
      return geometryResult({ geometry: out });
    }
    case 'simplify': {
      const keepFraction = payload.options?.keepFraction ?? 0.5;
      report(0.08, 'Упрощение…');
      const out = await G.simplifyGeometry(geo(), keepFraction);
      report(1, 'Готово');
      return geometryResult({ geometry: out });
    }
    case 'repair': {
      const options = { ...(payload.options || {}) };
      const res = G.repairMesh(geo(), { ...options, onProgress: report });
      return geometryResult(res);
    }
    case 'autoFix': {
      const res = autoFixGeometry(geo(), report);
      return res.changed ? geometryResult(res) : res;
    }
    case 'crop': {
      const opts = payload.options || {};
      report(0.05, 'Обрезка…');
      const planeSpec = opts.plane || opts.axis || 'x';
      const planeValue = opts.plane ? undefined : (opts.value || 0);
      const res = G.cropByPlane(geo(), planeSpec, planeValue, opts.keepPositive !== false);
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
          const cap = G.capCutPlane(finalGeo, planeSpec, planeValue);
          if (cap.holesFilled > 0) {
            finalGeo.dispose();
            finalGeo = cap.geometry;
            out.capped = cap.holesFilled;
          } else {
            cap.geometry.dispose();
          }
        }
        out.geometry = finalGeo;
        geometryResult(out);
      }
      report(1, 'Готово');
      return out;
    }
    case 'smartOrient': {
      report(0.05, 'Подбор ориентации…');
      const res = G.computeSmartOrientation(geo(), { stability: !!payload.options?.stability });
      report(1, 'Готово');
      return {
        matrix: res.matrix.toArray(),
        size: { x: res.size.x, y: res.size.y, z: res.size.z },
        volumeBefore: res.volumeBefore,
        volumeAfter: res.volumeAfter,
        overhangRatio: res.overhangRatio ?? 0,
        stable: res.stable !== false,
        supportArea: res.supportArea ?? 0,
      };
    }
    case 'printCheck': {
      const opts = payload.options || {};
      const res = analyzePrint(geo(), {
        minWall: opts.minWall,
        overhangAngle: opts.overhangAngle,
        onProgress: report,
      });
      return res;
    }
    case 'split': {
      const opts = payload.options || {};
      report(0.05, 'Разрез на части…');
      const planeSpec = opts.plane || opts.axis || 'x';
      const planeValue = opts.plane ? undefined : (opts.value || 0);
      const res = G.splitByPlane(geo(), planeSpec, planeValue, { cap: opts.cap !== false });
      const out = {
        positive: null,
        negative: null,
        positiveTriangles: res.positive.keptTriangles,
        negativeTriangles: res.negative.keptTriangles,
      };
      if (res.positive.geometry) {
        out.positive = serializeGeometry(res.positive.geometry);
        out.positiveAnalysis = G.analyzeGeometry(res.positive.geometry);
        res.positive.geometry.dispose();
      }
      if (res.negative.geometry) {
        out.negative = serializeGeometry(res.negative.geometry);
        out.negativeAnalysis = G.analyzeGeometry(res.negative.geometry);
        res.negative.geometry.dispose();
      }
      report(1, 'Готово');
      return out;
    }
    case 'hollow': {
      const opts = payload.options || {};
      report(0.1, 'Построение полости…');
      const hollow = G.hollowGeometry(geo(), {
        thickness: opts.thickness ?? 2,
        drainHoles: opts.drainHoles ?? 1,
      });
      report(0.8, 'Пересчёт сетки…');
      const res = { ...hollow };
      geometryResult(res);
      report(1, 'Готово');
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
