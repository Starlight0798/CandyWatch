<p align="center"><img src="docs/assets/hero.svg" width="100%" alt="CandyWatch · The minimum draws for the two puzzles are 20 and 23."></p>

<p align="center">
  <strong><a href="#quick-start">Quick start →</a></strong> &nbsp; · &nbsp;
  <a href="https://starlight0798.github.io/CandyWatch/demo/?lang=en">Interactive demo</a> &nbsp; · &nbsp;
  <a href="https://starlight0798.github.io/CandyWatch/docs/?lang=en">Guide</a> &nbsp; · &nbsp;
  <a href="https://github.com/Starlight0798/CandyWatch/releases/latest">Download</a> &nbsp; · &nbsp;
  <a href="README.md" lang="zh-CN">简体中文</a>
</p>

**CandyWatch** is a self-hosted monitor for large language model APIs. Each round sends the same puzzle to all routes due for a check and records request status, answer correctness, latency and cost. Results for routes using the same model ID can be compared by round.

In the example above, increasing the number of peach stars from 9 to 14 changes the minimum draw from `20` to `23`. If both requests return HTTP 200 with the answer `20`, the first answer is correct and the second is wrong.

<details>
<summary><strong>Puzzle rules and optimal draws</strong></summary>

Candies can be distinguished by shape during the draw, but their flavors are revealed only after the draw is complete. The number of round and star candies to draw without replacement must be fixed in advance. The goal is to minimize the total draw while guaranteeing **an apple and a peach of different shapes**.

| Example round | Round (apple / peach / watermelon) | Star (apple / peach / watermelon) | Best draw | Expected reply |
| --- | --- | --- | --- | ---: |
| A | 12 / 9 / 4 | 7 / **9** / 5 | 5 round + 15 stars | `20` |
| B | 12 / 9 / 4 | 7 / **14** / 5 | 17 round + 6 stars | `23` |

- **A · Secure both flavors with stars.** Any 15 stars include apple and peach. Only 4 round candies are watermelon, so any 5 round candies complete the pair.
- **B · Switch to round candies.** Now 15 stars could be 14 peach and 1 watermelon. Drawing 17 round candies guarantees both flavors, and 6 stars guarantee a match.

