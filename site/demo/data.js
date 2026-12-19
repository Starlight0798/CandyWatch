// One deterministic, 30-day UTC fixture shared by every view. No clock or storage required.
const days = 30;
const interval = 10;
const perHour = 60 / interval;
const perDay = 24 * perHour;
const count = days * perDay;
const start = Date.UTC(2026, 5, 1);
const timeoutMs = 30000;
const threshold = 3;
const list = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
const providers = ['A', 'B', 'C'];
const models = ['X', 'Y', 'Z'];
const outages = [
  { id: 5, at: 6 * perDay + 42, length: 19 },
  { id: 7, at: 17 * perDay + 94, length: 32 },
  { id: 2, at: 24 * perDay + 51, length: 11 },
  { id: 1, at: count - 33, length: 4 },
];
let seed = 294;
function random() {
  seed = (1664525 * seed + 1013904223) >>> 0;
  return seed / 4294967296;
}
const daily = list(days, () => ({ availability: random(), accuracy: random(), volume: random() }));
const timeout = { status: 'timeout', ms: timeoutMs, input: 0, output: 0 };
const routes = models.flatMap((model, m) => providers.map((provider, p) => {
  const id = m * providers.length + p;
  const runs = list(count, i => {
    const day = daily[Math.floor(i / perDay)];
    const peak = Math.sin(i / perDay * Math.PI * 2);
    const fault = random() < .001 + .0025 * p + .014 * day.availability ** 3;
    const miss = random() < .008 + .009 * m + .005 * p + .051 * day.accuracy ** 2;
    let status = 'pass';
    if (fault) status = random() < .4 ? 'timeout' : 'error';
    else if (miss) status = random() < .7 ? 'wrong' : 'format';
    // Leave room for the interactive drill and a clean recovery.
    if (i >= count - threshold - 1) status = 'pass';
    if (status === 'timeout') return timeout;
    if (status === 'error') return { status, ms: 460, input: 0, output: 0 };
    const input = Math.round(360 + 240 * random());
    const output = Math.round((160 + 150 * m + 140 * day.volume + 300 * random()) * (1 + peak * .16));
    const ms = Math.round(290 + [2.4, 1.8, 3.2][p] * output + 510 * random());
    return { status, ms, input, output };
  });
  for (const event of outages) {
    if (event.id === id) runs.fill(timeout, event.at, event.at + event.length);
  }
  const inputPrice = [2.5, 4, 6][m] * [1, 1.2, .8][p];
  return { id, provider, model, inputPrice, outputPrice: inputPrice * 4, runs };
}));

// Snapshot the last three checks so replaying the drill never accumulates synthetic spend.
let drill;
function simulate(route) {
  if (drill?.active) {
    drill.active = false;
    drill.route.runs.push(drill.original.at(-1));
    return;
  }
  if (drill) drill.route.runs.splice(count - threshold, threshold + 1, ...drill.original);
  drill = { active: true, route, original: route.runs.slice(-threshold) };
  route.runs.fill(timeout, count - threshold);
}

// Candy V2: availability includes wrong/format; strict pass excludes unavailable checks.
function summarize(selection, from, to) {
  let n = 0, valid = 0, passed = 0, ms = 0, input = 0, output = 0, inputCost = 0, outputCost = 0;
  for (const route of selection) {
    for (const run of route.runs.slice(from, to)) {
      n++;
      if (run.status !== 'timeout' && run.status !== 'error') valid++;
      if (run.status === 'pass') passed++;
      ms += run.ms;
      input += run.input;
      output += run.output;
      inputCost += run.input * route.inputPrice / 1e6;
      outputCost += run.output * route.outputPrice / 1e6;
    }
  }
  return { n, valid, passed, input, output, inputCost, outputCost, tokens: input + output,
    availability: 100 * valid / n, accuracy: valid ? 100 * passed / valid : null,
    latency: ms / n / 1000, cost: inputCost + outputCost };
}
