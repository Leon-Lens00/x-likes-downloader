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
};

const fields = [
  "enabled",
  "folder",
  "filenameTemplate",
  "downloadImages",
  "downloadVideos",
  "downloadGifs",
  "globalDedupe",
  "notificationsEnabled",
  "downloadWhenIdle",
  "importLimit",
  "importSinceDate",
  "scheduleEnabled",
  "scheduleStart",
  "scheduleEnd",
];
let dashboard = null;

async function runtimeMessage(type, extra = {}) {
  const response = await chrome.runtime.sendMessage({ type, ...extra });
  if (!response?.ok) throw new Error(response?.error || "La operación falló");
  return response.result;
}

async function activeTabMessage(type, extra = {}) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error("No hay una pestaña activa");
  const response = await chrome.tabs.sendMessage(tab.id, { type, ...extra });
  if (!response?.ok) throw new Error(response?.error || "Abrí X en la pestaña activa");
  return response;
}

function setStatus(text, isError = false) {
  const element = document.querySelector("#status");
  element.textContent = text;
  element.classList.toggle("error", isError);
}

function renderDashboard(data) {
  dashboard = data;
  const { queue, settings, importState, failures } = data;
  document.querySelector("#pendingCount").textContent = queue.pending;
  document.querySelector("#activeCount").textContent = queue.downloading;
  document.querySelector("#completedCount").textContent = queue.completed;
  document.querySelector("#failedCount").textContent = queue.failed;
  document.querySelector("#queueToggle").textContent = settings.queuePaused ? "Reanudar" : "Pausar";
  document.querySelector("#retryFailed").disabled = queue.failed === 0;
  document.querySelector("#clearCompleted").disabled = queue.completed === 0;

  const importLabel = {
    idle: "Sin importación activa",
    navigating: "Abriendo tu pestaña de Me gusta…",
    running: importState.waitingForQueue
      ? `Esperando descargas: ${importState.queuePending || 0} pendientes`
      : `Importando: ${importState.scanned || 0} revisadas · ${importState.queued || 0} con multimedia`,
    paused: `Pausada: ${importState.scanned || 0} revisadas`,
    complete: `Completada: ${importState.scanned || 0} revisadas · ${importState.queued || 0} con multimedia`,
    failed: `Error: ${importState.lastError || "desconocido"}`,
  }[importState.status] || "Sin importación activa";
  document.querySelector("#importStatus").textContent = importLabel;
  document.querySelector("#importProgress").style.width = importState.status === "complete"
    ? "100%"
    : `${Math.min(90, Number(importState.scanned || 0) % 100)}%`;
  document.querySelector("#startImport").textContent = importState.status === "paused"
    ? "Continuar importación"
    : "Importar historial";
  document.querySelector("#pauseImport").disabled = !["running", "navigating"].includes(importState.status);
  document.querySelector("#testNative").disabled = !data.nativeHelper?.permission;
  document.querySelector("#enableNative").textContent = data.nativeHelper?.permission
    ? "Helper autorizado"
    : "Activar helper nativo";

  const list = document.querySelector("#failureList");
  list.replaceChildren(...failures.map((failure) => {
    const item = document.createElement("li");
    item.textContent = `${failure.type.toUpperCase()} · ${failure.postId}: ${failure.error || "fallo"}`;
    return item;
  }));
  list.hidden = failures.length === 0;
  setStatus(`${queue.total} archivos registrados`);
}

async function refreshDashboard() {
  try {
    renderDashboard(await runtimeMessage("GET_DASHBOARD"));
  } catch (error) {
    setStatus(error.message, true);
  }
}

async function load() {
  const data = await runtimeMessage("GET_DASHBOARD");
  const current = { ...DEFAULT_SETTINGS, ...data.settings };
  for (const field of fields) {
    const input = document.querySelector(`#${field}`);
    if (input.type === "checkbox") input.checked = Boolean(current[field]);
    else input.value = current[field];
  }
  renderDashboard(data);
}

document.querySelector("#save").addEventListener("click", async () => {
  try {
    const settings = { ...DEFAULT_SETTINGS, queuePaused: dashboard?.settings.queuePaused || false };
    for (const field of fields) {
      const input = document.querySelector(`#${field}`);
      settings[field] = input.type === "checkbox" ? input.checked : input.value.trim();
    }
    settings.importLimit = Number(settings.importLimit || 0);
    settings.nativeHelperEnabled = dashboard?.settings.nativeHelperEnabled || false;
    await runtimeMessage("SAVE_SETTINGS", { settings });
    setStatus("Configuración guardada");
    await refreshDashboard();
  } catch (error) {
    setStatus(error.message, true);
  }
});

document.querySelector("#queueToggle").addEventListener("click", async () => {
  try {
    await runtimeMessage(dashboard?.settings.queuePaused ? "RESUME_QUEUE" : "PAUSE_QUEUE");
    await refreshDashboard();
  } catch (error) {
    setStatus(error.message, true);
  }
});

