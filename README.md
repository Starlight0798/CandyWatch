<p align="center"><img src="docs/assets/hero.zh-CN.svg" width="100%" alt="CandyWatch 糖果哨兵 · 两轮糖果题的最少抽取数分别为 20 和 23。"></p>

<p align="center">
  <strong><a href="#快速部署">快速部署 →</a></strong> &nbsp; · &nbsp;
  <a href="https://starlight0798.github.io/CandyWatch/demo/?lang=zh">互动演示</a> &nbsp; · &nbsp;
  <a href="https://starlight0798.github.io/CandyWatch/docs/?lang=zh">使用手册</a> &nbsp; · &nbsp;
  <a href="https://github.com/Starlight0798/CandyWatch/releases/latest">下载</a> &nbsp; · &nbsp;
  <a href="README.en.md" lang="en">English</a>
</p>

**两次请求都返回 HTTP 200，模型答对了几次？** 上图两道题的答案分别是 `20` 和 `23`。如果模型两次都答 `20`，它只答对了一次。

**CandyWatch** 是自托管的 LLM API 监控工具。每轮给各条待测线路发同一道随机糖果题，在本地判分，帮你比较同一模型在不同供应商的答题表现、延迟和费用。

[![公开看板：最近 100 次检测的答题结果与上下文差值分区展示](site/assets/board-zh.webp)](site/assets/board-zh.webp)

<p align="center"><em>模拟数据 · 时间轴默认上下分区，宽屏可切换为<a href="site/assets/board-side-zh.webp">左右分区</a>，手机始终上下显示。</em></p>

- **看最近 100 次**：悬停色块，同步高亮同一次检测的答题结果与[上下文差值](docs/GUIDE.zh-CN.md#上下文开销)。点击任一分区的色块查看同一份详情。
- **排查线路**：用[渠道诊断](docs/GUIDE.zh-CN.md#渠道诊断)对比协议、流式开关和推理强度。诊断会额外调用模型，单独计费。
- **接收提醒**：通过钉钉、Telegram、Bark 或 Webhook 接收异常和恢复通知。

**为什么通过率 100%，却只有一半请求拿到正确答案？** [一次实测](docs/experiments/field-notes.md)中，15 次请求有 7 次返回 HTTP 错误，其余 8 次全部答对。严格通过率为 **100%**（8/8），可用率和端到端答对率都只有 **53.3%**（8/15）。

## 快速部署

首次安装需要 Git、OpenSSL、POSIX Shell 和 Docker Compose v2+：

```sh
git clone https://github.com/Starlight0798/CandyWatch.git && cd CandyWatch &&
sh init.sh && docker compose up -d --build
```

1. 打开 **<http://127.0.0.1:8080>**，用 `.env` 中的 `CANDY_PASSWORD` 登录。远程部署请先在本机运行 `ssh -N -L 8080:127.0.0.1:8080 user@server` 并保持连接。
2. 在「概览 → 快速接入」填写供应商、API 地址、协议、密钥和模型。保存后**只检测一次**，会消耗 API 额度。
3. 查看结果和用量，再决定是否开启每 5 分钟一次的持续监控。[估算月费 →](https://starlight0798.github.io/CandyWatch/?lang=zh#calculator)

支持 OpenAI Chat Completions、Responses、Anthropic Messages 和 Gemini，均可开启 SSE 流式检测。

> `init.sh` 只在首次安装时运行。管理端请保持本机监听。配置加密，检测历史、回答和告警以明文存储。请限制数据库访问，并将 `CANDY_KEY` 与数据库[分开备份](docs/GUIDE.zh-CN.md#数据更新与备份)。

## 互动演示

[打开演示](https://starlight0798.github.io/CandyWatch/demo/?lang=zh)，点击「模拟故障」再「模拟恢复」，体验告警流程。无需账号或 API 密钥。

[![21 秒操作演示：检查告警、对比线路和查看费用](site/assets/tour.gif)](site/assets/tour.mp4)

<p align="center"><a href="site/assets/tour.mp4">21 秒视频</a> &nbsp; · &nbsp; <a href="site/assets/dashboard-zh.webp">概览大图</a></p>

| [模型对比](site/assets/compare.webp) · 哪条线路答得更稳？ | [费用分析](site/assets/billing.webp) · 钱花在哪条线路？ |
| :---: | :---: |
| [![模型对比：各线路的通过率与延迟](site/assets/compare.webp)](site/assets/compare.webp) | [![费用分析：用量、费用趋势与线路明细](site/assets/billing.webp)](site/assets/billing.webp) |

## 分享公开看板

用 `-public-listen` 单独开启看板端口，在「公开分享」选择线路和字段，预览后再开放访问。支持公开、密码和私密链接。**新增线路默认不公开。** [配置教程 →](docs/GUIDE.zh-CN.md#公开看板)

<p align="center"><a href="site/assets/editor-zh.webp"><img src="site/assets/editor-zh.webp" width="74%" alt="看板编辑器：选择线路、访问权限和公开字段"></a> <a href="site/assets/board-mobile.webp"><img src="site/assets/board-mobile.webp" width="24%" alt="手机上的上下分区时间轴"></a></p>

可单独分享上下文差值，不公开原始 Token 用量。注意：访客仍可能根据差值推测输入量。

## 项目资料

[部署与运维](docs/GUIDE.zh-CN.md) · [糖果题规则](docs/GUIDE.zh-CN.md#糖果题) · [出题与判分源码](internal/candy/candy.go) · [路线图](ROADMAP.md) · [更新记录](CHANGELOG.md) · [参与贡献](CONTRIBUTING.md) · [报告安全问题](SECURITY.md)

Go · React · SQLite · [构建与检查](https://github.com/Starlight0798/CandyWatch/actions/workflows/build.yml) · [Apache-2.0](LICENSE) · [NOTICE](NOTICE) · [第三方授权](THIRD_PARTY_NOTICES.md)
