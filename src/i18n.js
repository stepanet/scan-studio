// Лёгкая локализация интерфейса RU/EN без перезагрузки страницы.
// Статические и динамические текстовые узлы переводятся по словарю;
// исходные строки запоминаются, чтобы можно было вернуться на русский.

const STORAGE_KEY = 'scan-studio-lang';

const EN = {
  'Scan Studio — обработка 3D-сканов': 'Scan Studio — 3D scan processing',
  'Scan Studio — помощь и возможности': 'Scan Studio — help and features',
  'Файл не загружен': 'No file loaded',
  'Установить': 'Install',
  'Установить приложение для работы офлайн': 'Install the app to work offline',
  'Помощь': 'Help',
  'Руководство и подсказки': 'Guide and tips',
  'Горячие клавиши': 'Keyboard shortcuts',
  'Горячие клавиши (?)': 'Keyboard shortcuts (?)',
  'Снимок PNG': 'PNG snapshot',
  'Снимок PNG 2×': 'PNG snapshot 2×',
  'Сохранить снимок модели в PNG': 'Save a PNG snapshot of the model',
  'Сброс страницы': 'Reset page',
  'Сбросить страницу к начальному состоянию: модель, параметры и сохранённую сессию': 'Reset the page to its initial state: model, settings and saved session',
  'Открыть скан': 'Open scan',
  'Пакетный режим': 'Batch mode',
  'Очистить': 'Clear',
  'Файлов: 0': 'Files: 0',
  'Формат экспорта пакета': 'Batch export format',
  'Исправить, облегчить и скачать ZIP': 'Fix, optimize and download ZIP',
  'Исправить и облегчить': 'Fix and optimize',
  'Скачать ZIP': 'Download ZIP',
  'Обработка…': 'Processing…',
  'Отмена': 'Cancel',
  'Одна кнопка запускает для каждого файла «Исправить скан», «Облегчить для веба» (~100 тыс. тр.) и экспорт. Все файлы и отчёт': 'One click runs “Fix scan”, “Optimize for web” (~100k tris) and export for every file. All files and the report',
  '(треугольники, отверстия, площадь, объём, масса) сохраняются одним ZIP. Кодировка STL берётся из панели «Экспорт». Обработка идёт в фоновом Web Worker — интерфейс не подвисает, прогресс виден ниже, а кнопка «Отмена» останавливает пакет.': '(triangles, holes, area, volume, mass) are saved in one ZIP. STL encoding comes from the Export panel. Processing runs in a background Web Worker — the UI stays responsive, progress is shown below, and Cancel stops the batch.',
  'Модель': 'Model',
  'Треугольников': 'Triangles',
  'Вершин': 'Vertices',
  'Габариты': 'Dimensions',
  'Габариты,': 'Dimensions,',
  'Площадь': 'Area',
  'Объём': 'Volume',
  'Масса': 'Mass',
  'Формат': 'Format',
  'Материал': 'Material',
  'PLA — 1,24 г/см³': 'PLA — 1.24 g/cm³',
  'PETG — 1,27 г/см³': 'PETG — 1.27 g/cm³',
  'ABS — 1,04 г/см³': 'ABS — 1.04 g/cm³',
  'TPU — 1,21 г/см³': 'TPU — 1.21 g/cm³',
  'Нейлон — 1,14 г/см³': 'Nylon — 1.14 g/cm³',
  'Фотополимер — 1,10 г/см³': 'Photopolymer — 1.10 g/cm³',
  'Дерево — 0,65 г/см³': 'Wood — 0.65 g/cm³',
  'Плотность, г/см³': 'Density, g/cm³',
  'Единицы отображения': 'Display units',
  'Миллиметры (мм)': 'Millimeters (mm)',
  'Сантиметры (см)': 'Centimeters (cm)',
  'Дюймы (in)': 'Inches (in)',
  'Площадь считается всегда; объём и масса — для замкнутой модели. Плотность можно изменить вручную.': 'Area is always calculated; volume and mass require a closed model. Density can be edited manually.',
  'Габариты и измерения показываются в мм; геометрия и экспорт считаются в мм.': 'Dimensions and measurements are shown in mm; geometry and export are always in mm.',
  'Состояние модели': 'Model health',
  'Загрузите модель': 'Load a model',
  'Частей': 'Parts',
  'Отверстий': 'Holes',
  'Неманифолдных рёбер': 'Non-manifold edges',
  'Подсвечивать дырки': 'Highlight holes',
  'Кликните по подписи «Дырка N» на модели, чтобы приблизиться к отверстию и зашить только его.': 'Click the “Hole N” label on the model to zoom in and patch just that hole.',
  'Проверка печати': 'Print check',
  'Мин. толщина стенки, мм': 'Min. wall thickness, mm',
  'Стол X, мм': 'Bed X, mm',
  'Стол Y, мм': 'Bed Y, mm',
  'Стол Z, мм': 'Bed Z, mm',
  'Угол нависания, °': 'Overhang angle, °',
  'Проверить печать': 'Check for printing',
  'Оболочек': 'Shells',
  'Минимальный Z': 'Min Z',
  'Самопересечения': 'Self-intersections',
  'Тонкие места': 'Thin spots',
  'Нависания': 'Overhangs',
  'Показывать нависания цветом на модели': 'Show overhangs in color on the model',
  'Эвристика: число оболочек, минимальный Z (модель на столе), самопересечения, тонкие стенки и нависания (грани, смотрящие вниз круче заданного угла). Проверка ориентировочная — перед печатью посмотрите модель в слайсере.': 'Heuristics: shell count, min Z (model on bed), self-intersections, thin walls and overhangs (faces pointing down steeper than the threshold). This check is approximate — inspect the model in your slicer before printing.',
  'Просмотр': 'View',
  'Каркас (wireframe)': 'Wireframe',
  'Сетка': 'Grid',
  'Камера': 'Camera',
  'Спереди': 'Front',
  'Сверху': 'Top',
  'Изометрия': 'Isometric',
  'Перспектива': 'Perspective',
  'Ортография': 'Orthographic',
  'Показать целиком': 'Fit to view',
  'Быстрые действия': 'Quick actions',
  'Исправить скан': 'Fix scan',
  'Убрать мелкий шум, закрыть дырки и слегка сгладить — одним нажатием. Отменяется целиком.': 'Remove small noise, patch holes and gently smooth — in one click. Fully undoable.',
  'Починить всё': 'Repair everything',
  'Удалить дубликаты и вырожденные грани, вылечить неманифолдные рёбра, выровнять нормали и развернуть инвертированные оболочки, убрать мелкий шум и зашить дырки.': 'Remove duplicate and degenerate faces, fix non-manifold edges, orient normals, flip inverted shells, remove small noise and patch holes.',
  'Облегчить для веба (~100 тыс.)': 'Optimize for web (~100k)',
  'Обработка': 'Processing',
  'Удалить шум': 'Remove noise',
  'Отбрасывает мелкие несвязанные фрагменты.': 'Discards small disconnected fragments.',
  'Порог, % от крупнейшей части': 'Threshold, % of largest part',
  'Закрыть дырки': 'Close holes',
  'Зашивает отверстия треугольниками по их границе.': 'Patches holes with triangles along their boundary.',
  'Макс. рёбер в контуре': 'Max edges per loop',
  'Сглаживать заплату': 'Smooth patch',
  'Сглаживание': 'Smoothing',
  'Итераций:': 'Iterations:',
  'Сила:': 'Strength:',
  'Сгладить': 'Smooth',
  'Упрощение': 'Simplification',
  'Оставить треугольников:': 'Keep triangles:',
  'Упростить': 'Simplify',
  'Отменить': 'Undo',
  'Повторить': 'Redo',
  'Сброс': 'Reset',
  'Кисть-ластик': 'Eraser brush',
  'Режим кисти': 'Brush mode',
  'Радиус:': 'Radius:',
  '% диагонали': '% of diagonal',
  'Зажмите ЛКМ и проведите по лишнему участку — при отпускании он удалится. Вращение — правой кнопкой или колесом.': 'Hold the left mouse button and drag over unwanted geometry — it is removed on release. Rotate with the right button or wheel.',
  'Разрез плоскостью': 'Plane cut',
  'Показать плоскость разреза': 'Show cut plane',
  'Положение плоскости:': 'Plane position:',
  'Стрелка на плоскости указывает «эту часть» — сторону, с которой плоскость оставляет модель.': 'The arrow shows the “this part” side — the side kept by the plane.',
  'Наклон плоскости, °': 'Plane tilt, °',
  'Наклон плоскости вокруг X': 'Plane tilt around X',
  'Наклон плоскости вокруг Y': 'Plane tilt around Y',
  'Наклон плоскости вокруг Z': 'Plane tilt around Z',
  'X / Y / Z задают базовую ось; поля углов наклоняют плоскость в любую сторону. Повторный клик по оси сбрасывает наклон.': 'X / Y / Z set the base axis; angle fields tilt the plane in any direction. Clicking an axis again resets the tilt.',
  'Зашивать срез плоской крышкой': 'Cap the cut with a flat lid',
  'Оставить эту часть': 'Keep this part',
  'Удалить эту часть': 'Remove this part',
  'Разрезать на 2 части (ZIP)': 'Split into 2 parts (ZIP)',
  'Обе части с зашитыми срезами сохранятся в один ZIP — удобно, если модель не помещается на столе.': 'Both capped parts are saved in one ZIP — handy if the model does not fit the print bed.',
  'Полость и дренаж': 'Hollowing and drainage',
  'Толщина стенки, мм': 'Wall thickness, mm',
  'Дренажных отверстий': 'Drain holes',
  'Сделать полой': 'Make hollow',
  'Строит внутреннюю оболочку со смещением вдоль нормалей и вырезает дренажные отверстия в нижней части. Эвристика: для печати проверьте модель в слайсере (толщина стенки, самопересечения).': 'Builds an inner shell offset along normals and cuts drain holes at the bottom. Heuristic: verify wall thickness and self-intersections in your slicer before printing.',
  'Измерения': 'Measurements',
  'Режим измерения': 'Measure mode',
  'Тип измерения': 'Measurement type',
  'Расстояние (2 точки)': 'Distance (2 points)',
  'Угол (3 точки)': 'Angle (3 points)',
  'Диаметр / радиус (2 точки)': 'Diameter / radius (2 points)',
  'Толщина стенки (1 клик)': 'Wall thickness (1 click)',
  'Включите режим измерения и кликните две точки на модели.': 'Enable measure mode and click two points on the model.',
  'Экспорт CSV': 'Export CSV',
  'Очистить измерения': 'Clear measurements',
  'Масштаб по измерению': 'Scale by measurement',
  'Реальный размер,': 'Real size,',
  'Применить': 'Apply',
  'Укажите реальный размер выбранного отрезка — модель пропорционально масштабируется, объём и масса пересчитаются.': 'Enter the real length of the selected segment — the model scales proportionally and volume and mass are recalculated.',
  'Трансформация': 'Transform',
  'Поставить ровно': 'Stand flat',
  'Учитывать центр масс и нависания': 'Consider center of mass and overhangs',
  'Найдёт устойчивую плоскую грань с учётом центра масс и площади нависаний (или самую крупную, если галочка снята); для моделей без выраженной плоскости выровняет по минимальному описанному боксу.': 'Finds a stable flat face considering center of mass and overhang area (or the largest face if unchecked); models without a clear flat face are aligned to the minimum bounding box.',
  'X · ширина': 'X · width',
  'Y · высота': 'Y · height',
  'Z · глубина': 'Z · depth',
  'Сохранять пропорции': 'Keep proportions',
  'Применить размер': 'Apply size',
  'Задайте реальный размер скана, например высоту 120 мм — остальные габариты пересчитаются. Для точной калибровки можно использовать измерение.': 'Set a real scan dimension, e.g. height 120 mm — the other dimensions are recalculated. Use a measurement for precise calibration.',
  'Поворот': 'Rotation',
  'Ручной поворот': 'Manual rotate',
  'Включите и тяните модель левой кнопкой мыши в любую сторону — она повернётся вокруг своего центра. Правая кнопка — вращение камеры, колесо — масштаб.': 'Enable and drag the model with the left mouse button in any direction — it rotates around its center. Right button rotates the camera, wheel zooms.',
  'Сдвиг,': 'Move,',
  'Сдвинуть': 'Move',
  'В центр': 'Center',
  'На пол (Y=0)': 'To floor (Y=0)',
  'Равномерный масштаб ×': 'Uniform scale ×',
  'Например, 0.1 — уменьшить в 10 раз, 25.4 — перевести дюймы в мм.': 'For example, 0.1 shrinks 10×, 25.4 converts inches to mm.',
  'Единицы файла → мм': 'File units → mm',
  'Миллиметры': 'Millimeters',
  'Сантиметры (×10)': 'Centimeters (×10)',
  'Метры (×1000)': 'Meters (×1000)',
  'Дюймы (×25.4)': 'Inches (×25.4)',
  'Пересчитать': 'Convert',
  'Если сканер сохранил координаты не в миллиметрах, пересчитайте их в мм — экспорт и печать будут в правильном размере.': 'If the scanner saved coordinates in other units, convert them to mm — export and printing will use the correct size.',
  'Экспорт': 'Export',
  'Кодировка STL': 'STL encoding',
  'Бинарный (компактный)': 'Binary (compact)',
  'ASCII (текстовый)': 'ASCII (text)',
  'PNG с прозрачным фоном': 'PNG with transparent background',
  'Цвет фона снимка': 'Snapshot background color',
  'PNG в 2×': 'PNG at 2×',
  'Проект .scanproj': 'Project .scanproj',
  'Открыть проект': 'Open project',
  'Сохранить модель, оригинал и измерения в .scanproj': 'Save model, original and measurements to .scanproj',
  'Открыть проект .scanproj': 'Open .scanproj project',
  'Для прозрачного PNG сетка и подсветка отверстий скрываются. Цвет фона применяется к непрозрачным снимкам. Проект .scanproj хранит модель, оригинал, настройки и измерения. Автосохранение сессии — в IndexedDB браузера.': 'For transparent PNG the grid and hole highlights are hidden. Background color applies to opaque snapshots. A .scanproj project stores the model, original, settings and measurements. Session autosave uses browser IndexedDB.',
  'Автосохранение включено: модель восстановится после перезагрузки.': 'Autosave is on: the model will be restored after reload.',
  'Дырка': 'Hole',
  'Зашить только эту': 'Patch this hole only',
  'Вся модель': 'Whole model',
  'Стало': 'After',
  'Было': 'Before',
  'удерживайте': 'hold',
  'Перетащите 3D-скан сюда': 'Drop a 3D scan here',
  'STL, OBJ, PLY, GLB, 3MF, проект .scanproj · несколько файлов сразу — пакетная обработка · всё локально в браузере': 'STL, OBJ, PLY, GLB, 3MF, .scanproj project · drop several files for batch processing · all local in your browser',
  'Выбрать файл': 'Choose file',
  'Обработка…': 'Processing…',
  'Светлая / тёмная тема': 'Light / dark theme',
  'Переключить светлую и тёмную тему': 'Toggle light and dark theme',
  'Закрыть': 'Close',
  'Остановить операцию': 'Cancel operation',
  'Снимок PNG сохранён': 'PNG snapshot saved',
  'Понятно': 'Got it',
  'Горячие клавиши': 'Keyboard shortcuts',
  'Показать модель целиком': 'Fit model to view',
  'Режим измерения': 'Measure mode',
  'Ручной поворот модели': 'Manual model rotation',
  'Каркасный режим': 'Wireframe mode',
  'Отменить действие': 'Undo',
  'Повторить действие': 'Redo',
  'Отменить последнее действие': 'Undo last action',
  'Удерживайте — показать исходную модель': 'Hold to show the original model',
  'Удерживайте — показать «Было»': 'Hold to show “Before”',
  'Выйти из режима / закрыть подсказку': 'Exit mode / close dialog',
  'Выйти из режима инструмента или сравнения': 'Exit tool mode or comparison',
  'Открыть этот список': 'Open this list',
  'Светлая / тёмная тема': 'Light / dark theme',
  'Сбросить страницу?': 'Reset page?',
  'Будут удалены загруженная модель, история изменений, измерения, пакет, все параметры и сохранённая сессия в браузере. Страница вернётся в начальное состояние.': 'The loaded model, undo history, measurements, batch, all settings and the saved browser session will be deleted. The page returns to its initial state.',
  'Сбросить всё': 'Reset everything',
  'Доступна новая версия Scan Studio': 'A new version of Scan Studio is available',
  'Обновить': 'Update',
};

