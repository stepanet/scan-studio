// Начальная тема выставляется до первой отрисовки, чтобы не было вспышки.
// Общий файл для index.html и help.html; переключатель и синхронизация — в src/theme.js.
(function () {
  var theme = 'light';
  try {
    var saved = localStorage.getItem('scan-studio-theme');
    if (saved === 'light' || saved === 'dark') {
      theme = saved;
    } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      theme = 'dark';
    }
  } catch (e) {
    // localStorage может быть недоступен
  }
  document.documentElement.dataset.theme = theme;
  document.documentElement.classList.add('js');
})();
