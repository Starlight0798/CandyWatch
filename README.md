<p align="center"><img src="docs/assets/hero.zh-CN.svg" width="100%" alt="CandyWatch 糖果哨兵 · 你的 AI，今天降智了吗？星形桃子糖从 9 颗增加到 14 颗，最少抽取数从 20 变为 23。"></p>

<p align="center">
  <strong><a href="#快速部署">快速部署 →</a></strong> &nbsp; · &nbsp;
  <a href="https://starlight0798.github.io/CandyWatch/demo/?lang=zh">互动演示</a> &nbsp; · &nbsp;
  <a href="https://starlight0798.github.io/CandyWatch/docs/?lang=zh">使用手册</a> &nbsp; · &nbsp;
  <a href="https://github.com/Starlight0798/CandyWatch/releases/latest">下载</a> &nbsp; · &nbsp;
  <a href="README.en.md" lang="en">English</a>
</p>

**CandyWatch 糖果哨兵** 是一款可自托管的 AI 降智监控工具。把同一个模型 ID 放到不同中转站，每两分钟测一次，就能看到**哪条线路从什么时候开始答错，同一轮其他线路答了什么**。

> **HTTP 200 ≠ 模型正常。** 上图只多了 5 颗星形桃子糖，答案就从 `20` 变成了 `23`。如果模型两次都答 `20`，可用性监控会亮两盏绿灯。CandyWatch 会标出第二次答错了。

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

## 同一道题，哪条线路开始答错了？

下图中，`orion-pro` 的两条线路最近都能返回结果。看时间轴最右侧：**Direct 仍然答对，Relay 已经连续答错**。点开色块，就能核对当时的题目、标准答案和实际回答。

[![新版公开看板：三条线路过去 24 小时的正确率、可用率和检测时间轴](site/assets/board-zh.webp)](site/assets/board-zh.webp)

<p align="center"><em>v1.0.1 公开看板 · 模拟数据</em> &nbsp; · &nbsp; <a href="site/assets/board-mobile.webp">手机预览</a> &nbsp; · &nbsp; <a href="site/assets/editor-zh.webp">看板编辑器</a> &nbsp; · &nbsp; <a href="#分享公开看板">配置方法 →</a></p>

- **定时出题**：每轮生成一道中文 Candy V2 糖果题，发给这一轮要检测的所有线路，每个监控项只发一次请求。
- **本地判分**：独立求解器验算标准答案，分别统计答错、格式错误和请求失败，省去裁判模型的费用。
- **异常提醒**：设置触发阈值，通过钉钉、Telegram、Bark 或 Webhook 接收告警和恢复通知。

## 实测：是模型降智，还是接口出了问题？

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
3. **监控项**：选择该线路上的模型，新建时默认每 **300 秒**检测一次，Chat 和 Responses 的推理强度默认为 `medium`。首次建议把次数上限设为 **1**，确认用量后再持续运行。实际探测会消耗 API 额度。

### 先试试看

