import assert from "node:assert/strict";
import test from "node:test";
import { versionMarkers } from "../src/versionMarkers.ts";

test("version changes span gaps without marking the first visible check", () => {
  const markers = versionMarkers([[], [1], [1, 1], [], [2], [2], [3]]);
  assert.deepEqual(markers.map((m) => m.label), ["", "", "", "", "V1→2", "", "V2→3"]);
  assert.deepEqual(markers.map((m) => m.boundary), [false, false, false, false, true, false, true]);
});

test("a single time bucket can include multiple versions", () => {
  assert.deepEqual(versionMarkers([[1, 1, 2, 2, 3], [3]]), [
    { boundary: true, label: "V1→2→3" },
    { boundary: false, label: "" },
  ]);
});
