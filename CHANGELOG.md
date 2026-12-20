# Changelog

## v1.0.3 — 2026-12-20

### 公开时间轴与监控排序 · Public timelines and monitor order

- 公开时间轴每条线路默认最近 24 次，可选 24 / 48 / 100 次。聚合模式可选近 1 / 6 / 24 小时或 7 / 30 天，在已保存的分享时长上限内使用对齐的 24 格，真实空档保留灰色。时间轴独立于概览的全局统计时段。
- 公开看板的时间轴在宽度不足时自动换行，按从左到右、从上到下的顺序排列，无需横向滚动。
- 状态颜色与管理端一致。绿色为正确，红色为答错，橙色为格式错误或回答不完整，紫色为请求失败，黄色为超时。详情和统计分别保留超时、回答不完整等状态。
- 管理端支持鼠标、触摸拖动和键盘调整手动顺序，服务器持久保存，公开看板按该顺序展示已分享线路。临时按异常、名称或延迟排序时，已保存顺序保持不变。排序独立于监控设置保存，进行中的诊断和检测计划保持运行。新增线路接在末尾，删除线路同步移出顺序。
- Public timelines default to the last 24 checks per route, with 24 / 48 / 100 available. Time aggregation offers 1h / 6h / 24h / 7d / 30d within the saved sharing time limit, using 24 aligned cells with real gaps in gray. Timelines are independent of the summary’s global statistics window.
- Public timeline cells wrap to fit the available width. Read left to right, then top to bottom, without horizontal scrolling.
- Status colors match the admin console. Green means correct, red incorrect, orange format error or incomplete response, purple request failure and yellow timeout. Details and counts preserve timeout, incomplete response and other statuses separately.
- Reorder monitors with mouse or touch dragging, or the keyboard. Manual order persists on the server, and the public board follows it for shared routes only. Temporary issue, name or latency sorts leave the saved order unchanged. Reordering is saved independently of monitor settings and keeps diagnostics and check schedules running. New routes are appended and removed routes leave the saved order.

## v1.0.2 — 2026-12-20

### 渠道诊断 · Channel diagnostics

- 默认 3 轮 × 5 种组合，同轮同题比较 Chat 和 Responses、流式开关与推理强度。开始前可查看请求数和预估费用。诊断额外计费，独立于常规预算、统计和告警。只有每轮都答对的组合才参与推荐，确认后应用。
- 新建监控项默认每 300 秒检测一次，Chat 和 Responses 的默认推理强度为 `medium`。已有配置保持不变。
- Compare Chat and Responses, streaming modes and reasoning effort on the same puzzle per round. The default is three rounds of five variants. Review request counts and estimated cost before starting. Diagnostics are billed separately from routine budgets and excluded from monitoring stats and alerts. Only variants that pass every round qualify for recommendations. Applying changes requires confirmation.
- New monitors default to a 300-second interval and `medium` reasoning effort for Chat and Responses. Existing settings stay unchanged.

### 上下文开销 · Context overhead

- 管理端卡片、检测详情、渠道诊断和蓝色时间轴热力图展示输入差值。上下文分析支持近 1 小时、24 小时、7 天或 30 天筛选，查看趋势、模式、同轮对比和费用影响。
- 启动时根据保留的 Candy V2 题目和用量在本地重算，不增加模型请求，不改变健康判定。阶跃变化、新模式、预算、摘要通知及公开看板的上下文选项默认关闭，可独立开启。
- View input deltas on admin cards, in check details and channel diagnostics, or on a blue timeline heatmap. Filter context analysis by 1h, 24h, 7d or 30d to compare trends, patterns, same-round peers and cost impact.
- Recompute history locally at startup from retained Candy V2 puzzles and usage, with no extra model calls or changes to health scoring. Notifications for level shifts, new patterns, budgets and digests are off by default, as are the separate public board controls.

## v1.0.1 — 2026-12-19

### 公开看板 · Public status board

- Share selected routes on a separate listener. Choose open access, a password or a private link. New monitors stay private until selected.
- Arrange the summary, route timelines, rankings, events and methodology. Preview the layout and choose which fields visitors see.
- Timelines adapt to the sampling interval and available history. Blank aliases now use the visible provider and group names.
- Keep same-origin HTTP authentication when opening the admin console behind a reverse proxy.

## v1.0.0 — 2026-12-19

### Monitoring

- Run one randomized Candy V2 puzzle per check and score the answer locally. Compare routes on shared rounds and inspect individual responses on the timeline.
- Track availability separately from reasoning and format errors. Review latency, streaming performance, token counts, pricing coverage and estimated costs.
- Configure incident and recovery notifications for DingTalk, Telegram, Bark or a webhook. Give viewers a separate read-only entry point.

### Dashboard

- Switch between English and Simplified Chinese. The puzzle stays in Chinese so changing the dashboard language does not change the measurement.
- Follow the first-run guide to set up a provider, group and monitor.
- Export single-route or comparison cards locally as PNG or SVG, with optional cost figures and anonymous route labels.

### Installation and documentation

- Initialize a new Docker Compose installation with `sh init.sh`. **Existing installations:** keep your original `.env` and back up the database and key separately. See the [operator guide](GUIDE.zh-CN.md).
- Explore the [simulated demo](README.en.md#try-the-demo), [field notes](docs/experiments/field-notes.md) and [roadmap](ROADMAP.md).
- Add Apache-2.0 licensing, third-party notices and CI checks for the web build, Go tests and Docker image. Prepare tagged builds for Linux, macOS and Windows on amd64 and arm64.
