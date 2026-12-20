const $ = selector => document.querySelector(selector);
const url = new URL(location.href);
let zh = url.searchParams.get('lang') === 'zh';
const t = (en, cn) => zh ? cn : en;
let page = 'overview', span = days, metric = 'quality', compareBy = 'accuracy';
let provider = 'all', model = 'all', comparison = models[0], samples = 48, historyPage = 0;
const pageSize = 12;
const first = () => count - perDay * span;
const total = selection => summarize(selection, first(), count + 1);
// Recovery is an extra probe halfway between the last regular check and midnight.
const date = i => new Date(start + (i === count ? i - .5 : i) * interval * 60000);
const dayLabel = i => zh ? `6月${date(i).getUTCDate()}日` : `Jun ${date(i).getUTCDate()}`;
const time = i => date(i).toISOString().slice(11, 16);
const stamp = i => `${dayLabel(i)} · ${time(i)} UTC`;
const number = n => n.toLocaleString('en-US');
const money = n => `$${n.toFixed(2)}`;
const percent = n => n === null ? '—' : `${n.toFixed(2)}%`;
const seconds = n => `${n.toFixed(2)} s`;
const providerName = p => `${t('Provider', '供应商')} ${p}`;
const modelName = m => `${t('Model', '模型')} ${m}`;
const routeName = r => `${providerName(r.provider)} · ${modelName(r.model)}`;
const active = r => drill?.active && drill.route === r;
const demo = () => t('Simulated demo', '模拟演示');
const names = () => ({
  overview: t('Overview', '概览'), monitors: t('Monitors', '监控项'), providers: t('Providers', '供应商'),
  compare: t('Model comparison', '模型对比'), billing: t('Billing', '费用分析'), usage: t('Token usage', '用量统计'),
  history: t('Check history', '检测记录'), alerts: t('Alerts & delivery', '异常与投递'),
});
const labels = () => ({
  availability: t('Availability', '可用率'), accuracy: t('Strict pass rate', '严格通过率'),
  latency: t('Avg. latency', '平均延迟'), cost: t('Estimated cost', '预估费用'),
  input: t('Input tokens', '输入 Token'), output: t('Output tokens', '输出 Token'),
  inputCost: t('Input cost', '输入费用'), outputCost: t('Output cost', '输出费用'),
  tokens: t('Total tokens', '总 Token'), n: t('Checks', '检测次数'), quality: t('Quality', '质量'),
});
const results = () => ({ pass: t('Pass', '通过'), wrong: t('Wrong', '答错'), format: t('Format', '格式错误'),
  error: t('Error', '请求错误'), timeout: t('Timeout', '超时') });
const format = (key, n) => {
  if (['availability', 'accuracy'].includes(key)) return percent(n);
  if (key === 'latency') return seconds(n);
  if (key.toLowerCase().includes('cost')) return money(n);
  return number(n);
};

