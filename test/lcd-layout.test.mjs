import assert from "node:assert/strict";
import test from "node:test";
import { resolveLcdPaneAssignments } from "../bin/rendering/lcd-layout.js";

test("assigns LCD panes by physical column rather than appearance order", () => {
  const assignments = resolveLcdPaneAssignments([
    { actionId: "right", deviceId: "device", column: 3 },
    { actionId: "left", deviceId: "device", column: 2 },
  ]);

  assert.equal(assignments.get("left"), "left");
  assert.equal(assignments.get("right"), "right");
});

test("assigns LCD panes independently for each device", () => {
  const assignments = resolveLcdPaneAssignments([
    { actionId: "a-right", deviceId: "a", column: 3 },
    { actionId: "b-left", deviceId: "b", column: 0 },
    { actionId: "a-left", deviceId: "a", column: 1 },
    { actionId: "b-right", deviceId: "b", column: 1 },
  ]);

  assert.deepEqual(Object.fromEntries(assignments), {
    "a-left": "left",
    "a-right": "right",
    "b-left": "left",
    "b-right": "right",
  });
});

test("forms additional left-right pairs in column order", () => {
  const assignments = resolveLcdPaneAssignments([
    { actionId: "fourth", deviceId: "device", column: 5 },
    { actionId: "second", deviceId: "device", column: 2 },
    { actionId: "first", deviceId: "device", column: 1 },
    { actionId: "third", deviceId: "device", column: 4 },
  ]);

  assert.equal(assignments.get("first"), "left");
  assert.equal(assignments.get("second"), "right");
  assert.equal(assignments.get("third"), "left");
  assert.equal(assignments.get("fourth"), "right");
});
