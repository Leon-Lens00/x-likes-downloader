"use strict";

const state = {
  groups: [],
  sections: [],
  items: [],
  sectionId: new URLSearchParams(location.search).get("section") || "all",
  nextBefore: null,
  loading: false,
  visibleGroups: new Set(),
  editingGroupId: null,
  webSync: { syncState: { status: "idle" }, pending: [] },
};

const elements = Object.fromEntries([
  "sections", "allSections", "allCount", "sectionCount", "librarySearch", "typeFilter",
  "statusFilter", "sortOrder", "items", "itemCount", "currentSection", "libraryStatus",
  "refreshLibrary", "loadMore", "groupFilters", "groupFilterList", "newGroup",
  "groupDialog", "groupForm", "groupDialogTitle", "groupName", "cancelGroup", "saveGroup",
  "webSyncPanel", "webSyncStatus", "webSyncLimit", "startWebSync", "pauseWebSync", "webSyncPending",
].map((id) => [id, document.querySelector(`#${id}`)]));

async function message(type, extra = {}) {
  const response = await chrome.runtime.sendMessage({ type, ...extra });
  if (!response?.ok) throw new Error(response?.error || "La operación falló");
  return response.result;
}

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function formatDate(value) {
  const date = new Date(value || 0);
  return Number.isNaN(date.getTime()) ? "Fecha desconocida" : new Intl.DateTimeFormat("es", {
    dateStyle: "medium", timeStyle: "short",
  }).format(date);
}

function typeLabel(type) {
  return ({ image: "Imagen", video: "Video", gif: "GIF", stream: "HLS" })[type] || "Archivo";
}

function statusLabel(status) {
  return ({
    completed: "Guardado", pending: "Pendiente", downloading: "Descargando",
    retrying: "Reintentando", failed: "Fallido",
  })[status] || status;
}

function pendingMediaCount(post) {
  const media = post?.media || {};
  return ["images", "videos", "gifs", "streams"].reduce((total, key) => total + (media[key]?.length || 0), 0);
}

function pendingPreviewUrl(post) {
  const media = post?.media || {};
  return post?.thumbnailUrl
    || media.images?.[0]
    || media.gifs?.[0]?.thumbnailUrl
    || media.gifs?.[0]
    || media.videos?.[0]?.thumbnailUrl
    || media.streams?.[0]?.thumbnailUrl
    || null;
}

function syncStatusText(syncState, pendingCount) {
  const status = syncState?.status || "idle";
  const scanned = Number(syncState?.scanned || 0);
  const added = Number(syncState?.pendingAdded || 0);
  if (status === "running" || status === "navigating") return `Escaneando likes: ${scanned} revisados, ${added} nuevos. Pendientes: ${pendingCount}.`;
  if (status === "complete") return `Escaneo completo: ${scanned} revisados, ${added} nuevos. Pendientes: ${pendingCount}.`;
  if (status === "paused") return `Escaneo pausado: ${scanned} revisados, ${added} nuevos. Pendientes: ${pendingCount}.`;
  if (status === "failed") return `Error de escaneo: ${syncState?.lastError || "revisá tu sesión de X"}. Pendientes: ${pendingCount}.`;
  return `Sin escaneo activo. Pendientes por ubicar: ${pendingCount}.`;
}

function selectedSection() {
  return state.sections.find((section) => section.id === state.sectionId);
}

function groupName(groupId) {
  return state.groups.find((group) => group.id === groupId)?.name || "Grupo";
}

function renderGroupFilters() {
  elements.groupFilterList.replaceChildren();
  for (const group of state.groups) {
    const item = node("div", "group-filter-item");
    const label = node("label");
    const checkbox = node("input");
    checkbox.type = "checkbox";
    checkbox.value = group.id;
    checkbox.checked = state.visibleGroups.has(group.id);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) state.visibleGroups.add(group.id);
      else state.visibleGroups.delete(group.id);
      const current = selectedSection();
      if (current && !state.visibleGroups.has(current.groupId)) {
        selectSection("all");
        return;
      }
      refresh();
    });
    label.append(checkbox, node("span", "", group.name));
    const edit = node("button", "group-filter-edit secondary", "Editar");
    edit.type = "button";
    edit.setAttribute("aria-label", `Editar grupo ${group.name}`);
    edit.addEventListener("click", () => openGroupDialog(group));
    item.append(label, edit);
    elements.groupFilterList.append(item);
  }
}