const paths = {
  overview: 'M3 3h7v7H3zM14 3h7v11h-7zM3 14h7v7H3zM14 18h7v3h-7z',
  monitors: 'M2 12h5l3-9 4 18 3-9h5',
  providers: 'M3 4h18v6H3zM3 14h18v6H3zM6 7h1M6 17h1',
  compare: 'M3 3v18h18M7 16v-3m5 3V9m5 7v-5M6 9l5-5 5 3 5-5',
  billing: 'M5 2l3 2 4-2 4 2 3-2v20l-3-2-4 2-4-2-3 2zM9 8h6M9 12h6M9 16h3',
  usage: 'M21 12a9 9 0 1 1-9-9v9zM15 2v7h7a9 9 0 0 0-7-7z',
  history: 'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l3 2',
  alerts: 'M4 17h16l-2-4V9a6 6 0 1 0-12 0v4zM10 20q2 3 4 0M12 2v1',
  incident: 'M5 17v-6a7 7 0 0 1 14 0v6M3 17h18v4H3zM12 8a3 3 0 0 0-3 3M5 3 3 1m16 2 2-2M12 2V1',
  language: 'M2 5h12M8 3v2m3 0Q10 14 3 17m2-9q2 5 6 7m1 6 5-13 5 13m-8-4h6',
  back: 'M21 12H3m7-7-7 7 7 7', right: 'm9 6 6 6-6 6', down: 'm6 9 6 6 6-6',
  menu: 'M3 6h18M3 12h18M3 18h18', close: 'M6 6l12 12M6 18 18 6',
  panel: 'M3 4h18v16H3zM9 4v16',
  flask: 'M9 3h6m-5 0v7L4 19q-1 2 2 2h12q3 0 2-2l-6-9V3M8 14h8',
  accuracy: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 12h.1',
  latency: 'M20 14a8 8 0 1 1-16 0 8 8 0 1 1 16 0M10 2h4M12 6V2m0 12 3-3m3-3 2-2',
  cost: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M15 9q-1-2-4-1c-3 1-2 4 1 4s4 3 1 4q-3 1-4-1M12 6v2m0 8v2',
  check: 'M3 12l6 6L21 5',
  A: 'M12 4 3 20h6l6-11zM16 12l5 8h-9z',
  B: 'M3 6h12l-3 5H0zM12 13h12l-3 5H9z',
  C: 'M12 2 22 12 12 22 2 12zM12 8 8 12l4 4 4-4z',
};
function icon(key, size = 17) {
  const style = providers.includes(key) ? 'fill="currentColor" fill-rule="evenodd"' :
    'fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"';
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" ${style} aria-hidden="true"><path d="${paths[key]}"/></svg>`;
}
function segment(key, options, value) {
  return `<div class="segments">${Object.entries(options).map(([v, text]) =>
    `<button data-${key}="${v}" aria-pressed="${v === String(value)}">${text}</button>`).join('')}</div>`;
}
function select(id, name, options, value) {
  return `<label class="select"><select id="${id}" aria-label="${name}">${Object.entries(options).map(([v, text]) =>
    `<option value="${v}" ${v === value ? 'selected' : ''}>${text}</option>`).join('')}</select>${icon('down', 14)}</label>`;
}
function filters() {
  const allP = t('All providers', '全部供应商'), allM = t('All models', '全部模型');
  const options = Object.fromEntries(models.map(m => [m, modelName(m)]));
  if (page === 'compare') return select('comparison', t('Model', '模型'), options, comparison);
  return select('provider', allP, { all: allP, ...Object.fromEntries(providers.map(p => [p, providerName(p)])) }, provider)
    + select('model', allM, { all: allM, ...options }, model);
}
function filtered() {
  if (page === 'compare') return routes.filter(r => r.model === comparison);
  if (page === 'alerts') return routes;
  return routes.filter(r => (provider === 'all' || provider === r.provider) && (model === 'all' || model === r.model));
}
function sidebar() {
  const brand = `<div class="brand"><img src="../assets/logo.svg" width="32" height="32" alt=""><strong>CandyWatch</strong></div>`;
  const groups = [
    [t('Workspace', '工作区'), ['overview', 'monitors', 'providers']],
    [t('Quality', '质量分析'), ['compare']],
    [t('Costs', '费用'), ['billing', 'usage']],
    [t('Records', '记录'), ['history', 'alerts']],
  ];
  const language = t('中文', 'English');
  $('#mobile').innerHTML = `<button data-menu aria-label="${t('Menu', '菜单')}">${icon('menu')}</button>${brand}
    <span class="badge">${demo()}</span><button data-lang>${language}</button>`;
  $('#sidebar').innerHTML = `<div class="side-head">${brand}<button data-collapse aria-label="${t('Toggle sidebar', '切换侧栏')}">${icon('panel')}</button>
    <button data-menu aria-label="${t('Close', '关闭')}">${icon('close')}</button></div>
    <nav>${groups.map(([group, items]) => `<div><small>${group}</small>${items.map(key =>
      `<button data-page="${key}" aria-label="${names()[key]}" title="${names()[key]}" ${page === key ? 'aria-current="page"' : ''}>
        ${icon(key, 18)}<span>${names()[key]}</span>${key === 'alerts' && drill?.active ? '<b>1</b>' : ''}</button>`).join('')}</div>`).join('')}</nav>
    <footer><div class="badge" title="${demo()}">${icon('flask', 16)}<span>${demo()}</span></div>
    <button data-lang aria-label="${language}">${icon('language')}<span>${language}</span></button>
    <a href="../?lang=${zh ? 'zh' : 'en'}" aria-label="${t('Back to site', '返回官网')}">${icon('back')}<span>${t('Back to site', '返回官网')}</span></a></footer>`;
}
function heading() {
  const action = drill?.active ? t('Simulate recovery', '模拟恢复') : t('Simulate incident', '模拟故障');
  return `<header class="line heading"><div><h1>${names()[page]}</h1>
    <div class="meta">Candy V2 <span>·</span> ${routes.length} ${t('routes', '条线路')} <span>·</span>
      ${drill?.active ? `<button class="bad" data-page="alerts">${icon('incident', 14)} ${routeName(drill.route)} ${t('down', '异常')}</button>` :
        `<span class="good"><i></i>${t('All healthy', '全部正常')}</span>`}</div></div>
    <div class="controls">${segment('span', {1: t('24h', '24 小时'), 7: t('7d', '7 天'), 30: t('30d', '30 天')}, span)}
      <button id="simulate" class="primary">${icon(drill?.active ? 'check' : 'incident', 16)}${action}</button></div></header>`;
}

