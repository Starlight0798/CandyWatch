# Roadmap

CandyWatch runs one probe per check, scores each answer locally and keeps a history of results and costs.

## Available in v1.2.0

- Candy V3 with 12 randomized scenarios, one shared puzzle per round and independent local verification.
- Cross-version timelines and check history, with separate V1, V2 and V3 metrics and model comparisons.
- OpenAI Chat, Responses, Anthropic Messages and Gemini probes, including optional SSE.
- One-off quick setup, optional time-of-day schedules, budgets, run limits and backoff.
- Availability, strict pass rate, end-to-end accuracy, format compliance, latency, TTFT, TPS, token and cost views.
- Incident triage, shareable filtered views and paginated check history.
- Shared-round comparisons, timeline details, incident analysis and behavioral fingerprints.
- Channel diagnostics comparing protocols, streaming and reasoning effort on the same puzzle per round.
- Context overhead trends, cache-adjusted cost differences and opt-in notifications and public metrics.
- A previewable public route list with selectable fields and independent context delta sharing.
- Linked answer and context panels for the last 100 checks by default, with stacked or side-by-side layouts, saved display preferences and monitor order.
- DingTalk, Telegram, Bark and Webhook notifications with optional grouping.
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
