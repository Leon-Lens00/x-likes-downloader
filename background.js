importScripts("core.js", "queue-core.js", "backup-core.js", "db.js");

const LEGACY_KEYS = ["downloadQueue", "archiveIndex", "queueSchemaVersion", "importState"];
const MAX_ATTEMPTS = 3;
const MAX_CONCURRENT = 2;
const NATIVE_HOST = "com.xlikes.downloader";
const SECTIONS_META_KEY = "sections";
const SECTION_GROUPS_META_KEY = "sectionGroups";
const WEB_SYNC_STATE_KEY = "webSyncState";
const WEB_SYNC_PENDING_KEY = "webSyncPending";
const WEB_SYNC_KNOWN_KEY = "webSyncKnownPostIds";
const WEB_SYNC_CHECKPOINT_SIZE = 10;
const WEB_SYNC_KNOWN_LIMIT = 50_000;
const DEFAULT_SECTION_GROUPS = Object.freeze([
  { id: "CuteAnim", name: "CuteAnim" },
  { id: "OIro", name: "OIro" },
  { id: "IrlCos", name: "IrlCos" },
]);

const DEFAULT_SETTINGS = {
  enabled: true,
  folder: "X-Likes",
  downloadImages: true,
  downloadVideos: true,
  downloadGifs: true,
  filenameTemplate: "{id}-{index}",
  queuePaused: false,
  globalDedupe: true,
  notificationsEnabled: true,
  downloadWhenIdle: false,
  nativeHelperEnabled: false,
  importLimit: 0,
  importSinceDate: "",
  scheduleEnabled: false,
  scheduleStart: "00:00",
  scheduleEnd: "07:00",
  gifMaxSeconds: 15,
  gifFps: 15,
  gifMaxWidth: 720,
  webSyncLimit: 500,
  webSyncKnownChecks: 10,
};

let processingQueue = false;
let idleState = "active";

async function getSettings() {
  const { settings = {} } = await chrome.storage.local.get("settings");
  return { ...DEFAULT_SETTINGS, ...XLikesBackupCore.sanitizeSettings(settings) };
}

async function saveSettings(settings) {
  const merged = { ...DEFAULT_SETTINGS, ...XLikesBackupCore.sanitizeSettings(settings) };
  await chrome.storage.local.set({ settings: merged });
  return merged;
}

async function updateSettings(settings) {
  const saved = await saveSettings(settings);
  processQueue().catch(console.error);
  return saved;
}

function normalizeSectionName(value) {
  const name = String(value || "").trim().replace(/\s+/g, " ");
  if (!name) throw new Error("Escribí un nombre para la sección");
  const safe = XLikesCore.sanitizePathSegment(name);
  if (!safe || safe === "unknown") throw new Error("El nombre de la sección no es válido");
  return { name: name.slice(0, 80), folderName: safe };
}

function normalizeGroupName(value) {
  const name = String(value || "").trim().replace(/\s+/g, " ").slice(0, 40);
  if (!name) throw new Error("Escribí un nombre para el grupo");
  return name;
}

function normalizeSectionGroup(value, groups = DEFAULT_SECTION_GROUPS) {
  return groups.some((group) => group.id === value) ? value : groups[0].id;
}

function safeThumbnailUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "pbs.twimg.com" ? url.toString() : null;
  } catch {
    return null;
  }
}

async function getSectionGroups() {
  const record = await XLikesDB.get("meta", SECTION_GROUPS_META_KEY);
  if (Array.isArray(record?.value) && record.value.length) return record.value;
  const now = new Date().toISOString();
  const groups = DEFAULT_SECTION_GROUPS.map((group) => ({ ...group, createdAt: now, updatedAt: now }));
  await saveSectionGroups(groups);
  return groups;
}

async function saveSectionGroups(groups) {
  await XLikesDB.put("meta", { key: SECTION_GROUPS_META_KEY, value: groups });
  return groups;
}

