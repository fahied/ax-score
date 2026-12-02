// Flag formula: F_jd = 1 [ score < 3 OR (baseline - current) >= 2 ]
// Run with: node --test test/  (after npm run compile)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  flagForDim,
  computeFlags,
  resolveBaseline,
  CLEAN_BASELINE,
} from "../out/evaluator/flags.js";

test("clean: score 3 vs clean baseline -> no flag", () => {
  const r = flagForDim(3, 3);
  assert.equal(r.flag, false);
  assert.equal(r.reason, null);
});

test("absolute: score 2 (any baseline >= 2) -> flagged absolute", () => {
  const r = flagForDim(2, 3);
  assert.equal(r.flag, true);
  assert.equal(r.reason, "absolute");
});

test("absolute: score 1 vs baseline 5 -> absolute+decline", () => {
  const r = flagForDim(1, 5);
  assert.equal(r.flag, true);
  assert.equal(r.reason, "absolute+decline");
});

test("relative decline: 5 -> 3 (into the normal band) -> flagged decline", () => {
  const r = flagForDim(3, 5);
  assert.equal(r.flag, true);
  assert.equal(r.reason, "decline");
  assert.equal(r.delta, 2);
});

test("boundary: exactly -2 flags, -1 does not", () => {
  assert.equal(flagForDim(3, 5).flag, true); // -2
  assert.equal(flagForDim(4, 5).flag, false); // -1
});

test("recovery does not erase deficiency: 4 with 5->2 history still absolute", () => {
  // score 2 < 3 regardless of baseline
  assert.equal(flagForDim(2, 2).flag, true);
});

test("computeFlags: all four dims against clean baseline", () => {
  const scores = { clarity: 4, actionability: 3, fidelity: 2, efficiency: 5 };
  const r = computeFlags(scores, CLEAN_BASELINE);
  assert.equal(r.any, true);
  assert.equal(r.per.fidelity.flag, true);
  assert.equal(r.per.fidelity.reason, "absolute");
  assert.equal(r.per.clarity.flag, false);
  assert.equal(r.per.efficiency.flag, false);
});

test("resolveBaseline: clean mode -> fixed 3", () => {
  const b = resolveBaseline("clean", undefined, undefined);
  assert.deepEqual(b, CLEAN_BASELINE);
});

test("resolveBaseline: first-turn uses first-turn scores when present", () => {
  const first = { clarity: 5, actionability: 4, fidelity: 4, efficiency: 5 };
  assert.deepEqual(resolveBaseline("first-turn", first), first);
  // first-turn with NO first turn yet falls back to clean
  assert.deepEqual(resolveBaseline("first-turn", undefined), CLEAN_BASELINE);
});

test("resolveBaseline: manual uses manual values", () => {
  const manual = { clarity: 4, actionability: 4, fidelity: 4, efficiency: 4 };
  assert.deepEqual(resolveBaseline("manual", undefined, manual), manual);
  // manual with no values -> clean
  assert.deepEqual(resolveBaseline("manual", undefined, undefined), CLEAN_BASELINE);
});
