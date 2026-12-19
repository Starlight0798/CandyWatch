# Changelog

## v1.0.1 — 2026-12-19

### 公开看板 · Public status board

- Share selected routes on a separate listener. Choose open access, a password or a private link. New monitors stay private until selected.
- Arrange the summary, route timelines, rankings, events and methodology. Preview the layout and choose which fields visitors see.
- Timelines adapt to the sampling interval and available history. Blank aliases now use the visible provider and group names.
- Keep same-origin HTTP authentication when opening the admin console behind a reverse proxy.
- Remove the pricing source field while retaining model prices and historical charges.

### Migration

**原只读入口已移除。** 使用过只读页的实例，请在重启前删除 `-viewer-listen`、`CANDY_VIEWER_PASSWORD` 和旧反向代理规则。保留原有 `.env`，分别备份数据库与 `CANDY_KEY`。分享线路时配置 `-public-listen`，再到「公开分享」选择线路并启用。[部署手册](GUIDE.zh-CN.md)

**The old viewer has been removed.** Before restarting, remove `-viewer-listen`, `CANDY_VIEWER_PASSWORD` and the viewer proxy if configured. Keep your `.env` and back up the database and `CANDY_KEY` separately. To share routes, configure `-public-listen` and enable selected routes under **Public sharing**.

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
