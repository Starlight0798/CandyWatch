# Eight right answers, seven failed requests

[中文](#答对了八次还有七次请求失败) · [Source data](observations.csv) · [CandyWatch](../../README.md)

**Reading only the answer score would have given us 100%.** Over five scheduled rounds, barely half the requests produced a gradable answer. This is why the dashboard shows availability next to strict pass rate.

### Field notes · anonymized · before Candy V2

05:21–05:33, times as recorded. All routes used the same requested model ID, Responses, low reasoning effort, non-streaming, every 180 seconds. Each round included all three routes. Prices are multipliers on the configured rate, not measures of service quality.

| Route | Attempts | Gradable | Strict passes / gradable | Errors |
| --- | ---: | ---: | ---: | --- |
| A · 0.03× | 5 | 0 | — | 5 HTTP 400 |
| B · 0.08× | 5 | 3 | 3/3 | 2 HTTP 502 after about 23 s |
| C · 0.15× | 5 | 5 | 5/5 | None |
| Total | 15 | 8 (53.3%) | 8/8 (100%) | 7 |

Two follow-up questions changed how we read the chart:

1. **Could the request mode matter?** In a separate same-question pair on A, a non-streaming request returned 400 in 531 ms. Streaming returned 200 and the correct answer in 2,229 ms (6,305 input, 48 output tokens). This is one pair. Check protocol compatibility before drawing conclusions about reasoning.
2. **Do input totals predict cost?** At 05:30, C reported 3,720 input tokens, of which 3,328 were cache reads, and 41 output. At 05:27, B reported 235 input, zero cache reads and 34 output. These were **different rounds**. With an input/cache/output rate of $8/$0.40/$40 per million, the estimated debits were:

```text
C: ((3720 - 3328) * 8 + 3328 * 0.4 + 41 * 40) * 0.15 / 1e6 = $0.00091608
B: (235 * 8 + 34 * 40) * 0.08 / 1e6                      = $0.00025920
```

These are estimates in provider credits, not invoices. Neither the input gap nor the rates identify the backend. In a **separate Candy V2 snapshot** across seven monitors, only 134 of 151 checks could be priced. Seventeen API failures lacked usage. Counting them as free would have overstated cost coverage.

### Reproduce the method, not the historical scores

Use routes you control, check the budget, match model ID, protocol, effort, streaming, output cap and interval. Start within the same scheduling window. Compare common round IDs and verify the actual questions match. Report version, time window, numerator, denominator, errors, missing usage and changes to settings. For a mode comparison, hold everything except streaming constant. Avoid two manual checks: they generate different rounds. Current probes use V2, so keep the historical sample separate. Never publish keys, raw logs, response IDs or private endpoints.

The CSV contains the available **aggregates and named examples**, not reconstructed per-request logs. The observations lack randomized route assignment, a known official baseline and enough samples for ranking. They say nothing conclusive about model identity.

---

## 答对了八次，还有七次请求失败

同一个请求模型，Responses、低推理强度、非流式、间隔 180 秒。05:21–05:33，共五轮，每轮三条线路。以上表格记录了 **V2 之前**的匿名观察：A 五次 400；B 三次答对、两次约 23 秒后返回 502；C 五次答对。严格通过率 8/8，可用率只有 8/15。A 没有可判定回答，正确率应留空。

另一次同题对照中，A 非流式在 531 毫秒后返回 400，流式在 2,229 毫秒后返回 200 且答对（输入 6,305、输出 48）。只有一组对照，值得先查接口兼容性。上方两条计价示例来自**不同轮次**，缓存与分组倍率都影响结果。另一个独立的 V2 快照中，7 个监控的 151 次检测只有 134 次可计价，17 次接口错误没有用量，未知费用不能按免费计算。

复现时先设置预算，固定模型、协议、强度、输出上限、流式和间隔，仅改变所研究的变量。选择共同轮次，核对原题，分别报告分母、失败类别、缺失用量和配置变动。手动点两次会产生不同题目。保留的数据是汇总与个例，CSV 未补造逐请求日志。样本很小，缺少随机分配和可信官方对照，不适合作为供应商排名或模型身份鉴定。
