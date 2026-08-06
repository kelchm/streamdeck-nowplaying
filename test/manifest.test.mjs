import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { ACTION_IDS } from "../bin/config.js";

const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
const packageJson = JSON.parse(readFileSync("package.json", "utf8"));

test("keeps manifest action IDs aligned with the TypeScript constants", () => {
  assert.deepEqual(
    new Set(manifest.Actions.map((action) => action.UUID)),
    new Set(Object.values(ACTION_IDS)),
  );
});

test("keeps package and four-part manifest versions aligned", () => {
  assert.equal(manifest.Version, `${packageJson.version}.0`);
});

test("builds the configured plugin entrypoint", () => {
  assert.equal(existsSync(manifest.CodePath), true);
});

test("ships each configured property inspector", () => {
  for (const action of manifest.Actions) {
    if (action.PropertyInspectorPath) {
      assert.equal(existsSync(action.PropertyInspectorPath), true);
    }
  }
});
