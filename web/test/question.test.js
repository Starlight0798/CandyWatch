import assert from "node:assert/strict";
import test from "node:test";
import {
  currentVersion,
  questionLabels,
  questionVersions,
  readQuestionVersion,
  setQuestionVersion,
} from "../src/question.ts";

const zh = (text) => text;
const en = (_, text) => text;

test("V3 is the default for missing or invalid version parameters", () => {
  assert.equal(currentVersion, "3");
  assert.deepEqual(questionVersions, ["3", "2", "1"]);
  for (const query of ["", "version=", "version=02", "version=4"]) {
    assert.equal(readQuestionVersion(new URLSearchParams(query)), "3");
  }
});

for (const page of ["history", "rounds"]) {
  test(`${page} links preserve legacy versions and clear them on return to V3`, () => {
    const params = new URLSearchParams({ page, run: "75", version: "3" });
    assert.equal(readQuestionVersion(params), "3");
    for (const version of ["2", "1"]) {
      setQuestionVersion(params, version);
      assert.equal(readQuestionVersion(new URLSearchParams(params.toString())), version);
    }
    setQuestionVersion(params, "3");
    assert.equal(params.toString(), `page=${page}&run=75`);
  });
}

test("V3 uses the supplied Chinese name and keeps the stable scenario ID separate", () => {
  const q = { version: 3, scenario: "parts", scenarioName: "零件箱" };
  for (const t of [zh, en]) {
    const labels = questionLabels(q, t);
    assert.equal(labels.scenarioName, "零件箱");
    assert.equal(labels.scenario, "parts");
    assert.deepEqual(labels.rows, ["A", "B"]);
    assert.equal(labels.strategies.length, 4);
  }
  assert.equal(questionLabels(q, zh).columns[1], "目标 X");
  assert.equal(questionLabels(q, en).columns[1], "Target X");
});

test("legacy questions need no scenario fields and keep their original labels", () => {
  for (const version of [1, 2]) {
    const labels = questionLabels({ version }, zh);
    assert.equal(labels.scenarioName, undefined);
    assert.deepEqual(labels.rows, ["圆形", "五角星"]);
    assert.equal(questionLabels({ version }, en).strategies[0], "Round, both flavors");
  }
});
