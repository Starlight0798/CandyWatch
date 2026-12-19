const languageKey = 'candywatch.language';
const saved = localStorage.getItem(languageKey);
if (saved !== null && saved !== 'zh' && saved !== 'en') {
  throw new Error('Invalid CandyWatch language preference: expected zh or en');
}
export const english = saved === null ? !navigator.language.toLowerCase().startsWith('zh') : saved === 'en';
export const t = (zh: string, en: string): string => english ? en : zh;

document.documentElement.lang = t('zh-CN', 'en');
document.title = t('CandyWatch · 糖果哨兵', 'CandyWatch · LLM quality monitor');

export function changeLanguage() {
  localStorage.setItem(languageKey, english ? 'zh' : 'en');
  location.reload();
}
