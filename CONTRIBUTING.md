# Contributing to CandyWatch

English and Chinese reports and pull requests are welcome. For suspected vulnerabilities, follow [SECURITY.md](SECURITY.md) before posting anything publicly.

## Before you start

- Search existing issues. For a bug, describe a minimal local reproduction, the expected result and what happened. For a feature, describe the user problem and how you would verify the improvement.
- Discuss changes to the database format, probe behavior, billing semantics or access boundaries before implementing them. These changes can affect existing data and real spending.
- Work on a branch in your fork. Use a disposable database, synthetic records and local test servers. Keep real providers, credentials and notification destinations out of tests and examples.

## Verify locally

Use Node.js 24 with npm and the Go version specified in [go.mod](go.mod). Run from the repository root. Build the dashboard first: Go embeds `web/dist`, so an old bundle can hide UI changes.

```sh
npm --prefix web ci
npm --prefix web run build
go vet ./...
go test -race ./...
```

The Go race detector requires a supported platform, cgo and a C compiler. List the checks you ran, the results and any skipped checks with reasons in the pull request. For UI changes, check narrow and wide layouts in both languages. Use synthetic data in screenshots.

## Submit a focused change

1. Keep the diff limited to one problem. Format changed Go files with `gofmt`. Follow nearby TypeScript and CSS conventions. Do not commit generated bundles or local state.
2. Add regression coverage for behavior changes. For changes to probes or billing, explain the effect on requests and cost. Document any migration, backup and rollback steps.
3. Review the diff for sensitive material, including URLs, headers, logs, database files and screenshots. Redact sensitive values before sharing results.
4. Identify the source and license of new dependencies, fonts, icons, prompts and other reused material. Update [third-party notices](THIRD_PARTY_NOTICES.md) and [NOTICE](NOTICE) where applicable. Submit only material you have the right to contribute. See [Apache License 2.0, section 5](LICENSE) for contribution terms.

## 中文指引

欢迎用中文提交问题和 PR。请先搜索已有问题，说明复现步骤、预期和实际结果。涉及数据迁移、探测费用或访问权限的改动，请先讨论。安全问题请按 [安全政策](SECURITY.md) 私下报告。

请使用临时数据库和本地模拟服务，勿连接生产环境。按上方顺序先构建前端，再运行 Go 检查。提交时说明验证结果、未运行的检查及原因；请勿上传真实配置、密钥、数据库或未脱敏截图。
