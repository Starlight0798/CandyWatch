# Security policy

## Report privately

If a problem could expose credentials, bypass access controls, leak monitoring data or trigger unauthorized requests or charges, **do not open a public issue or pull request**. This includes reports about read-only views, shared links, backups and notifications.

1. In the CandyWatch repository, open **Security → Advisories → Report a vulnerability** if available. Check that the report is private before submitting.
2. If the button is unavailable, use a private contact explicitly published by a maintainer. If none is listed, ask for a private reporting channel in a public issue **without any details about the issue or affected installation**.
3. Coordinate disclosure with the maintainers before publishing details or a fix.

Include the version or commit, operating system, deployment method, affected feature, required access, expected behavior and impact. Describe how to reproduce the problem on an isolated local instance with synthetic data. Report which versions you actually checked. Do not test against other users’ deployments or live providers.

Never send live credentials, cookies, share URLs, private endpoints, Telegram tokens or chat IDs, raw request bodies, database files, backups or full logs. Replace sensitive values with fictional examples. Check screenshots and metadata too.

## If something was exposed

Revoke or rotate exposed credentials at their source immediately. Restrict access to the affected service, remove public copies where possible, and review provider usage and billing. Deleting a post alone does not invalidate a credential.

## 中文指引

发现可能泄露数据、绕过权限或触发未授权调用的问题，请勿公开提交细节、截图或修复 PR。优先使用仓库 **Security → Advisories → Report a vulnerability** 私下报告。若入口不可用，请使用维护者公布的私密联系方式；如未公布，仅公开询问私密报告渠道。

可用中文说明版本、部署方式、影响和本地复现步骤。请用虚构数据，勿发送密钥、分享链接、数据库、备份或原始日志。如已泄露凭据，请立即在签发方撤销或轮换，并核查用量与账单。
