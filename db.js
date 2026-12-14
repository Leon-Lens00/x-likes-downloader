(function exposeDatabase(root) {
  "use strict";

  const DB_NAME = "x-likes-downloader";
  const DB_VERSION = 1;
  const STORES = ["jobs", "archive", "posts", "imports", "importSeen", "events", "meta"];
  let databasePromise;

  function requestResult(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function transactionDone(transaction) {
    return new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error("Transacción cancelada"));
    });
  }

  function openDatabase() {
    if (databasePromise) return databasePromise;
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        const jobs = db.createObjectStore("jobs", { keyPath: "id" });
        jobs.createIndex("status", "status");
        jobs.createIndex("postId", "postId");
        jobs.createIndex("mediaKey", "mediaKey");
        jobs.createIndex("downloadId", "downloadId");
        jobs.createIndex("createdAt", "createdAt");

        const archive = db.createObjectStore("archive", { keyPath: "id" });
        archive.createIndex("mediaKey", "mediaKey");
        archive.createIndex("completedAt", "completedAt");

        db.createObjectStore("posts", { keyPath: "id" });
        db.createObjectStore("imports", { keyPath: "id" });
        const seen = db.createObjectStore("importSeen", { keyPath: "key" });
        seen.createIndex("sessionId", "sessionId");
        seen.createIndex("postId", "postId");
        const events = db.createObjectStore("events", { keyPath: "id", autoIncrement: true });
        events.createIndex("timestamp", "timestamp");
        db.createObjectStore("meta", { keyPath: "key" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return databasePromise;
  }

  async function withTransaction(storeNames, mode, callback) {
    const db = await openDatabase();
    const transaction = db.transaction(storeNames, mode);
    const done = transactionDone(transaction);
    const stores = Object.fromEntries(storeNames.map((name) => [name, transaction.objectStore(name)]));
    const result = await callback(stores, transaction);
    await done;
    return result;
  }

  async function get(storeName, key) {
    return withTransaction([storeName], "readonly", ({ [storeName]: store }) => requestResult(store.get(key)));
  }

  async function put(storeName, value) {
    return withTransaction([storeName], "readwrite", ({ [storeName]: store }) => requestResult(store.put(value)));
  }

  async function getAll(storeName) {
    return withTransaction([storeName], "readonly", ({ [storeName]: store }) => requestResult(store.getAll()));
  }

  async function addJobs(incoming, globalDedupe) {
    return withTransaction(["jobs", "archive"], "readwrite", async ({ jobs, archive }) => {
      const added = [];
      const batchMedia = new Set();
      for (const job of incoming || []) {
        if (await requestResult(jobs.get(job.id)) || await requestResult(archive.get(job.id))) continue;
        if (globalDedupe && (batchMedia.has(job.mediaKey)
          || await requestResult(jobs.index("mediaKey").get(job.mediaKey))
          || await requestResult(archive.index("mediaKey").get(job.mediaKey)))) continue;
        await requestResult(jobs.add(job));
        added.push(job);
        batchMedia.add(job.mediaKey);
      }
      return added;
    });
  }

  async function updateJob(id, changes) {
    return withTransaction(["jobs"], "readwrite", async ({ jobs }) => {
      const current = await requestResult(jobs.get(id));
      if (!current) return null;
      const updated = { ...current, ...changes, updatedAt: new Date().toISOString() };
      await requestResult(jobs.put(updated));
      return updated;
    });
  }

  async function getJobsByStatus(status) {
    return withTransaction(["jobs"], "readonly", ({ jobs }) => requestResult(jobs.index("status").getAll(status)));
  }

  async function getJobsByPost(postId) {
    return withTransaction(["jobs"], "readonly", ({ jobs }) => requestResult(jobs.index("postId").getAll(String(postId))));
  }

  async function getJobByDownloadId(downloadId) {
    return withTransaction(["jobs"], "readonly", ({ jobs }) => requestResult(jobs.index("downloadId").get(downloadId)));
  }

  async function summarizeJobs() {
    return withTransaction(["jobs"], "readonly", async ({ jobs }) => {
      const index = jobs.index("status");
      const [pending, retrying, downloading, completed, failed, total] = await Promise.all([
        requestResult(index.count("pending")),
        requestResult(index.count("retrying")),
        requestResult(index.count("downloading")),
        requestResult(index.count("completed")),
        requestResult(index.count("failed")),
        requestResult(jobs.count()),
      ]);
      return { total, pending: pending + retrying, downloading, completed, failed };
    });
  }

  async function getReadyJobs(limit, now = Date.now(), includeNative = true) {
    const [pending, retrying] = await Promise.all([
      getJobsByStatus("pending"),
      getJobsByStatus("retrying"),
    ]);
    return [...pending, ...retrying.filter((job) => Number(job.retryAt || 0) <= now)]
      .filter((job) => includeNative || !(job.native || ["stream", "gif"].includes(job.type)))
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      .slice(0, limit);
  }

  async function completeJob(job, download = {}) {
    return withTransaction(["jobs", "archive"], "readwrite", async ({ jobs, archive }) => {
      const completed = {
        ...job,
        status: "completed",
        error: null,
        completedAt: new Date().toISOString(),
        fileSize: Number(download.fileSize || download.totalBytes || 0),
        finalUrl: download.finalUrl || job.url,
        exists: download.exists !== false,
      };
      await requestResult(jobs.put({ ...completed, updatedAt: completed.completedAt }));
      await requestResult(archive.put(completed));
      return completed;
    });
  }

  async function mutateStatus(fromStatus, changes) {
    return withTransaction(["jobs"], "readwrite", async ({ jobs }) => {
      const records = await requestResult(jobs.index("status").getAll(fromStatus));
      for (const record of records) await requestResult(jobs.put({ ...record, ...changes(record), updatedAt: new Date().toISOString() }));
      return records.length;
    });
  }

  async function clearCompleted() {
    return withTransaction(["jobs"], "readwrite", async ({ jobs }) => {
      const records = await requestResult(jobs.index("status").getAll("completed"));
      for (const record of records) await requestResult(jobs.delete(record.id));
      return records.length;
    });
  }

  async function recentJobs({
    status, type, sectionId, sectionIds, includeUnsectioned, query, before, limit = 100,
  } = {}) {
    const normalized = String(query || "").toLowerCase();
    const maximum = Math.min(Number(limit) || 100, 500);
    const sectionSet = Array.isArray(sectionIds) ? new Set(sectionIds) : null;
    return withTransaction(["jobs"], "readonly", ({ jobs }) => new Promise((resolve, reject) => {
      const matches = [];
      const range = before ? IDBKeyRange.upperBound(String(before), true) : null;
      const request = jobs.index("createdAt").openCursor(range, "prev");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor || matches.length >= maximum) return resolve(matches);
        const job = cursor.value;
        const acceptedSection = sectionId && sectionId !== "all"
          ? job.sectionId === sectionId
          : !sectionSet || sectionSet.has(job.sectionId) || (includeUnsectioned && !job.sectionId);
        const accepted = (!status || status === "all" || job.status === status)
          && (!type || type === "all" || job.type === type)
          && acceptedSection
          && (!normalized || `${job.postId} ${job.author || ""} ${job.handle || ""} ${job.filename} ${job.error || ""}`.toLowerCase().includes(normalized));
        if (accepted) matches.push(job);
        cursor.continue();
      };
    }));
  }

  async function recentArchive({
    type, sectionId, sectionIds, includeUnsectioned, query, before, limit = 100,
  } = {}) {
    const normalized = String(query || "").toLowerCase();
    const maximum = Math.min(Number(limit) || 100, 500);
    const sectionSet = Array.isArray(sectionIds) ? new Set(sectionIds) : null;
    return withTransaction(["archive"], "readonly", ({ archive }) => new Promise((resolve, reject) => {
      const matches = [];
      const range = before ? IDBKeyRange.upperBound(String(before), true) : null;
      const request = archive.index("completedAt").openCursor(range, "prev");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor || matches.length >= maximum) return resolve(matches);
        const job = cursor.value;
        const acceptedSection = sectionId && sectionId !== "all"
          ? job.sectionId === sectionId
          : !sectionSet || sectionSet.has(job.sectionId) || (includeUnsectioned && !job.sectionId);
        const accepted = (!type || type === "all" || job.type === type)
          && acceptedSection
          && (!normalized || `${job.postId} ${job.author || ""} ${job.handle || ""} ${job.filename} ${job.error || ""}`.toLowerCase().includes(normalized));
        if (accepted) matches.push(job);
        cursor.continue();
      };
    }));
  }

  async function registerImportPosts(sessionId, postIds) {
    return withTransaction(["importSeen"], "readwrite", async ({ importSeen }) => {
      const unseen = [];
      for (const postId of postIds || []) {
        const key = `${sessionId}:${postId}`;
        const existing = await requestResult(importSeen.get(key));
        if (existing?.processed) continue;
        if (!existing) await requestResult(importSeen.add({ key, sessionId, postId, seenAt: new Date().toISOString(), processed: false }));
        unseen.push(postId);
      }
      return unseen;
    });
  }

  async function completeImportPosts(sessionId, postIds) {
    return withTransaction(["importSeen"], "readwrite", async ({ importSeen }) => {
      for (const postId of postIds || []) {
        const key = `${sessionId}:${postId}`;
        const record = await requestResult(importSeen.get(key));
        if (record) await requestResult(importSeen.put({ ...record, processed: true, processedAt: new Date().toISOString() }));
      }
      return postIds?.length || 0;
    });
  }

  async function pruneImportSeen(activeSessionId) {
    return withTransaction(["importSeen"], "readwrite", ({ importSeen }) => new Promise((resolve, reject) => {
      let removed = 0;
      const request = importSeen.openCursor();
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return resolve(removed);
        if (cursor.value.sessionId !== activeSessionId) {
          cursor.delete();
          removed += 1;
        }
        cursor.continue();
      };
    }));
  }

  async function replaceStore(storeName, records) {
    return withTransaction([storeName], "readwrite", async ({ [storeName]: store }) => {
      await requestResult(store.clear());
      for (const record of records || []) await requestResult(store.put(record));
    });
  }

  async function restoreAll(database) {
    return withTransaction(STORES, "readwrite", async (stores) => {
      for (const storeName of STORES) await requestResult(stores[storeName].clear());
      for (const storeName of STORES) {
        for (const record of database[storeName] || []) {
          await requestResult(stores[storeName].put(record));
        }
      }
    });
  }

  async function exportAll() {
    const entries = await Promise.all(STORES.map(async (store) => [store, await getAll(store)]));
    return Object.fromEntries(entries);
  }

  root.XLikesDB = {
    addJobs,
    clearCompleted,
    completeImportPosts,
    completeJob,
    exportAll,
    get,
    getAll,
    getJobByDownloadId,
    getJobsByPost,
    getJobsByStatus,
    getReadyJobs,
    mutateStatus,
    openDatabase,
    put,
    pruneImportSeen,
    recentArchive,
    recentJobs,
    registerImportPosts,
    replaceStore,
    restoreAll,
    summarizeJobs,
    updateJob,
    withTransaction,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