// Короткие шаблоны для динамических строк и единиц измерения.
const PATTERNS = [
  [/^Загружено: /, 'Loaded: '],
  [/^Файл /, 'File '],
  [/^Проект сохранён: /, 'Project saved: '],
  [/^Проект открыт: /, 'Project opened: '],
  [/^Снимок PNG /, 'PNG snapshot '],
  [/^Треугольников: /, 'Triangles: '],
  [/^Сессия восстановлена из браузера$/, 'Session restored from browser'],
  [/^Изменения сброшены$/, 'Changes discarded'],
  [/^Страница сброшена к начальному состоянию$/, 'Page reset to initial state'],
  [/^Проверка печати завершена$/, 'Print check complete'],
  [/^Нет измерений для экспорта$/, 'No measurements to export'],
  [/^Измерения сохранены: /, 'Measurements saved: '],
  [/^Полость готова: /, 'Hollowing complete: '],
  [/^Поставлено ровно: /, 'Standing flat: '],
  [/^Модель уже стоит ровно$/, 'Model is already flat'],
  [/^Отменено$/, 'Cancelled'],
  [/^Операция отменена$/, 'Operation cancelled'],
  [/^Готово$/, 'Done'],
  [/^Файлов: /, 'Files: '],
  [/^Осталось /, 'Remaining '],
  [/^Точка A поставлена/, 'Point A placed'],
  [/^Кликните первую точку/, 'Click the first point'],
  [/^Кликните две точки/, 'Click two points'],
  [/^Кликните три точки/, 'Click three points'],
  [/^Поставлено точек: /, 'Points placed: '],
  [/^Толщина стенки: /, 'Wall thickness: '],
  [/^Нависания круче /, 'Overhangs steeper than '],
  [/^Наклонная плоскость \(наклон /, 'Tilted plane (tilt '],
  [/^Наклонный разрез: /, 'Tilted cut: '],
  [/^Модель не помещается на стол /, 'Model does not fit the bed '],
  [/^Модель помещается на стол /, 'Model fits the bed '],
  [/^Модель стоит на столе /, 'Model is on the bed '],
  [/мм³/g, 'mm³'],
  [/мм²/g, 'mm²'],
  [/мм\b/g, 'mm'],
  [/г\/см³/g, 'g/cm³'],
];

function normalize(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function translateString(raw) {
  if (typeof raw !== 'string' || !raw) return raw;
  const match = raw.match(/^(\s*)([\s\S]*?)(\s*)$/);
  const lead = match ? match[1] : '';
  const body = match ? match[2] : raw;
  const trail = match ? match[3] : '';
  if (!body) return raw;
  const key = normalize(body);
  if (EN[key]) return `${lead}${EN[key]}${trail}`;
  for (const [re, rep] of PATTERNS) {
    re.lastIndex = 0;
    if (re.test(body)) {
      re.lastIndex = 0;
      // Для шаблонов с единицами применяем глобальную замену, для остальных — один раз.
      if (rep.includes('mm') || rep.includes('g/cm')) {
        let out = body;
        for (const [r2, rep2] of PATTERNS) {
          if (rep2.includes('mm') || rep2.includes('g/cm')) out = out.replace(r2, rep2);
        }
        return out;
      }
      return `${lead}${body.replace(re, rep)}${trail}`;
    }
  }
  return raw;
}

let currentLang = 'ru';
let observer = null;
let applying = false;
const originalText = new WeakMap();
const originalAttrs = new WeakMap();
let originalTitle = null;

function translateTextNode(node) {
  const current = node.nodeValue;
  if (!current) return;
  if (currentLang === 'en') {
    const entry = originalText.get(node);
    const source = entry && entry.translated === current ? entry.original : current;
    const translated = translateString(source);
    if (translated !== source) {
      originalText.set(node, { original: source, translated });
      if (translated !== current) node.nodeValue = translated;
    }
  } else {
    const entry = originalText.get(node);
    if (entry && current === entry.translated) {
      node.nodeValue = entry.original;
      originalText.delete(node);
    }
  }
}

function translateAttributes(el) {
  if (!el || el.nodeType !== 1) return;
  const attrs = ['title', 'aria-label', 'placeholder'];
  let map = originalAttrs.get(el);
  for (const name of attrs) {
    if (!el.hasAttribute(name)) continue;
    const current = el.getAttribute(name);
    if (!current) continue;
    if (currentLang === 'en') {
      const entry = map && map.get(name);
      const source = entry && entry.translated === current ? entry.original : current;
      const translated = translateString(source);
      if (translated !== source) {
        if (!map) { map = new Map(); originalAttrs.set(el, map); }
        map.set(name, { original: source, translated });
        if (translated !== current) el.setAttribute(name, translated);
      }
    } else if (map) {
      const entry = map.get(name);
      if (entry && current === entry.translated) {
        el.setAttribute(name, entry.original);
        map.delete(name);
      }
    }
  }
}

function translateTree(root) {
  if (!root) return;
  if (root.nodeType === 3) {
    const parent = root.parentElement;
    if (parent && (parent.tagName === 'SCRIPT' || parent.tagName === 'STYLE')) return;
    translateTextNode(root);
    return;
  }
  if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
  if (root.nodeType === 1) translateAttributes(root);
  const walker = document.createTreeWalker(
    root,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    {
      acceptNode(node) {
        if (node.nodeType === 1) {
          return node.tagName === 'SCRIPT' || node.tagName === 'STYLE' || node.tagName === 'NOSCRIPT'
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_ACCEPT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    },
  );
  let node = walker.currentNode;
  if (node && node.nodeType === 1) translateAttributes(node);
  while ((node = walker.nextNode())) {
    if (node.nodeType === 3) translateTextNode(node);
    else if (node.nodeType === 1) translateAttributes(node);
  }
}

function applyDocumentMeta() {
  if (currentLang === 'en') {
    if (originalTitle === null) originalTitle = document.title;
    const t = translateString(originalTitle);
    if (t && t !== document.title) document.title = t;
  } else if (originalTitle !== null) {
    const tr = translateString(originalTitle);
    if (document.title === tr || translateString(document.title) === document.title) {
      document.title = originalTitle;
    }
  }
  document.documentElement.lang = currentLang;
}

function applyAll() {
  if (applying) return;
  applying = true;
  try {
    translateTree(document.body);
    applyDocumentMeta();
  } finally {
    applying = false;
  }
}

function startObserver() {
  if (observer || typeof MutationObserver === 'undefined') return;
  observer = new MutationObserver((mutations) => {
    if (applying || currentLang === 'ru') return;
    applying = true;
    try {
      for (const m of mutations) {
        if (m.type === 'childList') {
          for (const n of m.addedNodes) translateTree(n);
        } else if (m.type === 'characterData') {
          translateTextNode(m.target);
        } else if (m.type === 'attributes') {
          translateAttributes(m.target);
        }
      }
    } finally {
      applying = false;
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['title', 'aria-label', 'placeholder'],
  });
}

export function getLang() {
  return currentLang;
}

export function setLang(lang) {
  currentLang = lang === 'en' ? 'en' : 'ru';
  try {
    localStorage.setItem(STORAGE_KEY, currentLang);
  } catch {
    // localStorage может быть недоступен
  }
  applyAll();
  const btn = document.getElementById('langToggle');
  if (btn) {
    btn.textContent = currentLang === 'en' ? 'RU' : 'EN';
    btn.title = currentLang === 'en' ? 'Переключить язык на русский' : 'Switch language to English';
    btn.setAttribute('aria-label', btn.title);
  }
}

export function initI18n() {
  let saved = 'ru';
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === 'en' || v === 'ru') saved = v;
  } catch {
    // ignore
  }
  currentLang = saved;
  startObserver();
  applyAll();
  const btn = document.getElementById('langToggle');
  if (btn) {
    btn.textContent = currentLang === 'en' ? 'RU' : 'EN';
    btn.title = currentLang === 'en' ? 'Переключить язык на русский' : 'Switch language to English';
    btn.setAttribute('aria-label', btn.title);
    btn.addEventListener('click', () => setLang(currentLang === 'en' ? 'ru' : 'en'));
  }
}

/** Вспомогательная функция для новых динамических сообщений. */
export function t(ru) {
  return currentLang === 'en' ? translateString(ru) : ru;
}
