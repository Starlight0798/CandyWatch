<p align="center"><img src="docs/assets/hero.zh-CN.svg" width="100%" alt="CandyWatch 糖果哨兵 · 大模型质量监控。星形桃子糖从 9 颗增加到 14 颗，最少抽取数从 20 变为 23。"></p>

<p align="center">
  <strong><a href="#快速部署">快速部署 →</a></strong> &nbsp; · &nbsp;
  <a href="https://starlight0798.github.io/CandyWatch/demo/?lang=zh">互动演示</a> &nbsp; · &nbsp;
  <a href="site/assets/tour.mp4">21 秒视频</a> &nbsp; · &nbsp;
  <a href="README.md">English</a>
</p>

**CandyWatch 糖果哨兵** 是可自托管的大模型 API 质量监控工具。每轮动态生成一道 **Candy V2 糖果推理题**，独立验算后发给同轮的所有线路。用同一道题对比答对率、延迟和每次答对成本。**每个监控项每轮只请求一次，本地判分，无需裁判模型。**

> **两次 HTTP 200，同一个答案，一对一错。** 上图只多了 5 颗星形桃子糖，保证配对的最少抽取数就从 `20` 变成了 `23`。如果连续两轮都答 `20`，第二轮就错了。

<details>
<summary><strong>多了 5 颗桃子糖，为什么最省的抽法反过来了？</strong></summary>

你能摸出糖果的形状，全部抽完才知道口味。抽之前要定好圆形和星形各抽几颗，抽出后不放回。最少抽多少颗，才能保证拿到**形状不同的一颗苹果糖和一颗桃子糖**？

| 示例轮次 | 圆形（苹果 / 桃子 / 西瓜） | 星形（苹果 / 桃子 / 西瓜） | 最省的抽法 | 标准输出 |
| --- | --- | --- | --- | ---: |
| A | 12 / 9 / 4 | 7 / **9** / 5 | 圆形 5 颗 + 星形 15 颗 | `20` |
| B | 12 / 9 / 4 | 7 / **14** / 5 | 圆形 17 颗 + 星形 6 颗 | `23` |

- **A 轮 · 用星形糖凑齐两种口味。** 抽 15 颗星形糖，苹果和桃子一定都有。圆形西瓜糖只有 4 颗，所以抽 5 颗圆形糖就能配成对。
- **B 轮 · 改用圆形糖。** 现在抽 15 颗星形糖，可能拿到 14 颗桃子和 1 颗西瓜。改抽 17 颗圆形糖就能保证苹果和桃子都有，再抽 6 颗星形糖就能配成对。

[看看程序如何验算最少抽取数](#标准答案是怎么算出来的)

</details>

[![模拟演示：发现异常、检查告警、对比线路和查看费用](site/assets/tour.gif)](site/assets/tour.mp4)

<p align="center"><em>模拟数据</em> &nbsp; · &nbsp; <a href="site/assets/dashboard-zh.webp">中文概览</a> · <a href="site/assets/compare.webp">模型对比</a> · <a href="site/assets/billing.webp">费用分析</a> · <a href="site/assets/mobile.webp">手机预览</a></p>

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

### 分享公开看板

**默认关闭 · 仅限 `main` 源码构建 · v1.0.0 未包含**

用 `-public-listen` 设置独立监听地址，在管理端「公开分享」（Public sharing）启用公开看板，逐条勾选要展示的线路。可将 `/viewer/` 反向代理到公开看板端口，管理端口保持私有。[部署手册 →](GUIDE.zh-CN.md)

### 哪些数据会发出去？

- CandyWatch 不内置使用情况遥测。计价、判分和分析均在本地完成。检测会向指定上游发送题目、模型参数、认证信息和自定义请求字段。
- 通知和报表可能包含线路名称、回答节选、诊断、用量和费用。启用 Telegram Bot 查询后，即使未绑定监控也会轮询 Telegram。手动测试推送也独立于监控绑定。
- 密钥加密配置，检测历史、回答和告警以明文保存。请限制数据库、备份和只读看板的访问权限。清理旧检测记录会保留告警中的回答节选和已有备份。

### 每月多少钱？

以每次 **$0.0003** 为例，单条线路每两分钟检查一次，每天 720 次，30 天 **$6.48**；改成每十分钟一次约 **$1.30**。实际费用取决于监控项数量、用量、缓存价格和分组倍率。批量开启前先设好预算。

### 标准答案是怎么算出来的？

Candy V2 先随机选定可行的最优策略和目标答案，再反推表格里的 6 个数量，让 4 种策略中最优的一种比次优至少少抽 2 颗。出题时会避开上一轮的答案和各参与监控项上一次的答案。题目以后仍可能重复，换数字也无法排除缓存命中。

发送前，程序从题面回读数量并核对，再用独立求解器枚举不同抽法的最坏情况，验算最低总数。判分时先去掉首尾空白。以 A 轮为例，`20` 通过，`23` 答错，`20 颗` 则记为格式错误。[生成、验算与判分](internal/candy/candy.go) · [测试](internal/candy/candy_test.go)

**如何解读分数：** 这里测量的是一道中文任务上的表现。切换界面语言不会改变题面。推理强度、协议、模型随机性和上游路由都会影响结果。连续异常值得排查，得分无法独立验证模型身份。

## 项目资料

`Go` `React` `SQLite` &nbsp; [构建与检查](https://github.com/Starlight0798/CandyWatch/actions/workflows/build.yml)

[路线图](ROADMAP.md) · [更新记录](CHANGELOG.md) · [参与贡献](CONTRIBUTING.md) · [私下报告安全问题](SECURITY.md) · [部署、备份与升级](GUIDE.zh-CN.md)

项目采用 [Apache-2.0](LICENSE)，另见 [NOTICE](NOTICE) 和 [第三方授权说明](THIRD_PARTY_NOTICES.md)。