async function createGroup(rawName) {
  const name = normalizeGroupName(rawName);
  const groups = await getSectionGroups();
  if (groups.some((group) => group.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
    throw new Error("Ya existe un grupo con ese nombre");
  }
  const now = new Date().toISOString();
  const group = { id: crypto.randomUUID(), name, createdAt: now, updatedAt: now };
  await saveSectionGroups([...groups, group]);
  return group;
}

async function updateGroup(groupId, rawName) {
  const name = normalizeGroupName(rawName);
  const groups = await getSectionGroups();
  const index = groups.findIndex((group) => group.id === groupId);
  if (index < 0) throw new Error("No se encontró el grupo");
  if (groups.some((group) => group.id !== groupId
    && group.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
    throw new Error("Ya existe un grupo con ese nombre");
  }
  groups[index] = { ...groups[index], name, updatedAt: new Date().toISOString() };
  await saveSectionGroups(groups);
  return groups[index];
}

async function getSections(groups) {
  const availableGroups = groups || await getSectionGroups();
  const record = await XLikesDB.get("meta", SECTIONS_META_KEY);
  const stored = Array.isArray(record?.value) ? record.value : [];
  let migrated = false;
  const sections = stored.map((section) => {
    const groupId = normalizeSectionGroup(section.groupId, availableGroups);
    if (groupId !== section.groupId) migrated = true;
    return { ...section, groupId };
  });
  if (migrated) await saveSections(sections);
  return sections.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

async function getSectionData() {
  const groups = await getSectionGroups();
  return { groups, sections: await getSections(groups) };
}

async function saveSections(sections) {
  await XLikesDB.put("meta", { key: SECTIONS_META_KEY, value: sections });
  return sections;
}

async function getMetaValue(key, fallback) {
  const record = await XLikesDB.get("meta", key);
  return record?.value ?? fallback;
}

async function saveMetaValue(key, value) {
  await XLikesDB.put("meta", { key, value });
  return value;
}

function uniquePostIds(values) {
  return [...new Set((values || []).map((value) => String(value || "")).filter((value) => /^\d+$/.test(value)))];
}

function mediaTotal(media) {
  const merged = XLikesCore.mergeMedia(media);
  return merged.images.length + merged.videos.length + merged.gifs.length + merged.streams.length;
}

function normalizeWebSyncPost(post) {
  const id = String(post?.id || "");
  if (!/^\d+$/.test(id)) return null;
  const media = XLikesCore.mergeMedia(post.media);
  return {
    id,
    url: post.url || `https://x.com/i/web/status/${id}`,
    author: post.author || null,
    handle: post.handle || null,
    archivedAt: post.archivedAt || new Date().toISOString(),
    publishedAt: post.publishedAt || null,
    thumbnailUrl: safeThumbnailUrl(post.thumbnailUrl) || media.images[0] || null,
    media,
  };
}

async function getWebSyncState() {
  return {
    status: "idle",
    sessionId: null,
    scanned: 0,
    pendingAdded: 0,
    checkpointIds: [],
    nextCheckpointIds: [],
    knownStreakLimit: 10,
    limit: 500,
    ...await getMetaValue(WEB_SYNC_STATE_KEY, {}),
  };
}

async function saveWebSyncState(state) {
  return saveMetaValue(WEB_SYNC_STATE_KEY, { ...state, updatedAt: new Date().toISOString() });
}

async function getWebSyncPending() {
  const pending = await getMetaValue(WEB_SYNC_PENDING_KEY, []);
  return Array.isArray(pending) ? pending : [];
}

async function saveWebSyncPending(pending) {
  return saveMetaValue(WEB_SYNC_PENDING_KEY, pending);
}

async function getKnownLikeIds() {
  return uniquePostIds(await getMetaValue(WEB_SYNC_KNOWN_KEY, []));
}

async function saveKnownLikeIds(ids) {
  return saveMetaValue(WEB_SYNC_KNOWN_KEY, uniquePostIds(ids).slice(0, WEB_SYNC_KNOWN_LIMIT));
}

async function createSection(rawName, rawGroupId) {
  const normalized = normalizeSectionName(rawName);
  const groups = await getSectionGroups();
  const sections = await getSections(groups);
  if (sections.some((section) => section.name.toLocaleLowerCase() === normalized.name.toLocaleLowerCase())) {
    throw new Error("Ya existe una sección con ese nombre");
  }
  const now = new Date().toISOString();
  const section = {
    id: crypto.randomUUID(),
    name: normalized.name,
    folderName: normalized.folderName,
    groupId: normalizeSectionGroup(rawGroupId, groups),
    thumbnailUrl: null,
    itemCount: 0,
    typeCounts: { image: 0, video: 0, gif: 0 },
    createdAt: now,
    updatedAt: now,
  };
  await saveSections([section, ...sections]);
  return section;
}

async function updateSection(sectionId, rawName, rawGroupId) {
  const normalized = normalizeSectionName(rawName);
  const groups = await getSectionGroups();
  const sections = await getSections(groups);
  if (sections.some((section) => section.id !== sectionId
    && section.name.toLocaleLowerCase() === normalized.name.toLocaleLowerCase())) {
    throw new Error("Ya existe una sección con ese nombre");
  }
  const index = sections.findIndex((section) => section.id === sectionId);
  if (index < 0) throw new Error("No se encontró la sección");
  sections[index] = {
    ...sections[index],
    name: normalized.name,
    groupId: normalizeSectionGroup(rawGroupId ?? sections[index].groupId, groups),
    folderName: Number(sections[index].itemCount || 0) === 0
      ? normalized.folderName
      : sections[index].folderName,
    updatedAt: new Date().toISOString(),
  };
  await saveSections(sections);
  return sections[index];
}

async function renameSection(sectionId, rawName) {
  return updateSection(sectionId, rawName);
}

async function updateSectionAfterQueue(sectionId, post, added) {
  if (!added.length) return;
  const sections = await getSections();
  const index = sections.findIndex((section) => section.id === sectionId);
  if (index < 0) return;
  const counts = { ...(sections[index].typeCounts || {}) };
  for (const job of added) counts[job.type] = Number(counts[job.type] || 0) + 1;
  sections[index] = {
    ...sections[index],
    thumbnailUrl: safeThumbnailUrl(post?.thumbnailUrl) || sections[index].thumbnailUrl || null,
    itemCount: Number(sections[index].itemCount || 0) + added.length,
    typeCounts: counts,
    lastSavedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await saveSections(sections);
}

async function logEvent(level, message, details = {}) {
  await XLikesDB.put("events", {
    timestamp: new Date().toISOString(),
    level,
    message,
    details,
  });
}

async function notify(title, message) {
  const settings = await getSettings();
  if (!settings.notificationsEnabled) return;
  await chrome.notifications.create({
    type: "basic",
    iconUrl: "icon-128.png",
    title,
    message,
  }).catch(() => {});
}

async function updatePostStatus(postId) {
  const [jobs, previous] = await Promise.all([
    XLikesDB.getJobsByPost(postId),
    XLikesDB.get("posts", String(postId)),
  ]);
  await XLikesDB.put("posts", {
    ...(previous || {}),
    id: String(postId),
    status: XLikesQueueCore.derivePostStatus(jobs),
    total: jobs.length,
    completed: jobs.filter((job) => job.status === "completed").length,
    failed: jobs.filter((job) => job.status === "failed").length,
    updatedAt: new Date().toISOString(),
  });
}

async function savePostMetadata(post) {
  if (!/^\d+$/.test(String(post?.id || ""))) return;
  const previous = await XLikesDB.get("posts", String(post.id));
  await XLikesDB.put("posts", {
    ...(previous || {}),
    id: String(post.id),
    url: post.url || previous?.url || null,
    author: post.author || previous?.author || null,
    handle: post.handle || previous?.handle || null,
    thumbnailUrl: safeThumbnailUrl(post.thumbnailUrl) || previous?.thumbnailUrl || null,
    publishedAt: post.publishedAt || previous?.publishedAt || null,
    archivedAt: post.archivedAt || previous?.archivedAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
}

async function updateJob(jobId, changes) {
  const job = await XLikesDB.updateJob(jobId, changes);
  if (job) await updatePostStatus(job.postId);
  return job;
}

async function markJobInterrupted(job, reason) {
  const retryable = Number(job.attempts || 0) < MAX_ATTEMPTS;
  const retryAt = retryable
    ? Date.now() + Math.max(3_000, Number(job.attempts || 1) ** 2 * 3_000)
    : null;
  const updated = await updateJob(job.id, {
    status: retryable ? "retrying" : "failed",
    downloadId: null,
    error: reason || "Descarga interrumpida",
    retryAt,
  });
  if (retryAt) chrome.alarms.create("queue-retry", { when: retryAt });
  if (!retryable) {
    await logEvent("error", "Descarga agotó sus reintentos", { jobId: job.id, reason });
    await notify("Descarga fallida", `${job.filename}: ${reason || "error desconocido"}`);
  }
  return updated;
}

async function markJobCompleted(job, download = {}) {
  const completed = await XLikesDB.completeJob(job, download);
  await updatePostStatus(completed.postId);
  return completed;
}

async function reconcileActiveDownloads() {
  const active = await XLikesDB.getJobsByStatus("downloading");
  for (const job of active) {
    if (job.native) {
      await markJobInterrupted(job, "El navegador se cerró durante la descarga nativa");
      continue;
    }
    if (!Number.isInteger(job.downloadId)) {
      await markJobInterrupted(job, "La descarga perdió su identificador");
      continue;
    }
    const [download] = await chrome.downloads.search({ id: job.downloadId });
    if (download?.state === "complete") await markJobCompleted(job, download);
    else if (!download || download.state === "interrupted") {
      await markJobInterrupted(job, download?.error || "Descarga interrumpida");
    }
  }
}

async function migrateLegacyStorage() {
  if ((await XLikesDB.get("meta", "legacyMigration"))?.complete) return;
  const legacy = await chrome.storage.local.get(null);
  const queue = XLikesQueueCore.canonicalizeJobs(legacy.downloadQueue || []);

  if (queue.length) {
    const added = await XLikesDB.addJobs(queue.map((job) => ({
      ...job,
      mediaKey: job.mediaKey || XLikesQueueCore.mediaKey(job),
    })), false);
    for (const job of added.filter((item) => item.status === "completed")) {
      await XLikesDB.completeJob(job, {});
    }
  }
  if (legacy.importState) await XLikesDB.put("imports", { id: "current", ...legacy.importState });
  await XLikesDB.put("meta", { key: "legacyMigration", complete: true, migratedAt: new Date().toISOString() });
  const postKeys = Object.keys(legacy).filter((key) => key.startsWith("post:"));
  await chrome.storage.local.remove([...LEGACY_KEYS, ...postKeys]);
  if (queue.length) await logEvent("info", "Cola antigua migrada a IndexedDB", { jobs: queue.length });
}

async function migratePendingGifJobs() {
  if ((await XLikesDB.get("meta", "gifOutputMigration"))?.complete) return;
  const jobs = await XLikesDB.getAll("jobs");
  let migrated = 0;
  for (const job of jobs) {
    if (job.type !== "gif" || job.status === "completed") continue;
    const filename = String(job.filename || "").replace(/\.[a-z0-9]{2,5}$/i, ".gif");
    await XLikesDB.updateJob(job.id, {
      filename,
      sourceType: job.sourceType || "gif",
      native: true,
      status: job.status === "downloading" ? "pending" : job.status,
      downloadId: null,
      updatedAt: new Date().toISOString(),
    });
    migrated += 1;
  }
  await XLikesDB.put("meta", {
    key: "gifOutputMigration",
    complete: true,
    migrated,
    migratedAt: new Date().toISOString(),
  });
}

async function nativeRequest(payload) {
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    let settled = false;
    const port = chrome.runtime.connectNative(NATIVE_HOST);
    const timeout = ["download", "convertGif"].includes(payload.action) ? null : setTimeout(() => {
      finish(reject, new Error("El helper nativo no respondió a tiempo"));
    }, 30_000);
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      try { port.disconnect(); } catch { /* El host ya puede haberse cerrado. */ }
      callback(value);
    };
    port.onMessage.addListener((message) => {
      if (message?.requestId !== requestId) return;
      if (message.ok) finish(resolve, message);
      else finish(reject, new Error(message.error || "El helper nativo rechazó la operación"));
    });
    port.onDisconnect.addListener(() => {
      if (settled) return;
      finish(reject, new Error(chrome.runtime.lastError?.message || "El helper nativo se desconectó"));
    });
    port.postMessage({ ...payload, requestId });
  });
}

async function ensureNativeHelperReady(settings) {
  if (!settings) settings = await getSettings();
  if (!settings.nativeHelperEnabled) {
    throw new Error("Sin helper: activalo desde el panel de la extensión");
  }
  const permission = await chrome.permissions.contains({ permissions: ["nativeMessaging"] });
  if (!permission) {
    throw new Error("Sin helper: falta autorizar el permiso Native Messaging");
  }
  try {
    return await nativeRequest({ action: "ping" });
  } catch (error) {
    throw new Error(`Sin helper: ${error.message}. Reinstalalo desde native-host/install.ps1`);
  }
}

async function startNativeDownload(job) {
  const started = await updateJob(job.id, {
    status: "downloading",
    attempts: Number(job.attempts || 0) + 1,
    error: null,
    retryAt: null,
    native: true,
  });
  try {
    const settings = await getSettings();
    const result = await nativeRequest({
      action: started.type === "gif" ? "convertGif" : "download",
      url: started.url,
      filename: started.filename,
      sourceType: started.sourceType || started.type,
      maxSeconds: settings.gifMaxSeconds,
      fps: settings.gifFps,
      maxWidth: settings.gifMaxWidth,
    });
    if (!result?.ok) throw new Error(result?.error || "El helper nativo rechazó la descarga");
    await markJobCompleted(started, { finalUrl: started.url, fileSize: result.fileSize, exists: true });
  } catch (error) {
    await markJobInterrupted(started, `Helper nativo: ${error.message}`);
  }
}

async function startBrowserDownload(job) {
  const started = await updateJob(job.id, {
    status: "downloading",
    attempts: Number(job.attempts || 0) + 1,
    error: null,
    retryAt: null,
    native: false,
  });
  try {
    const downloadId = await chrome.downloads.download({
      url: started.url,
      filename: started.filename,
      conflictAction: "overwrite",
      saveAs: false,
    });
    await updateJob(started.id, { downloadId });
  } catch (error) {
    await markJobInterrupted(started, error.message);
  }
}

async function processQueue() {
  if (processingQueue) return;
  processingQueue = true;
  try {
    await migrateLegacyStorage();
    await migratePendingGifJobs();
    await reconcileActiveDownloads();
    const settings = await getSettings();
    const nativeEnabled = settings.nativeHelperEnabled
      && await chrome.permissions.contains({ permissions: ["nativeMessaging"] });
    const now = new Date();
    const minutes = now.getHours() * 60 + now.getMinutes();
    const outsideSchedule = settings.scheduleEnabled
      && !XLikesQueueCore.isTimeWithinWindow(minutes, settings.scheduleStart, settings.scheduleEnd);
    if (settings.queuePaused || outsideSchedule || (settings.downloadWhenIdle && idleState === "active")) return;

    while (true) {
      const active = (await XLikesDB.getJobsByStatus("downloading")).length;
      const slots = MAX_CONCURRENT - active;
      if (slots <= 0) break;
      const ready = await XLikesDB.getReadyJobs(slots, Date.now(), nativeEnabled);
      if (!ready.length) break;
      for (const job of ready) {
        if (job.native || ["stream", "gif"].includes(job.type)) await startNativeDownload(job);
        else await startBrowserDownload(job);
      }
    }
  } finally {
    processingQueue = false;
  }
}

async function archivePosts(posts) {
  const settings = await getSettings();
  if (!settings.enabled) return { skipped: "disabled" };
  await Promise.all((posts || []).map(savePostMetadata));
  const incoming = (posts || []).flatMap((post) => XLikesQueueCore.createDownloadJobs(post, post.media, settings));
  if (!incoming.length) return { skipped: "no-media", queued: 0, postsQueued: 0, duplicates: 0 };
  const added = await XLikesDB.addJobs(incoming, settings.globalDedupe);
  for (const postId of new Set(added.map((job) => job.postId))) await updatePostStatus(postId);
  processQueue().catch(console.error);
  return {
    queued: added.length,
    postsQueued: new Set(added.map((job) => job.postId)).size,
    duplicates: incoming.length - added.length,
  };
}

async function archivePostAsGifs(post) {
  const settings = await getSettings();
  await ensureNativeHelperReady(settings);
  await savePostMetadata(post);
  const incoming = XLikesQueueCore.createGifConversionJobs(post, post?.media, settings);
  if (!incoming.length) return { skipped: "no-media", queued: 0, duplicates: 0 };
  const added = await XLikesDB.addJobs(incoming, settings.globalDedupe);
  for (const postId of new Set(added.map((job) => job.postId))) await updatePostStatus(postId);
  processQueue().catch(console.error);
  return {
    queued: added.length,
    duplicates: incoming.length - added.length,
  };
}

async function archivePostToSection(post, sectionId, mode = "original") {
  const sections = await getSections();
  const section = sections.find((item) => item.id === sectionId);
  if (!section) throw new Error("La sección elegida ya no existe");
  const settings = await getSettings();
  await savePostMetadata(post);
  const sectionSettings = {
    ...settings,
    sectionId: section.id,
    sectionName: section.folderName,
  };
  if (mode === "gif") await ensureNativeHelperReady(settings);
  const incoming = mode === "gif"
    ? XLikesQueueCore.createGifConversionJobs(post, post?.media, sectionSettings)
    : XLikesQueueCore.createDownloadJobs(post, post?.media, sectionSettings);
  if (!incoming.length) return { skipped: "no-media", queued: 0, duplicates: 0, section };
  const added = await XLikesDB.addJobs(incoming, settings.globalDedupe);
  for (const postId of new Set(added.map((job) => job.postId))) await updatePostStatus(postId);
  await updateSectionAfterQueue(section.id, post, added);
  processQueue().catch(console.error);
  return {
    queued: added.length,
    duplicates: incoming.length - added.length,
    section,
  };
}

async function getLibrary(filters = {}) {
  const limit = Math.min(Number(filters.limit) || 200, 500);
  const { groups, sections } = await getSectionData();
  const groupNames = new Map(groups.map((group) => [group.id, group.name]));
  const sectionGroups = new Map(sections.map((section) => [section.id, section.groupId]));
  const requestedGroups = Array.isArray(filters.groupIds) ? filters.groupIds : groups.map((group) => group.id);
  const validGroupIds = new Set(groups.map((group) => group.id));
  const visibleGroups = new Set(requestedGroups.filter((groupId) => validGroupIds.has(groupId)));
  const visibleSectionIds = sections
    .filter((section) => visibleGroups.has(section.groupId))
    .map((section) => section.id);
  const databaseFilters = {
    ...filters,
    sectionIds: visibleSectionIds,
    includeUnsectioned: visibleGroups.has(groups[0].id),
    limit,
  };
  const [recentJobs, archived] = await Promise.all([
    XLikesDB.recentJobs(databaseFilters),
    filters.status && !["all", "completed"].includes(filters.status)
      ? []
      : XLikesDB.recentArchive(databaseFilters),
  ]);
  const records = new Map();
  for (const job of [...recentJobs, ...archived]) {
    const previous = records.get(job.id);
    if (!previous || job.status === "completed") records.set(job.id, job);
  }
  const jobs = [...records.values()]
    .filter((job) => visibleGroups.has(normalizeSectionGroup(sectionGroups.get(job.sectionId), groups)))
    .sort((a, b) => String(b.completedAt || b.createdAt).localeCompare(String(a.completedAt || a.createdAt)))
    .slice(0, limit);
  const postIds = [...new Set(jobs.map((job) => job.postId))];
  const posts = new Map((await Promise.all(
    postIds.map((postId) => XLikesDB.get("posts", String(postId))),
  )).filter(Boolean).map((post) => [post.id, post]));
  const items = jobs.map((job) => ({
    ...posts.get(job.postId),
    ...job,
    postUrl: job.postUrl || posts.get(job.postId)?.url || `https://x.com/i/web/status/${job.postId}`,
    author: job.author || posts.get(job.postId)?.author || null,
    handle: job.handle || posts.get(job.postId)?.handle || null,
    groupId: normalizeSectionGroup(sectionGroups.get(job.sectionId), groups),
    groupName: groupNames.get(normalizeSectionGroup(sectionGroups.get(job.sectionId), groups)),
    thumbnailUrl: safeThumbnailUrl(job.thumbnailUrl)
      || safeThumbnailUrl(posts.get(job.postId)?.thumbnailUrl)
      || (job.type === "image" ? job.url : null),
  }));
  if (filters.sortOrder === "oldest") items.reverse();
  return {
    groups,
    sections,
    items,
    nextBefore: filters.sortOrder === "oldest"
      ? null
      : items.at(-1)?.completedAt || items.at(-1)?.createdAt || null,
  };
}

async function getDownloadedPostIdSet() {
  const [jobs, archive] = await Promise.all([
    XLikesDB.getAll("jobs"),
    XLikesDB.getAll("archive"),
  ]);
  return new Set([...jobs, ...archive].map((record) => String(record.postId || "")).filter(Boolean));
}

async function startWebSync(options = {}) {
  const current = await getWebSyncState();
  const settings = await getSettings();
  const limit = Math.max(0, Math.min(
    5_000,
    Number(options.limit ?? settings.webSyncLimit ?? current.limit ?? 500) || 0,
  ));
  const knownStreakLimit = Math.max(1, Math.min(
    100,
    Number(options.knownStreakLimit ?? settings.webSyncKnownChecks ?? current.knownStreakLimit ?? 10) || 10,
  ));
  const state = await saveWebSyncState({
    status: "running",
    sessionId: crypto.randomUUID(),
    startedAt: new Date().toISOString(),
    scanned: 0,
    pendingAdded: 0,
    checkpointIds: uniquePostIds(current.checkpointIds).slice(0, WEB_SYNC_CHECKPOINT_SIZE),
    nextCheckpointIds: [],
    knownStreakLimit,
    limit,
    scrollY: 0,
  });
  await chrome.tabs.create({ url: "https://x.com/home", active: true });
  return state;
}

async function updateWebSyncProgress(progress = {}) {
  const current = await getWebSyncState();
  return saveWebSyncState({ ...current, ...progress });
}

async function registerWebSyncPosts(sessionId, posts = [], postIds = []) {
  const state = await getWebSyncState();
  if (state.status !== "running" || (sessionId && sessionId !== state.sessionId)) {
    return { ignored: true, knownPostIds: [], pendingAdded: 0, checkpointHit: false };
  }

  const ids = uniquePostIds([
    ...postIds,
    ...(posts || []).map((post) => post?.id),
  ]);
  const knownBefore = new Set(await getKnownLikeIds());
  const knownAfter = new Set(knownBefore);
  const downloadedPostIds = await getDownloadedPostIdSet();
  const pending = await getWebSyncPending();
  const activePendingIds = new Set(pending
    .filter((item) => item.status !== "completed")
    .map((item) => String(item.id)));
  const knownPostIds = ids.filter((id) => (
    knownBefore.has(id) || downloadedPostIds.has(id) || activePendingIds.has(id)
  ));
  const checkpointIds = new Set(uniquePostIds(state.checkpointIds));
  const checkpointHit = ids.some((id) => checkpointIds.has(id));
  const nextCheckpointIds = uniquePostIds([...(state.nextCheckpointIds || []), ...ids])
    .slice(0, WEB_SYNC_CHECKPOINT_SIZE);

  const nextPending = [...pending];
  let pendingAdded = 0;
  for (const rawPost of posts || []) {
    const post = normalizeWebSyncPost(rawPost);
    if (!post) continue;
    knownAfter.add(post.id);
    if (!mediaTotal(post.media)) continue;
    if (knownBefore.has(post.id) || downloadedPostIds.has(post.id) || activePendingIds.has(post.id)) continue;
    nextPending.push({
      id: post.id,
      post,
      status: "pending",
      discoveredAt: new Date().toISOString(),
      sessionId,
    });
    activePendingIds.add(post.id);
    pendingAdded += 1;
  }
  for (const id of ids) knownAfter.add(id);

  await Promise.all([
    saveKnownLikeIds([...knownAfter]),
    pendingAdded ? saveWebSyncPending(nextPending) : Promise.resolve(nextPending),
    saveWebSyncState({
      ...state,
      scanned: Number(state.scanned || 0) + ids.length,
      pendingAdded: Number(state.pendingAdded || 0) + pendingAdded,
      nextCheckpointIds,
      scrollY: Number(state.scrollY || 0),
    }),
  ]);

  return { knownPostIds, pendingAdded, checkpointHit, nextCheckpointIds };
}

async function completeWebSync(status = "complete", details = {}) {
  const state = await getWebSyncState();
  const checkpointIds = uniquePostIds(state.nextCheckpointIds?.length
    ? state.nextCheckpointIds
    : state.checkpointIds).slice(0, WEB_SYNC_CHECKPOINT_SIZE);
  return saveWebSyncState({
    ...state,
    ...details,
    status,
    checkpointIds,
    nextCheckpointIds: checkpointIds,
    completedAt: new Date().toISOString(),
  });
}

async function pauseWebSync() {
  const state = await completeWebSync("paused");
  const tabs = await chrome.tabs.query({ url: ["https://x.com/*", "https://twitter.com/*"] });
  await Promise.all(tabs.map((tab) => chrome.tabs.sendMessage(tab.id, { type: "PAUSE_WEB_SYNC_SCAN" }).catch(() => null)));
  return state;
}

async function getWebSyncDashboard() {
  const [syncState, pending] = await Promise.all([getWebSyncState(), getWebSyncPending()]);
  return {
    syncState,
    pending: pending.filter((item) => item.status === "pending"),
  };
}

async function archivePendingLikeToSection(postId, sectionId, mode = "original") {
  const pending = await getWebSyncPending();
  const index = pending.findIndex((item) => item.id === String(postId) && item.status === "pending");
  if (index < 0) throw new Error("Ese Me gusta pendiente ya no está disponible");
  const result = await archivePostToSection(pending[index].post, sectionId, mode);
  const nextPending = pending.filter((item) => item.id !== String(postId));
  await saveWebSyncPending(nextPending);
  return { ...result, pending: nextPending.filter((item) => item.status === "pending").length };
}

async function dismissPendingLike(postId) {
  const pending = await getWebSyncPending();
  const nextPending = pending.filter((item) => item.id !== String(postId));
  await saveWebSyncPending(nextPending);
  const known = new Set(await getKnownLikeIds());
  known.add(String(postId));
  await saveKnownLikeIds([...known]);
  return { pending: nextPending.filter((item) => item.status === "pending").length };
}

async function openLibrary(sectionId) {
  const suffix = sectionId ? `?section=${encodeURIComponent(sectionId)}` : "";
  return chrome.tabs.create({ url: chrome.runtime.getURL(`library.html${suffix}`) });
}

async function openPostSource(postId) {
  const normalized = String(postId || "");
  if (!/^\d+$/.test(normalized)) throw new Error("Publicación inválida");
  const post = await XLikesDB.get("posts", normalized);
  const url = post?.url || `https://x.com/i/web/status/${normalized}`;
  return chrome.tabs.create({ url });
}

async function showLibraryFile(jobId) {
  const normalized = String(jobId || "");
  const job = await XLikesDB.get("jobs", normalized) || await XLikesDB.get("archive", normalized);
  if (!job || job.status !== "completed") throw new Error("El archivo todavía no está disponible");
  if (!job.native && Number.isInteger(job.downloadId)) {
    await chrome.downloads.show(job.downloadId);
    return { method: "downloads" };
  }
  const settings = await getSettings();
  await ensureNativeHelperReady(settings);
  await nativeRequest({ action: "reveal", filename: job.filename });
  return { method: "native" };
}

async function getDashboard() {
  const [queue, settings, importState, failures, nativePermission] = await Promise.all([
    XLikesDB.summarizeJobs(),
    getSettings(),
    XLikesDB.get("imports", "current"),
    XLikesDB.recentJobs({ status: "failed", limit: 5 }),
    chrome.permissions.contains({ permissions: ["nativeMessaging"] }),
  ]);
  return {
    queue,
    settings,
    importState: importState || { status: "idle", scanned: 0, queued: 0 },
    nativeHelper: { permission: nativePermission, enabled: settings.nativeHelperEnabled },
    failures: failures.map(({ id, postId, type, error, attempts }) => ({ id, postId, type, error, attempts })),
  };
}

async function setQueuePaused(paused) {
  const settings = await saveSettings({ ...(await getSettings()), queuePaused: paused });
  if (!paused) processQueue().catch(console.error);
  return settings;
}

async function retryFailed() {
  const count = await XLikesDB.mutateStatus("failed", () => ({
    status: "retrying", attempts: 0, downloadId: null, error: null, retryAt: null,
  }));
  processQueue().catch(console.error);
  return count;
}

async function repairDownloads() {
  const archive = await XLikesDB.getAll("archive");
  let missing = 0;
  let repaired = 0;
  let unverifiable = 0;
  const nativeRecords = archive.filter((record) => record.native || record.type === "stream");
  const missingNativeFilenames = new Set();
  const unverifiableNativeFilenames = new Set();
  for (let offset = 0; offset < nativeRecords.length; offset += 200) {
    const batch = nativeRecords.slice(offset, offset + 200);
    try {
      const result = await nativeRequest({
        action: "existsMany",
        filenames: batch.map((record) => record.filename),
      });
      for (const file of result.files || []) {
        if (!file.exists) missingNativeFilenames.add(file.filename);
      }
    } catch {
      unverifiable += batch.length;
      for (const record of batch) unverifiableNativeFilenames.add(record.filename);
    }
  }

  for (const record of archive) {
    let exists;
    if (record.native || record.type === "stream") {
      if (unverifiableNativeFilenames.has(record.filename)) continue;
      exists = !missingNativeFilenames.has(record.filename);
    } else if (Number.isInteger(record.downloadId)) {
      const [download] = await chrome.downloads.search({ id: record.downloadId });
      exists = Boolean(download?.exists !== false && download?.state === "complete");
    } else {
      exists = false;
    }
    if (exists) continue;
    missing += 1;
    await XLikesDB.put("archive", { ...record, exists: false, checkedAt: new Date().toISOString() });
    await XLikesDB.put("jobs", {
      ...record,
      status: "pending",
      attempts: 0,
      downloadId: null,
      error: null,
      retryAt: null,
      updatedAt: new Date().toISOString(),
    });
    repaired += 1;
  }
  await logEvent("info", "Auditoría de archivos completada", {
    checked: archive.length, missing, repaired, unverifiable,
  });
  if (repaired) processQueue().catch(console.error);
  return { checked: archive.length, missing, repaired, unverifiable };
}

async function saveImportState(state) {
  const current = { id: "current", ...state, updatedAt: new Date().toISOString() };
  if (current.status === "running" && Number(current.scanned || 0) === 0 && current.sessionId) {
    await XLikesDB.pruneImportSeen(current.sessionId);
  }
  await XLikesDB.put("imports", current);
  if (["complete", "failed"].includes(current.status)) {
    await notify(
      current.status === "complete" ? "Importación completada" : "Importación detenida",
      `${current.scanned || 0} publicaciones revisadas · ${current.queued || 0} con multimedia`,
    );
  }
  return current;
}

async function exportBackup() {
  return {
    format: "x-likes-downloader-backup",
    version: 2,
    exportedAt: new Date().toISOString(),
    settings: await getSettings(),
    database: await XLikesDB.exportAll(),
  };
}

async function importBackup(backup) {
  if (backup?.format !== "x-likes-downloader-backup") throw new Error("Respaldo inválido");
  if (backup.version === 1 && backup.data) {
    const jobs = XLikesQueueCore.canonicalizeJobs(Array.isArray(backup.data.downloadQueue)
      ? backup.data.downloadQueue
      : []);
    const normalized = XLikesBackupCore.validateBackup({
      format: "x-likes-downloader-backup",
      version: 2,
      settings: backup.data.settings || {},
      database: {
        jobs,
        archive: jobs.filter((job) => job.status === "completed"),
        posts: [],
        imports: backup.data.importState ? [{ id: "current", ...backup.data.importState }] : [],
        importSeen: [], events: [], meta: [],
      },
    });
    await restoreValidatedBackup(normalized);
    return true;
  }
  const normalized = XLikesBackupCore.validateBackup(backup);
  await restoreValidatedBackup(normalized);
  return true;
}

async function restoreValidatedBackup(normalized) {
  const [previousDatabase, previousSettings] = await Promise.all([
    XLikesDB.exportAll(),
    getSettings(),
  ]);
  try {
    await XLikesDB.restoreAll(normalized.database);
    await saveSettings(normalized.settings);
    processQueue().catch(console.error);
  } catch (error) {
    await XLikesDB.restoreAll(previousDatabase);
    await saveSettings(previousSettings);
    throw error;
  }
}

async function diagnostics() {
  const [dashboard, events, archive] = await Promise.all([
    getDashboard(),
    XLikesDB.getAll("events"),
    XLikesDB.getAll("archive"),
  ]);
  return {
    generatedAt: new Date().toISOString(),
    extensionVersion: chrome.runtime.getManifest().version,
    dashboard,
    archivedFiles: archive.length,
    recentEvents: events.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp))).slice(0, 100),
  };
}

