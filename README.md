<p align="center"><img src="site/assets/banner.svg" width="100%" alt="CandyWatch · Continuous LLM quality monitoring"></p>

<h1 align="center">Is your AI getting dumber?</h1>
<p align="center"><strong>HTTP 200 tells you the API answered. CandyWatch checks what it answered.</strong></p>
<p align="center">English · <a href="README.zh-CN.md">简体中文</a> &nbsp; | &nbsp; <a href="#quick-start">Quick start</a> · <a href="https://starlight0798.github.io/CandyWatch/demo/">Try the demo</a> · <a href="docs/experiments/field-notes.md">Field notes</a> · <a href="site/assets/tour.mp4">21s video</a></p>
<p align="center"><a href="LICENSE">Apache-2.0</a> &nbsp; / &nbsp; Go + React &nbsp; / &nbsp; SQLite &nbsp; / &nbsp; <a href="https://github.com/Starlight0798/CandyWatch/actions/workflows/build.yml">Builds & checks</a></p>

CandyWatch is a self-hosted monitor for LLM APIs. Give several routes the same fresh reasoning puzzle, grade the responses locally, and see when a cheaper route stops being a bargain. **One model call per monitor per check. No judge model.**

[![Simulated demo: spot an incident, inspect alerts, compare routes and review costs](site/assets/tour.gif)](site/assets/tour.mp4)

*Simulated data from the interactive demo.* [Overview](site/assets/dashboard.webp) · [Compare](site/assets/compare.webp) · [Billing](site/assets/billing.webp) · [Mobile](site/assets/mobile.webp)

## Eight right answers. Seven failed requests.

In five rounds across three routes requesting the same model, **every gradable response passed**. Only **8 of 15 requests** produced one.

| Route | Gradable / sent | Strict passes / gradable | What happened? |
| --- | ---: | ---: | --- |
| A | 0/5 | — | Five HTTP 400s |
| B | 3/5 | 3/3 | Two HTTP 502s |
| C | 5/5 | 5/5 | All five passed |

A separate check on A succeeded when we switched to streaming. Our first question became “Did we send the request the way this route expects it?” [Read the anonymized pre-V2 observations and download the aggregate CSV.](docs/experiments/field-notes.md)

## Quick start

For a new installation with Git, OpenSSL, a POSIX shell and Docker Compose v2+:

```sh
git clone https://github.com/Starlight0798/CandyWatch.git && cd CandyWatch &&
sh init.sh && docker compose up -d --build
```

Open **<http://127.0.0.1:8080>** and sign in with `CANDY_PASSWORD` from `.env`. For a remote Linux host, keep `ssh -N -L 8080:127.0.0.1:8080 user@server` running on your computer. Keep the admin port private. Store `CANDY_KEY` separately from database backups; encrypted settings depend on the original key. **Do not run initialization again on upgrades.**

1. **Provider** — the service name and base URL.
2. **Group** — a route under that provider: API key, protocol, streaming and billing multiplier.
3. **Monitor** — a model on that route, with its interval, limits and alerts. Try a run limit of **1** before enabling continuous checks. Live checks can incur API charges.

### Try the demo

[Website](https://starlight0798.github.io/CandyWatch/) · [Interactive demo](https://starlight0798.github.io/CandyWatch/demo/) · [Operator guide](https://starlight0798.github.io/CandyWatch/docs/) · [Downloads](https://github.com/Starlight0798/CandyWatch/releases/latest)

For a local, key-free tour, serve **only `site/`** from the repository root:

```sh
python3 -m http.server 8081 --bind 127.0.0.1 --directory site
```

[Website](http://127.0.0.1:8081/) · [Interactive demo](http://127.0.0.1:8081/demo/) · [Operator guide](http://127.0.0.1:8081/docs/) · [Cost calculator](http://127.0.0.1:8081/#calculator)

Choose **Simulate incident**, inspect **Alerts & delivery**, then simulate recovery. The static demo uses fictional routes and 30 days of generated data. It has no connection to your installation.

## What changed on my route?

| Question | Where to look |
| --- | --- |
| Was the answer wrong, badly formatted, incomplete or missing? | Inspect individual checks on the timeline. Track strict pass rate separately from availability. |
| Is only one provider affected? | Compare shared rounds, then inspect latency, first token time and output speed. Keep model settings and request modes aligned. |
| Why did the bill jump? | Check input drift, cache reads, pricing coverage and cost per correct answer. Missing usage stays unknown. |
| Can I catch the next incident? | Send failure and recovery alerts to DingTalk, Telegram, Bark or a webhook. Use a separate read-only listener on mobile. |
| Can I share a result? | Overview exports PNG or SVG cards locally, with route and model names hidden. The period, sample sizes and optional costs can still identify a route. Review the card before sharing. |

Supports **OpenAI Chat Completions, Responses, Anthropic Messages and Gemini**, with optional SSE. One Go process serves the bilingual React dashboard and schedules checks. SQLite keeps history on your host.

### Where does my data go?

- CandyWatch has no built-in usage telemetry. Pricing, scoring and analytics run locally. Checks send the puzzle, model settings, authentication and custom request fields to the provider you configure.
- Alerts and reports may include route names, answer excerpts, diagnostics, usage and cost. Enabling Telegram bot queries starts polling Telegram even without a linked monitor. Test messages also work independently of monitor bindings.
- The key encrypts configuration. Check history, answers and alerts are plaintext. Restrict access to the database, backups and read-only dashboard. Pruning old checks leaves alert excerpts and existing backups intact.

### How much does it cost?

At an **illustrative** $0.0003 per request, one monitor checking every two minutes makes 720 calls/day, or **$6.48 per 30 days**. Every ten minutes costs **$1.30** under the same assumptions. Multiply by your monitor count and use measured usage, cache rates and group multipliers. Set budgets before scaling up.

### Why candy?

Candy V2 asks the model to choose fixed draw counts for two candy shapes before any flavors are revealed. What is the minimum that guarantees an apple and a peach of different shapes? Counts change each round. The generator checks its answer independently by enumeration before sending. [Algorithm](internal/candy/candy.go) · [Tests](internal/candy/candy_test.go)

**Scope:** This measures performance on one Chinese-language task. The dashboard language does not change the prompt. Reasoning settings, protocol, randomness and routing can all affect scores. A change warrants investigation; it cannot identify the underlying model.

## Project

[Roadmap](ROADMAP.md) · [Changes](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Report privately](SECURITY.md) · [Detailed Chinese manual](GUIDE.zh-CN.md)

Licensed under [Apache-2.0](LICENSE). See [NOTICE](NOTICE) and [third-party terms](THIRD_PARTY_NOTICES.md).
