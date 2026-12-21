// Regression: save() must be immediately visible to load() in the same
// tick (the 0.0.3/0.0.4 bug re-read the debounced file and the sidebar /
// status bar saw empty data right after a score was recorded).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileStore } from "../out/store/fileStore.js";

test("load() immediately after save() sees the write", () => {
  const dir = mkdtempSync(join(tmpdir(), "ax-store-"));
  const store = new FileStore(dir);
  assert.deepEqual(store.load(), {});
  store.save({ "s1": { sessionId: "s1", turns: [1] } });
  // Same tick — disk write is still pending (150 ms debounce), memory has it.
  assert.equal(store.load().s1.turns.length, 1);
});

test("disk file is written after the debounce window", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ax-store-"));
  const store = new FileStore(dir);
  store.save({ s: 1 });
  await new Promise((r) => setTimeout(r, 250));
  const raw = JSON.parse((await import("node:fs")).readFileSync(join(dir, "ax-scores.json"), "utf8"));
  assert.equal(raw.s, 1);
  store.dispose();
});

test("a fresh instance reloads from disk after a flush (dispose)", () => {
  const dir = mkdtempSync(join(tmpdir(), "ax-store-"));
  const a = new FileStore(dir);
  a.save({ s: 42 });
  a.dispose(); // simulates extension deactivation: flushes the pending write
  const b = new FileStore(dir); // fresh activation re-seeds from disk
  assert.equal(b.load().s, 42);
});