在[互动演示](https://starlight0798.github.io/CandyWatch/demo/?lang=zh)点「模拟故障」，检查告警，再点「模拟恢复」。演示提供 30 天模拟数据，无需账号或 API 密钥。

[![21 秒操作演示：检查告警、对比线路和查看费用](site/assets/tour.gif)](site/assets/tour.mp4)

<p align="center"><a href="site/assets/tour.mp4">21 秒视频</a> &nbsp; · &nbsp; <a href="site/assets/dashboard-zh.webp">概览</a> &nbsp; · &nbsp; <a href="site/assets/compare.webp">模型对比</a> &nbsp; · &nbsp; <a href="site/assets/billing.webp">费用分析</a> &nbsp; · &nbsp; <a href="https://starlight0798.github.io/CandyWatch/?lang=zh#calculator">成本计算器</a></p>

## 怀疑模型被偷换，先看什么？

先对齐模型 ID、推理强度和请求方式，再看多轮同题结果。**若只有一条线路持续答错，先查它的请求参数和路由变更记录。**

| 你关心的问题 | 查看位置 |
| --- | --- |
| 是答错、格式错误、截断，还是请求失败？ | 在近期检测时间轴点开单次记录，分开看严格通过率和可用率。 |
| 只有这条线路在退步吗？ | 在「模型对比」里只看共同轮次，核对各线路的答案、延迟、首字时间和输出速度。 |
| 为什么费用突然上涨？ | 查看输入异常、缓存读取、计价覆盖率和每次答对成本。缺失的用量保持未知。 |
| 怎么分享一次对比？ | 在「概览」选择「分享」，本地导出隐藏线路和模型名的 PNG / SVG。发布前核对时段、样本量和费用。 |

支持 **OpenAI Chat Completions、Responses、Anthropic Messages 和 Gemini**，均可开启 SSE 流式探测。单个 Go 进程调度任务并提供中英文 React 控制台，SQLite 在本机保存历史。

### 同一条线路，用 Chat 还是 Responses 更划算？

在「监控项」点击听诊器，打开[渠道诊断](GUIDE.zh-CN.md#渠道诊断)。默认用 **3 轮 × 5 种组合**对比协议、流式开关和推理强度。每轮用同一道题，展开结果就能看到哪些组合答对了、用了多少输入和缓存、花了多少钱。

开始前可查看请求数和预估费用。**诊断额外计费，独立于常规预算、统计和告警。** 只有每轮都答对的组合才参与推荐，确认后才会修改监控配置。

### 同一道题，为什么输入 Token 不一样？

[上下文开销](GUIDE.zh-CN.md#上下文开销)是接口上报的输入 Token 减去估算基线。管理端监控卡片、检测详情和渠道诊断都能查看差值，时间轴可切换为蓝色热力图。在「上下文分析」选择近 1 小时、24 小时、7 天或 30 天，按供应商、模型或协议等筛选，查看趋势、变化模式、同轮线路对比和费用影响。

启动时用保留的 Candy V2 题目和用量在本地重算历史，不额外调用模型，也不改变健康判定。阶跃变化、新模式、预算和摘要通知可独立开启；这些通知和公开看板的上下文展示开关默认都关闭。

### 分享公开看板

为团队创建独立的状态页。访客能按模型和服务商筛选线路，查看最近 1 小时到 30 天的表现。时间轴会根据实际检测频率调整刻度。

1. 用 `-public-listen` 配置独立监听地址，将网站根路径 `/` 代理到该端口。管理端保持本机监听。
2. 在「公开分享」勾选线路和字段，调整概览、线路状态、排名、事件和统计方法的顺序。
3. 选择公开、密码或私密链接，保存并预览。确认展示内容后启用分享。新增监控项默认私有。

<details>
<summary><strong>查看编辑器与手机端效果</strong></summary>

<p align="center"><img src="site/assets/editor-zh.webp" width="74%" alt="公开分享编辑器：排序、访问权限和字段选择"> <img src="site/assets/board-mobile.webp" width="24%" alt="手机上的公开看板"></p>

</details>

[公开看板配置](GUIDE.zh-CN.md#公开看板) · [HTTPS 管理入口](GUIDE.zh-CN.md#https-管理入口nginx-示例)

### 哪些数据会发出去？

- CandyWatch 不内置使用情况遥测。计价、判分和分析均在本地完成。检测会向指定上游发送题目、模型参数、认证信息和自定义请求字段。
- 通知和报表可能包含线路名称、回答节选、诊断、用量和费用。启用 Telegram Bot 查询后，即使未绑定监控也会轮询 Telegram。手动测试推送也独立于监控绑定。
- 密钥加密配置，检测历史、回答和告警以明文保存。请限制数据库、备份和管理端的访问权限。清理旧检测记录会保留告警中的回答节选和已有备份。

### 每月多少钱？

以每次 **$0.0003** 为例，单条线路每两分钟检查一次，每天 720 次，30 天 **$6.48**；改成每十分钟一次约 **$1.30**。实际费用取决于监控项数量、用量、缓存价格和分组倍率。批量开启前先设好预算。

### 标准答案是怎么算出来的？

Candy V2 先随机选定可行的最优策略和目标答案，再反推表格里的 6 个数量，让 4 种策略中最优的一种比次优至少少抽 2 颗。出题时会避开上一轮的答案和各参与监控项上一次的答案。

发送前，程序从题面回读数量并核对，再用独立求解器枚举不同抽法的最坏情况，验算最低总数。判分时先去掉首尾空白。以 A 轮为例，`20` 通过，`23` 答错，`20 颗` 则记为格式错误。[生成、验算与判分](internal/candy/candy.go) · [测试](internal/candy/candy_test.go)

## 项目资料

`Go` `React` `SQLite` &nbsp; [构建与检查](https://github.com/Starlight0798/CandyWatch/actions/workflows/build.yml)

[路线图](ROADMAP.md) · [更新记录](CHANGELOG.md) · [参与贡献](CONTRIBUTING.md) · [私下报告安全问题](SECURITY.md) · [部署、备份与升级](GUIDE.zh-CN.md)

项目采用 [Apache-2.0](LICENSE)，另见 [NOTICE](NOTICE) 和 [第三方授权说明](THIRD_PARTY_NOTICES.md)。
