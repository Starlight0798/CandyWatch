<p align="center"><img src="site/assets/banner.svg" width="100%" alt="CandyWatch · 糖果哨兵"></p>

<h1 align="center">你的 AI，今天降智了吗？</h1>
<p align="center"><strong>HTTP 200 说明接口回答了。CandyWatch 接着看它答对了没有。</strong></p>
<p align="center"><a href="README.md">English</a> · 简体中文 &nbsp; | &nbsp; <a href="#快速部署">快速部署</a> · <a href="https://starlight0798.github.io/CandyWatch/demo/?lang=zh">模拟体验</a> · <a href="GUIDE.zh-CN.md">完整手册</a> · <a href="site/assets/tour.mp4">21 秒视频</a></p>
<p align="center"><a href="LICENSE">Apache-2.0</a> &nbsp; / &nbsp; Go + React &nbsp; / &nbsp; SQLite &nbsp; / &nbsp; <a href="https://github.com/Starlight0798/CandyWatch/actions/workflows/build.yml">构建与检查</a></p>

CandyWatch 是一个可自托管的 AI 模型质量监控工具。把同一道动态推理题交给多条 API 线路，在本地判分，看看哪条更稳定、哪条每答对一次花费更低。**每个监控项每轮只请求一次，无需裁判模型。**

[![模拟演示：发现异常、检查告警、对比线路和查看费用](site/assets/tour.gif)](site/assets/tour.mp4)

*演示使用模拟数据。* [中文概览](site/assets/dashboard-zh.webp) · [模型对比](site/assets/compare.webp) · [费用分析](site/assets/billing.webp) · [手机预览](site/assets/mobile.webp)

## 答对率 100%，为什么还要告警？

我们曾用同一个模型 ID 在三条线路上测了五轮。**收到的 8 份有效回答全部正确，但 15 次请求中有 7 次没拿到有效回答。**

| 线路 | 有效回答 / 请求 | 严格通过 / 有效回答 | 观察结果 |
| --- | ---: | ---: | --- |
| A | 0/5 | — | 5 次 HTTP 400 |
| B | 3/5 | 3/3 | 2 次 HTTP 502 |
| C | 5/5 | 5/5 | 全部通过 |

另一次同题对照里，A 切成流式请求就成功了。碰到这种情况，先排查协议兼容性。查看 [V2 之前的匿名实测记录、成本计算与汇总 CSV](docs/experiments/field-notes.md#答对了八次还有七次请求失败)。

## 快速部署

首次安装，准备 Git、OpenSSL、POSIX Shell 和 Docker Compose v2 或更新版本：

```sh
git clone https://github.com/Starlight0798/CandyWatch.git && cd CandyWatch &&
sh init.sh && docker compose up -d --build
```

打开 **<http://127.0.0.1:8080>**，用 `.env` 里的 `CANDY_PASSWORD` 登录。部署在 Linux 云服务器时，先在自己电脑执行 `ssh -N -L 8080:127.0.0.1:8080 user@server` 并保持连接。管理端口仅限本机访问。将 `CANDY_KEY` 与数据库分开备份，解密配置需要原密钥。**升级时不要重新初始化。**

1. **供应商**：填写名称和 API 基础地址。
2. **分组**：同一供应商下的一条线路，配置密钥、协议、流式开关和计费倍率。
3. **监控项**：选择该线路上的模型，设定间隔、上限和告警。首次建议把次数上限设为 **1**，确认用量后再持续运行。实际探测会消耗 API 额度。

### 先试试看

[官网](https://starlight0798.github.io/CandyWatch/?lang=zh) · [互动演示](https://starlight0798.github.io/CandyWatch/demo/?lang=zh) · [在线文档](https://starlight0798.github.io/CandyWatch/docs/?lang=zh) · [下载](https://github.com/Starlight0798/CandyWatch/releases/latest)

无需账号或密钥。在仓库根目录执行以下命令，**只提供 `site/` 目录**：

```sh
python3 -m http.server 8081 --bind 127.0.0.1 --directory site
```

[官网](http://127.0.0.1:8081/?lang=zh) · [互动 Demo](http://127.0.0.1:8081/demo/?lang=zh) · [文档站](http://127.0.0.1:8081/docs/?lang=zh) · [成本计算器](http://127.0.0.1:8081/?lang=zh#calculator)

点「模拟故障」，查看告警，再点「模拟恢复」。静态 Demo 使用虚构线路和 30 天模拟数据，与真实监控实例完全隔离。

## 从哪里看出线路变了？

| 你关心的问题 | 查看位置 |
| --- | --- |
| 是答错、格式错误、截断，还是请求失败？ | 在近期检测时间轴点开单次记录，分开看严格通过率和可用率。 |
| 只有一家供应商受影响吗？ | 先对齐模型参数和请求方式，再按共同轮次对比回答、延迟、首字时间和输出速度。 |
| 为什么费用突然上涨？ | 查看输入异常、缓存读取、计价覆盖率和每次答对成本。缺失的用量保持未知。 |
| 怎样收到故障和恢复提醒？ | 配置钉钉、Telegram、Bark 或 Webhook。手机可用独立只读入口。 |
| 可以分享结果吗？ | 在「概览」中选「分享」，本地导出隐藏线路和模型名称的 PNG / SVG。时段、样本量和可选费用仍可能让人认出线路，分享前请核对。 |

支持 **OpenAI Chat Completions、Responses、Anthropic Messages 和 Gemini**，均可开启 SSE 流式探测。单个 Go 进程调度任务并提供中英文 React 控制台，SQLite 在本机保存历史。

### 哪些数据会发出去？

- CandyWatch 不内置使用情况遥测。计价、判分和分析均在本地完成。检测会向指定上游发送题目、模型参数、认证信息和自定义请求字段。
- 通知和报表可能包含线路名称、回答节选、诊断、用量和费用。启用 Telegram Bot 查询后，即使未绑定监控也会轮询 Telegram。手动测试推送也独立于监控绑定。
- 密钥加密配置，检测历史、回答和告警以明文保存。请限制数据库、备份和只读看板的访问权限。清理旧检测记录会保留告警中的回答节选和已有备份。

### 每月多少钱？

以每次 **$0.0003** 为例，单条线路每两分钟检查一次，每天 720 次，30 天 **$6.48**；改成每十分钟一次约 **$1.30**。实际费用取决于监控项数量、用量、缓存价格和分组倍率。批量开启前先设好预算。

### 为什么是糖果题？

Candy V2 让模型在揭晓口味前，决定圆形糖和星形糖各抽几颗，保证抽到形状不同的一颗苹果糖和一颗桃子糖。最少要抽多少颗？每轮数字变化，发送前再通过独立枚举核验标准答案。[生成与判分](internal/candy/candy.go) · [测试](internal/candy/candy_test.go)

**如何解读分数：** 这里测量的是一道中文任务上的表现。切换界面语言不会改变题面。推理强度、协议、模型随机性和上游路由都会影响结果。连续异常值得排查，得分无法独立验证模型身份。

## 项目资料

[路线图](ROADMAP.md) · [更新记录](CHANGELOG.md) · [参与贡献](CONTRIBUTING.md) · [私下报告安全问题](SECURITY.md) · [部署、备份与升级](GUIDE.zh-CN.md)

项目采用 [Apache-2.0](LICENSE)，另见 [NOTICE](NOTICE) 和 [第三方授权说明](THIRD_PARTY_NOTICES.md)。
