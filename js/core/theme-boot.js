// Applies the saved theme before first paint (no flash). theme: dark | light | system
(function () {
  var t = 'dark';
  try { t = localStorage.getItem('audiosense.theme') || 'dark'; } catch (e) {}
  if (t === 'system') t = window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', t);
})();