chrome.downloads.onChanged.addListener((delta) => {
  if (!delta.state?.current) return;
  XLikesDB.getJobByDownloadId(delta.id).then(async (job) => {
    if (!job) return;
    if (delta.state.current === "complete") {
      const [download] = await chrome.downloads.search({ id: delta.id });
      await markJobCompleted(job, download || {});
    } else if (delta.state.current === "interrupted") {
      await markJobInterrupted(job, delta.error?.current);
    }
    processQueue().catch(console.error);
  }).catch(console.error);
});

chrome.runtime.onInstalled.addListener(async () => {
  if (!(await chrome.storage.local.get("settings")).settings) await saveSettings(DEFAULT_SETTINGS);
  chrome.storage.local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" }).catch(() => {});
  await migrateLegacyStorage();
  await migratePendingGifJobs();
  chrome.alarms.create("schedule-tick", { periodInMinutes: 15 });
  processQueue().catch(console.error);
});

chrome.runtime.onStartup.addListener(() => processQueue().catch(console.error));
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "queue-retry" || alarm.name === "schedule-tick") processQueue().catch(console.error);
});
chrome.idle.onStateChanged.addListener((state) => {
  idleState = state;
  if (state !== "active") processQueue().catch(console.error);
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const handlers = {
    ARCHIVE_LIKED_POST: () => archivePosts([message.post]),
    ARCHIVE_LIKED_POSTS: () => archivePosts(message.posts),
    ARCHIVE_POST_AS_GIFS: () => archivePostAsGifs(message.post),
    ARCHIVE_POST_TO_SECTION: () => archivePostToSection(
      message.post,
      message.sectionId,
      message.mode,
    ),
    GET_SECTIONS: getSections,
    GET_SECTION_DATA: getSectionData,
    GET_LIBRARY: () => getLibrary(message.filters),
    GET_WEB_SYNC_DASHBOARD: getWebSyncDashboard,
    GET_WEB_SYNC_STATE: getWebSyncState,
    START_WEB_SYNC: () => startWebSync(message.options),
    PAUSE_WEB_SYNC: pauseWebSync,
    UPDATE_WEB_SYNC_PROGRESS: () => updateWebSyncProgress(message.state),
    REGISTER_WEB_SYNC_POSTS: () => registerWebSyncPosts(message.sessionId, message.posts, message.postIds),
    COMPLETE_WEB_SYNC: () => completeWebSync(message.status, message.details),
    ARCHIVE_PENDING_LIKE_TO_SECTION: () => archivePendingLikeToSection(
      message.postId,
      message.sectionId,
      message.mode,
    ),
    DISMISS_PENDING_LIKE: () => dismissPendingLike(message.postId),
    OPEN_LIBRARY: () => openLibrary(message.sectionId),
    OPEN_POST_SOURCE: () => openPostSource(message.postId),
    SHOW_LIBRARY_FILE: () => showLibraryFile(message.jobId),
    CREATE_SECTION: () => createSection(message.name, message.groupId),
    UPDATE_SECTION: () => updateSection(message.sectionId, message.name, message.groupId),
    CREATE_GROUP: () => createGroup(message.name),
    UPDATE_GROUP: () => updateGroup(message.groupId, message.name),
    RENAME_SECTION: () => renameSection(message.sectionId, message.name),
    GET_DASHBOARD: getDashboard,
    GET_JOBS: () => XLikesDB.recentJobs(message.filters),
    PAUSE_QUEUE: () => setQueuePaused(true),
    RESUME_QUEUE: () => setQueuePaused(false),
    RETRY_FAILED: retryFailed,
    CLEAR_COMPLETED: () => XLikesDB.clearCompleted(),
    REPAIR_DOWNLOADS: repairDownloads,
    SAVE_SETTINGS: () => updateSettings(message.settings),
    GET_IMPORT_STATE: () => XLikesDB.get("imports", "current"),
    IMPORT_PROGRESS: () => saveImportState(message.state),
    REGISTER_IMPORT_POSTS: () => XLikesDB.registerImportPosts(message.sessionId, message.postIds),
    COMPLETE_IMPORT_POSTS: () => XLikesDB.completeImportPosts(message.sessionId, message.postIds),
    EXPORT_BACKUP: exportBackup,
    IMPORT_BACKUP: () => importBackup(message.backup),
    GET_DIAGNOSTICS: diagnostics,
    TEST_NATIVE_HELPER: () => nativeRequest({ action: "ping" }),
  };
  const handler = handlers[message?.type];
  if (!handler) return false;
  handler().then((result) => sendResponse({ ok: true, result }))
    .catch((error) => sendResponse({ ok: false, error: error.message }));
  return true;
});

chrome.idle.queryState(60).then((state) => { idleState = state; }).catch(() => {});
migrateLegacyStorage().then(migratePendingGifJobs).then(processQueue).catch(console.error);
