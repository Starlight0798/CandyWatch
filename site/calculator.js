const form = document.querySelector('.calculator');
const error = document.querySelector('#error');
const fields = form.elements;
const counts = ['monitors', 'input', 'cached', 'output'];
const positive = ['multiplier', 'paid', 'credits'];
const secondsPerDay = 86400;
const tokensPerUnit = 1000000;
const format = new Intl.NumberFormat(chinese ? 'zh-CN' : 'en-US', {
  maximumSignificantDigits: 8, minimumFractionDigits: 0
});

function invalid(message, ...inputs) {
  for (const input of inputs) {
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', 'error');
  }
  error.hidden = false;
  error.textContent = message;
  form.querySelectorAll('.result [id]:not(#error)').forEach(node => node.textContent = '—');
}

function calculate() {
  for (const input of form.querySelectorAll('input')) {
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
  }
  for (const input of form.querySelectorAll('input')) {
    const value = input.valueAsNumber;
    if (input.validity.badInput || input.validity.valueMissing) {
      return invalid(chinese ? '请填写有效数字。' : 'Enter a valid number in the highlighted field.', input);
    }
    if (input === fields.interval && !input.validity.valid) {
      return invalid(chinese ? '间隔须为 10–86400 秒的整数。' : 'Choose a whole interval from 10 to 86,400 seconds.', input);
    }
    if (counts.includes(input.name) && (!Number.isSafeInteger(value) || !input.validity.valid)) {
      return invalid(chinese ? '监控项数量须为正整数，Token 数须为非负整数，且均在安全整数范围内。' : 'Use safe whole numbers: at least one monitor and nonnegative token counts.', input);
    }
    if (positive.includes(input.name) && value <= 0) {
      return invalid(chinese ? '倍率、实付和到账额度必须大于零。' : 'Multiplier, payment and credits must be positive.', input);
    }
    if (!input.validity.valid) {
      return invalid(chinese ? '价格、倍率和充值金额不能为负或超过 10 亿。' : 'Rates and amounts must be between zero and one billion.', input);
    }
  }
  const { monitors, interval, input, cached, output, inputPrice, outputPrice, multiplier, paid, credits } =
    Object.fromEntries([...form.querySelectorAll('input')].map(field => [field.name, field.valueAsNumber]));
  if (cached > input) {
    return invalid(chinese ? '缓存读取不能超过总输入。' : 'Cached tokens cannot exceed total input.', fields.cached);
  }
  const ratio = paid / credits;
  if (ratio < 1e-9 || ratio > 1e9) {
    return invalid(chinese ? '充值比例须在 10⁻⁹ 到 10⁹ 之间。' : 'Top-up ratio must be between 10⁻⁹ and 10⁹.', fields.paid, fields.credits);
  }
  const cachedPrice = fields.cachedPrice.value === '' ? inputPrice : fields.cachedPrice.valueAsNumber;
  const requests = monitors * secondsPerDay / interval;
  const single = ((input - cached) * inputPrice + cached * cachedPrice + output * outputPrice) * multiplier / tokensPerUnit;
  const daily = single * requests;
  error.hidden = true;
  document.querySelector('#requests').textContent = format.format(requests);
  document.querySelector('#single').textContent = '$' + format.format(single);
  document.querySelector('#daily').textContent = '$' + format.format(daily);
  document.querySelector('#dailyYuan').textContent = '¥' + format.format(daily * ratio);
  document.querySelector('#monthly').textContent = '$' + format.format(daily * 30);
  document.querySelector('#yuan').textContent = '≈ ¥' + format.format(daily * 30 * ratio);
}

form.addEventListener('input', calculate);
form.addEventListener('reset', () => requestAnimationFrame(calculate));
form.addEventListener('submit', event => event.preventDefault());
calculate();
