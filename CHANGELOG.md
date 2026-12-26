# Changelog

## v1.2.0 — 2026-12-27

### Candy V3 多场景降智检测 · Multi-scenario regression checks

- Candy V3 保留糖果题的数学规则，每轮从 12 个非糖果场景中随机抽取一个，不再发送糖果原题。同轮各线路收到相同题目，服务器在本地独立验算。
- 管理端和公开看板的时间轴连续展示各版本记录，并标出版本分界。检测记录和同轮对比默认显示全部版本，可单独筛选 V1、V2 或 V3。
- 管理端统计与模型对比默认只用 V3，可切换到 V1 或 V2 单独查看。实时状态、告警和公开看板指标从 V3 重新积累，账单仍涵盖所有版本。
- 升级前请备份数据库并保留原有密钥。首次启动自动升级数据库。`/api/history` 不指定版本时返回全部版本；只需要 V3 的客户端请传 `version=3`。

- Candy V3 keeps the original math but replaces the candy prompt with one of 12 randomly selected scenarios per round. All routes in a round receive the same puzzle, verified independently on the server.
- Dashboard and public timelines mark version changes. Check history and same-round comparisons show all versions by default and can be filtered by version.
- Dashboard metrics and model comparisons default to V3. Select V1 or V2 to review that version separately. Live status, alerts and public metrics start fresh with V3. Billing still includes all versions.
- Back up the database and keep the original encryption key before upgrading. Migration runs automatically on first startup. `/api/history` now defaults to all versions; pass `version=3` for V3 only.

## v1.1.1 — 2026-12-25

### 分区时间轴 · Split timelines

- 管理端和公开看板将智商检测与上下文差值分区展示。默认上下排列，宽屏可切换为左右排列，最近 100 次在每个分区显示为两行、每行 50 格。手机始终上下排列，浏览器记住布局偏好。
- 悬停或用键盘选中色块，两个分区同步高亮同一次检测。点击任一分区可查看同一份详情，完整图例按需展开。
- 按次数查看时，答题摘要显示错误分类和末尾连续答错次数；差值摘要显示最新值、与上次的变化、P50、P95 和有效样本数。

- The dashboard and public board now show separate panels for check results and context deltas. They stack by default and on phones. Wide screens can show them side by side, with two rows of 50 per panel for the last 100 checks. The browser remembers your layout.
- Hover or focus a cell to highlight the same check in both panels. Open the same details from either panel and expand the full legend on demand.
- In count mode, see the error breakdown and current incorrect-answer streak alongside the latest delta, change from the previous check, P50, P95 and valid sample count.

## v1.1.0 — 2026-12-25

### 双层时间轴与异常排查 · Paired timelines and incident triage

- 管理端默认显示最近 100 次检测，每列对齐答题结果与上下文差值。悬停或轻触查看同一次请求，摘要只统计当前时间轴。可切换到单层或按时间查看，浏览器会记住选择。
- 公开看板精简为线路时间轴列表，不再展示旧版概览、排名和事件等模块。可单独分享上下文差值，不必公开原始 Token 用量；未授权差值时仅展示答题结果。差值仍可能让访客推测输入量。
- 快速接入默认只检测一次，确认结果后再开启持续监控。可选分时检测与通知聚合，默认关闭。
- 新增异常处理中心、多状态筛选和检测详情直达链接。端到端答对率按严格通过次数除以全部请求数计算，保留原有可用率与严格通过率。
- 修复流式请求出错时的用量记录、同轮上下文费用告警、并发改价覆盖、历史分页漏项、重启后恢复旧模型状态及无关配置修改中断诊断等问题。

- Review the last 100 checks by default. Each column pairs an answer with its context delta. Hover or tap to inspect a request. Summaries cover the displayed checks only. Switch to a single layer or a time window and the browser remembers your choice.
- The public board now lists route timelines only, replacing the old summary, rankings, events and other sections. Share deltas independently of raw token usage. Without permission, only the answer layer appears. Deltas can still reveal approximate input counts.
- Quick setup runs one check before you opt into continuous monitoring. Time-of-day schedules and notification grouping are off by default.
- Triage incidents, filter by multiple statuses and link directly to check details. End-to-end accuracy counts strict passes over all requests alongside availability and strict pass rate.
- Fixed usage tracking on failed streams, same-round context cost alerts, concurrent price edits, gaps in history, stale model state after restarts and diagnostics interrupted by unrelated settings changes.

## v1.0.3 — 2026-12-20

### 公开时间轴与监控排序 · Public timelines and monitor order

