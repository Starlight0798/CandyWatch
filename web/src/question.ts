import type { Run } from "./types";

export const questionVersions = ["3", "2", "1"];
export const currentVersion = questionVersions[0];

export const allVersions = "all";

export function readQuestionVersion(params: URLSearchParams, key: "version" | "statsVersion" = "version") {
  const version = params.get(key);
  if (version && questionVersions.includes(version)) return version;
  return key === "version" ? allVersions : currentVersion;
}

export function setQuestionVersion(params: URLSearchParams, version: string) {
  if (version === allVersions) params.delete("version");
  else params.set("version", version);
}

export function questionLabels(
  q: Run["question"],
  t: (zh: string, en: string) => string,
) {
  if (q.version === 3) {
    // All scenarios use the same slot order: A-X, A-Y, A-other, then B.
    return {
      scenario: q.scenario,
      scenarioName: q.scenarioName,
      columns: [t("分组", "Group"), t("目标 X", "Target X"), t("目标 Y", "Target Y"), t("其他", "Other")],
      rows: ["A", "B"],
      strategies: [
        t("A 组取齐 X、Y，B 组取到任一", "Both targets from A, either from B"),
        t("B 组取齐 X、Y，A 组取到任一", "Both targets from B, either from A"),
        t("A 组取 X，B 组取 Y", "X from A, Y from B"),
        t("A 组取 Y，B 组取 X", "Y from A, X from B"),
      ],
    };
  }
  return {
    columns: [t("形状", "Shape"), t("苹果", "Apple"), t("桃子", "Peach"), t("西瓜", "Watermelon")],
    rows: [t("圆形", "Round"), t("五角星", "Star")],
    strategies: [
      t("圆形双口味", "Round, both flavors"),
      t("五角星双口味", "Star, both flavors"),
      t("圆形苹果 + 五角星桃子", "Round apple + star peach"),
      t("圆形桃子 + 五角星苹果", "Round peach + star apple"),
    ],
  };
}
