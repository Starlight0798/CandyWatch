# Strict pass rate and availability across three routes

[中文](#检测结果与实验条件) · [Data (CSV)](observations.csv) · [CandyWatch](../../README.en.md)

**Strict pass rate: 8/8 (100%). Availability: 8/15 (53.3%).** All eight gradable answers were correct. The other seven requests returned HTTP errors.

### Five scheduled rounds

The five rounds used puzzles from before the release of Candy V2. From 05:21 to 05:33, checks ran 180 seconds apart on three fixed, anonymized routes. All three used the same requested model ID, the Responses API, low reasoning effort and non-streaming requests. The routes were not randomly assigned, and the experiment included no official reference endpoint. Each route’s multiplier applies to the configured token rates.

| Route | Attempts | Gradable | Strict passes / gradable | Errors |
| --- | ---: | ---: | ---: | --- |
| A · 0.03× | 5 | 0 | — | 5 HTTP 400 |
| B · 0.08× | 5 | 3 | 3/3 | 2 HTTP 502 after about 23 s |
| C · 0.15× | 5 | 5 | 5/5 | None |
| Total | 15 | 8 (53.3%) | 8/8 (100%) | 7 |

### Streaming and cost

**Streaming.** A separate pair of requests on route A used the same puzzle. The non-streaming request returned HTTP 400 in 531 ms. The streaming request returned HTTP 200 with the correct answer in 2,229 ms (6,305 input tokens, 48 output tokens).

**Cost.** These examples come from **different rounds**. At 05:30, C reported 3,720 input tokens (3,328 cached) and 41 output tokens. At 05:27, B reported 235 input tokens (none cached) and 34 output tokens. At $8 per million uncached input tokens, $0.40 per million cache reads and $40 per million output tokens, the estimated charges in provider credits were:

```text
C: ((3720 - 3328) * 8 + 3328 * 0.4 + 41 * 40) * 0.15 / 1e6 = $0.00091608
B: (235 * 8 + 34 * 40) * 0.08 / 1e6                      = $0.00025920
```

**Pricing coverage.** In a separate Candy V2 snapshot across seven monitors, 134 of 151 checks had a cost estimate. The other 17 were API failures without usage data. Their cost is unknown.

### Comparison method

1. Set a budget for routes you control. Match the requested model ID, protocol, reasoning effort, streaming mode, output cap and interval. For a streaming test, vary only the streaming mode.
2. Schedule the routes together. Match round IDs and verify that the puzzles match. Two manual checks create separate rounds.
3. Report results by puzzle version. Include the time window, numerator and denominator of each rate, error categories, missing usage and configuration changes. Remove keys, raw logs, response IDs and private endpoints before sharing.

The [CSV](observations.csv) contains summary counts and individual examples.

---

## 检测结果与实验条件

[项目首页](../../README.md) · [汇总数据与个例（CSV）](observations.csv)

**严格通过率 8/8（100%），可用率 8/15（53.3%）。** 8 次可判定的回答全部正确，另 7 次请求返回 HTTP 错误。

### 五轮定时检测

这组实验使用 Candy V2 发布前的题目。05:21–05:33，每隔 180 秒检测三条匿名线路。各线路请求的模型 ID 相同，均使用 Responses API、低推理强度和非流式请求。线路固定，未随机分配，也没有官方线路作对照。上表中的倍率用于调整各线路的 Token 单价。

- A（0.03×）：5 次 HTTP 400，没有可判定回答，严格通过率显示「—」。
- B（0.08×）：3 次答对，2 次约 23 秒后返回 HTTP 502。
- C（0.15×）：5 次答对。

### 流式对照与费用

**流式对照**：另在 A 上用同一道题发出一组请求。非流式请求在 531 毫秒后返回 HTTP 400；流式请求在 2,229 毫秒后返回 HTTP 200 且回答正确（输入 6,305、输出 48 Token）。

**费用**：上方两个算例取自**不同轮次**。05:30，C 上报输入 3,720 Token（其中缓存命中 3,328）、输出 41 Token。05:27，B 上报输入 235 Token（无缓存命中）、输出 34 Token。按每百万 Token 未缓存输入 $8、缓存读取 $0.40、输出 $40 的单价和线路倍率估算，C 消耗站内额度 $0.00091608，B 消耗 $0.00025920。

**计价覆盖率**：独立的 Candy V2 快照覆盖 7 个监控项，151 次检测中 134 次可计价，另 17 次接口错误未返回用量，费用记为未知。

### 对照方法

1. 为自己管理的线路设置预算。固定请求的模型 ID、协议、推理强度、流式模式、输出上限和间隔。测试流式模式时只改变流式开关。
2. 将线路安排在同一轮检测，按轮次 ID 核对题目是否相同。两次手动检测会创建不同轮次。
3. 按题目版本分开统计，记录时段、各比率的分子和分母、失败类别、缺失用量及配置变动。分享前移除密钥、原始日志、响应 ID 和私有地址。
