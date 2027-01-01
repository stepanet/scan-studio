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


const TYPED_ARRAYS = {
  Float32Array,
  Float64Array,
  Uint32Array,
  Uint16Array,
  Uint8Array,
  Int32Array,
  Int16Array,
  Int8Array,
};

/** Компактное бинарное представление геометрии для проектов .scanproj. */
export function encodeGeometryBinary(geometry) {
  const data = serializeGeometry(geometry);
  if (!data || !data.attrs || !data.attrs.position) throw new Error('Нет геометрии для сохранения');
  const encoder = new TextEncoder();
  const header = { attrs: {}, index: null };
  const chunks = [];
  for (const [name, attr] of Object.entries(data.attrs)) {
    const array = attr.array;
    header.attrs[name] = {
      itemSize: attr.itemSize || 1,
      normalized: !!attr.normalized,
      type: array.constructor.name,
      byteLength: array.byteLength,
    };
    chunks.push(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
  }
  if (data.index && data.index.array) {
    const arr = data.index.array;
    header.index = { type: arr.constructor.name, byteLength: arr.byteLength };
    chunks.push(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength));
  }
  const headerBytes = encoder.encode(JSON.stringify(header));
  let total = 4 + headerBytes.length;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  new DataView(out.buffer).setUint32(0, headerBytes.length, true);
  out.set(headerBytes, 4);
  let offset = 4 + headerBytes.length;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

export function decodeGeometryBinary(bytes) {
  const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (src.byteLength < 4) throw new Error('Повреждённые данные геометрии');
  const view = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const headerLen = view.getUint32(0, true);
  if (4 + headerLen > src.byteLength) throw new Error('Повреждённые данные геометрии');
  const header = JSON.parse(new TextDecoder().decode(src.subarray(4, 4 + headerLen)));
  let offset = 4 + headerLen;
  const readArray = (info) => {
    const Ctor = TYPED_ARRAYS[info.type] || Float32Array;
    if (offset + info.byteLength > src.byteLength) throw new Error('Повреждённые данные геометрии');
    const out = new Ctor(info.byteLength / Ctor.BYTES_PER_ELEMENT);
    new Uint8Array(out.buffer).set(src.subarray(offset, offset + info.byteLength));
    offset += info.byteLength;
    return out;
  };
  const attrs = {};
  for (const [name, info] of Object.entries(header.attrs || {})) {
    attrs[name] = {
      array: readArray(info),
      itemSize: info.itemSize,
      normalized: !!info.normalized,
    };
  }
  let index = null;
  if (header.index) {
    index = { array: readArray(header.index), itemSize: 1 };
  }
  const geo = deserializeGeometry({ attrs, index });
  if (!geo) throw new Error('Повреждённые данные геометрии');
  return geo;
}