// Smooth horizontal tangents between bucket centers without overshooting observed values.
function curve(points) {
  return points.map(([x, y], i) => {
    if (!i) return `M${x} ${y}`;
    const [px, py] = points[i - 1];
    const dx = (x - px) / 3;
    return `C${px + dx} ${py} ${x - dx} ${y} ${x} ${y}`;
  }).join(' ');
}
function spark(values) {
  const low = Math.min(...values), high = Math.max(...values);
  const points = values.map((v, i) => [i * 90 / (values.length - 1), high === low ? 16 : 30 - 26 * (v - low) / (high - low)]);
  return `<svg class="spark" aria-hidden="true" viewBox="0 0 90 34"><path d="${curve(points)}" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>`;
}
function buckets(selection) {
  const step = span === 1 ? perHour : span === 7 ? perHour * 6 : perDay;
  return list(span * perDay / step, i => {
    const at = first() + i * step;
    const end = at + step;
    return { at, ...summarize(selection, at, end === count ? end + 1 : end) };
  });
}
function metrics(selection, points, keys) {
  const stats = total(selection);
  const captions = {
    availability: `${number(stats.valid)} ${t('valid responses', '次有效响应')}`,
    accuracy: `${number(stats.passed)} ${t('passed', '次通过')}`,
    latency: `${number(stats.n)} ${t('checks', '次检测')}`,
    cost: `${(stats.tokens / 1e6).toFixed(2)}M tokens`,
    inputCost: `${number(stats.input)} tokens`, outputCost: `${number(stats.output)} tokens`,
    input: `${Math.round(stats.input / stats.n)} ${t('per check', '每次检测')}`,
    output: `${Math.round(stats.output / stats.n)} ${t('per check', '每次检测')}`,
    tokens: `${number(stats.n)} ${t('checks', '次检测')}`,
  };
  return `<section class="metrics">${keys.map(key => `<div class="panel metric ${key}">
    <div>${icon(key === 'availability' ? 'monitors' : paths[key] ? key : 'usage', 16)}${labels()[key]}</div>
    <strong>${format(key, stats[key])}</strong><small>${captions[key]}</small>${spark(points.map(p => p[key]))}</div>`).join('')}</section>`;
}

