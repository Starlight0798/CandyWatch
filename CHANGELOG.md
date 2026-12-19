# Changelog

## Unreleased

- Publish selected routes on a separate status page. Reorder sections, choose visible fields and preview saved settings in the admin console.
- **Breaking:** remove `-viewer-listen`, `CANDY_VIEWER_PASSWORD` and the old viewer proxy before upgrading. Use the public board for shared access. Keep the admin listener on loopback and protect `/admin/` separately if using HTTPS.
- Remove the pricing source field. Existing prices and historical charges remain usable.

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
- Explore the [simulated demo](README.md#try-the-demo), [field notes](docs/experiments/field-notes.md) and [roadmap](ROADMAP.md).
- Add Apache-2.0 licensing, third-party notices and CI checks for the web build, Go tests and Docker image. Prepare tagged builds for Linux, macOS and Windows on amd64 and arm64.
