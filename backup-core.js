(function exposeBackupCore(root, factory) {
  const core = typeof module === "object" && module.exports
    ? require("./core.js")
    : root.XLikesCore;
  const api = factory(core);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.XLikesBackupCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createBackupCore(core) {
  "use strict";

  const STORE_NAMES = ["jobs", "archive", "posts", "imports", "importSeen", "events", "meta"];
  const SETTING_KEYS = [
    "enabled", "folder", "downloadImages", "downloadVideos", "downloadGifs",
    "filenameTemplate", "queuePaused", "globalDedupe", "notificationsEnabled",
    "downloadWhenIdle", "nativeHelperEnabled", "importLimit", "importSinceDate",
    "scheduleEnabled", "scheduleStart", "scheduleEnd", "gifMaxSeconds", "gifFps",
    "gifMaxWidth",
  ];
  const JOB_TYPES = new Set(["image", "video", "gif", "stream"]);
  const JOB_STATUSES = new Set(["pending", "retrying", "downloading", "completed", "failed"]);
  const MAX_RECORDS_PER_STORE = 250_000;

  function plainObject(value) {
    return value && typeof value === "object" && !Array.isArray(value);
  }

  function safeString(value, label, maximum = 2048) {
    if (typeof value !== "string" || !value || value.length > maximum) {
      throw new Error(`${label} inválido`);
    }
    return value;
  }

  function safeRelativePath(value) {
    const path = safeString(value, "Ruta", 512).replace(/\\/g, "/");
    const parts = path.split("/");
    if (/^(?:[a-z]:|\/)/i.test(path) || parts.some((part) => !part || part === "." || part === "..") || /[\0<>:"|?*]/.test(path)) {
      throw new Error("Ruta no permitida en el respaldo");
    }
    return path;
  }

  function validateJob(record) {
    if (!plainObject(record)) throw new Error("Trabajo inválido en el respaldo");
    const type = safeString(record.type, "Tipo", 20);
    if (!JOB_TYPES.has(type)) throw new Error("Tipo multimedia no permitido");
    const url = safeString(record.url, "URL");
    const sourceType = ["image", "video", "gif", "stream"].includes(record.sourceType)
      ? record.sourceType
      : type;
    if (!core.isTrustedMediaUrl(url, sourceType === "image" ? "image" : "video")) {
      throw new Error("URL no permitida en el respaldo");
    }
    const status = safeString(record.status, "Estado", 20);
    if (!JOB_STATUSES.has(status)) throw new Error("Estado no permitido en el respaldo");
    const now = new Date().toISOString();
    return {
      ...record,
      id: safeString(record.id, "ID", 300),
      mediaKey: safeString(record.mediaKey, "Clave multimedia", 300),
      postId: safeString(String(record.postId || ""), "ID de publicación", 100),
      type,
      sourceType,
      url,
      filename: safeRelativePath(record.filename),
      status,
      attempts: Math.max(0, Math.min(100, Number(record.attempts || 0))),
      downloadId: Number.isInteger(record.downloadId) ? record.downloadId : null,
      createdAt: typeof record.createdAt === "string" ? record.createdAt : now,
      updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : now,
    };
  }

  function validateBasicRecord(store, record) {
    if (!plainObject(record)) throw new Error(`Registro inválido en ${store}`);
    if (store === "posts" || store === "imports") safeString(record.id, `ID de ${store}`, 300);
    if (store === "importSeen") {
      safeString(record.key, "Clave de checkpoint", 500);
      safeString(record.sessionId, "Sesión", 200);
      safeString(String(record.postId || ""), "ID de publicación", 100);
    }
    if (store === "meta") safeString(record.key, "Clave de metadatos", 300);
    return { ...record };
  }

  function validateStore(store, records) {
    if (!Array.isArray(records)) throw new Error(`La colección ${store} no es una lista`);
    if (records.length > MAX_RECORDS_PER_STORE) throw new Error(`La colección ${store} excede el límite seguro`);
    const ids = new Set();
    return records.map((record) => {
      const normalized = store === "jobs" || store === "archive"
        ? validateJob(record)
        : validateBasicRecord(store, record);
      if (store === "archive") normalized.status = "completed";
      const key = store === "meta" || store === "importSeen" ? normalized.key : normalized.id;
      if (key !== undefined) {
        if (ids.has(key)) throw new Error(`ID duplicado en ${store}: ${key}`);
        ids.add(key);
      }
      return normalized;
    });
  }

  function sanitizeSettings(settings) {
    if (!plainObject(settings)) return {};
    const sanitized = Object.fromEntries(SETTING_KEYS
      .filter((key) => Object.prototype.hasOwnProperty.call(settings, key))
      .map((key) => [key, settings[key]]));
    const booleans = [
      "enabled", "downloadImages", "downloadVideos", "downloadGifs", "queuePaused",
      "globalDedupe", "notificationsEnabled", "downloadWhenIdle", "nativeHelperEnabled",
      "scheduleEnabled",
    ];
    for (const key of booleans) {
      if (key in sanitized) sanitized[key] = Boolean(sanitized[key]);
    }
    if ("folder" in sanitized) {
      const safeParts = String(sanitized.folder || "")
        .split(/[\\/]+/)
        .filter((part) => part && part !== "." && part !== "..");
      sanitized.folder = core.sanitizeFolder(safeParts.join("/") || "X-Likes");
    }
    if ("filenameTemplate" in sanitized) {
      sanitized.filenameTemplate = core.sanitizePathSegment(String(sanitized.filenameTemplate || "{id}-{index}"));
    }
    if ("importLimit" in sanitized) {
      sanitized.importLimit = Math.max(0, Math.min(250_000, Number(sanitized.importLimit) || 0));
    }
    if ("gifMaxSeconds" in sanitized) {
      sanitized.gifMaxSeconds = Math.max(1, Math.min(60, Number(sanitized.gifMaxSeconds) || 15));
    }
    if ("gifFps" in sanitized) {
      sanitized.gifFps = Math.max(5, Math.min(30, Number(sanitized.gifFps) || 15));
    }
    if ("gifMaxWidth" in sanitized) {
      sanitized.gifMaxWidth = Math.max(240, Math.min(1920, Number(sanitized.gifMaxWidth) || 720));
    }
    if ("importSinceDate" in sanitized && !/^\d{4}-\d{2}-\d{2}$/.test(String(sanitized.importSinceDate))) {
      sanitized.importSinceDate = "";
    }
    for (const key of ["scheduleStart", "scheduleEnd"]) {
      if (key in sanitized && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(sanitized[key]))) {
        sanitized[key] = key === "scheduleStart" ? "00:00" : "07:00";
      }
    }
    return sanitized;
  }

  function validateBackup(backup) {
    if (!plainObject(backup)
      || backup.format !== "x-likes-downloader-backup"
      || backup.version !== 2
      || !plainObject(backup.database)) {
      throw new Error("Respaldo v2 inválido");
    }
    const database = Object.fromEntries(STORE_NAMES.map((store) => [
      store,
      validateStore(store, backup.database[store] || []),
    ]));
    return {
      format: backup.format,
      version: 2,
      exportedAt: typeof backup.exportedAt === "string" ? backup.exportedAt : null,
      settings: sanitizeSettings(backup.settings),
      database,
    };
  }

  return { sanitizeSettings, safeRelativePath, validateBackup };
});
