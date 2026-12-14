let dashboard;
let refreshTimer;

async function message(type, extra = {}) {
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

function setStatus(value, error = false) {
  const target = document.querySelector("#status");
  target.textContent = value;
  target.style.color = error ? "#ff9ba7" : "";
}

function estimate(jobs, pending) {
  const cutoff = Date.now() - 5 * 60_000;
  const recent = jobs.filter((job) => job.status === "completed"
    && Date.parse(job.completedAt || job.updatedAt || 0) >= cutoff).length;
  const rate = recent / 5;
  document.querySelector("#rate").textContent = `${rate.toFixed(1)}/min`;
  document.querySelector("#eta").textContent = rate > 0 && pending > 0
    ? `${Math.ceil(pending / rate)} min`
    : "—";
}

function renderJobs(jobs) {
  const list = document.querySelector("#jobs");
  list.replaceChildren(...jobs.map((job) => {
    const item = document.createElement("li");
    const head = document.createElement("div");
    head.className = "job-head";
    const title = document.createElement("strong");
    title.textContent = `${String(job.type).toUpperCase()} · ${job.postId}`;
    const status = document.createElement("span");
    status.className = ["pending", "retrying", "downloading", "completed", "failed"].includes(job.status)
      ? job.status
      : "pending";
    status.textContent = job.status;
    const path = document.createElement("div");
    path.className = "job-path";
    path.textContent = job.error || job.filename;
    head.append(title, status);
    item.append(head, path);
    return item;
  }));
}

async function refresh() {
  try {
    const filters = {
      status: document.querySelector("#statusFilter").value,
      type: document.querySelector("#typeFilter").value,
      query: document.querySelector("#search").value,
      limit: 300,
    };
    const [data, jobs] = await Promise.all([message("GET_DASHBOARD"), message("GET_JOBS", { filters })]);
    dashboard = data;
    document.querySelector("#pending").textContent = data.queue.pending;
    document.querySelector("#active").textContent = data.queue.downloading;
    document.querySelector("#completed").textContent = data.queue.completed;
    document.querySelector("#failed").textContent = data.queue.failed;
    document.querySelector("#queueToggle").textContent = data.settings.queuePaused ? "Reanudar cola" : "Pausar cola";
    document.querySelector("#pauseImport").disabled = !["running", "navigating"].includes(data.importState.status);
    const importText = data.importState.status === "running"
      ? `Importando: ${data.importState.scanned || 0} revisadas`
      : `${data.queue.total} archivos registrados`;
    setStatus(importText);
    renderJobs(jobs);
    estimate(jobs, data.queue.pending + data.queue.downloading);
  } catch (error) {
    setStatus(error.message, true);
  }
}

document.querySelector("#queueToggle").addEventListener("click", async () => {
  await message(dashboard.settings.queuePaused ? "RESUME_QUEUE" : "PAUSE_QUEUE");
  refresh();
});
document.querySelector("#retry").addEventListener("click", async () => { await message("RETRY_FAILED"); refresh(); });
document.querySelector("#repair").addEventListener("click", async () => {
  const result = await message("REPAIR_DOWNLOADS");
  setStatus(`${result.repaired} para reparar · ${result.unverifiable || 0} sin verificar`);
  refresh();
});
document.querySelector("#startImport").addEventListener("click", async () => {
  const previous = dashboard.importState || {};
  const state = previous.status === "paused" ? { ...previous, status: "running" } : {
    status: "running",
    sessionId: crypto.randomUUID(),
    scanned: 0,
    queued: 0,
    startedAt: new Date().toISOString(),
    importLimit: Number(dashboard.settings.importLimit || 0),
    importSinceDate: dashboard.settings.importSinceDate || "",
  };
  await message("IMPORT_PROGRESS", { state });
  await activeTabMessage("START_LIKES_IMPORT", { state });
  refresh();
});
document.querySelector("#pauseImport").addEventListener("click", async () => activeTabMessage("PAUSE_LIKES_IMPORT"));
document.querySelector("#diagnostics").addEventListener("click", async () => {
  const report = await message("GET_DIAGNOSTICS");
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
  await chrome.downloads.download({ url, filename: `X-Likes/Diagnostico/x-likes-${report.generatedAt.slice(0, 10)}.json`, saveAs: false });
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
});
["statusFilter", "typeFilter"].forEach((id) => document.querySelector(`#${id}`).addEventListener("change", refresh));
document.querySelector("#search").addEventListener("input", () => {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, 250);
});

refresh();
setInterval(refresh, 2_000);
