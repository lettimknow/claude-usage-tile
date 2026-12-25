// Run: node --test
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const tile = fs.readFileSync(path.join(__dirname, "tile.html"), "utf8");
const cut = (from, to) => tile.slice(tile.indexOf(from), tile.indexOf(to));
const { priceOf, modelName, fmtTokens } = new Function(
  cut("var PRICES = {", "var WEB_SEARCH") + cut("function fmtTokens", "function fmtTick") +
  cut("function cap(", "function ymd") + cut("function priceOf", "// One day at API prices") +
  "return { priceOf, modelName, fmtTokens };")();
const price =(key) => priceOf(key) && priceOf(key).map((x) => Number(x.toFixed(6)));

test("prices match the pricing page: input, output, cache read, cache write 5m and 1h", () => {
  assert.deepEqual(price("claude-fable-5-2"), [8, 40, 0.2, 10, 16]);
  assert.deepEqual(price("claude-opus-5-6"), [4, 20, 0.2, 5, 8]);
  assert.deepEqual(price("claude-opus-4-1-20250805"), [15, 75, 1.5, 18.75, 30]);
  assert.deepEqual(price("claude-sonnet-5-6"), [2, 10, 0.1, 2.5, 4]);
  assert.deepEqual(price("claude-haiku-5-5"), [0.1, 0.5, 0.01, 0.125, 0.2]);
  assert.deepEqual(price("claude-haiku-5-5|long"), [0.5, 2.5, 0.05, 0.625, 1]);
  assert.deepEqual(price("claude-opus-5-6|fast|us"), [8.8, 44, 0.44, 11, 17.6]);
});

test("a model newer than the table takes the latest price in its family, others have none", () => {
  assert.deepEqual(price("claude-opus-9"), price("claude-opus-5-6"));
  assert.deepEqual(price("claude-haiku-6-20270101"), price("claude-haiku-5-5"));
  assert.equal(price("some-local-model"), null);
  assert.equal(price("opus-mt-en-ru"), null);
  assert.equal(price("unknown"), null);
});

test("ids with a cloud's date, a context mark or a price mark the tile doesn't know", () => {
  assert.deepEqual(price("claude-opus-4-5@20251101"), price("claude-opus-4-5"));
  assert.deepEqual(price("claude-opus-5-6[1m]|fast"), price("claude-opus-5-6|fast"));
  assert.deepEqual(price("claude-opus-5-6|new"), price("claude-opus-5-6"));
  assert.deepEqual(["claude-opus-4-5@20251101", "claude-opus-5-6[1m]", "claude-3-5-haiku-20241022", "opus-mt-en-ru", "unknown"]
    .map(modelName), ["Opus 4.5", "Opus 5.6", "Haiku 3.5", "opus-mt-en-ru", "Unknown"]);
});

test("token counts round into the next unit", () => {
  assert.deepEqual([999, 1000, 999949, 999950, 999949999, 999950000].map(fmtTokens),
    ["999", "1.0k", "999.9k", "1.0M", "999.9M", "1.0B"]);
});

test("grid levels: quartiles of the active days, outliers apart, the same at any scale", () => {
  const levelsOf = new Function(cut("function levelsOf", "// Days before the selected period") + "return levelsOf;")();
  const levels = (days) => days.map(levelsOf(days));
  const days = [1, 2, 3, 4, 5, 6, 7, 8];
  assert.deepEqual(levels(days), [1, 1, 2, 2, 3, 3, 4, 4]);
  assert.deepEqual(levels(days.map((n) => n * 1e8)), levels(days));
  assert.deepEqual(levels([...days, 100]), [1, 1, 2, 2, 3, 3, 4, 4, 5]);
  assert.deepEqual(levels([5]), [4]);
  assert.equal(levelsOf(days)(0), 1); // messages but no tokens
  assert.equal(levelsOf([])(0), 1);
});

test("the server counts each API response once, across lines and forked sessions", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "usage-tile-"));
  const project = path.join(home, "projects", "p");
  fs.mkdirSync(project, { recursive: true });
  const line = (id, output) => JSON.stringify({ type: "assistant", timestamp: "2026-12-20T12:00:00.000Z", message: {
    id, model: "claude-opus-5-6", content: [], usage: { input_tokens: 1, output_tokens: output,
      cache_read_input_tokens: 100, cache_creation_input_tokens: 10, cache_creation: { ephemeral_1h_input_tokens: 10 } } } });
  fs.writeFileSync(path.join(project, "a.jsonl"), [line("msg_first", 2), line("msg_first", 5)].join("\n"));
  fs.writeFileSync(path.join(project, "fork.jsonl"), [line("msg_first", 5), line("msg_second", 7)].join("\n"));
  const run = spawnSync(process.execPath, [path.join(__dirname, "server", "index.js")], {
    input: '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_usage_stats"}}\n',
    env: { ...process.env, CLAUDE_CONFIG_DIR: home, XDG_CACHE_HOME: home }, encoding: "utf8" });
  fs.rmSync(home, { recursive: true });
  const { days } = JSON.parse(run.stdout).result.structuredContent;
  assert.deepEqual(days[0].usage, { "claude-opus-5-6": [2, 12, 200, 0, 20] });
});