- 公开时间轴默认显示每条线路最近 24 次检测，可切换到 48 或 100 次。按时间查看时，可在分享时长范围内选择近 1、6、24 小时或 7、30 天，各线路按同一时段对齐为 24 格。概览的统计时段单独设置。
- 时间轴随屏幕宽度自动换行，按从左到右、从上到下的顺序排列。
- 公开看板与管理端使用相同的颜色：绿色表示正确，红色表示答错，橙色表示格式错误或回答不完整，紫色表示请求失败，黄色表示超时，灰色表示该时段没有数据。详情和统计分别列出格式错误与回答不完整。
- 在管理端拖动监控项或使用键盘调整顺序。服务器保存手动顺序，公开看板按该顺序展示已分享线路。按异常、名称或延迟临时排序仅影响当前视图。调整顺序时，定时检测和渠道诊断继续运行。
- Public timelines show the last 24 checks per route by default. Choose 48 or 100 checks, or select 1h, 6h, 24h, 7d or 30d within the sharing limit. Time-based views align all routes across 24 intervals. Set the summary window separately.
- Timeline cells wrap to fit the screen. Read left to right, then top to bottom.
- The public board and admin console use the same colors: green for correct answers, red for wrong answers, orange for format errors or incomplete responses, purple for failed requests, yellow for timeouts and gray for intervals with no data. Details and statistics distinguish format errors from incomplete responses.
- Drag monitors with a mouse or touch, or reorder them with the keyboard. The server saves the order for the admin console and shared routes on the public board. Sorting by issue, name or latency applies to the current view. Scheduled checks and diagnostics continue during reordering.

## v1.0.2 — 2026-12-20

### 渠道诊断 · Channel diagnostics

- 默认 3 轮 × 5 种组合，同轮同题比较 Chat 和 Responses、流式开关与推理强度。开始前可查看请求数和预估费用。诊断额外计费，独立于常规预算、统计和告警。只有每轮都答对的组合才参与推荐，确认后应用。
- 新建监控项默认每 300 秒检测一次，Chat 和 Responses 的默认推理强度为 `medium`。
- Compare Chat and Responses, streaming modes and reasoning effort on the same puzzle per round. The default is three rounds of five variants. Review request counts and estimated cost before starting. Diagnostics are billed separately from routine budgets and excluded from monitoring stats and alerts. Only variants that pass every round qualify for recommendations. Applying changes requires confirmation.
- New monitors default to a 300-second interval and `medium` reasoning effort for Chat and Responses.

### 上下文开销 · Context overhead

- 管理端卡片、检测详情、渠道诊断和蓝色时间轴热力图展示输入差值。上下文分析支持近 1 小时、24 小时、7 天或 30 天筛选，查看趋势、模式、同轮对比和费用影响。
- 应用启动时根据保留的 Candy V2 题目和用量在本地重算历史开销。开销分析与健康评分相互独立。阶跃变化、新模式、预算和摘要通知，以及公开看板的上下文选项均默认关闭，可分别开启。
- View input deltas on admin cards, in check details and channel diagnostics, or on a blue timeline heatmap. Filter context analysis by 1h, 24h, 7d or 30d to compare trends, patterns, same-round peers and cost impact.
- At startup, CandyWatch recalculates overhead locally from retained Candy V2 puzzles and usage. Health scoring runs separately. Notifications for level shifts, new patterns, budgets and digests are off by default, as are the separate public board controls.

## v1.0.1 — 2026-12-19

### 公开看板 · Public status board

- Share selected routes on a separate listener. Choose open access, a password or a private link. New monitors stay private until selected.
- Arrange the summary, route timelines, rankings, events and methodology. Preview the layout and choose which fields visitors see.
- Timelines adapt to the sampling interval and available history. Routes without an alias display the visible provider and group names.
- Keep same-origin HTTP authentication when opening the admin console behind a reverse proxy.

## v1.0.0 — 2026-12-19

### Monitoring

- Run one randomized Candy V2 puzzle per check and score the answer locally. Compare routes on shared rounds and inspect individual responses on the timeline.
- Track availability separately from reasoning and format errors. Review latency, streaming performance, token counts, pricing coverage and estimated costs.
- Configure incident and recovery notifications for DingTalk, Telegram, Bark or a webhook. Give viewers a separate read-only entry point.

### Dashboard

- Switch the dashboard between English and Simplified Chinese. Both languages use the same Chinese puzzle prompts.
- Follow the first-run guide to set up a provider, group and monitor.
- Export single-route or comparison cards locally as PNG or SVG, with optional cost figures and anonymous route labels.

### Installation and documentation

- Run `sh init.sh` once to create `.env` for Docker Compose. Back up the database and encryption key separately. See the [operator guide](docs/GUIDE.zh-CN.md).
- Explore the [simulated demo](README.en.md#interactive-demo), [field notes](docs/experiments/field-notes.md) and [roadmap](ROADMAP.md).
- Add Apache-2.0 licensing, third-party notices and CI checks for the web build, Go tests and Docker image. Prepare tagged builds for Linux, macOS and Windows on amd64 and arm64.
