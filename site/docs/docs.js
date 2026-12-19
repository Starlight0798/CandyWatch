for (const pre of document.querySelectorAll('#quickstart pre, #operations pre')) {
  const block = document.createElement('div');
  block.className = 'commands';
  const bar = document.createElement('div');
  bar.textContent = 'Shell';
  const button = document.createElement('button');
  const label = chinese ? '复制命令' : 'Copy commands';
  button.textContent = label;
  button.setAttribute('aria-live', 'polite');
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(pre.textContent);
      button.textContent = chinese ? '已复制' : 'Copied';
    } catch {
      button.textContent = chinese ? '复制失败，请手动选择' : 'Copy failed. Select manually.';
    }
    setTimeout(() => button.textContent = label, 3000);
  });
  bar.append(button);
  pre.before(block);
  block.append(bar, pre);
}

const chapters = [...document.querySelectorAll('article section')];
const links = document.querySelectorAll('aside a');
let current;
function highlightChapter() {
  const atBottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1;
  const index = atBottom ? chapters.length - 1 : chapters.findLastIndex(section => section.getBoundingClientRect().top <= 150);
  if (index === current) return;
  if (current >= 0) links[current].removeAttribute('aria-current');
  if (index >= 0) links[index].setAttribute('aria-current', 'location');
  current = index;
}
window.addEventListener('scroll', highlightChapter, { passive: true });
window.addEventListener('resize', highlightChapter);
window.addEventListener('load', highlightChapter);