let chartPoints;
function chart(title, series, controls = '') {
  const points = series[0].points;
  const key = series[0].key;
  const values = series.flatMap(s => s.points.map(p => p[s.key]));
  const rate = key === 'availability' || key === 'accuracy';
  const max = Math.max(...values), min = Math.min(...values);
  const intervals = 4;
  const raw = Math.max((max - min) / intervals, rate ? .5 : .01);
  const unit = 10 ** Math.floor(Math.log10(raw));
  const tick = Math.ceil(raw / unit) * unit;
  const top = rate ? 100 : Math.ceil(max / tick) * tick;
  const step = Math.min(top / intervals, Math.max(unit, Math.ceil((top - min) / (intervals * unit)) * unit));
  const axis = n => {
    if (rate) return `${+n.toFixed(2)}%`;
    if (key === 'latency') return `${+n.toFixed(2)}s`;
    if (key === 'input') return `${+(n / 1000).toFixed(1)}k`;
    return step < .01 ? `$${n.toFixed(3)}` : money(n);
  };
  const width = 1000, height = 152;
  const x = i => i * width / (points.length - 1);
  const y = n => (top - n) / (step * intervals) * height;
  const colors = ['#5549e6', '#0ea782', '#e99231'];
  const legend = series.map((s, i) => `<span><i style="background:${colors[i]}"></i>${s.name}</span>`).join('');
  chartPoints = points.map((p, i) => ({
    text: `${span === days ? dayLabel(p.at) : stamp(p.at)}<br>` + series.map(s => `${s.name} <b>${format(s.key, s.points[i][s.key])}</b>`).join('<br>'),
    dots: series.map((s, j) => `<i style="top:${y(s.points[i][s.key]) / height * 100}%;background:${colors[j]}"></i>`).join(''),
  }));
  return `<section class="panel chart"><div class="line"><div class="chart-title"><h2>${title}</h2><div class="legend">${legend}</div></div><div class="controls">${controls}</div></div>
    <div class="plot" tabindex="0" role="group" aria-label="${title} · ${t('Use arrow keys for values', '按方向键查看数值')}">
    ${list(intervals + 1, i => `<div class="gridline" style="top:${i * 100 / intervals}%"><span>${axis(top - step * i)}</span></div>`).join('')}
    <svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">
      ${series.map((s, j) => {
        const path = curve(s.points.map((p, i) => [x(i), y(p[s.key])]));
        return `<defs><linearGradient id="fill${j}" x2="0" y2="1"><stop stop-color="${colors[j]}" stop-opacity=".115"/><stop offset="1" stop-color="${colors[j]}" stop-opacity="0"/></linearGradient></defs>
          <path d="${path} L${width} ${height}H0Z" fill="url(#fill${j})"/>
          <path d="${path}" fill="none" stroke="${colors[j]}" stroke-width="2.3" vector-effect="non-scaling-stroke"/>`;
      }).join('')}
    </svg><div id="crosshair" hidden></div>
    ${list(7, i => {
      const index = Math.round(i * (points.length - 1) / 6);
      const at = points[index].at;
      return `<small style="left:${x(index) / 10}%">${span === 1 ? time(at) : dayLabel(at)}</small>`;
    }).join('')}</div></section>`;
}
function trend(points) {
  const keys = metric === 'quality' ? ['availability', 'accuracy'] : [metric];
  const tabs = segment('metric', {quality: labels().quality, latency: t('Latency', '延迟'), cost: t('Cost', '费用')}, metric);
  return chart(t('Performance', '表现趋势'), keys.map(key => ({ key, points, name: labels()[key] })), tabs);
}