function renderSections() {
  elements.sections.replaceChildren();
  const visibleSections = state.sections.filter((section) => state.visibleGroups.has(section.groupId));
  elements.sectionCount.textContent = String(visibleSections.length);
  elements.allCount.textContent = String(visibleSections.reduce((sum, section) => sum + Number(section.itemCount || 0), 0));
  elements.allSections.classList.toggle("active", state.sectionId === "all");
  for (const section of visibleSections) {
    const button = node("button", `section-link${section.id === state.sectionId ? " active" : ""}`);
    button.type = "button";
    const image = node("img");
    image.alt = "";
    image.loading = "lazy";
    image.src = section.thumbnailUrl || chrome.runtime.getURL("icon-128.png");
    const copy = node("span", "section-copy");
    copy.append(node("strong", "", section.name), node("small", "", groupName(section.groupId)));
    button.append(image, copy, node("small", "", String(section.itemCount || 0)));
    button.addEventListener("click", () => selectSection(section.id));
    elements.sections.append(button);
  }
  elements.currentSection.textContent = selectedSection()?.name || "Todas las secciones";
}

function createPreview(item) {
  const preview = node("div", "preview");
  const sourceType = item.sourceType || item.type;
  if (sourceType === "image" || item.type === "image") {
    const image = node("img");
    image.alt = "Vista previa del archivo guardado";
    image.loading = "lazy";
    image.src = item.url;
    preview.append(image);
  } else if (["video", "gif"].includes(sourceType) && /^https:\/\/video\.twimg\.com\//i.test(item.url || "")) {
    const video = node("video");
    video.muted = true;
    video.loop = true;
    video.autoplay = true;
    video.playsInline = true;
    video.preload = "metadata";
    if (item.thumbnailUrl) video.poster = item.thumbnailUrl;
    video.src = item.url;
    preview.append(video);
  } else if (item.thumbnailUrl) {
    const image = node("img");
    image.alt = "Vista previa de la publicación";
    image.loading = "lazy";
    image.src = item.thumbnailUrl;
    preview.append(image);
  } else {
    preview.append(node("div", "preview-fallback", "Vista previa no disponible"));
  }
  preview.append(node("span", "type-badge", typeLabel(item.type)));
  return preview;
}

