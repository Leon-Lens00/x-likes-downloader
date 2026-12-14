const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const core = require("../core.js");

test("the MAIN-world interceptor does not reuse the isolated-world core script", () => {
  const manifest = JSON.parse(fs.readFileSync(
    path.join(__dirname, "..", "manifest.json"),
    "utf8",
  ));
  const mainScript = manifest.content_scripts.find((entry) => entry.world === "MAIN");

  assert.deepEqual(mainScript.js, ["interceptor.js"]);
});

test("the completed dashboard exposes queue and historical import controls", () => {
  const popup = fs.readFileSync(path.join(__dirname, "..", "popup.html"), "utf8");
  for (const id of [
    "queueToggle",
    "retryFailed",
    "clearCompleted",
    "startImport",
    "pauseImport",
    "downloadGifs",
    "filenameTemplate",
    "exportBackup",
    "importBackup",
  ]) {
    assert.match(popup, new RegExp(`id=["']${id}["']`));
  }
});

test("the extension exposes a persistent side panel", () => {
  const manifest = JSON.parse(fs.readFileSync(
    path.join(__dirname, "..", "manifest.json"),
    "utf8",
  ));
  assert.equal(manifest.side_panel.default_path, "sidepanel.html");
  assert.ok(manifest.permissions.includes("sidePanel"));
});

test("native downloads use a persistent port and safe DOM rendering", () => {
  const background = fs.readFileSync(path.join(__dirname, "..", "background.js"), "utf8");
  const sidepanel = fs.readFileSync(path.join(__dirname, "..", "sidepanel.js"), "utf8");
  assert.match(background, /connectNative/);
  assert.doesNotMatch(background, /sendNativeMessage/);
  assert.doesNotMatch(sidepanel, /innerHTML\s*=/);
});

test("legacy GIF and stream jobs remain gated by the native helper", () => {
  const background = fs.readFileSync(path.join(__dirname, "..", "background.js"), "utf8");
  const database = fs.readFileSync(path.join(__dirname, "..", "db.js"), "utf8");
  assert.match(background, /\["stream", "gif"\]\.includes\(job\.type\)/);
  assert.match(database, /\["stream", "gif"\]\.includes\(job\.type\)/);
});

test("native host pins tools by hash and verifies the caller origin", () => {
  const nativeHost = fs.readFileSync(
    path.join(__dirname, "..", "native-host", "XLikesNativeHost.cs"),
    "utf8",
  );
  const installer = fs.readFileSync(
    path.join(__dirname, "..", "native-host", "install.ps1"),
    "utf8",
  );
  assert.match(nativeHost, /SHA256\.Create/);
  assert.match(nativeHost, /expectedOrigin/);
  assert.match(nativeHost, /action == "exists"/);
  assert.match(nativeHost, /action == "existsMany"/);
  assert.match(nativeHost, /RedirectStandardOutput = true/);
  assert.doesNotMatch(nativeHost, /FileName\s*=\s*"yt-dlp\.exe"/);
  assert.match(installer, /Get-FileHash -Algorithm SHA256/);
  assert.match(installer, /Copy-Item.*trustedYtDlp/);
});

