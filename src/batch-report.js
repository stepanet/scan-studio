// Формирование строк и CSV-отчёта пакетной обработки.

export function csvCell(value) {
  const s = value === null || value === undefined ? '' : String(value);
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvNumber(n, digits = 2) {
  if (!Number.isFinite(n)) return '';
  return String(n.toFixed(digits)).replace('.', ',');
}

/**
 * Строка отчёта по элементу пакета. Использует готовый анализ из воркера
 * (item.analysis), не пересчитывая геометрию на главном потоке.
 */
export function batchReportRow(item, savedName, statusText, density = 1.24) {
  const geo = item.geometry;
  const info = geo ? item.analysis?.info || null : null;
  const metrics = geo ? item.analysis?.metrics || { area: 0, volume: 0 } : { area: 0, volume: 0 };
  const closed = !!(info && info.triangles > 0 && info.boundaryEdges === 0 && info.holes === 0);
  const mass = closed ? (metrics.volume / 1000) * density : null;
  return [
    item.name,
    item.format,
    savedName,
    item.originalTris,
    info ? info.triangles : item.finalTris,
    info ? info.holes : '',
    info ? info.nonManifoldEdges : '',
    csvNumber(metrics.area, 2),
    closed ? csvNumber(metrics.volume, 2) : '',
    mass !== null ? csvNumber(mass, 2) : '',
    closed ? 'да' : 'нет',
    statusText || 'ок',
  ];
}

export function buildBatchReportCsv(rows) {
  const header = [
    'Файл',
    'Формат',
    'Сохранённый файл',
    'Треугольники было',
    'Треугольники стало',
    'Отверстия',
    'Неманифолдные рёбра',
    'Площадь, мм²',
    'Объём, мм³',
    'Масса, г',
    'Замкнута',
    'Статус',
  ];
  const lines = [header.map(csvCell).join(';')];
  for (const row of rows) lines.push(row.map(csvCell).join(';'));
  return `\ufeff${lines.join('\r\n')}\r\n`;
}
