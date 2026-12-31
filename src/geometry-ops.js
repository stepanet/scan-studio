import { serializeGeometry, deserializeGeometry } from './mesh-transfer.js';
import { callGeometryWorker } from './worker-client.js';

/**
 * Запускает геометрическую операцию в Web Worker, передаёт туда сериализованную
 * геометрию и восстанавливает результат. Прогресс и AbortSignal пробрасываются
 * в callbacks.
 */
export async function runGeometryOp(op, geometry, options = {}, callbacks = {}) {
  const payload = { geometry: serializeGeometry(geometry), options };
  const res = await callGeometryWorker(op, payload, callbacks);
  if (res && res.geometry) {
    res.geometry = deserializeGeometry(res.geometry);
  }
  return res;
}
