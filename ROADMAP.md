# Roadmap

CandyWatch runs one probe per check, scores each answer locally and keeps a history of results and costs.

## Available in v1.0.3

- Candy V2 dynamic puzzle with independent local verification.
- OpenAI Chat, Responses, Anthropic Messages and Gemini probes, including optional SSE.
- Provider → group → monitor configuration with budgets, run limits and backoff.
- Availability, strict pass rate, format compliance, latency, TTFT, TPS, token and cost views.
- Shared-round comparisons, timeline details, incident analysis and behavioral fingerprints.
- Channel diagnostics comparing protocols, streaming and reasoning effort on the same puzzle per round.
- Context overhead trends, cache-adjusted cost differences and opt-in notifications and public metrics.
- Optional public status pages with selectable routes, fields, section order and a preview in the admin console.
- Responsive public timelines by check count or time window, with saved monitor order shared across the admin console and public board.
- DingTalk, Telegram, Bark and Webhook notifications.
- English / 简体中文 dashboard, first-run setup guide and anonymous PNG/SVG quality cards.
- Static bilingual website, fictional-data demo, operator guide, Docker Compose and cross-platform builds.

## Near-term proposals

- [ ] Community review of the probe protocol and more reproducible synthetic fixtures.
- [ ] Prometheus metrics and an example Grafana dashboard.
- [ ] Discord and Slack notification adapters.
- [ ] Additional independently verifiable puzzle families, one selected per check.
- [ ] Import/export of redacted configurations and report bundles.

## Longer-term proposals

- [ ] Multi-node scheduling with deduplicated rounds.
- [ ] Community-maintained pricing snapshots with source and date provenance.
- [ ] Optional anonymous aggregate reports, disabled by default.
