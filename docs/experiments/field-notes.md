# Eight right answers, seven failed requests

[中文](#答对了八次还有七次请求失败) · [Data (CSV)](observations.csv) · [CandyWatch](../../README.en.md)

**Strict pass rate: 8/8 (100%). Availability: 8/15 (53.3%).** All eight gradable answers were correct. The other seven requests returned HTTP errors.

### Five scheduled rounds before Candy V2

From 05:21 to 05:33, each round tested three anonymized routes with the same requested model ID, the Responses API, low reasoning effort and streaming off. Rounds ran 180 seconds apart. The multiplier beside each route applies to the configured token rates.

| Route | Attempts | Gradable | Strict passes / gradable | Errors |
| --- | ---: | ---: | ---: | --- |
| A · 0.03× | 5 | 0 | — | 5 HTTP 400 |
| B · 0.08× | 5 | 3 | 3/3 | 2 HTTP 502 after about 23 s |
| C · 0.15× | 5 | 5 | 5/5 | None |
| Total | 15 | 8 (53.3%) | 8/8 (100%) | 7 |

### Streaming and cost

**Streaming.** In one separate pair on A, the same question returned HTTP 400 in 531 ms with streaming off and HTTP 200 with the correct answer in 2,229 ms with streaming on (6,305 input tokens, 48 output). For repeated 400s, check which request modes the route accepts.

**Cost.** These examples come from **different rounds**. At 05:30, C reported 3,720 input tokens (3,328 cached) and 41 output tokens. At 05:27, B reported 235 input tokens (none cached) and 34 output tokens. At $8 per million uncached input tokens, $0.40 per million cache reads and $40 per million output tokens, the estimated charges in provider credits were:

```text
C: ((3720 - 3328) * 8 + 3328 * 0.4 + 41 * 40) * 0.15 / 1e6 = $0.00091608
B: (235 * 8 + 34 * 40) * 0.08 / 1e6                      = $0.00025920
```

**Pricing coverage.** In a separate Candy V2 snapshot across seven monitors, 134 of 151 checks had a cost estimate. The other 17 were API failures without usage data. Record their cost as unknown.

### Repeat the comparison

1. Set a budget for routes you control. Match the requested model ID, protocol, effort, streaming mode, output cap and interval. For a streaming test, change only the streaming mode.
2. Schedule the routes together. Match round IDs and verify the questions match. Two manual checks create separate rounds.
3. Report the puzzle version, time window, counts behind each rate, errors, missing usage and configuration changes. Analyze V2 separately from earlier versions. Remove keys, raw logs, response IDs and private endpoints before sharing.

The [CSV](observations.csv) contains summary counts and individual examples. The five rounds used fixed routes without random assignment or an official reference endpoint.

---

## 答对了八次，还有七次请求失败

[项目首页](../../README.md) · [汇总数据与个例（CSV）](observations.csv)

**严格通过率 8/8（100%），可用率 8/15（53.3%）。** 上表记录了 Candy V2 之前的五轮匿名检测。05:21–05:33，每隔 180 秒检测 A、B、C 三条线路，请求模型 ID 相同，均用 Responses、低推理强度、非流式。线路固定，未随机分配，也没有官方线路作对照。

- **接口错误**：A 五次 HTTP 400，没有可判定回答，严格通过率显示「—」。B 三次答对，两次约 23 秒后返回 HTTP 502。C 五次答对。
- **流式对照**：另用同一道题在 A 上测了一组。非流式在 531 毫秒后返回 400，流式在 2,229 毫秒后返回 200 且答对（输入 6,305、输出 48 Token）。遇到连续 400，先查线路支持的请求模式。
- **费用**：上方算例取自**不同轮次**（C 05:30、B 05:27），按缓存读取量和分组倍率估算站内额度。另一个独立的 V2 快照覆盖 7 个监控，151 次检测中 134 次可计价，另 17 次接口错误未返回用量，费用记为未知。

复测前先设预算，固定模型、协议、推理强度、流式模式、输出上限和间隔，每次只改变一个条件。让线路在同一批次运行，按轮次 ID 核对原题；两次手动检测会创建不同轮次。按题目版本分开统计，记录时段、各比率的分子和分母、失败类别、缺失用量及配置变动。分享前移除密钥、原始日志、响应 ID 和私有地址。
