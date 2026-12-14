const test = require("node:test");
const assert = require("node:assert/strict");

const queueCore = require("../queue-core.js");

test("createDownloadJobs builds stable jobs for each media type", () => {
  const jobs = queueCore.createDownloadJobs({
    id: "123",
    archivedAt: "2026-06-11T00:00:00.000Z",
  }, {
    images: ["https://pbs.twimg.com/media/A?format=jpg"],
    videos: ["https://video.twimg.com/video/A.mp4"],
    gifs: ["https://video.twimg.com/tweet_video/B.mp4"],
  }, {
    folder: "X-Likes",
    downloadImages: true,
    downloadVideos: true,
    downloadGifs: true,
    filenameTemplate: "{date}-{id}-{index}",
  });

  assert.equal(jobs.length, 3);
  assert.deepEqual(jobs.map((job) => job.filename), [
    "X-Likes/Imagenes/2026-06-11-123-1.jpg",
    "X-Likes/Video/2026-06-11-123-1.mp4",
    "X-Likes/GIF/2026-06-11-123-1.gif",
  ]);
  assert.ok(jobs.every((job) => job.status === "pending" && job.attempts === 0));
});

test("createGifConversionJobs creates one GIF per image, video and animation", () => {
  const jobs = queueCore.createGifConversionJobs({ id: "777" }, {
    images: [
      "https://pbs.twimg.com/media/A?format=jpg&name=orig",
      "https://pbs.twimg.com/media/B?format=png&name=orig",
    ],
    videos: ["https://video.twimg.com/ext_tw_video/V.mp4"],
    gifs: ["https://video.twimg.com/tweet_video/G.mp4"],
  }, { folder: "X-Likes", filenameTemplate: "{id}-{index}" });

  assert.equal(jobs.length, 4);
  assert.deepEqual(jobs.map((job) => job.filename), [
    "X-Likes/GIF/777-1-image.gif",
    "X-Likes/GIF/777-2-image.gif",
    "X-Likes/GIF/777-3-video.gif",
    "X-Likes/GIF/777-4-gif.gif",
  ]);
  assert.deepEqual(jobs.map((job) => job.sourceType), ["image", "image", "video", "gif"]);
  assert.ok(jobs.every((job) => job.type === "gif" && job.native));
});

test("section downloads are scoped to one collection and media type folders", () => {
  const jobs = queueCore.createDownloadJobs({ id: "900" }, {
    images: ["https://pbs.twimg.com/media/SECTION?format=jpg"],
    videos: ["https://video.twimg.com/video/SECTION.mp4"],
    gifs: ["https://video.twimg.com/tweet_video/SECTION.mp4"],
  }, {
    folder: "X-Likes",
    sectionId: "section-anime",
    sectionName: "Anime / Kawaii",
    downloadImages: true,
    downloadVideos: true,
    downloadGifs: true,
    filenameTemplate: "{id}-{index}",
  });

  assert.deepEqual(jobs.map((job) => job.filename), [
    "X-Likes/Anime _ Kawaii/Imagenes/900-1.jpg",
    "X-Likes/Anime _ Kawaii/Video/900-1.mp4",
    "X-Likes/Anime _ Kawaii/GIF/900-1.gif",
  ]);
  assert.ok(jobs.every((job) => job.sectionId === "section-anime"));
  assert.ok(jobs.every((job) => job.mediaKey.endsWith(":section-anime")));
});

test("GIF conversions use the selected section and do not collide with original GIFs", () => {
  const jobs = queueCore.createGifConversionJobs({ id: "901" }, {
    gifs: ["https://video.twimg.com/tweet_video/SECTION.mp4"],
  }, {
    folder: "X-Likes",
    sectionId: "section-motion",
    sectionName: "Motion",
    filenameTemplate: "{id}-{index}",
  });

  assert.equal(jobs[0].filename, "X-Likes/Motion/GIF/901-1-gif.gif");
  assert.equal(jobs[0].sectionId, "section-motion");
  assert.match(jobs[0].mediaKey, /:converted:gif:section-motion$/);
});

test("an animated GIF detected as video and GIF creates one original download", () => {
  const url = "https://video.twimg.com/tweet_video/DUPLICATE.mp4";
  const jobs = queueCore.createDownloadJobs({ id: "902" }, {
    videos: [url],
    gifs: [url],
  }, {
    folder: "X-Likes",
    sectionId: "section-gif",
    sectionName: "GIF favoritos",
    downloadImages: true,
    downloadVideos: true,
    downloadGifs: true,
    filenameTemplate: "{id}-{index}",
  });

  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].type, "gif");
  assert.equal(jobs[0].filename, "X-Likes/GIF favoritos/GIF/902-1.gif");
});

