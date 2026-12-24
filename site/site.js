const language = new URLSearchParams(location.search).get('lang');
const chinese = language === 'zh';
if (chinese) document.documentElement.lang = 'zh';

document.addEventListener('DOMContentLoaded', () => {
  if (chinese) {
    document.querySelectorAll('[data-zh]').forEach(node => node.textContent = node.dataset.zh);
    for (const attribute of ['alt', 'placeholder', 'srcset', 'src', 'href', 'height']) {
      const key = `data-zh-${attribute}`;
      document.querySelectorAll(`[${key}]`).forEach(node => node.setAttribute(attribute, node.getAttribute(key)));
    }
  }

  if (chinese || language === 'en') {
    for (const link of document.querySelectorAll('a[href^="."]')) {
      if (link.pathname.endsWith('/')) link.search = `?lang=${language}`;
    }
  }
  const toggle = document.querySelector('.language');
  function updateToggle() {
    toggle.href = `?lang=${chinese ? 'en' : 'zh'}${location.hash}`;
  }
  updateToggle();
  window.addEventListener('hashchange', updateToggle);
});
