const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const css = fs.readFileSync(path.join(__dirname, "..", "content.css"), "utf8");

function rule(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "s"))?.[1] || "";
}

test("section picker keeps a dedicated scrollable area for large section lists", () => {
  const dialog = rule(".xld-section-dialog");
  const grid = rule(".xld-section-grid");

  assert.match(dialog, /(?:^|\n)\s*height:\s*min\(/);
  assert.match(dialog, /grid-template-rows:\s*auto auto auto minmax\(0, 1fr\) auto auto/);
  assert.match(grid, /min-height:\s*0/);
  assert.match(grid, /grid-auto-rows:\s*minmax\(96px, auto\)/);
  assert.match(grid, /overflow-y:\s*auto/);
  assert.match(grid, /scrollbar-gutter:\s*stable/);
});

test("section picker exposes a visible themed scrollbar", () => {
  assert.match(css, /\.xld-section-grid::\-webkit-scrollbar\s*\{/);
  assert.match(css, /\.xld-section-grid::\-webkit-scrollbar-thumb\s*\{/);
});
