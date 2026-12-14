const test = require("node:test");
const assert = require("node:assert/strict");

const backupCore = require("../backup-core.js");

function validJob(index = 1) {
  return {
    id: `${index}:image:key${index}`,
    mediaKey: `image:key${index}`,
    postId: String(index),
    type: "image",
    url: `https://pbs.twimg.com/media/${index}?format=jpg&name=orig`,
    filename: `X-Likes/Imagenes/${index}-1.jpg`,
    status: "completed",
    attempts: 1,
    createdAt: "2026-06-11T00:00:00.000Z",
    updatedAt: "2026-06-11T00:00:00.000Z",
  };
}

test("validateBackup accepts and normalizes a 10000-job backup", () => {
  const jobs = Array.from({ length: 10_000 }, (_, index) => validJob(index + 1));
  const backup = backupCore.validateBackup({
    format: "x-likes-downloader-backup",
    version: 2,
    settings: { enabled: true, folder: "X-Likes", unexpected: "discard" },
    database: { jobs, archive: [], posts: [], imports: [], importSeen: [], events: [], meta: [] },
  });

  assert.equal(backup.database.jobs.length, 10_000);
  assert.equal(backup.settings.folder, "X-Likes");
  assert.equal("unexpected" in backup.settings, false);
});

test("validateBackup clamps settings to safe types and ranges", () => {
  const backup = backupCore.validateBackup({
    format: "x-likes-downloader-backup",
    version: 2,
    settings: {
      enabled: "yes",
      folder: "../../unsafe",
      importLimit: 999_999_999,
      scheduleStart: "99:99",
      filenameTemplate: "{id}:{index}",
      gifMaxSeconds: 999,
      gifFps: 1,
      gifMaxWidth: 9999,
    },
    database: {},
  });

  assert.equal(backup.settings.enabled, true);
  assert.equal(backup.settings.folder, "unsafe");
  assert.equal(backup.settings.importLimit, 250_000);
  assert.equal(backup.settings.scheduleStart, "00:00");
  assert.equal(backup.settings.filenameTemplate, "{id}_{index}");
  assert.equal(backup.settings.gifMaxSeconds, 60);
  assert.equal(backup.settings.gifFps, 5);
  assert.equal(backup.settings.gifMaxWidth, 1920);
});

test("validateBackup accepts image sources converted into GIF jobs", () => {
  const job = {
    ...validJob(),
    id: "1:gif:key1",
    mediaKey: "gif:key1",
    type: "gif",
    sourceType: "image",
    filename: "X-Likes/GIF/1-1.gif",
    native: true,
  };
  const backup = backupCore.validateBackup({
    format: "x-likes-downloader-backup",
    version: 2,
    database: { jobs: [job] },
  });

  assert.equal(backup.database.jobs[0].sourceType, "image");
});

test("validateBackup rejects untrusted URLs and unsafe filenames", () => {
  assert.throws(() => backupCore.validateBackup({
    format: "x-likes-downloader-backup",
    version: 2,
    database: { jobs: [{ ...validJob(), url: "https://evil.example/payload.exe" }] },
  }), /URL no permitida/);

  assert.throws(() => backupCore.validateBackup({
    format: "x-likes-downloader-backup",
    version: 2,
    database: { jobs: [{ ...validJob(), filename: "../escape.jpg" }] },
  }), /Ruta no permitida/);
});

test("validateBackup rejects duplicate primary keys before restoration", () => {
  assert.throws(() => backupCore.validateBackup({
    format: "x-likes-downloader-backup",
    version: 2,
    database: { jobs: [validJob(), validJob()] },
  }), /ID duplicado/);
});
