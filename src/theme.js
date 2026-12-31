// Общая логика светлой/тёмной темы для приложения и страницы помощи.
// Начальная тема выставляется inline-скриптом в HTML до первой отрисовки,
// чтобы не было вспышки; здесь — синхронизация, переключатель и события.

export const THEME_KEY = 'scan-studio-theme';

const listeners = new Set();

export function getTheme() {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

export function syncThemeMeta(theme) {
  let meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  }
  meta.content = theme === 'dark' ? '#000000' : '#fbfbfd';
}

function updateToggle(theme) {
  const toggle = document.getElementById('themeToggle');
  if (!toggle) return;
  const isDark = theme === 'dark';
  const label = isDark ? 'Включить светлую тему' : 'Включить тёмную тему';
  toggle.setAttribute('aria-label', label);
  toggle.title = label;
}

export function applyTheme(theme, { persist = false } = {}) {
  const next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  if (persist) {
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // localStorage может быть недоступен (приватный режим, file://)
    }
  }
  syncThemeMeta(next);
  updateToggle(next);
  for (const fn of listeners) {
    try {
      fn(next);
    } catch {
      // обработчик темы не должен ломать переключение
    }
  }
  return next;
}

export function onThemeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Инициализирует тему из уже выставленного HTML атрибута, подписывает
 * переключатель и синхронизацию между вкладками. onThemeChange вызывается
 * сразу с текущей темой.
 */
export function initTheme({ onChange } = {}) {
  if (onChange) onThemeChange(onChange);
  const theme = getTheme();
  syncThemeMeta(theme);
  updateToggle(theme);
  if (onChange) onChange(theme);

  const toggle = document.getElementById('themeToggle');
  if (toggle) {
    toggle.addEventListener('click', () => {
      applyTheme(getTheme() === 'dark' ? 'light' : 'dark', { persist: true });
    });
  }
  window.addEventListener('storage', (event) => {
    if (event.key !== THEME_KEY) return;
    applyTheme(event.newValue === 'dark' ? 'dark' : 'light');
  });
  return theme;
}