[Answer generation and verification](#puzzle-generation-verification-and-grading)

</details>

## Comparing routes by round

Compare the `Aurora-4` routes in the simulated data below. On Nova, several wrong answers coincide with a change in context delta. Hover to see both values for a single check or select a cell for details.

[![Public board with a check timeline, accuracy and availability for each shared route](site/assets/board-en.webp)](site/assets/board-en.webp)

<p align="center"><em>Public board · Simulated data</em> &nbsp; · &nbsp; <a href="site/assets/board-mobile-en.webp">Mobile</a> &nbsp; · &nbsp; <a href="site/assets/editor-en.webp">Board editor</a> &nbsp; · &nbsp; <a href="#share-a-public-dashboard">Set it up →</a></p>

- **Scheduled checks.** Each round sends one new Candy V2 puzzle in Chinese to all routes due for a check. Each monitor makes one request.
- **Local grading.** An independent solver verifies the expected answer. CandyWatch counts wrong answers, format errors and failed requests separately.
- **Notifications.** Configurable thresholds trigger failure and recovery alerts via DingTalk, Telegram, Bark or a webhook.

## Field results: strict pass rate and availability

Across five rounds, all three routes used the same requested model ID, the Responses API, low reasoning effort and non-streaming requests. Of 15 requests, 8 produced gradable answers, all correct, and 7 returned HTTP errors. **Strict pass rate: 8/8 (100%). Availability and end-to-end accuracy: both 8/15 (53.3%).** End-to-end accuracy divides strict passes by all requests, so it drops below availability when a gradable answer fails.

| Route | Gradable / sent | Strict passes / gradable | Observations |
| --- | ---: | ---: | --- |
| A | 0/5 | — | Five HTTP 400s |
| B | 3/5 | 3/3 | Two HTTP 502s |
| C | 5/5 | 5/5 | All five passed |

In a separate test with the same puzzle on route A, the non-streaming request returned HTTP 400 and the streaming request returned HTTP 200 with the correct answer. [Anonymized observations, cost calculations and aggregate CSV](docs/experiments/field-notes.md)

## Quick start


For a new installation with Git, OpenSSL, a POSIX shell and Docker Compose v2+:

```sh
git clone https://github.com/Starlight0798/CandyWatch.git && cd CandyWatch &&
sh init.sh && docker compose up -d --build
```

Open **<http://127.0.0.1:8080>** and sign in with `CANDY_PASSWORD` from `.env`. For a remote Linux host, keep `ssh -N -L 8080:127.0.0.1:8080 user@server` running on your computer. Restrict the admin port to local access. Store `CANDY_KEY` separately from database backups; encrypted settings depend on the original key. Run `init.sh` only for initial setup.

With no providers configured, use **Quick start** on the overview to create a provider, group and monitor together. Saving sends one potentially billable request. Review the result and token usage before enabling checks every five minutes. Alternatively, use advanced setup:

1. **Provider** — the service name and base URL.
2. **Group** — a route under that provider: API key, protocol, streaming and billing multiplier.
3. **Monitor** — choose a model on that route. New monitors check every **300 seconds** by default. Chat and Responses start with `medium` reasoning effort. Try a run limit of **1** before enabling continuous checks. Live checks can incur API charges.

### Interactive demo

Choose **Simulate incident** in the [interactive demo](https://starlight0798.github.io/CandyWatch/demo/?lang=en), inspect **Alerts & delivery**, then simulate recovery. Explore 30 days of simulated data without an account or API key.

[![Inspect alerts, compare routes and review costs in 21 seconds](site/assets/tour.gif)](site/assets/tour.mp4)

<p align="center"><a href="site/assets/tour.mp4">21s tour</a> &nbsp; · &nbsp; <a href="site/assets/dashboard.webp">Overview</a> &nbsp; · &nbsp; <a href="site/assets/compare.webp">Compare</a> &nbsp; · &nbsp; <a href="site/assets/billing.webp">Billing</a> &nbsp; · &nbsp; <a href="https://starlight0798.github.io/CandyWatch/?lang=en#calculator">Cost calculator</a></p>

## Analyzing check results

Check results describe each route’s performance on the sampled puzzles. Keep the requested model ID, reasoning effort and request mode constant across rounds. If one route repeatedly answers incorrectly, review the request parameters and the provider’s routing records.

| Metric or task | Where to look |
| --- | --- |
| Check status | Open a timeline entry to distinguish wrong answers, format errors, incomplete responses and failed requests. Review strict pass rate and availability separately. |
| Route differences | In Compare, select shared rounds and inspect answers, latency, time to first token and output speed. |
| Cost changes | Check input drift, cache reads, pricing coverage and cost per correct answer. Missing usage stays unknown. |
| Sharing results | Use Share in Overview to export a PNG or SVG locally with route and model names hidden. Review the time window, sample sizes and costs before posting. |

Supports **OpenAI Chat Completions, Responses, Anthropic Messages and Gemini**, with optional SSE. One Go process serves the bilingual React dashboard and schedules checks. SQLite keeps history on your host.

### Channel diagnostics and cost comparison

Open **Channel diagnostics** from the stethoscope icon in Monitors. The default **3 rounds × 5 combinations** compare protocols, streaming modes and reasoning effort. Each round uses one puzzle across all combinations. Expand the results to see accuracy, latency, input tokens, cache reads and cost.

Review the request count and estimated cost before starting. **Diagnostics incur separate charges outside monitor budgets, statistics and alerts.** Only combinations that pass every round qualify for a recommendation. Review and confirm before applying it.

### Input tokens and context overhead

**Context overhead** is reported input tokens minus an estimated baseline. The admin timeline aligns check results and context deltas by default. View either track on its own, or inspect deltas in check details and channel diagnostics. In **Context analysis**, select 1h, 24h, 7d or 30d and filter by provider, model or protocol to see trends, patterns, same-round comparisons and cost impact.

- For OpenAI Chat and Responses, CandyWatch counts puzzle tokens locally with `o200k_base` (GPT-4o, GPT-4.1, GPT-5, GPT-6, o1, o3, o4) or `cl100k_base` (GPT-3.5, GPT-4), plus an estimated 7 framing tokens.
- For unsupported models, use the lowest reported input for the same model and protocol in the same round (at least two samples, including this check). With no peer, use the median of the monitor’s last 20 matching checks (at least five), matching on group, model, protocol, transport and reasoning effort. Missing input or baseline means the delta is unknown.
- Cost impact is actual cost minus the cost of uncached baseline input with the same output and rates frozen at check time. Cache savings can make it negative. Missing cache usage yields an upper bound when it affects pricing.

At startup, CandyWatch recomputes history locally from retained Candy V2 puzzles and usage. Analysis adds no model API calls and leaves health checks unchanged. Notifications for level shifts, new patterns, budgets and digests can be enabled independently. These notifications and public board options for context data default to off.

### Share a public dashboard

The public page lists only shared routes, with one timeline per row. Hover for a summary or select a cell for details. Filter by model or provider. Route metrics and timelines have independent ranges within the sharing limit.

- Each route starts with its last 100 checks. Your browser remembers your selection of 24 / 48 / 100. Sharing context deltas enables both tracks without requiring token usage disclosure, though visitors may infer input counts from deltas. Time aggregation offers 1h / 6h / 24h / 7d / 30d within the sharing limit, with 24 aligned intervals by default. Switch to 48 or 100 intervals for finer detail. Real gaps stay gray.
- Status colors match the admin console. Green means correct, red incorrect, orange format error or incomplete response, purple request failure and yellow timeout. Details and counts preserve timeout, incomplete response and other statuses separately.
- In the admin console, drag a monitor handle with a mouse or touch, or focus it and use the arrow keys or Home / End. Manual order is saved on the server, and the public board follows it for shared routes only. Temporary issue, name or latency sorts leave the saved order unchanged.
- Reordering is saved independently of monitor settings and keeps diagnostics and check schedules running. New routes are appended and removed routes leave the saved order.

1. Set a separate listener with `-public-listen` and proxy `/` to it. Keep the admin listener on loopback.
2. In **Public sharing**, select routes and fields, set aliases and choose whether to show timelines and puzzle details.
3. Choose open access, a password or a private link. Save and preview before enabling sharing. New monitors stay private until selected.

<details>
<summary><strong>See the editor and mobile view</strong></summary>

<p align="center"><img src="site/assets/editor-en.webp" width="74%" alt="Board editor with access, timeline and privacy settings"> <img src="site/assets/board-mobile-en.webp" width="24%" alt="Mobile public board"></p>

</details>

[Deployment guide](https://starlight0798.github.io/CandyWatch/docs/?lang=en) · [HTTPS admin proxy example](docs/GUIDE.zh-CN.md#https-管理入口nginx-示例)

### Data transmission and storage

- CandyWatch has no built-in usage telemetry. Pricing, scoring and analytics run locally. Checks send the puzzle, model settings, authentication and custom request fields to the provider you configure.
- Alerts and reports may include route names, answer excerpts, diagnostics, usage and cost. Enabling Telegram bot queries starts polling Telegram even without a linked monitor. Test messages also work independently of monitor bindings.
- The key encrypts configuration. Check history, answers and alerts are plaintext. Restrict access to the database, backups and admin console. Pruning old checks leaves alert excerpts and existing backups intact.

### Monthly cost estimate

At an **illustrative** $0.0003 per request, one monitor checking every two minutes makes 720 calls/day, or **$6.48 per 30 days**. Every ten minutes costs **$1.30** under the same assumptions. Multiply by your monitor count and use measured usage, cache rates and group multipliers. Set budgets before scaling up.

### Puzzle generation, verification and grading

Candy V2 randomly picks a feasible winning strategy and target answer, then builds the six counts so the best of four strategies beats the runner-up by at least two candies. It avoids the previous round’s answer and each participating monitor’s last answer.

Before dispatch, CandyWatch checks the counts in the rendered prompt, then independently verifies the minimum by enumerating distinct draw plans and their worst-case outcomes. After trimming whitespace, `20` passes round A, `23` is wrong and `20 candies` is a format error. [Generator, solver & grader](internal/candy/candy.go) · [Tests](internal/candy/candy_test.go)

## Project

`Go` `React` `SQLite` &nbsp; [Builds & checks](https://github.com/Starlight0798/CandyWatch/actions/workflows/build.yml)

[Roadmap](ROADMAP.md) · [Changes](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Report privately](SECURITY.md) · [Detailed Chinese manual](docs/GUIDE.zh-CN.md)

Licensed under [Apache-2.0](LICENSE). See [NOTICE](NOTICE) and [third-party terms](THIRD_PARTY_NOTICES.md).
