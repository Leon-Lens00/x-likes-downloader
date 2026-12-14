const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

test("extension entry scripts have valid JavaScript syntax", () => {
  for (const filename of ["background.js", "content.js", "queue-core.js"]) {
    const sourcePath = path.join(__dirname, "..", filename);
    const result = spawnSync(process.execPath, ["--check", sourcePath], {
      encoding: "utf8",
    });

    assert.equal(result.status, 0, `${filename}: ${result.stderr || result.stdout}`);
  }
});