test("database backup restoration uses one transaction", () => {
  const database = fs.readFileSync(path.join(__dirname, "..", "db.js"), "utf8");
  assert.match(database, /withTransaction\(STORES, "readwrite"/);
});

test("user-facing sources are valid UTF-8 without replacement characters", () => {
  for (const file of [
    "popup.html", "popup.js", "sidepanel.html", "sidepanel.js", "background.js",
    "library.html", "library.js",
  ]) {
    const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
    assert.doesNotMatch(source, /\uFFFD/);
    assert.doesNotMatch(source, /Ã[\u0080-\u00bf]|Ã.|Â[\u0080-\u00bf]|â€¦/);
  }
});

test("historical import bounds its cache and checkpoints only processed posts", () => {
  const content = fs.readFileSync(path.join(__dirname, "..", "content.js"), "utf8");
  assert.match(content, /MEDIA_CACHE_LIMIT\s*=\s*5_000/);
  assert.match(content, /postIds:\s*processedPostIds/);
  assert.doesNotMatch(content, /postIds:\s*\[\.\.\.unseen\]/);
});

test("extractPostId reads a status URL", () => {
  assert.equal(
    core.extractPostId("https://x.com/example/status/1234567890?s=20"),
    "1234567890",
  );
});

test("sanitizePathSegment removes Windows-invalid characters", () => {
  assert.equal(core.sanitizePathSegment('hello: <world>?*'), "hello_ _world___");
});

test("normalizeMediaUrl requests original X images", () => {
  assert.equal(
    core.normalizeMediaUrl(
      "https://pbs.twimg.com/media/ABC123?format=jpg&name=small",
    ),
    "https://pbs.twimg.com/media/ABC123?format=jpg&name=orig",
  );
});

test("normalizeMediaUrl canonicalizes equivalent X image URL formats", () => {
  assert.equal(
    core.normalizeMediaUrl("https://pbs.twimg.com/media/ABC123.jpg?name=small"),
    "https://pbs.twimg.com/media/ABC123?format=jpg&name=orig",
  );
  assert.equal(
    core.normalizeMediaUrl("https://pbs.twimg.com/media/ABC123?name=orig&format=jpg"),
    "https://pbs.twimg.com/media/ABC123?format=jpg&name=orig",
  );
});

test("buildMediaDownloadPath organizes files directly by media type", () => {
  assert.equal(
    core.buildMediaDownloadPath(
      "X-Likes",
      { id: "123" },
      { type: "stream", url: "https://video.twimg.com/video/master.m3u8" },
      1,
    ),
    "X-Likes/Video/123-1.mp4",
  );
  assert.equal(
    core.buildMediaDownloadPath(
      "X-Likes",
      { id: "123" },
      { type: "video", url: "https://video.twimg.com/video.mp4" },
      1,
    ),
    "X-Likes/Video/123-1.mp4",
  );
  assert.equal(
    core.buildMediaDownloadPath(
      "X-Likes",
      { id: "123" },
      { type: "gif", url: "https://video.twimg.com/tweet_video/GIF.mp4" },
      2,
    ),
    "X-Likes/GIF/123-2.gif",
  );
  assert.equal(
    core.buildMediaDownloadPath(
      "X-Likes",
      { id: "123" },
      { type: "image", url: "https://pbs.twimg.com/media/PHOTO?format=png" },
      3,
    ),
    "X-Likes/Imagenes/123-3.png",
  );
});

test("content script injects section-aware save and GIF actions", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));
  const isolated = manifest.content_scripts.find((entry) => entry.js?.includes("content.js"));
  const content = fs.readFileSync(path.join(__dirname, "..", "content.js"), "utf8");

  assert.deepEqual(isolated.css, ["content.css"]);
  assert.match(content, /data-xld-action="gif"/);
  assert.match(content, /data-xld-action="save"/);
  assert.match(content, /GET_SECTION_DATA/);
  assert.match(content, /CREATE_SECTION/);
  assert.match(content, /UPDATE_SECTION/);
  assert.match(content, /xld-section-picker/);
  assert.match(content, /ARCHIVE_POST_TO_SECTION/);
  assert.doesNotMatch(content, /archiveAfterLike/);
  assert.doesNotMatch(content, /suppressedLikeArticles/);
  assert.match(content, /Sin helper/);
});

test("background persists section metadata and exposes collection handlers", () => {
  const background = fs.readFileSync(path.join(__dirname, "..", "background.js"), "utf8");
  for (const message of [
    "GET_SECTIONS",
    "CREATE_SECTION",
    "RENAME_SECTION",
    "ARCHIVE_POST_TO_SECTION",
  ]) assert.match(background, new RegExp(message));
  assert.match(background, /folderName/);
  assert.match(background, /thumbnailUrl/);
  assert.match(background, /itemCount/);
});

test("the GIF action verifies the native helper before queueing work", () => {
  const background = fs.readFileSync(path.join(__dirname, "..", "background.js"), "utf8");
  assert.match(background, /ensureNativeHelperReady/);
  assert.match(background, /permissions\.contains/);
  assert.match(background, /nativeRequest\(\{ action: "ping" \}\)/);
  const functionStart = background.indexOf("async function archivePostAsGifs");
  const queueStart = background.indexOf("XLikesQueueCore.createGifConversionJobs", functionStart);
  const validationStart = background.indexOf("ensureNativeHelperReady", functionStart);
  assert.ok(validationStart > functionStart && validationStart < queueStart);
});

test("native helper converts media with palettegen and paletteuse", () => {
  const nativeHost = fs.readFileSync(
    path.join(__dirname, "..", "native-host", "XLikesNativeHost.cs"),
    "utf8",
  );
  assert.match(nativeHost, /action == "convertGif"/);
  assert.match(nativeHost, /palettegen/);
  assert.match(nativeHost, /paletteuse/);
});

test("buildMediaDownloadPath supports safe naming templates", () => {
  assert.equal(
    core.buildMediaDownloadPath(
      "X-Likes",
      {
        id: "123",
        handle: "@Ada",
        archivedAt: "2026-06-11T12:00:00.000Z",
      },
      { type: "video", url: "https://video.twimg.com/video.mp4" },
      2,
      "{date}-{handle}-{id}-{index}",
    ),
    "X-Likes/Video/2026-06-11-@Ada-123-2.mp4",
  );
});

test("uniqueUrls removes duplicates and non-http URLs", () => {
  assert.deepEqual(
    core.uniqueUrls([
      "https://example.com/a.jpg",
      "blob:https://x.com/abc",
      "https://example.com/a.jpg",
      "https://example.com/b.mp4",
    ]),
    ["https://example.com/a.jpg", "https://example.com/b.mp4"],
  );
});

test("selectDownloadableMedia ignores text-only posts", () => {
  assert.deepEqual(
    core.selectDownloadableMedia({ images: [], videos: [] }, {
      downloadImages: true,
      downloadVideos: true,
    }),
    [],
  );
});