test("an animated GIF detected as video and GIF creates one converted GIF", () => {
  const url = "https://video.twimg.com/tweet_video/DUPLICATE.mp4";
  const jobs = queueCore.createGifConversionJobs({ id: "903" }, {
    videos: [url],
    gifs: [url],
  }, {
    folder: "X-Likes",
    sectionId: "section-gif",
    sectionName: "GIF favoritos",
    filenameTemplate: "{id}-{index}",
  });

  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].sourceType, "gif");
  assert.equal(jobs[0].filename, "X-Likes/GIF favoritos/GIF/903-1-gif.gif");
});

test("createDownloadJobs numbers native streams without NaN filenames", () => {
  const jobs = queueCore.createDownloadJobs({ id: "555" }, {
    streams: [
      "https://video.twimg.com/ext_tw_video/one/master.m3u8",
      "https://video.twimg.com/ext_tw_video/two/master.m3u8",
    ],
  }, {
    folder: "X-Likes",
    downloadImages: false,
    downloadVideos: false,
    downloadGifs: false,
    nativeHelperEnabled: true,
    filenameTemplate: "{id}-{index}",
  });

  assert.deepEqual(jobs.map((job) => job.filename), [
    "X-Likes/Video/555-1.mp4",
    "X-Likes/Video/555-2.mp4",
  ]);
});

test("mergeJobs preserves existing progress and adds only missing jobs", () => {
  const existing = [{
    id: "123:video:abc",
    postId: "123",
    status: "completed",
    attempts: 1,
  }];
  const incoming = [
    { id: "123:video:abc", postId: "123", status: "pending", attempts: 0 },
    { id: "123:image:def", postId: "123", status: "pending", attempts: 0 },
  ];

  assert.deepEqual(queueCore.mergeJobs(existing, incoming), [
    existing[0],
    incoming[1],
  ]);
});

test("summarizeJobs reports actionable queue states", () => {
  assert.deepEqual(queueCore.summarizeJobs([
    { status: "pending" },
    { status: "downloading" },
    { status: "completed" },
    { status: "failed" },
    { status: "retrying" },
  ]), {
    total: 5,
    pending: 2,
    downloading: 1,
    completed: 1,
    failed: 1,
  });
});

test("derivePostStatus keeps partial and failed posts retryable", () => {
  assert.equal(queueCore.derivePostStatus([
    { status: "completed" },
    { status: "failed" },
  ]), "partial");
  assert.equal(queueCore.derivePostStatus([
    { status: "failed" },
  ]), "failed");
  assert.equal(queueCore.derivePostStatus([
    { status: "completed" },
  ]), "complete");
});

test("shouldThrottleImport applies backpressure to massive histories", () => {
  assert.equal(queueCore.shouldThrottleImport({ pending: 201, downloading: 0 }), true);
  assert.equal(queueCore.shouldThrottleImport({ pending: 150, downloading: 2 }), false);
});

test("canonicalizeJobs merges legacy duplicate image URLs", () => {
  const jobs = queueCore.canonicalizeJobs([
    {
      id: "old-1",
      postId: "123",
      type: "image",
      url: "https://pbs.twimg.com/media/ABC?format=jpg&name=orig",
      status: "pending",
    },
    {
      id: "old-2",
      postId: "123",
      type: "image",
      url: "https://pbs.twimg.com/media/ABC.jpg?name=orig",
      status: "completed",
    },
  ]);

  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, "https://pbs.twimg.com/media/ABC?format=jpg&name=orig");
  assert.equal(jobs[0].status, "completed");
});

test("mediaKey identifies the same media across different posts", () => {
  const first = queueCore.mediaKey({
    type: "image",
    url: "https://pbs.twimg.com/media/ABC.jpg?name=small",
  });
  const second = queueCore.mediaKey({
    type: "image",
    url: "https://pbs.twimg.com/media/ABC?format=jpg&name=orig",
  });

  assert.equal(first, second);
});

test("filterNewJobs can deduplicate globally or once per post", () => {
  const jobs = [
    { id: "1:image:a", mediaKey: "image:a" },
    { id: "2:image:a", mediaKey: "image:a" },
    { id: "2:video:b", mediaKey: "video:b" },
  ];

  assert.deepEqual(
    queueCore.filterNewJobs(jobs, new Set(), new Set(), new Set(), true)
      .map((job) => job.id),
    ["1:image:a", "2:video:b"],
  );
  assert.deepEqual(
    queueCore.filterNewJobs(jobs, new Set(), new Set(), new Set(), false)
      .map((job) => job.id),
    jobs.map((job) => job.id),
  );
});

test("isTimeWithinWindow supports schedules that cross midnight", () => {
  assert.equal(queueCore.isTimeWithinWindow(60, "23:00", "07:00"), true);
  assert.equal(queueCore.isTimeWithinWindow(12 * 60, "23:00", "07:00"), false);
  assert.equal(queueCore.isTimeWithinWindow(10 * 60, "09:00", "17:00"), true);
});
