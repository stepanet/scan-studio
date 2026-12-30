import * as THREE from 'three';

/**
 * Превращает BufferGeometry в простой объект с типизированными массивами —
 * его можно передать в Web Worker (и сохранить в IndexedDB).
 */
export function serializeGeometry(geometry) {
  if (!geometry) return null;
  const attrs = {};
  for (const name of ['position', 'normal', 'uv', 'color']) {
    const attr = geometry.getAttribute(name);
    if (!attr) continue;
    const array = attr.array && attr.array.slice ? attr.array.slice() : new Float32Array(attr.array);
    attrs[name] = {
      array,
      itemSize: attr.itemSize,
      normalized: !!attr.normalized,
    };
  }
  const index = geometry.getIndex();
  return {
    attrs,
    index: index ? { array: Uint32Array.from(index.array), itemSize: 1 } : null,
  };
}

/** Собирает BufferGeometry обратно из объекта serializeGeometry. */
export function deserializeGeometry(data) {
  if (!data || !data.attrs || !data.attrs.position) return null;
  const out = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(data.attrs)) {
    if (!a || !a.array) continue;
    out.setAttribute(name, new THREE.BufferAttribute(a.array, a.itemSize || 1, !!a.normalized));
  }
  if (data.index && data.index.array) {
    const idx = data.index.array instanceof Uint32Array
      ? data.index.array
      : Uint32Array.from(data.index.array);
    out.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  if (!out.getAttribute('normal')) out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/** Рекурсивно собирает уникальные ArrayBuffer'ы для transfer list. */
export function collectTransferables(value, out = new Set(), depth = 0) {
  if (!value || depth > 8) return out;
  if (value instanceof ArrayBuffer) {
    out.add(value);
    return out;
  }
  if (ArrayBuffer.isView(value)) {
    if (value.buffer instanceof ArrayBuffer) out.add(value.buffer);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectTransferables(item, out, depth + 1);
    return out;
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value)) collectTransferables(item, out, depth + 1);
  }
  return out;
}