function identity(route, sub = modelName(route.model)) {
  return `<span class="identity"><span class="logo ${route.provider}">${icon(route.provider, 21)}</span><span>${providerName(route.provider)}<small>${sub}</small></span></span>`;
}
function timeline(route) {
  const offset = route.runs.length - samples;
  return `<div class="timeline" data-size="${samples}" data-route="${route.id}">${route.runs.slice(offset).map((run, i) =>
    `<button data-index="${offset + i}" class="${run.status}" tabindex="${i === samples - 1 ? 0 : -1}" aria-label="${stamp(offset + i)} · ${results()[run.status]} · ${seconds(run.ms / 1000)}"></button>`).join('')}</div>`;
}
function monitors(selection) {
  const options = Object.fromEntries([24, 48, 96].map(n => [n, zh ? `最近 ${n} 次` : `Last ${n} checks`]));
  return `<section class="panel routes"><div class="line"><h2>${t('Monitored routes', '监控线路')} <b>${selection.length}</b></h2>
    <div class="controls">${filters()}</div></div><div class="line toolbar">${select('samples', t('Timeline', '检测时间轴'), options, String(samples))}
    <div class="legend">${Object.entries(results()).map(([k, v]) => `<span><i class="${k}"></i>${v}</span>`).join('')}</div></div>
    <div class="route head"><span>${t('Provider / Model', '供应商 / 模型')}</span><span>${t('Available / Pass', '可用率 / 严格通过率')}</span>
      <span>${t('Check timeline', '检测时间轴')}</span><span>${t('Last latency', '最近耗时')}</span></div>
    ${selection.map(route => {
      const stats = total([route]);
      return `<div class="route ${active(route) ? 'down' : ''}"><button data-history="${route.id}">${identity(route)}</button>
        <div class="rates">${percent(stats.availability)}<small>${percent(stats.accuracy)}</small></div>${timeline(route)}
        <span class="last">${active(route) ? results().timeout : seconds(route.runs.at(-1).ms / 1000)}</span>
        <button data-history="${route.id}" aria-label="${names().history} · ${routeName(route)}">${icon('right')}</button></div>`;
    }).join('')}</section>`;
}
function table(title, columns, rows, controls = '') {
  return `<section class="panel table"><div class="line"><h2>${title}</h2><div class="controls">${controls}</div></div>
    <div class="scroll"><table><thead><tr>${columns.map(name => `<th>${name}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(row => `<tr>${row.map((cell, i) => `<td data-label="${columns[i]}">${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div></section>`;
}
const qualityKeys = ['availability', 'accuracy', 'latency', 'cost'];
function breakdown(groups, keys, title, controls = '') {
  const stats = groups.map(group => total(group));
  const columns = [t('Provider / Model', '供应商 / 模型'), ...keys.map(k => labels()[k])];
  const rows = groups.map((group, i) => {
    const r = group[0];
    const name = group.length === 1 ? identity(r) : identity(r, `${group.length} ${t('models', '个模型')}`);
    const link = page === 'providers' ? `<button data-provider="${r.provider}">${name}${icon('right')}</button>` : `<button data-history="${r.id}">${name}</button>`;
    return [link, ...keys.map(k => {
      const value = format(k, stats[i][k]);
      if (page !== 'compare') return value;
      const best = (['accuracy', 'availability'].includes(k) ? Math.max : Math.min)(...stats.map(s => s[k]));
      return stats[i][k] === best ? `<strong class="good">${value}</strong>` : value;
    })];
  });
  return table(title, columns, rows, controls);
}
function compare(selection) {
  const options = Object.fromEntries(qualityKeys.map(k => [k, labels()[k]]));
  const series = selection.map(r => ({ points: buckets([r]), key: compareBy, name: providerName(r.provider) }));
  return breakdown(selection.map(r => [r]), qualityKeys, t('Routes for the same model', '同模型线路对比'), filters())
    + chart(labels()[compareBy], series, select('compareBy', t('Metric', '对比指标'), options, compareBy));
}
function costs(selection) {
  const points = buckets(selection);
  const billing = page === 'billing';
  const keys = billing ? ['inputCost', 'outputCost', 'cost'] : ['input', 'output', 'tokens'];
  return metrics(selection, points, keys)
    + chart(billing ? t('Spend by token type', '费用构成') : t('Token volume', 'Token 趋势'), keys.slice(0, 2).map(key => ({ points, key, name: labels()[key] })), filters())
    + breakdown(selection.map(r => [r]), ['n', ...keys], t('By route', '线路明细'));
}
function historyView(selection) {
  const checks = selection.flatMap(r => r.runs.slice(first()).map((run, i) => ({ r, run, index: first() + i })));
  checks.sort((a, b) => b.index - a.index);
  const pages = Math.ceil(checks.length / pageSize);
  const rows = checks.slice(historyPage * pageSize, (historyPage + 1) * pageSize).map(({r, run, index}) => [
    identity(r), stamp(index), `<span class="verdict"><i class="${run.status}"></i>${results()[run.status]}</span>`,
    seconds(run.ms / 1000), number(run.input), number(run.output),
  ]);
  const columns = [t('Route', '线路'), t('Time', '时间'), t('Result', '结果'), t('Latency', '耗时'), labels().input, labels().output];
  return table(`${number(checks.length)} ${t('checks', '次检测')}`, columns, rows, filters())
    + `<div class="controls pagination"><button data-step="-1" ${historyPage === 0 ? 'disabled' : ''}>${t('Previous', '上一页')}</button>
      ${historyPage + 1} / ${pages}<button data-step="1" ${historyPage === pages - 1 ? 'disabled' : ''}>${t('Next', '下一页')}</button></div>`;
}
function alerts() {
  const events = outages.slice();
  if (drill) events.push({ id: drill.route.id, at: count - threshold, length: threshold });
  const rows = events.reverse().filter(e => e.at + e.length >= first()).flatMap(e => {
    const r = routes[e.id];
    const end = e.at + e.length;
    const row = recovery => [
      identity(r), stamp(recovery ? end : e.at + threshold - 1),
      recovery ? `<span class="good">${t('Recovered', '已恢复')}</span>` : `<span class="bad">${t('3 consecutive timeouts', '连续 3 次超时')}</span>`,
      `${t('Demo inbox', '演示收件箱')} · ${t('Delivered', '已投递')}`,
    ];
    return end === count && drill.active ? [row(false)] : [row(true), row(false)];
  });
  return `<section class="panel rule">${icon('alerts', 22)}<div><h2>${t('Timeout alert', '超时告警')}</h2>
    <p>${t('The demo inbox receives an alert after three consecutive timeouts and a second message when the route recovers.', '线路连续 3 次超时后，演示收件箱会收到告警。线路恢复时会收到恢复通知。')}</p></div></section>`
    + table(t('Delivery log', '投递记录'), [t('Route', '线路'), t('Time', '时间'), t('Event', '事件'), t('Delivery', '投递')], rows);
}
function content() {
  const selection = filtered();
  switch (page) {
    case 'overview': {
      const points = buckets(selection);
      return metrics(selection, points, qualityKeys) + trend(points) + monitors(selection);
    }
    case 'monitors': return monitors(selection);
    case 'providers': return breakdown(providers.map(p => routes.filter(r => r.provider === p)), ['n', ...qualityKeys], t('Provider summary', '供应商概况'));
    case 'compare': return compare(selection);
    case 'billing': case 'usage': return costs(selection);
    case 'history': return historyView(selection);
    case 'alerts': return alerts();
  }
}
function render() {
  hideTip();
  document.documentElement.lang = zh ? 'zh-CN' : 'en';
  document.title = `CandyWatch · ${names()[page]} · ${demo()}`;
  sidebar();
  $('main').innerHTML = heading() + content() + `<small class="period">${dayLabel(first())} – ${dayLabel(count - 1)}, 2026 · UTC · ${demo()}</small>`;
}
function navigate(next) {
  page = next;
  provider = model = 'all';
  historyPage = 0;
  document.body.classList.remove('open');
  window.scrollTo(0, 0);
}
let notificationTimer;
function notify() {
  const message = drill.active ? t('3 consecutive timeouts', '连续 3 次超时') : t('Route recovered', '线路已恢复');
  $('#notification').innerHTML = `<div class="toast ${drill.active ? 'bad' : 'good'}">${icon('alerts', 20)}
    <div><strong>${message}</strong><p>${routeName(drill.route)}</p><button data-page="alerts">${t('View simulated delivery', '查看模拟投递')}${icon('right', 14)}</button></div>
    <button data-dismiss aria-label="${t('Dismiss', '关闭')}">${icon('close')}</button></div>`;
  clearTimeout(notificationTimer);
  notificationTimer = setTimeout(() => $('#notification').replaceChildren(), 6500);
}

const tip = $('#tip');
function hideTip() {
  tip.hidden = true;
  if ($('#crosshair')) $('#crosshair').hidden = true;
}
function showTip(text, x, y) {
  tip.innerHTML = text;
  tip.hidden = false;
  tip.style.left = `${Math.max(8, Math.min(innerWidth - tip.offsetWidth - 8, x - tip.offsetWidth / 2))}px`;
  tip.style.top = `${y > tip.offsetHeight + 20 ? y - tip.offsetHeight - 12 : y + 18}px`;
}
function inspect(target, x) {
  const rect = target.getBoundingClientRect();
  if (target.matches('[data-index]')) {
    const route = routes[target.parentElement.dataset.route];
    const index = Number(target.dataset.index);
    const run = route.runs[index];
    showTip(`${routeName(route)}<br>${stamp(index)}<br><b>${results()[run.status]}</b> · ${seconds(run.ms / 1000)}`, rect.left + rect.width / 2, rect.top);
  } else {
    const last = chartPoints.length - 1;
    const i = Math.max(0, Math.min(last, Math.round((x - rect.left) / rect.width * last)));
    const line = $('#crosshair');
    line.hidden = false;
    line.dataset.point = i;
    line.style.left = `${i * 100 / last}%`;
    line.innerHTML = chartPoints[i].dots;
    showTip(chartPoints[i].text, rect.left + rect.width * i / last, rect.top + rect.height / 2);
  }
}
document.addEventListener('pointermove', e => {
  const target = e.target.closest('.plot, [data-index]');
  if (target) inspect(target, e.clientX);
  else if (!tip.hidden) hideTip();
});
document.addEventListener('focusin', e => {
  if (e.target.matches('.plot, [data-index]')) inspect(e.target, e.target.getBoundingClientRect().right);
  else hideTip();
});
window.addEventListener('scroll', hideTip, { passive: true });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    hideTip();
    document.body.classList.remove('open');
    $('#notification').replaceChildren();
  }
  if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  const dir = e.key === 'ArrowLeft' ? -1 : 1;
  if (e.target.matches('[data-index]')) {
    const next = dir === 1 ? e.target.nextElementSibling : e.target.previousElementSibling;
    if (next) {
      e.target.tabIndex = -1;
      next.tabIndex = 0;
      next.focus();
    }
  } else if (e.target.matches('.plot')) {
    const rect = e.target.getBoundingClientRect();
    inspect(e.target, rect.left + rect.width * (Number($('#crosshair').dataset.point) + dir) / (chartPoints.length - 1));
  }
});
document.addEventListener('change', e => {
  const { id, value } = e.target;
  if (id === 'model') model = value;
  if (id === 'provider') provider = value;
  if (id === 'samples') samples = Number(value);
  if (id === 'comparison') comparison = value;
  if (id === 'compareBy') compareBy = value;
  historyPage = 0;
  render();
  $(`#${id}`).focus({ preventScroll: true });
});
document.addEventListener('click', e => {
  if (document.body.classList.contains('open') && !e.target.closest('aside')) {
    document.body.classList.remove('open');
    return;
  }
  const point = e.target.closest('.plot, [data-index]');
  if (point) return inspect(point, e.clientX);
  hideTip();
  const button = e.target.closest('button');
  if (!button) return;
  const d = button.dataset;
  if ('menu' in d) return document.body.classList.toggle('open');
  if ('collapse' in d) return document.body.classList.toggle('compact');
  if ('dismiss' in d) return $('#notification').replaceChildren();
  if ('lang' in d) {
    zh = !zh;
    url.searchParams.set('lang', zh ? 'zh' : 'en');
    history.replaceState(null, '', url);
    $('#notification').replaceChildren();
    document.body.classList.remove('open');
  }
  if (d.page) {
    navigate(d.page);
    $('#notification').replaceChildren();
  }
  if (d.provider) {
    navigate('monitors');
    provider = d.provider;
  }
  if (d.history) {
    navigate('history');
    const route = routes[d.history];
    provider = route.provider;
    model = route.model;
  }
  if (d.span) {
    span = Number(d.span);
    historyPage = 0;
  }
  if (d.step) {
    historyPage += Number(d.step);
    window.scrollTo(0, 0);
  }
  if (d.metric) metric = d.metric;
  if (button.id === 'simulate') {
    simulate(page === 'providers' ? routes[0] : filtered()[0]);
    historyPage = 0;
    notify();
  }
  render();
});
render();
