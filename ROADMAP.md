# Roadmap

CandyWatch is released as a self-hosted monitor. The roadmap keeps the core promise small: one probe, a local verdict, and an explainable history.

## Shipped in the private release candidate

- Candy V2 dynamic puzzle with independent local verification.
- OpenAI Chat, Responses, Anthropic Messages and Gemini probes, including optional SSE.
- Provider → group → monitor configuration with budgets, run limits and backoff.
- Availability, strict pass rate, format compliance, latency, TTFT, TPS, token and cost views.
- Shared-round comparison, timeline drill-down, incidents, fingerprint observations and read-only viewer.
- DingTalk, Telegram, Bark and Webhook notifications.
- English / 简体中文 dashboard, first-run setup guide and anonymous PNG/SVG quality cards.
- Static bilingual website, fictional-data demo, operator guide, Docker Compose and cross-platform builds.

## Next

- [ ] Community review of the probe protocol and more reproducible synthetic fixtures.
- [ ] Prometheus metrics and an example Grafana dashboard.
- [ ] Discord and Slack notification adapters.
- [ ] Additional independently verifiable puzzle families, one selected per check.
- [ ] Import/export of redacted configurations and report bundles.

## Later

- [ ] Public read-only status pages with explicit owner consent.
- [ ] Multi-node scheduling with deduplicated rounds.
- [ ] Community-maintained pricing snapshots with source and date provenance.
- [ ] Optional anonymous aggregate reports, disabled by default.

Roadmap items are proposals, not promises. A quality score on one task cannot prove model identity; new probes must preserve that limitation in the UI and documentation.
