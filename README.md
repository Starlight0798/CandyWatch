<p align="center"><img src="docs/assets/hero.svg" width="100%" alt="CandyWatch · LLM quality monitoring. With 9 peach stars the minimum draw is 20. With 14 it is 23."></p>

<p align="center">
  <strong><a href="#quick-start">Quick start →</a></strong> &nbsp; · &nbsp;
  <a href="https://starlight0798.github.io/CandyWatch/demo/">Try the demo</a> &nbsp; · &nbsp;
  <a href="site/assets/tour.mp4">21s tour</a> &nbsp; · &nbsp;
  <a href="README.zh-CN.md">简体中文</a>
</p>

**CandyWatch** is a self-hosted LLM API monitor. Each round, it generates a **Candy V2** reasoning puzzle, independently verifies the answer and sends the same puzzle to all participating routes. Compare accuracy, latency and cost per correct answer. **One call per monitor. Local grading. No judge model.**

> **Two HTTP 200s. One wrong answer.** Add five peach stars to the bag above and the minimum draw jumps from `20` to `23`. A route that answers `20` twice passes the first check and fails the second.

<details>
<summary><strong>Why do five extra candies change the winning strategy?</strong></summary>

Pick how many round and star candies to draw without replacement **before** you know their flavors. What's the fewest you need to guarantee an apple and a peach of different shapes?

| Example round | Round (apple / peach / watermelon) | Star (apple / peach / watermelon) | Best draw | Expected reply |
| --- | --- | --- | --- | ---: |
| A | 12 / 9 / 4 | 7 / **9** / 5 | 5 round + 15 stars | `20` |
| B | 12 / 9 / 4 | 7 / **14** / 5 | 17 round + 6 stars | `23` |

- **A · Secure both flavors with stars.** Any 15 stars include apple and peach. Only 4 round candies are watermelon, so any 5 round candies complete the pair.
- **B · Switch to round candies.** Now 15 stars could be 14 peach and 1 watermelon. Drawing 17 round candies guarantees both flavors, and 6 stars guarantee a match.

[How CandyWatch verifies the minimum](#how-does-candywatch-know-the-answer)

</details>

[![Simulated demo: spot an incident, inspect alerts, compare routes and review costs](site/assets/tour.gif)](site/assets/tour.mp4)

<p align="center"><em>Simulated data</em> &nbsp; · &nbsp; <a href="site/assets/dashboard.webp">Overview</a> · <a href="site/assets/compare.webp">Compare</a> · <a href="site/assets/billing.webp">Billing</a> · <a href="site/assets/mobile.webp">Mobile</a></p>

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

### Share a public dashboard

**Off by default · `main` source builds only · not in v1.0.0**

Set a separate listener with `-public-listen`. In the admin console, open **Public sharing**, enable the public dashboard and select each route you want to show. You can reverse proxy `/viewer/` to that listener while keeping the admin port private. [Deployment guide (Chinese) →](GUIDE.zh-CN.md)

### Where does my data go?

- CandyWatch has no built-in usage telemetry. Pricing, scoring and analytics run locally. Checks send the puzzle, model settings, authentication and custom request fields to the provider you configure.
- Alerts and reports may include route names, answer excerpts, diagnostics, usage and cost. Enabling Telegram bot queries starts polling Telegram even without a linked monitor. Test messages also work independently of monitor bindings.
- The key encrypts configuration. Check history, answers and alerts are plaintext. Restrict access to the database, backups and read-only dashboard. Pruning old checks leaves alert excerpts and existing backups intact.

### How much does it cost?

At an **illustrative** $0.0003 per request, one monitor checking every two minutes makes 720 calls/day, or **$6.48 per 30 days**. Every ten minutes costs **$1.30** under the same assumptions. Multiply by your monitor count and use measured usage, cache rates and group multipliers. Set budgets before scaling up.

### How does CandyWatch know the answer?

Candy V2 randomly picks a feasible winning strategy and target answer, then builds the six counts so the best of four strategies beats the runner-up by at least two candies. It avoids the previous round’s answer and each participating monitor’s last answer. Puzzles can recur later; changing counts doesn't rule out caching.

Before dispatch, CandyWatch checks the counts in the rendered prompt, then independently verifies the minimum by enumerating distinct draw plans and their worst-case outcomes. After trimming whitespace, `20` passes round A, `23` is wrong and `20 candies` is a format error. [Generator, solver & grader](internal/candy/candy.go) · [Tests](internal/candy/candy_test.go)

**Scope:** This measures performance on one Chinese-language task. The dashboard language does not change the prompt. Reasoning settings, protocol, randomness and routing can all affect scores. A change warrants investigation; it cannot identify the underlying model.

## Project

`Go` `React` `SQLite` &nbsp; [Builds & checks](https://github.com/Starlight0798/CandyWatch/actions/workflows/build.yml)

[Roadmap](ROADMAP.md) · [Changes](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Report privately](SECURITY.md) · [Detailed Chinese manual](GUIDE.zh-CN.md)

Licensed under [Apache-2.0](LICENSE). See [NOTICE](NOTICE) and [third-party terms](THIRD_PARTY_NOTICES.md).