document.querySelector("#retryFailed").addEventListener("click", async () => {
  try {
    const count = await runtimeMessage("RETRY_FAILED");
    setStatus(`${count} archivos preparados para reintento`);
    await refreshDashboard();
  } catch (error) {
    setStatus(error.message, true);
  }
});

document.querySelector("#clearCompleted").addEventListener("click", async () => {
  if (!confirm("Esto limpia el historial de la cola, pero no elimina archivos descargados.")) return;
  try {
    const count = await runtimeMessage("CLEAR_COMPLETED");
    setStatus(`${count} registros completados eliminados`);
    await refreshDashboard();
  } catch (error) {
    setStatus(error.message, true);
  }
});

document.querySelector("#startImport").addEventListener("click", async () => {
  try {
    const previous = dashboard?.importState || {};
    const state = previous.status === "paused"
      ? { ...previous, status: "running" }
      : {
        status: "running",
        sessionId: crypto.randomUUID(),
        scanned: 0,
        queued: 0,
        startedAt: new Date().toISOString(),
        importLimit: Number(dashboard?.settings.importLimit || 0),
        importSinceDate: dashboard?.settings.importSinceDate || "",
      };
    await runtimeMessage("IMPORT_PROGRESS", { state });
    await activeTabMessage("START_LIKES_IMPORT", { state });
    setStatus("Importación iniciada; podés cerrar este panel");
    await refreshDashboard();
  } catch (error) {
    setStatus(`${error.message}. Abrí X y volvé a intentarlo.`, true);
  }
});

document.querySelector("#pauseImport").addEventListener("click", async () => {
  try {
    await activeTabMessage("PAUSE_LIKES_IMPORT");
    setStatus("La importación se pausará al terminar la publicación actual");
  } catch (error) {
    setStatus(error.message, true);
  }
});

document.querySelector("#openFolder").addEventListener("click", () => {
  chrome.downloads.showDefaultFolder();
});

document.querySelector("#repairDownloads").addEventListener("click", async () => {
  try {
    const result = await runtimeMessage("REPAIR_DOWNLOADS");
    setStatus(`${result.checked} revisados · ${result.repaired} para reparar · ${result.unverifiable || 0} sin verificar`);
    await refreshDashboard();
  } catch (error) {
    setStatus(error.message, true);
  }
});

document.querySelector("#openPanel").addEventListener("click", async () => {
  try {
    const window = await chrome.windows.getCurrent();
    await chrome.sidePanel.open({ windowId: window.id });
    close();
  } catch (error) {
    setStatus(error.message, true);
  }
});

async function downloadJson(data, filename) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  await chrome.downloads.download({ url, filename, conflictAction: "uniquify", saveAs: false });
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

document.querySelector("#exportBackup").addEventListener("click", async () => {
  try {
    const backup = await runtimeMessage("EXPORT_BACKUP");
    await downloadJson(backup, `X-Likes/Backup/x-likes-${backup.exportedAt.slice(0, 10)}.json`);
    setStatus("Respaldo exportado");
  } catch (error) {
    setStatus(error.message, true);
  }
});

document.querySelector("#importBackup").addEventListener("click", () => {
  document.querySelector("#backupFile").click();
});

document.querySelector("#backupFile").addEventListener("change", async (event) => {
  try {
    const [file] = event.target.files;
    if (!file) return;
    const backup = JSON.parse(await file.text());
    if (backup?.format !== "x-likes-downloader-backup") {
      throw new Error("El archivo no es un respaldo válido");
    }
    await runtimeMessage("IMPORT_BACKUP", { backup });
    setStatus("Respaldo importado");
    await load();
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    event.target.value = "";
  }
});

document.querySelector("#enableNative").addEventListener("click", async () => {
  try {
    const granted = await chrome.permissions.request({ permissions: ["nativeMessaging"] });
    if (!granted) throw new Error("Permiso del helper rechazado");
    const settings = { ...dashboard.settings, nativeHelperEnabled: true };
    await runtimeMessage("SAVE_SETTINGS", { settings });
    setStatus("Permiso concedido; instalá el host nativo si todavía falta");
    await refreshDashboard();
  } catch (error) {
    setStatus(error.message, true);
  }
});

document.querySelector("#testNative").addEventListener("click", async () => {
  try {
    const result = await runtimeMessage("TEST_NATIVE_HELPER");
    setStatus(result?.ok ? "Helper nativo conectado" : "El helper no respondió correctamente");
  } catch (error) {
    setStatus(`Helper no disponible: ${error.message}`, true);
  }
});

document.querySelector("#exportDiagnostics").addEventListener("click", async () => {
  try {
    const report = await runtimeMessage("GET_DIAGNOSTICS");
    await downloadJson(report, `X-Likes/Diagnostico/x-likes-diagnostico-${report.generatedAt.slice(0, 10)}.json`);
    setStatus("Diagnóstico exportado");
  } catch (error) {
    setStatus(error.message, true);
  }
});

load().catch((error) => setStatus(error.message, true));
setInterval(refreshDashboard, 1000);
