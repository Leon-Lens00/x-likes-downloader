(function exposeCore(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.XLikesCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createCore() {
  "use strict";

  function extractPostId(url) {
    const match = String(url || "").match(/\/status\/(\d+)/);
    return match ? match[1] : null;
  }

  function sanitizePathSegment(value) {
    return String(value || "unknown")
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/[. ]+$/g, "")
      .slice(0, 80) || "unknown";
  }

  function sanitizeFolder(value) {
    return String(value || "X-Likes")
      .split(/[\\/]+/)
      .filter(Boolean)
      .map(sanitizePathSegment)
      .join("/") || "X-Likes";
  }

  function normalizeMediaUrl(url) {
    try {
      const parsed = new URL(url);
      if (parsed.hostname === "pbs.twimg.com" && parsed.pathname.startsWith("/media/")) {
        const extensionMatch = parsed.pathname.match(/\.([a-z0-9]{2,5})$/i);
        const format = parsed.searchParams.get("format") || extensionMatch?.[1];
        if (extensionMatch) parsed.pathname = parsed.pathname.slice(0, -extensionMatch[0].length);
        parsed.search = "";
        if (format) parsed.searchParams.set("format", format.toLowerCase());
        parsed.searchParams.set("name", "orig");
      }
      return parsed.toString();
    } catch {
      return url;
    }
  }

  function uniqueUrls(urls) {
    return [...new Set((urls || []).filter((url) => /^https?:\/\//i.test(url)))];
  }

  function isTrustedMediaUrl(url, type) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:") return false;
      return type === "image"
        ? parsed.hostname === "pbs.twimg.com" && parsed.pathname.startsWith("/media/")
        : parsed.hostname === "video.twimg.com";
    } catch {
      return false;
    }
  }

  function mergeMedia(...items) {
    const gifs = uniqueUrls(items.flatMap((item) => item?.gifs || []));
    const gifUrls = new Set(gifs);
    return {
      images: uniqueUrls(items
        .flatMap((item) => item?.images || [])
        .map(normalizeMediaUrl)),
      videos: uniqueUrls(items.flatMap((item) => item?.videos || []))
        .filter((url) => !gifUrls.has(url)),
      gifs,
      streams: uniqueUrls(items.flatMap((item) => item?.streams || [])),
    };
  }

  function selectBestMp4Variant(variants) {
    return (variants || [])
      .filter((variant) => {
        if (!isTrustedMediaUrl(variant?.url, "video")) return false;
        return variant.content_type === "video/mp4"
          || /\.mp4(?:$|\?)/i.test(variant.url);
      })
      .reduce((best, variant) => {
        if (!best) return variant;
        return Number(variant.bitrate || 0) > Number(best.bitrate || 0)
          ? variant
          : best;
      }, null)?.url || null;
  }

  function selectHlsVariant(variants) {
    return (variants || []).find((variant) => (
      isTrustedMediaUrl(variant?.url, "video")
      && (variant.content_type === "application/x-mpegURL"
        || /\.m3u8(?:$|\?)/i.test(variant.url))
    ))?.url || null;
  }

  function deriveAnimatedGifVideoUrl(thumbnailUrl) {
    try {
      const parsed = new URL(thumbnailUrl);
      const match = parsed.pathname.match(/\/tweet_video_thumb\/([^/.]+)/);
      return match
        ? `https://video.twimg.com/tweet_video/${match[1]}.mp4`
        : null;
    } catch {
      return null;
    }
  }

  function mediaFromEntities(entities) {
    const images = [];
    const videos = [];
    const gifs = [];
    const streams = [];

    for (const item of entities?.media || []) {
      const thumbnail = item.media_url_https || item.media_url;
      if (item.type === "photo") {
        if (isTrustedMediaUrl(thumbnail, "image")) images.push(normalizeMediaUrl(thumbnail));
        continue;
      }

      if (item.type !== "video" && item.type !== "animated_gif") continue;

      const directVideo = selectBestMp4Variant(item.video_info?.variants);
      const gifFallback = item.type === "animated_gif"
        ? deriveAnimatedGifVideoUrl(thumbnail)
        : null;
      const mediaUrl = directVideo || gifFallback;
      if (!mediaUrl) {
        const stream = selectHlsVariant(item.video_info?.variants);
        if (stream) streams.push(stream);
        continue;
      }
      if (item.type === "animated_gif") gifs.push(mediaUrl);
      else videos.push(mediaUrl);
    }

    return mergeMedia({ images, videos, gifs, streams });
  }

  function extractTweetMediaRecords(payload) {
    const records = new Map();
    const pending = [payload];
    const visited = new Set();

    while (pending.length) {
      const value = pending.pop();
      if (typeof value === "string") {
        const trimmed = value.trim();
        if (trimmed.length <= 1_000_000 && /^[{[]/.test(trimmed)) {
          try {
            pending.push(JSON.parse(trimmed));
          } catch {
            // Some card fields look like JSON but contain an encoded scalar.
          }
        }
        continue;
      }
      if (!value || typeof value !== "object" || visited.has(value)) continue;
      visited.add(value);

      const legacy = value.legacy && typeof value.legacy === "object"
        ? value.legacy
        : value;
      const id = String(value.rest_id || value.id_str || legacy.id_str || "");
      const entities = legacy.extended_entities || value.extended_entities;

      if (/^\d+$/.test(id) && Array.isArray(entities?.media)) {
        const media = mediaFromEntities(entities);
        if (media.images.length || media.videos.length || media.gifs.length) {
          records.set(id, mergeMedia(records.get(id), media));
        }
      }

      if (Array.isArray(value)) {
        pending.push(...value);
      } else {
        pending.push(...Object.values(value));
      }
    }

    return [...records].map(([id, media]) => ({ id, media }));
  }

  function extensionFromUrl(url, fallback) {
    try {
      const parsed = new URL(url);
      const format = parsed.searchParams.get("format");
      if (format && /^[a-z0-9]{2,5}$/i.test(format)) return format.toLowerCase();
      const match = parsed.pathname.match(/\.([a-z0-9]{2,5})$/i);
      if (match) return match[1].toLowerCase();
    } catch {
      // The caller supplies a safe fallback.
    }
    return fallback;
  }

  function buildMediaDownloadPath(folder, post, item, index, template = "{id}-{index}") {
    const directories = {
      image: "Imagenes",
      video: "Video",
      gif: "GIF",
      stream: "Video",
    };
    const fallbacks = {
      image: "jpg",
      video: "mp4",
      gif: "gif",
      stream: "mp4",
    };
    const directory = directories[item.type] || "Otros";
    const extension = item.type === "stream" || item.type === "gif"
      ? fallbacks[item.type]
      : extensionFromUrl(item.url, fallbacks[item.type] || "bin");
    const values = {
      id: post.id,
      index,
      type: item.type,
      author: post.author || "unknown",
      handle: post.handle || "unknown",
      date: String(post.archivedAt || new Date().toISOString()).slice(0, 10),
    };
    const filename = String(template || "{id}-{index}")
      .replace(/\{(id|index|type|author|handle|date)\}/g, (_match, key) => values[key]);
    return `${sanitizeFolder(folder)}/${directory}/${sanitizePathSegment(filename)}.${extension}`;
  }

  function selectDownloadableMedia(media, settings) {
    const selected = [];
    const merged = mergeMedia(media);

    if (settings.downloadImages) {
      merged.images.forEach((url) => selected.push({ type: "image", url }));
    }

    if (settings.downloadVideos) {
      merged.videos.forEach((url) => selected.push({ type: "video", url }));
    }

    if (settings.downloadGifs ?? settings.downloadVideos) {
      merged.gifs.forEach((url) => selected.push({ type: "gif", url }));
    }

    if (settings.nativeHelperEnabled) {
      merged.streams.forEach((url) => selected.push({ type: "stream", url }));
    }

    return selected;
  }

  return {
    buildMediaDownloadPath,
    extensionFromUrl,
    extractTweetMediaRecords,
    extractPostId,
    mergeMedia,
    isTrustedMediaUrl,
    normalizeMediaUrl,
    selectBestMp4Variant,
    selectHlsVariant,
    selectDownloadableMedia,
    sanitizeFolder,
    sanitizePathSegment,
    uniqueUrls,
  };
});
