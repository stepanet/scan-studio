// Сборка ZIP и 3MF прямо в браузере, без внешних зависимостей.

const textEncoder = new TextEncoder();

function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data === 'string') return textEncoder.encode(data);
  throw new Error('Неподдерживаемый тип данных для ZIP');
}

let crcTable = null;
function getCrcTable() {
  if (crcTable) return crcTable;
  crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  return crcTable;
}

function crc32(bytes) {
  const table = getCrcTable();
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Создаёт ZIP-архив (метод store, без сжатия) из [{ name, data }].
 * data: строка, ArrayBuffer, TypedArray или DataView.
 */
export function makeZip(entries) {
  const records = entries.map(({ name, data }) => {
    const nameBytes = textEncoder.encode(name);
    const dataBytes = toBytes(data);
    return { nameBytes, dataBytes, crc: crc32(dataBytes) };
  });

  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const dosDate = ((Math.max(1980, now.getFullYear()) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const rec of records) {
    const local = new Uint8Array(30 + rec.nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 имена
    lv.setUint16(8, 0, true); // store
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, rec.crc, true);
    lv.setUint32(18, rec.dataBytes.length, true);
    lv.setUint32(22, rec.dataBytes.length, true);
    lv.setUint16(26, rec.nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(rec.nameBytes, 30);

    const central = new Uint8Array(46 + rec.nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, rec.crc, true);
    cv.setUint32(20, rec.dataBytes.length, true);
    cv.setUint32(24, rec.dataBytes.length, true);
    cv.setUint16(28, rec.nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(rec.nameBytes, 46);

    localParts.push(local, rec.dataBytes);
    centralParts.push(central);
    offset += local.length + rec.dataBytes.length;
  }

  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, records.length, true);
  ev.setUint16(10, records.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of localParts) {
    out.set(part, pos);
    pos += part.length;
  }
  for (const part of centralParts) {
    out.set(part, pos);
    pos += part.length;
  }
  out.set(eocd, pos);
  return out;
}

/** Читает ZIP, созданный makeZip (метод store, без сжатия). */
export function readZipEntries(data) {
  const bytes = toBytes(data);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const out = new Map();
  let offset = 0;
  while (offset + 4 <= bytes.byteLength && view.getUint32(offset, true) === 0x04034b50) {
    if (offset + 30 > bytes.byteLength) break;
    const method = view.getUint16(offset + 8, true);
    const size = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    if (method !== 0) throw new Error('ZIP с сжатием не поддерживается');
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    if (dataStart + size > bytes.byteLength) throw new Error('Повреждённый ZIP');
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
    out.set(name, bytes.subarray(dataStart, dataStart + size));
    offset = dataStart + size;
  }
  if (!out.size) throw new Error('ZIP пуст или повреждён');
  return out;
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatCoord(v) {
  if (!Number.isFinite(v)) return '0';
  const r = Math.round(v * 1e5) / 1e5;
  return Object.is(r, -0) ? '0' : String(r);
}

/** Создаёт 3MF (OPC ZIP) из BufferGeometry с единицами «миллиметр». */
export function build3MF(geometry, title = 'Scan Studio model') {
  const pos = geometry.getAttribute('position');
  if (!pos) throw new Error('В модели нет вершин');
  const index = geometry.getIndex();
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
  const vertexLines = [];
  const triLines = [];

  if (index) {
    const remap = new Int32Array(pos.count).fill(-1);
    let count = 0;
    for (let t = 0; t < triCount; t++) {
      const a = index.getX(t * 3);
      const b = index.getX(t * 3 + 1);
      const c = index.getX(t * 3 + 2);
      for (const vi of [a, b, c]) {
        if (remap[vi] === -1) {
          remap[vi] = count++;
          vertexLines.push(
            `<vertex x="${formatCoord(pos.getX(vi))}" y="${formatCoord(pos.getY(vi))}" z="${formatCoord(pos.getZ(vi))}"/>`,
          );
        }
      }
      triLines.push(`<triangle v1="${remap[a]}" v2="${remap[b]}" v3="${remap[c]}"/>`);
    }
  } else {
    for (let t = 0; t < triCount; t++) {
      for (let k = 0; k < 3; k++) {
        const vi = t * 3 + k;
        vertexLines.push(
          `<vertex x="${formatCoord(pos.getX(vi))}" y="${formatCoord(pos.getY(vi))}" z="${formatCoord(pos.getZ(vi))}"/>`,
        );
      }
      triLines.push(`<triangle v1="${t * 3}" v2="${t * 3 + 1}" v3="${t * 3 + 2}"/>`);
    }
  }

  const modelXml =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<model unit="millimeter" xml:lang="ru-RU" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n' +
    ' <metadata name="Application">Scan Studio</metadata>\n' +
    ` <metadata name="Title">${escapeXml(title)}</metadata>\n` +
    ' <resources>\n' +
    `  <object id="1" type="model" name="${escapeXml(title)}">\n` +
    '   <mesh>\n' +
    '    <vertices>\n' +
    vertexLines.join('\n') +
    '\n    </vertices>\n' +
    '    <triangles>\n' +
    triLines.join('\n') +
    '\n    </triangles>\n' +
    '   </mesh>\n' +
    '  </object>\n' +
    ' </resources>\n' +
    ' <build>\n' +
    '  <item objectid="1"/>\n' +
    ' </build>\n' +
    '</model>\n';

  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n' +
    ' <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n' +
    ' <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>\n' +
    '</Types>\n';

  const rels =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n' +
    ' <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>\n' +
    '</Relationships>\n';

  return makeZip([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rels },
    { name: '3D/3dmodel.model', data: modelXml },
  ]);
}
