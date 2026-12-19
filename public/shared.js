// Small helpers used by every page.
window.$ = (sel, root = document) => root.querySelector(sel);
window.$$ = (sel, root = document) => [...root.querySelectorAll(sel)];

window.toast = function (msg, ms = 2400) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('show'), ms);
};

// Light / dark
(function theme() {
  const saved = localStorage.getItem('yeet-theme');
  if (saved) document.documentElement.dataset.theme = saved;
  window.toggleTheme = () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('yeet-theme', next);
  };
})();

// Shrink a chosen photo to a small JPEG so it travels fast over wifi.
window.fileToDataUrl = function (file, maxSide = 1280, quality = 0.82) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith('image/')) return reject(new Error('Please choose an image'));
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, maxSide / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => reject(new Error('Could not read that image'));
    img.src = url;
  });
};

window.esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

window.LOGO_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="#E8D5B5" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 11.5V6.2a1.4 1.4 0 0 1 2.8 0V10"/><path d="M9.8 9.5V4.8a1.4 1.4 0 0 1 2.8 0V10"/><path d="M12.6 9.6V5.6a1.4 1.4 0 0 1 2.8 0v5.4"/><path d="M15.4 8.8a1.4 1.4 0 0 1 2.8 0v5.6c0 3.6-2.4 6-5.8 6h-.6c-2.2 0-3.6-1-4.8-2.6L4.2 14c-.6-.9.1-2 1.1-2 .5 0 .9.2 1.2.6L7 13"/></svg>`;
