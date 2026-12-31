import { collectTransferables } from './mesh-transfer.js';

let worker = null;
let seq = 0;
const pending = new Map();

function makeAbortError(message) {
  const err = new Error(message || 'Операция отменена');
  err.name = 'AbortError';
  return err;
}

function failAll(message) {
  for (const [, entry] of pending) {
    try {
      entry.reject(makeAbortError(message));
    } catch {
      // ignore
    }
  }
  pending.clear();
}

function ensureWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./geometry.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (event) => {
    const msg = event.data || {};
    const entry = pending.get(msg.id);
    if (!entry) return;
    if (msg.type === 'progress') {
      if (entry.onProgress) {
        try {
          entry.onProgress(msg.progress, msg.label);
        } catch {
          // обработчик прогресса не должен ломать обмен
        }
      }
      return;
    }
    pending.delete(msg.id);
    if (entry.signal && entry.onAbort) {
      entry.signal.removeEventListener('abort', entry.onAbort);
    }
    if (msg.type === 'result') {
      entry.resolve(msg.result);
    } else {
      entry.reject(new Error(msg.message || 'Ошибка обработки в воркере'));
    }
  };
  worker.onerror = (event) => {
    const message = event && event.message ? event.message : 'Ошибка Web Worker';
    console.error('Geometry worker error', event);
    if (worker) {
      worker.terminate();
      worker = null;
    }
    failAll(message);
  };
  return worker;
}

/**
 * Асинхронно выполняет тяжёлую геометрическую операцию в Web Worker.
 * payload/result — структуры из mesh-transfer (типизированные массивы).
 */
export function callGeometryWorker(op, payload, { onProgress, signal } = {}) {
  if (signal && signal.aborted) return Promise.reject(makeAbortError());
  const w = ensureWorker();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const entry = { resolve, reject, onProgress, signal: signal || null, onAbort: null };
    if (signal) {
      entry.onAbort = () => {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(makeAbortError());
        // Вычисление в воркере не прерывается по сигналу — надёжнее
        // завершить воркер и пересоздать его при следующей операции.
        terminateGeometryWorker('Операция отменена');
      };
      signal.addEventListener('abort', entry.onAbort, { once: true });
    }
    pending.set(id, entry);
    const transfer = [...collectTransferables(payload)];
    w.postMessage({ id, op, payload }, transfer);
  });
}

/** Принудительно останавливает текущие задачи (например, отмена пакета). */
export function terminateGeometryWorker(message) {
  failAll(message);
  if (worker) {
    worker.terminate();
    worker = null;
  }
}
