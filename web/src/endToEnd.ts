import { t } from "./i18n";

export const endToEndLabel = t("端到端答对率", "End-to-end accuracy");
export const endToEndTip = t(
  "严格通过数 ÷ 全部请求数。数值正确且格式合规才算通过，超时、接口错误和不完整响应均计入分母",
  "Strict passes ÷ all requests. Both the number and format must be correct. The total includes timeouts, API errors and incomplete responses",
);

export const endToEndPercent = (pass: number, total: number) =>
  total ? (100 * pass) / total : null;
