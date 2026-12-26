<p align="center"><img src="docs/assets/hero.svg" width="100%" alt="CandyWatch · Did your AI get dumber today? Detect drops in LLM reasoning quality."></p>

<p align="center"><strong>CandyWatch · Self-hosted detection of LLM reasoning regressions</strong><br>HTTP 200 tells you the request succeeded. Did the model get the answer right?</p>
<p align="center">
  <strong><a href="#quick-start">Quick start →</a></strong> &nbsp; · &nbsp;
  <a href="https://starlight0798.github.io/CandyWatch/demo/?lang=en">Interactive demo</a> &nbsp; · &nbsp;
  <a href="https://starlight0798.github.io/CandyWatch/docs/?lang=en">Guide</a> &nbsp; · &nbsp;
  <a href="https://github.com/Starlight0798/CandyWatch/releases/latest">Download</a> &nbsp; · &nbsp;
  <a href="README.md" lang="zh-CN">简体中文</a>
</p>

## Why test reasoning with a candy puzzle?

**The charm of the candy puzzle is that a child can understand the question, but solving it takes careful reasoning about the worst case.**

A bag holds round and star-shaped candies in three flavors: apple, peach and watermelon. You know the counts and can feel the shapes, but you can’t tell the flavors until you’ve finished drawing. Decide in advance how many of each shape to take. **What’s the smallest total that guarantees an apple and a peach of different shapes?**

One fewer and bad luck could spoil the pair. One more and the plan is no longer optimal. A single integer is enough to grade the answer.

A familiar test is also easy to spot. **If a relay sends recognizable test prompts to a better model route, your dashboard could stay green while everyday requests go elsewhere.** Changing the numbers alone leaves the familiar wording intact.

To make that harder, **CandyWatch keeps the math but never sends the original candy puzzle.** Each round, Candy V3 randomly selects one of [12 scenarios](internal/candy/scenario.go) written in Chinese. With the same counts, two bins of parts or two decks of cards give exactly the same minimum.

![The original candy puzzle and two V3 variants use the same counts: 12, 9, 4 and 7, 9, 5. All have a minimum of 20. Only the variants are sent.](docs/assets/candy-v3.svg)

<details>
<summary>Why 20? What happens if you change just one number?</summary>

Bins A and B hold `12, 9, 4` and `7, 9, 5` red, blue and white parts respectively. Five draws from A guarantee red or blue. Fifteen from B guarantee both, so you can always pair red and blue across bins. The four possible strategies require 23, 20, 27 and 32 draws, so **20** is optimal. Increase the blue count in B from 9 to 14 and a different strategy wins at **23**.

</details>

## Compare model routes

Every route in a round gets the same prompt. CandyWatch independently verifies the solution before sending and grades each reply locally so you can compare accuracy, latency and cost across providers.

Check history and timelines show all versions by default. Timelines mark where the puzzle version changed. Accuracy defaults to V3; select V1 or V2 to see its results separately. Billing includes all versions.

[![Public board: separate panels for results and context deltas from the last 100 checks](site/assets/board-en.webp)](site/assets/board-en.webp)

<p align="center"><em>Simulated data · Timeline panels stack by default and always stack on phones. On wide screens, you can place them <a href="site/assets/board-side-en.webp">side by side</a>.</em></p>

- **Review the last 100 checks.** Hover over a cell to highlight the result and [context delta](https://starlight0798.github.io/CandyWatch/docs/?lang=en#context) for the same check. Click either cell to open the same details.
- **Troubleshoot a route.** Channel diagnostics compare protocols, streaming modes and reasoning effort. These additional model calls are billed separately.
- **Get alerts.** Send incident and recovery notifications via DingTalk, Telegram, Bark or a webhook.

**Why track availability separately?** In [one field test](docs/experiments/field-notes.md), three routes handled 15 requests. Seven returned HTTP errors. All eight gradable answers passed. That’s a **100%** strict pass rate (8/8), but availability and end-to-end accuracy were both **53.3%** (8/15).

## Quick start

For a fresh install, use Git, OpenSSL, a POSIX shell and Docker Compose v2+:

```sh
git clone https://github.com/Starlight0798/CandyWatch.git && cd CandyWatch &&
sh init.sh && docker compose up -d --build
```

1. Open **<http://127.0.0.1:8080>** and sign in with `CANDY_PASSWORD` from `.env`. For a remote host, first run `ssh -N -L 8080:127.0.0.1:8080 user@server` on your computer and keep it connected.
2. In **Overview → Quick start**, enter your provider, base URL, protocol, API key and model. Saving sends **one potentially billable request**.
3. Review the result and usage before enabling checks every five minutes. [Estimate monthly cost →](https://starlight0798.github.io/CandyWatch/?lang=en#calculator)

Supports OpenAI Chat Completions, Responses, Anthropic Messages and Gemini, all with optional SSE streaming.

> Run `init.sh` only on first install. Keep the admin listener on loopback. Settings are encrypted, but check history, answers and alerts are stored in plaintext. Restrict database access and [back up](https://starlight0798.github.io/CandyWatch/docs/?lang=en#backup) `CANDY_KEY` separately from the database.

## Interactive demo

[Open the demo](https://starlight0798.github.io/CandyWatch/demo/?lang=en) and simulate an incident and recovery to see how alerts work. No account or API key required.

[![Inspect alerts, compare routes and review costs in 21 seconds](site/assets/tour.gif)](site/assets/tour.mp4)

<p align="center"><a href="site/assets/tour.mp4">21-second video</a> &nbsp; · &nbsp; <a href="site/assets/dashboard.webp">Full dashboard</a></p>

| [Compare models](site/assets/compare.webp) · Which route is more consistent? | [Billing](site/assets/billing.webp) · Where does the money go? |
| :---: | :---: |
| [![Pass rates and latency by route](site/assets/compare.webp)](site/assets/compare.webp) | [![Usage, spending trends and costs by route](site/assets/billing.webp)](site/assets/billing.webp) |

## Share a public dashboard

Set a separate listener with `-public-listen`. In **Public sharing**, select routes and fields, then preview the board before enabling open access, a password or a private link. **New routes stay private by default.** [Setup guide →](https://starlight0798.github.io/CandyWatch/docs/?lang=en#board)

<p align="center"><a href="site/assets/editor-en.webp"><img src="site/assets/editor-en.webp" width="74%" alt="Board editor: routes, access controls and shared fields"></a> <a href="site/assets/board-mobile-en.webp"><img src="site/assets/board-mobile-en.webp" width="24%" alt="Stacked timeline panels on mobile"></a></p>

You can share context deltas without publishing raw token usage. Visitors may still infer input counts from the deltas.

## Project

[Deployment guide](https://starlight0798.github.io/CandyWatch/docs/?lang=en) · [Chinese manual](docs/GUIDE.zh-CN.md) · [Puzzle generator and grader](internal/candy/candy.go) · [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Report a security issue](SECURITY.md)

Go · React · SQLite · [Builds and checks](https://github.com/Starlight0798/CandyWatch/actions/workflows/build.yml) · [Apache-2.0](LICENSE) · [NOTICE](NOTICE) · [Third-party terms](THIRD_PARTY_NOTICES.md)