function actionButton(label, secondary, handler) {
  const button = node("button", secondary ? "secondary" : "", label);
  button.type = "button";
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await handler();
    } catch (error) {
      elements.libraryStatus.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

function makeSectionSelect(selectedId) {
  const select = node("select", "web-sync-section");
  select.setAttribute("aria-label", "Seccion de destino");
  for (const section of state.sections) {
    const option = node("option", "", `${groupName(section.groupId)} / ${section.name}`);
    option.value = section.id;
    if (section.id === selectedId) option.selected = true;
    select.append(option);
  }
  select.disabled = !state.sections.length;
  return select;
}

function renderWebSync() {
  const syncState = state.webSync.syncState || { status: "idle" };
  const pending = state.webSync.pending || [];
  elements.webSyncStatus.textContent = syncStatusText(syncState, pending.length);
  elements.webSyncLimit.value = syncState.limit || elements.webSyncLimit.value || 500;
  elements.pauseWebSync.disabled = !["running", "navigating"].includes(syncState.status);
  elements.webSyncPending.replaceChildren();

  if (!pending.length) {
    elements.webSyncPending.append(node("div", "web-sync-empty", "No hay likes nuevos pendientes de ubicar."));
    return;
  }

  for (const item of pending.slice(0, 12)) {
    const post = item.post || {};
    const card = node("article", "web-sync-card");
    const preview = node("a", "web-sync-preview");
    preview.href = post.url || `https://x.com/i/status/${item.id}`;
    preview.target = "_blank";
    preview.rel = "noreferrer";
    const previewUrl = pendingPreviewUrl(post);
    if (previewUrl) {
      const image = node("img");
      image.alt = "";
      image.loading = "lazy";
      image.src = previewUrl;
      preview.append(image);
    } else {
      preview.append(node("span", "preview-fallback", "Sin vista"));
    }

    const body = node("div", "web-sync-body");
    body.append(
      node("strong", "", post.author || post.handle || `Publicacion ${item.id}`),
      node("small", "", `${post.handle || `ID ${item.id}`} · ${pendingMediaCount(post)} medios · ${formatDate(item.discoveredAt)}`),
    );

    const actions = node("div", "web-sync-card-actions");
    const select = makeSectionSelect(state.sections[0]?.id);
    const save = actionButton("Guardar", false, async () => {
      await message("ARCHIVE_PENDING_LIKE_TO_SECTION", { postId: item.id, sectionId: select.value, mode: "original" });
      await refresh();
    });
    const saveGif = actionButton("Guardar GIF", true, async () => {
      await message("ARCHIVE_PENDING_LIKE_TO_SECTION", { postId: item.id, sectionId: select.value, mode: "gif" });
      await refresh();
    });
    const dismiss = actionButton("Omitir", true, async () => {
      await message("DISMISS_PENDING_LIKE", { postId: item.id });
      await refreshWebSync();
    });
    save.disabled = saveGif.disabled = !state.sections.length;
    actions.append(select, save, saveGif, dismiss);
    body.append(actions);
    card.append(preview, body);
    elements.webSyncPending.append(card);
  }

  if (pending.length > 12) {
    elements.webSyncPending.append(node("div", "web-sync-more", `${pending.length - 12} likes mas esperando ubicacion.`));
  }
}

function renderItems() {
  elements.items.replaceChildren();
  const visibleItems = state.items.filter((item) => state.visibleGroups.has(item.groupId));
  elements.itemCount.textContent = `${visibleItems.length} elemento${visibleItems.length === 1 ? "" : "s"}`;
  if (!visibleItems.length) {
    elements.items.append(node("div", "empty", "No hay archivos que coincidan con estos filtros."));
    return;
  }
  for (const item of visibleItems) {
    const card = node("article", "media-card");
    const body = node("div", "card-body");
    const meta = node("div", "card-meta");
    const copy = node("div", "card-copy");
    copy.append(
      node("strong", "", item.author || item.handle || `Publicación ${item.postId}`),
      node("small", "", `${item.handle || `ID ${item.postId}`} · ${formatDate(item.completedAt || item.createdAt)}`),
    );
    copy.append(node("span", "group-badge", item.groupName || groupName(item.groupId)));
    meta.append(copy, node("span", `status-badge ${item.status}`, statusLabel(item.status)));
    const path = node("div", "card-path", item.error || item.filename);
    path.title = item.error || item.filename;
    const actions = node("div", "card-actions");
    actions.append(actionButton("Ver publicación", false, () => message("OPEN_POST_SOURCE", { postId: item.postId })));
    const showFile = actionButton("Mostrar archivo", true, () => message("SHOW_LIBRARY_FILE", { jobId: item.id }));
    showFile.disabled = item.status !== "completed";
    actions.append(showFile);
    body.append(meta, path, actions);
    card.append(createPreview(item), body);
    elements.items.append(card);
  }
}

function filters(before) {
  return {
    sectionId: state.sectionId,
    query: elements.librarySearch.value.trim(),
    type: elements.typeFilter.value,
    status: elements.statusFilter.value,
    sortOrder: elements.sortOrder.value,
    before,
    groupIds: state.groups.length ? [...state.visibleGroups] : undefined,
    limit: 200,
  };
}

async function refreshWebSync() {
  state.webSync = await message("GET_WEB_SYNC_DASHBOARD");
  renderWebSync();
}

async function startWebSync() {
  elements.startWebSync.disabled = true;
  try {
    const limit = Math.max(0, Number(elements.webSyncLimit.value || 0) || 0);
    await message("START_WEB_SYNC", { options: { limit, knownStreakLimit: 10 } });
    await refreshWebSync();
  } catch (error) {
    elements.webSyncStatus.textContent = error.message;
  } finally {
    elements.startWebSync.disabled = false;
  }
}

async function pauseWebSync() {
  elements.pauseWebSync.disabled = true;
  try {
    await message("PAUSE_WEB_SYNC");
    await refreshWebSync();
  } catch (error) {
    elements.webSyncStatus.textContent = error.message;
  } finally {
    elements.pauseWebSync.disabled = false;
  }
}

async function refresh({ append = false } = {}) {
  if (state.loading) return;
  state.loading = true;
  elements.libraryStatus.textContent = append ? "Cargando más…" : "Actualizando biblioteca…";
  try {
    const data = await message("GET_LIBRARY", { filters: filters(append ? state.nextBefore : null) });
    const previousGroupIds = new Set(state.groups.map((group) => group.id));
    const firstLoad = state.groups.length === 0;
    state.groups = data.groups || [];
    if (firstLoad) state.visibleGroups = new Set(state.groups.map((group) => group.id));
    else for (const group of state.groups) if (!previousGroupIds.has(group.id)) state.visibleGroups.add(group.id);
    state.sections = data.sections || [];
    state.items = append ? [...state.items, ...(data.items || [])] : (data.items || []);
    state.nextBefore = data.nextBefore || null;
    renderGroupFilters();
    renderSections();
    renderItems();
    await refreshWebSync();
    elements.libraryStatus.textContent = state.items.length
      ? "Contenido registrado por la extensión"
      : "No se encontraron resultados";
    elements.loadMore.hidden = !state.nextBefore || elements.sortOrder.value === "oldest" || (data.items || []).length < 200;
  } catch (error) {
    elements.libraryStatus.textContent = error.message;
  } finally {
    state.loading = false;
  }
}

function openGroupDialog(group = null) {
  state.editingGroupId = group?.id || null;
  elements.groupDialogTitle.textContent = group ? "Editar grupo" : "Nuevo grupo";
  elements.groupName.value = group?.name || "";
  elements.groupDialog.showModal();
  elements.groupName.focus();
  elements.groupName.select();
}

async function saveGroup(event) {
  event.preventDefault();
  elements.saveGroup.disabled = true;
  try {
    const group = await message(state.editingGroupId ? "UPDATE_GROUP" : "CREATE_GROUP", {
      groupId: state.editingGroupId,
      name: elements.groupName.value,
    });
    state.visibleGroups.add(group.id);
    elements.groupDialog.close();
    await refresh();
  } catch (error) {
    elements.libraryStatus.textContent = error.message;
  } finally {
    elements.saveGroup.disabled = false;
  }
}

function selectSection(sectionId) {
  state.sectionId = sectionId;
  const url = new URL(location.href);
  if (sectionId === "all") url.searchParams.delete("section");
  else url.searchParams.set("section", sectionId);
  history.replaceState(null, "", url);
  refresh();
}

elements.allSections.addEventListener("click", () => selectSection("all"));
elements.refreshLibrary.addEventListener("click", () => refresh());
elements.loadMore.addEventListener("click", () => refresh({ append: true }));
elements.newGroup.addEventListener("click", () => openGroupDialog());
elements.startWebSync.addEventListener("click", startWebSync);
elements.pauseWebSync.addEventListener("click", pauseWebSync);
elements.cancelGroup.addEventListener("click", () => elements.groupDialog.close());
elements.groupForm.addEventListener("submit", saveGroup);
[elements.typeFilter, elements.statusFilter, elements.sortOrder].forEach((control) => control.addEventListener("change", () => refresh()));
let searchTimer;
elements.librarySearch.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => refresh(), 250);
});

refresh();