test("selectDownloadableMedia returns only actual images and videos", () => {
  assert.deepEqual(
    core.selectDownloadableMedia({
      images: ["https://pbs.twimg.com/media/photo.jpg"],
      videos: ["https://video.twimg.com/video.mp4"],
      gifs: ["https://video.twimg.com/tweet_video/GIF.mp4"],
      streams: [],
      videoPosters: ["https://pbs.twimg.com/media/poster.jpg"],
    }, {
      downloadImages: true,
      downloadVideos: true,
    }),
    [
      { type: "image", url: "https://pbs.twimg.com/media/photo?format=jpg&name=orig" },
      { type: "video", url: "https://video.twimg.com/video.mp4" },
      { type: "gif", url: "https://video.twimg.com/tweet_video/GIF.mp4" },
    ],
  );
});

test("mergeMedia classifies an animated GIF MP4 only as GIF", () => {
  const animatedGif = "https://video.twimg.com/tweet_video/DUPLICATE.mp4";
  assert.deepEqual(core.mergeMedia(
    { videos: [animatedGif] },
    { gifs: [animatedGif] },
  ), {
    images: [],
    videos: [],
    gifs: [animatedGif],
    streams: [],
  });
});

test("selectBestMp4Variant chooses the highest bitrate direct video", () => {
  assert.equal(
    core.selectBestMp4Variant([
      { content_type: "application/x-mpegURL", url: "https://video.twimg.com/a.m3u8" },
      { content_type: "video/mp4", bitrate: 256000, url: "https://video.twimg.com/low.mp4" },
      { content_type: "video/mp4", bitrate: 2176000, url: "https://video.twimg.com/high.mp4" },
    ]),
    "https://video.twimg.com/high.mp4",
  );
});

test("selectHlsVariant keeps HLS available for the optional native helper", () => {
  assert.equal(
    core.selectHlsVariant([
      { content_type: "video/mp4", url: "https://video.twimg.com/a.mp4" },
      { content_type: "application/x-mpegURL", url: "https://video.twimg.com/a.m3u8" },
    ]),
    "https://video.twimg.com/a.m3u8",
  );
});

test("tweet media extraction rejects URLs outside X media hosts", () => {
  const records = core.extractTweetMediaRecords({
    id_str: "999",
    extended_entities: {
      media: [
        { type: "photo", media_url_https: "https://example.com/tracker.jpg" },
        {
          type: "video",
          video_info: {
            variants: [{
              content_type: "video/mp4",
              bitrate: 9999999,
              url: "https://example.com/payload.mp4",
            }],
          },
        },
      ],
    },
  });

  assert.deepEqual(records, []);
});

test("extractTweetMediaRecords reads photos, videos and animated GIFs from X JSON", () => {
  const records = core.extractTweetMediaRecords({
    data: {
      tweetResult: {
        result: {
          rest_id: "123",
          legacy: {
            extended_entities: {
              media: [
                {
                  type: "photo",
                  media_url_https: "https://pbs.twimg.com/media/PHOTO?format=jpg&name=small",
                },
                {
                  type: "video",
                  video_info: {
                    variants: [
                      { content_type: "video/mp4", bitrate: 256000, url: "https://video.twimg.com/low.mp4" },
                      { content_type: "video/mp4", bitrate: 2176000, url: "https://video.twimg.com/high.mp4" },
                    ],
                  },
                },
                {
                  type: "animated_gif",
                  video_info: {
                    variants: [
                      { content_type: "video/mp4", url: "https://video.twimg.com/tweet_video/GIF.mp4" },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    },
  });

  assert.deepEqual(records, [{
    id: "123",
    media: {
      images: ["https://pbs.twimg.com/media/PHOTO?format=jpg&name=orig"],
      videos: ["https://video.twimg.com/high.mp4"],
      gifs: ["https://video.twimg.com/tweet_video/GIF.mp4"],
      streams: [],
    },
  }]);
});

test("extractTweetMediaRecords derives the MP4 URL for an animated GIF thumbnail", () => {
  const records = core.extractTweetMediaRecords({
    id_str: "456",
    extended_entities: {
      media: [{
        type: "animated_gif",
        media_url_https: "https://pbs.twimg.com/tweet_video_thumb/ABC123.jpg",
        video_info: { variants: [] },
      }],
    },
  });

  assert.deepEqual(records[0].media.gifs, [
    "https://video.twimg.com/tweet_video/ABC123.mp4",
  ]);
});

test("extractTweetMediaRecords reads media embedded in card JSON strings", () => {
  const embedded = JSON.stringify({
    cardTweet: {
      rest_id: "789",
      legacy: {
        extended_entities: {
          media: [{
            type: "video",
            video_info: {
              variants: [{
                content_type: "video/mp4",
                bitrate: 832000,
                url: "https://video.twimg.com/card/video.mp4",
              }],
            },
          }],
        },
      },
    },
  });

  assert.deepEqual(core.extractTweetMediaRecords({ string_value: embedded }), [{
    id: "789",
    media: {
      images: [],
      videos: ["https://video.twimg.com/card/video.mp4"],
      gifs: [],
      streams: [],
    },
  }]);
});
