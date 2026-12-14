(function exposeQueueCore(root, factory) {
  const core = typeof module === "object" && module.exports
    ? require("./core.js")
    : root.XLikesCore;
  const api = factory(core);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.XLikesQueueCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createQueueCore(core) {
  "use strict";

  function hashString(value) {
    let hash = 2166136261;
    for (const character of String(value)) {
      hash ^= character.charCodeAt(0);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function mediaKey(item) {
    const url = item?.type === "image"
      ? core.normalizeMediaUrl(item?.url)
      : String(item?.url || "");
    return `${item?.type || "media"}:${hashString(url)}`;
  }

  function scopedKey(key, settings = {}) {
    return settings.sectionId ? `${key}:${settings.sectionId}` : key;
  }

  function targetFolder(settings = {}) {
    return settings.sectionName
      ? `${settings.folder || "X-Likes"}/${core.sanitizePathSegment(settings.sectionName)}`
      : settings.folder;
  }

  function createDownloadJobs(post, media, settings) {
    const selected = core.selectDownloadableMedia(media, settings);
    const indexes = { image: 0, video: 0, gif: 0, stream: 0 };

    return selected.map((item) => {
      const index = ++indexes[item.type];
      const native = item.type === "stream" || item.type === "gif";
      const key = scopedKey(mediaKey(item), settings);
      return {
        id: `${post.id}:${key}`,
        mediaKey: key,
        postId: String(post.id),
        postUrl: post.url || null,
        author: post.author || null,
        handle: post.handle || null,
        thumbnailUrl: post.thumbnailUrl || null,
        publishedAt: post.publishedAt || null,
        sectionId: settings.sectionId || null,
        type: item.type,
        sourceType: item.type,
        native,
        url: item.url,
        filename: core.buildMediaDownloadPath(
          targetFolder(settings),
          post,
          item,
          index,
          settings.filenameTemplate,
        ),
        status: "pending",
        attempts: 0,
        downloadId: null,
        error: null,
        createdAt: post.archivedAt || new Date().toISOString(),
        updatedAt: post.archivedAt || new Date().toISOString(),
      };
    });
  }

  function createGifConversionJobs(post, media, settings) {
    const merged = core.mergeMedia(media);
    const sources = [
      ...merged.images.map((url) => ({ sourceType: "image", url })),
      ...merged.videos.map((url) => ({ sourceType: "video", url })),
      ...merged.gifs.map((url) => ({ sourceType: "gif", url })),
      ...merged.streams.map((url) => ({ sourceType: "stream", url })),
    ];
    const timestamp = post.archivedAt || new Date().toISOString();

    return sources.map((source, offset) => {
      const item = { type: "gif", url: source.url };
      const key = scopedKey(`${mediaKey(item)}:converted:${source.sourceType}`, settings);
      const baseFilename = core.buildMediaDownloadPath(
        targetFolder(settings),
        post,
        item,
        offset + 1,
        settings.filenameTemplate,
      );
      return {
        id: `${post.id}:${key}`,
        mediaKey: key,
        postId: String(post.id),
        postUrl: post.url || null,
        author: post.author || null,
        handle: post.handle || null,
        thumbnailUrl: post.thumbnailUrl || null,
        publishedAt: post.publishedAt || null,
        sectionId: settings.sectionId || null,
        type: "gif",
        sourceType: source.sourceType,
        native: true,
        url: source.url,
        filename: baseFilename.replace(/\.gif$/i, `-${source.sourceType}.gif`),
        status: "pending",
        attempts: 0,
        downloadId: null,
        error: null,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
    });
  }

  function filterNewJobs(
    incoming,
    existingIds = new Set(),
    archivedIds = new Set(),
    archivedMediaKeys = new Set(),
    globalDedupe = true,
  ) {
    const accepted = [];
    const seenIds = new Set(existingIds);
    const seenMedia = new Set(archivedMediaKeys);

    for (const original of incoming || []) {
      const job = { ...original, mediaKey: original.mediaKey || mediaKey(original) };
      if (seenIds.has(job.id) || archivedIds.has(job.id)) continue;
      if (globalDedupe && seenMedia.has(job.mediaKey)) continue;
      accepted.push(job);
      seenIds.add(job.id);
      if (globalDedupe) seenMedia.add(job.mediaKey);
    }
    return accepted;
  }

  function mergeJobs(existing, incoming) {
    const jobs = [...(existing || [])];
    const ids = new Set(jobs.map((job) => job.id));
    for (const job of incoming || []) {
      if (!ids.has(job.id)) {
        jobs.push(job);
        ids.add(job.id);
      }
    }
    return jobs;
  }

  function summarizeJobs(jobs) {
    const summary = { total: 0, pending: 0, downloading: 0, completed: 0, failed: 0 };
    for (const job of jobs || []) {
      summary.total += 1;
      if (job.status === "completed") summary.completed += 1;
      else if (job.status === "failed") summary.failed += 1;
      else if (job.status === "downloading") summary.downloading += 1;
      else summary.pending += 1;
    }
    return summary;
  }

  function derivePostStatus(jobs) {
    if (!jobs?.length) return "no-media";
    const statuses = new Set(jobs.map((job) => job.status));
    if ([...statuses].every((status) => status === "completed")) return "complete";
    if ([...statuses].every((status) => status === "failed")) return "failed";
    if (statuses.has("completed") && statuses.has("failed")) return "partial";
    return "processing";
  }

  function shouldThrottleImport(summary, highWaterMark = 200) {
    return Number(summary?.pending || 0) + Number(summary?.downloading || 0) > highWaterMark;
  }

  function isTimeWithinWindow(minutes, start = "00:00", end = "23:59") {
    const parse = (value) => {
      const [hours, mins] = String(value).split(":").map(Number);
      return hours * 60 + mins;
    };
    const from = parse(start);
    const to = parse(end);
    if (!Number.isFinite(from) || !Number.isFinite(to)) return true;
    if (from === to) return true;
    return from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
  }

  function canonicalizeJobs(jobs) {
    const priorities = {
      completed: 5,
      downloading: 4,
      retrying: 3,
      pending: 2,
      failed: 1,
    };
    const canonical = new Map();

    for (const original of jobs || []) {
      const url = original.type === "image"
        ? core.normalizeMediaUrl(original.url)
        : original.url;
      const id = `${original.postId}:${original.type}:${hashString(url)}`;
      const job = { ...original, id, url };
      job.mediaKey = original.mediaKey || mediaKey(job);
      const previous = canonical.get(id);
      if (!previous || (priorities[job.status] || 0) > (priorities[previous.status] || 0)) {
        canonical.set(id, job);
      }
    }

    return [...canonical.values()];
  }

  return {
    canonicalizeJobs,
    createDownloadJobs,
    createGifConversionJobs,
    derivePostStatus,
    filterNewJobs,
    hashString,
    isTimeWithinWindow,
    mediaKey,
    mergeJobs,
    shouldThrottleImport,
    summarizeJobs,
  };
});
