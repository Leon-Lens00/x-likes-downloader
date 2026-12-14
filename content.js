(function initializeLikeWatcher() {
  "use strict";

  const core = globalThis.XLikesCore;
  const SOURCE = "x-likes-downloader";
  const RAW_X_PAYLOAD = "RAW_X_PAYLOAD";
  const mediaCache = new Map();
  const MEDIA_CACHE_LIMIT = 5_000;
  const GIF_ACTION_SELECTOR = '[data-xld-action="gif"]';
  const SAVE_ACTION_SELECTOR = '[data-xld-action="save"]';
  const feedbackTimers = new WeakMap();
  let sectionPicker = null;
  let importRunning = false;
  let importPaused = false;
  let webSyncRunning = false;
  let webSyncPaused = false;
  let decorationScheduled = false;

  const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (event.data?.source !== SOURCE || event.data?.type !== RAW_X_PAYLOAD) return;

    for (const record of core.extractTweetMediaRecords(event.data.payload)) {
      if (!/^\d+$/.test(record?.id || "")) continue;
      const previous = mediaCache.get(record.id);
      if (mediaCache.has(record.id)) mediaCache.delete(record.id);
      mediaCache.set(record.id, core.mergeMedia(previous, record.media));
      while (mediaCache.size > MEDIA_CACHE_LIMIT) mediaCache.delete(mediaCache.keys().next().value);
    }
  });

  function absoluteUrl(value) {
    try {
      return new URL(value, location.origin).toString();
    } catch {
      return null;
    }
  }

  function findPostUrl(article) {
    const timedLink = article.querySelector('a[href*="/status/"] time')?.closest("a");
    const statusLink = timedLink || article.querySelector('a[href*="/status/"]');
    return absoluteUrl(statusLink?.getAttribute("href"));
  }

  function findPostIds(article) {
    return [...new Set(
      [...article.querySelectorAll('a[href*="/status/"]')]
        .map((link) => core.extractPostId(link.getAttribute("href")))
        .filter(Boolean),
    )];
  }

  function extractPost(article) {
    const url = findPostUrl(article);
    const id = core.extractPostId(url);
    if (!id) return null;

    const userBlock = article.querySelector('[data-testid="User-Name"]');
    const userText = userBlock?.innerText?.trim() || "unknown";
    const handle = userText.match(/@[A-Za-z0-9_]+/)?.[0] || "unknown";
    const author = userText.split("\n")[0]?.trim() || handle;
    const images = core.uniqueUrls(
      [...article.querySelectorAll('img[src*="pbs.twimg.com/media/"]')]
        .map((image) => core.normalizeMediaUrl(image.currentSrc || image.src)),
    );
    const directVideos = core.uniqueUrls(
      [...article.querySelectorAll("video")]
        .flatMap((video) => [
          video.currentSrc,
          video.src,
          ...[...video.querySelectorAll("source")].map((source) => source.src),
        ]),
    );
    const captured = findPostIds(article)
      .map((postId) => mediaCache.get(postId))
      .filter(Boolean);
    const thumbnailUrl = images[0] || [...article.querySelectorAll('img[src*="pbs.twimg.com/"]')]
      .map((image) => absoluteUrl(image.currentSrc || image.src))
      .find((src) => /\/(media|ext_tw_video_thumb|tweet_video_thumb|amplify_video_thumb)\//i.test(src || ""))
      || null;

    const publishedAt = article.querySelector("time[datetime]")?.getAttribute("datetime");
    return {
      id,
      url,
      author,
      handle,
      archivedAt: publishedAt || new Date().toISOString(),
      publishedAt: publishedAt || null,
      thumbnailUrl,
      media: core.mergeMedia({ images, videos: directVideos }, ...captured),
    };
  }

  async function archivePostToSection(post, sectionId, mode) {
    const response = await chrome.runtime.sendMessage({
      type: "ARCHIVE_POST_TO_SECTION",
      post,
      sectionId,
      mode,
    });
    if (!response?.ok) throw new Error(response?.error || "No se pudo añadir a la sección");
    return response.result;
  }

  function setButtonFeedback(button, label, title) {
    const previousLabel = button.textContent;
    const previousTitle = button.title;
    button.textContent = label;
    button.title = title;
    button.disabled = true;
    clearTimeout(feedbackTimers.get(button));
    const timer = setTimeout(() => {
      button.textContent = previousLabel;
      button.title = previousTitle;
      button.disabled = false;
      feedbackTimers.delete(button);
    }, 1_800);
    feedbackTimers.set(button, timer);
  }

  function makeElement(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function closeSectionPicker() {
    sectionPicker?.overlay.remove();
    sectionPicker = null;
  }

  function sectionMatches(section, query) {
    return !query || section.name.toLocaleLowerCase().includes(query.toLocaleLowerCase());
  }

  function sectionGroup(groupId) {
    return sectionPicker?.groups.find((group) => group.id === groupId);
  }

  function renderSectionGroupButtons() {
    const picker = sectionPicker;
    if (!picker) return;
    picker.groupsBar.replaceChildren();
    for (const group of picker.groups) {
      const button = makeElement("button", "xld-section-group-button");
      const active = group.id === picker.activeGroup;
      const count = picker.sections.filter((section) => section.groupId === group.id).length;
      button.type = "button";
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
      button.textContent = `${group.name} (${count})`;
      button.addEventListener("click", () => {
        picker.activeGroup = group.id;
        picker.status.textContent = "";
        renderSectionCards();
      });
      picker.groupsBar.append(button);
    }
  }

  function openGroupEditor(group = null) {
    const picker = sectionPicker;
    if (!picker) return;
    const form = makeElement("form", "xld-group-editor");
    const input = makeElement("input", "xld-group-name");
    input.type = "text";
    input.maxLength = 40;
    input.value = group?.name || "";
    input.placeholder = "Nombre del grupo";
    input.setAttribute("aria-label", group ? `Nuevo nombre para ${group.name}` : "Nombre del nuevo grupo");
    const save = makeElement("button", "xld-group-save", group ? "Guardar" : "Crear grupo");
    save.type = "submit";
    const cancel = makeElement("button", "xld-group-cancel", "Cancelar");
    cancel.type = "button";
    cancel.addEventListener("click", () => picker.groupEditor.replaceChildren());
    form.append(input, save, cancel);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      save.disabled = true;
      try {
        const response = await chrome.runtime.sendMessage(group ? {
          type: "UPDATE_GROUP", groupId: group.id, name: input.value,
        } : {
          type: "CREATE_GROUP", name: input.value,
        });
        if (!response?.ok) throw new Error(response?.error || "No se pudo guardar el grupo");
        if (group) {
          picker.groups = picker.groups.map((item) => item.id === group.id ? response.result : item);
        } else {
          picker.groups = [...picker.groups, response.result];
          picker.activeGroup = response.result.id;
        }
        picker.groupEditor.replaceChildren();
        picker.status.textContent = group ? "Grupo actualizado." : "Grupo creado.";
        renderSectionCards();
      } catch (error) {
        picker.status.textContent = error.message;
        save.disabled = false;
      }
    });
    picker.groupEditor.replaceChildren(form);
    input.focus();
    input.select();
  }

  function beginSectionRename(section, card) {
    if (card.querySelector(".xld-section-editor")) return;
    const editor = makeElement("form", "xld-section-editor");
    const input = makeElement("input", "xld-section-edit-input");
    input.type = "text";
    input.maxLength = 80;
    input.value = section.name;
    input.setAttribute("aria-label", `Nuevo nombre para ${section.name}`);
    const group = makeElement("select", "xld-section-edit-group");
    group.setAttribute("aria-label", `Grupo de ${section.name}`);
    for (const item of sectionPicker.groups) {
      const option = makeElement("option", "", item.name);
      option.value = item.id;
      option.selected = item.id === section.groupId;
      group.append(option);
    }
    const save = makeElement("button", "xld-section-edit-save", "Guardar");
    save.type = "submit";
    const cancel = makeElement("button", "xld-section-edit-cancel", "Cancelar");
    cancel.type = "button";
    cancel.addEventListener("click", () => editor.remove());
    editor.append(input, group, save, cancel);
    editor.addEventListener("submit", async (event) => {
      event.preventDefault();
      save.disabled = true;
      try {
        const response = await chrome.runtime.sendMessage({
          type: "UPDATE_SECTION",
          sectionId: section.id,
          name: input.value,
          groupId: group.value,
        });
        if (!response?.ok) throw new Error(response?.error || "No se pudo editar la sección");
        sectionPicker.sections = sectionPicker.sections.map((item) => (
          item.id === section.id ? response.result : item
        ));
        renderSectionCards();
      } catch (error) {
        sectionPicker.status.textContent = error.message;
        save.disabled = false;
      }
    });
    card.append(editor);
    input.focus();
    input.select();
  }

  async function selectSection(section) {
    const picker = sectionPicker;
    if (!picker) return;
    picker.status.textContent = `Guardando en ${section.name}…`;
    picker.dialog.classList.add("xld-section-picker-busy");
    try {
      const result = await archivePostToSection(picker.post, section.id, picker.mode);
      closeSectionPicker();
      setButtonFeedback(
        picker.button,
        result?.queued ? `${result.queued} ✓` : "Duplicado",
        result?.queued
          ? `Guardado en ${section.name}`
          : `El contenido ya estaba guardado en ${section.name}`,
      );
    } catch (error) {
      picker.dialog.classList.remove("xld-section-picker-busy");
      picker.status.textContent = error.message;
      const helperMissing = /^Sin helper:/i.test(error.message);
      if (helperMissing) setButtonFeedback(picker.button, "Sin helper", error.message);
    }
  }

  function renderSectionCards() {
    const picker = sectionPicker;
    if (!picker) return;
    picker.grid.replaceChildren();
    renderSectionGroupButtons();
    const query = picker.search.value.trim();
    const sections = picker.sections.filter((section) => (
      section.groupId === picker.activeGroup && sectionMatches(section, query)
    ));
    if (!sections.length) {
      const empty = makeElement(
        "p",
        "xld-section-empty",
        picker.sections.length ? "No hay secciones que coincidan." : "Todavía no creaste ninguna sección.",
      );
      picker.grid.append(empty);
      return;
    }
    for (const section of sections) {
      const card = makeElement("article", "xld-section-card");
      const select = makeElement("button", "xld-section-select");
      select.type = "button";
      select.setAttribute("aria-label", `Guardar en ${section.name}`);
      const image = makeElement("img", "xld-section-thumbnail");
      image.alt = "";
      image.loading = "lazy";
      image.src = section.thumbnailUrl || chrome.runtime.getURL("icon-128.png");
      const copy = makeElement("span", "xld-section-copy");
      copy.append(
        makeElement("strong", "xld-section-name", section.name),
        makeElement("span", "xld-section-group", sectionGroup(section.groupId)?.name || "Grupo"),
        makeElement(
          "small",
          "xld-section-count",
          `${Number(section.itemCount || 0)} archivo${Number(section.itemCount || 0) === 1 ? "" : "s"}`,
        ),
      );
      select.append(image, copy);
      select.addEventListener("click", () => selectSection(section));
      const edit = makeElement("button", "xld-section-rename", "Editar");
      edit.type = "button";
      edit.title = "Editar el nombre visible de la sección";
      edit.setAttribute("aria-label", `Editar ${section.name}`);
      edit.addEventListener("click", () => beginSectionRename(section, card));
      card.append(select, edit);
      picker.grid.append(card);
    }
  }

  async function openSectionPicker(article, mode, button) {
    closeSectionPicker();
    await delay(120);
    const post = extractPost(article);
    const media = core.mergeMedia(post?.media);
    if (!post || ![...media.images, ...media.videos, ...media.gifs, ...media.streams].length) {
      setButtonFeedback(button, "Sin medios", "No se detectó contenido multimedia");
      return;
    }
    const response = await chrome.runtime.sendMessage({ type: "GET_SECTION_DATA" });
    if (!response?.ok) throw new Error(response?.error || "No se pudieron cargar las secciones");

    const overlay = makeElement("div", "xld-section-picker");
    const dialog = makeElement("section", "xld-section-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "xld-section-title");
    const header = makeElement("header", "xld-section-header");
    const heading = makeElement("div", "xld-section-heading");
    const title = makeElement("h2", "xld-section-title", mode === "gif" ? "Guardar como GIF" : "Guardar contenido");
    title.id = "xld-section-title";
    heading.append(title, makeElement("p", "xld-section-subtitle", "Elegí una sección para organizar esta publicación."));
    const close = makeElement("button", "xld-section-close", "Cerrar");
    close.type = "button";
    close.addEventListener("click", closeSectionPicker);
    const library = makeElement("button", "xld-section-library", "Vista amplia");
    library.type = "button";
    library.addEventListener("click", async () => {
      const result = await chrome.runtime.sendMessage({ type: "OPEN_LIBRARY" });
      if (!result?.ok) {
        status.textContent = result?.error || "No se pudo abrir la biblioteca";
        return;
      }
      closeSectionPicker();
    });
    const headerActions = makeElement("div", "xld-section-header-actions");
    headerActions.append(library, close);
    header.append(heading, headerActions);

    const groupManagement = makeElement("div", "xld-group-management");
    const groups = makeElement("div", "xld-section-groups");
    const groupActions = makeElement("div", "xld-group-actions");
    const createGroupButton = makeElement("button", "xld-group-new", "Nuevo grupo");
    createGroupButton.type = "button";
    createGroupButton.addEventListener("click", () => openGroupEditor());
    const editGroupButton = makeElement("button", "xld-group-edit", "Editar grupo");
    editGroupButton.type = "button";
    editGroupButton.addEventListener("click", () => openGroupEditor(sectionGroup(sectionPicker.activeGroup)));
    const groupEditor = makeElement("div", "xld-group-editor-host");
    groupActions.append(createGroupButton, editGroupButton);
    groupManagement.append(groups, groupActions, groupEditor);

    const search = makeElement("input", "xld-section-search");
    search.type = "search";
    search.placeholder = "Buscar secciones";
    search.setAttribute("aria-label", "Buscar secciones");
    const grid = makeElement("div", "xld-section-grid");
    const status = makeElement("p", "xld-section-status", "");
    status.setAttribute("aria-live", "polite");

    const creator = makeElement("form", "xld-section-create");
    const createInput = makeElement("input", "xld-section-create-input");
    createInput.type = "text";
    createInput.maxLength = 80;
    createInput.placeholder = "Nombre de la nueva sección";
    createInput.setAttribute("aria-label", "Nombre de la nueva sección");
    const createButton = makeElement("button", "xld-section-create-button", "Crear sección");
    createButton.type = "submit";
    creator.append(createInput, createButton);
    creator.addEventListener("submit", async (event) => {
      event.preventDefault();
      createButton.disabled = true;
      status.textContent = "Creando sección…";
      try {
        const created = await chrome.runtime.sendMessage({
          type: "CREATE_SECTION",
          name: createInput.value,
          groupId: sectionPicker.activeGroup,
        });
        if (!created?.ok) throw new Error(created?.error || "No se pudo crear la sección");
        sectionPicker.sections = [created.result, ...sectionPicker.sections];
        createInput.value = "";
        search.value = "";
        status.textContent = "Sección creada. Elegila para guardar.";
        renderSectionCards();
      } catch (error) {
        status.textContent = error.message;
      } finally {
        createButton.disabled = false;
      }
    });

    dialog.append(header, groupManagement, search, grid, status, creator);
    overlay.append(dialog);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeSectionPicker();
    });
    sectionPicker = {
      overlay,
      dialog,
      grid,
      search,
      status,
      activeGroup: response.result.groups[0].id,
      groupsBar: groups,
      groupEditor,
      mode,
      post,
      button,
      groups: response.result.groups || [],
      sections: response.result.sections || [],
    };
    search.addEventListener("input", renderSectionCards);
    document.body.append(overlay);
    renderSectionCards();
    search.focus();
  }

  function createPostAction(action, label, title) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "xld-post-action";
    button.setAttribute("data-xld-action", action);
    button.setAttribute("aria-label", title);
    button.title = title;
    button.textContent = label;
    return button;
  }

  function decorateArticle(article) {
    if (article.querySelector("[data-xld-controls]")) return;
    const actionBar = [...article.querySelectorAll('[role="group"]')]
      .find((group) => group.querySelector(
        '[data-testid="like"], [data-testid="unlike"], [data-testid="reply"], [data-testid="retweet"]',
      ));
    if (!actionBar) return;

    const controls = document.createElement("div");
    controls.className = "xld-post-controls";
    controls.setAttribute("data-xld-controls", "true");
    controls.append(
      createPostAction("save", "Guardar", "Guardar el contenido original en una sección"),
      createPostAction("gif", "GIF", "Convertir el contenido a GIF y guardarlo en una sección"),
    );
    actionBar.append(controls);
  }

  function decorateVisibleArticles() {
    decorationScheduled = false;
    document.querySelectorAll("article").forEach(decorateArticle);
  }

  function scheduleDecoration() {
    if (decorationScheduled) return;
    decorationScheduled = true;
    requestAnimationFrame(decorateVisibleArticles);
  }

  async function reportImport(state) {
    const nextState = { ...state, updatedAt: new Date().toISOString() };
    await chrome.runtime.sendMessage({ type: "IMPORT_PROGRESS", state: nextState });
    return nextState;
  }

  async function waitForQueueCapacity(state) {
    let current = state;
    while (!importPaused) {
      const response = await chrome.runtime.sendMessage({ type: "GET_DASHBOARD" });
      if (!response?.ok) throw new Error(response?.error || "No se pudo consultar la cola");
      const queue = response.result.queue;
      if (Number(queue.pending || 0) + Number(queue.downloading || 0) <= 100) {
        return reportImport({ ...current, status: "running", waitingForQueue: false });
      }
      current = await reportImport({
        ...current,
        status: "running",
        waitingForQueue: true,
        queuePending: queue.pending,
      });
      await delay(5_000);
    }
    return current;
  }

  async function waitForConnection(state) {
    let current = state;
    while (!navigator.onLine && !importPaused) {
      current = await reportImport({ ...current, status: "running", waitingForConnection: true });
      await delay(5_000);
    }
    return reportImport({ ...current, status: "running", waitingForConnection: false });
  }

  function pageSignalsRateLimit() {
    const text = document.body?.innerText || "";
    return /rate limit|límite de frecuencia|try again later|inténtalo de nuevo más tarde/i.test(text);
  }

  async function navigateToLikes(state, reporter = reportImport) {
    let profileLink = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
    for (let attempt = 0; !profileLink && attempt < 20; attempt += 1) {
      await delay(250);
      profileLink = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
    }
    const profilePath = profileLink?.getAttribute("href");
    if (!profilePath) throw new Error("No se encontró el perfil de X");

    await reporter({ ...state, status: "navigating" });
    location.assign(new URL(`${profilePath.replace(/\/$/, "")}/likes`, location.origin));
  }

  async function runLikesImport(initialState = {}) {
    if (importRunning) return;
    importRunning = true;
    importPaused = false;

    let state = {
      status: "running",
      sessionId: initialState.sessionId || crypto.randomUUID(),
      scanned: Number(initialState.scanned || 0),
      queued: Number(initialState.queued || 0),
      startedAt: initialState.startedAt || new Date().toISOString(),
      checkpointPostId: initialState.checkpointPostId || null,
      scrollY: Number(initialState.scrollY || 0),
      delayMs: Number(initialState.delayMs || 1200),
      importLimit: Number(initialState.importLimit || 0),
      importSinceDate: initialState.importSinceDate || "",
    };

    try {
      if (!/\/likes\/?$/.test(location.pathname)) {
        await navigateToLikes(state);
        return;
      }

      state = await reportImport(state);
      if (state.scrollY > 0) window.scrollTo({ top: state.scrollY, behavior: "auto" });
      let idleRounds = 0;
      let previousHeight = 0;

      while (!importPaused && idleRounds < 8) {
        if (!navigator.onLine) state = await waitForConnection(state);
        if (pageSignalsRateLimit()) {
          state = await reportImport({ ...state, waitingForRateLimit: true });
          await delay(30_000);
          state = await reportImport({ ...state, waitingForRateLimit: false });
        }
        let discovered = 0;
        const posts = [];
        const articles = [...document.querySelectorAll("article")];

        const candidates = articles
          .map((article) => ({ article, postId: core.extractPostId(findPostUrl(article)) }))
          .filter((item) => item.postId);
        const registration = await chrome.runtime.sendMessage({
          type: "REGISTER_IMPORT_POSTS",
          sessionId: state.sessionId,
          postIds: candidates.map((item) => item.postId),
        });
        if (!registration?.ok) throw new Error(registration?.error || "No se pudo guardar el checkpoint");
        const unseen = new Set(registration.result || []);
        const processedPostIds = [];

        for (const { article, postId } of candidates) {
          if (importPaused) break;
          if (!unseen.has(postId)) continue;
          processedPostIds.push(postId);
          discovered += 1;
          state.scanned += 1;
          const post = extractPost(article);
          if (post) {
            const since = state.importSinceDate ? Date.parse(state.importSinceDate) : 0;
            const published = post.publishedAt ? Date.parse(post.publishedAt) : 0;
            if (!since || !published || published >= since) posts.push(post);
            state.checkpointPostId = post.id;
            state.checkpointPublishedAt = post.publishedAt;
          }
          if (state.importLimit > 0 && state.scanned >= state.importLimit) break;
        }

        let archiveSucceeded = true;
        if (posts.length) {
          try {
            const response = await chrome.runtime.sendMessage({
              type: "ARCHIVE_LIKED_POSTS",
              posts,
            });
            if (!response?.ok) throw new Error(response?.error || "No se pudo añadir el bloque");
            state.queued += Number(response.result?.postsQueued || 0);
          } catch (error) {
            state.lastError = error.message;
            archiveSucceeded = false;
          }
        }

        if (archiveSucceeded) {
          const completedCheckpoint = await chrome.runtime.sendMessage({
            type: "COMPLETE_IMPORT_POSTS",
            sessionId: state.sessionId,
            postIds: processedPostIds,
          });
          if (!completedCheckpoint?.ok) throw new Error(completedCheckpoint?.error || "No se pudo cerrar el checkpoint");
        }

        state.scrollY = Math.round(window.scrollY);
        state = await reportImport(state);
        const dashboard = await chrome.runtime.sendMessage({ type: "GET_DASHBOARD" });
        if (dashboard?.ok
          && Number(dashboard.result.queue.pending || 0)
            + Number(dashboard.result.queue.downloading || 0) > 200) {
          state = await waitForQueueCapacity(state);
        }
        const height = document.documentElement.scrollHeight;
        idleRounds = discovered === 0 && height === previousHeight ? idleRounds + 1 : 0;
        previousHeight = height;
        state.delayMs = discovered === 0
          ? Math.min(5_000, Math.round(state.delayMs * 1.35))
          : Math.max(900, Math.round(state.delayMs * 0.85));
        const reachedLimit = state.importLimit > 0 && state.scanned >= state.importLimit;
        const reachedDate = Boolean(state.importSinceDate && state.checkpointPublishedAt
          && Date.parse(state.checkpointPublishedAt) < Date.parse(state.importSinceDate));
        if (reachedLimit || reachedDate) break;
        window.scrollBy({ top: Math.max(window.innerHeight * 0.85, 600), behavior: "auto" });
        await delay(state.delayMs);
      }

      state.status = importPaused ? "paused" : "complete";
      await reportImport(state);
    } catch (error) {
      await reportImport({ ...state, status: "failed", lastError: error.message });
    } finally {
      importRunning = false;
    }
  }

  async function reportWebSync(state) {
    const nextState = { ...state, updatedAt: new Date().toISOString() };
    await chrome.runtime.sendMessage({ type: "UPDATE_WEB_SYNC_PROGRESS", state: nextState });
    return nextState;
  }

  async function runWebSync(initialState = {}) {
    if (webSyncRunning) return;
    webSyncRunning = true;
    webSyncPaused = false;

    let state = {
      status: "running",
      sessionId: initialState.sessionId || crypto.randomUUID(),
      scanned: Number(initialState.scanned || 0),
      pendingAdded: Number(initialState.pendingAdded || 0),
      startedAt: initialState.startedAt || new Date().toISOString(),
      checkpointIds: initialState.checkpointIds || [],
      knownStreakLimit: Number(initialState.knownStreakLimit || 10),
      limit: Number(initialState.limit || 500),
      scrollY: Number(initialState.scrollY || 0),
    };
    const scannedThisRun = new Set();

    try {
      if (!/\/likes\/?$/.test(location.pathname)) {
        await navigateToLikes(state, reportWebSync);
        return;
      }

      state = await reportWebSync(state);
      if (state.scrollY > 0) window.scrollTo({ top: state.scrollY, behavior: "auto" });
      const checkpointIds = new Set(state.checkpointIds || []);
      let knownStreak = 0;
      let idleRounds = 0;
      let previousHeight = 0;

      while (!webSyncPaused && idleRounds < 8) {
        if (!navigator.onLine) {
          state = await reportWebSync({ ...state, waitingForConnection: true });
          await delay(5_000);
          continue;
        }
        if (pageSignalsRateLimit()) {
          state = await reportWebSync({ ...state, waitingForRateLimit: true });
          await delay(30_000);
          state = await reportWebSync({ ...state, waitingForRateLimit: false });
        }

        const candidates = [...document.querySelectorAll("article")]
          .map((article) => {
            const postId = core.extractPostId(findPostUrl(article));
            return postId && !scannedThisRun.has(postId)
              ? { postId, post: extractPost(article) || { id: postId, media: {} } }
              : null;
          })
          .filter(Boolean);

        if (candidates.length) {
          candidates.forEach((candidate) => scannedThisRun.add(candidate.postId));
          const response = await chrome.runtime.sendMessage({
            type: "REGISTER_WEB_SYNC_POSTS",
            sessionId: state.sessionId,
            postIds: candidates.map((candidate) => candidate.postId),
            posts: candidates.map((candidate) => candidate.post),
          });
          if (!response?.ok) throw new Error(response?.error || "No se pudo registrar el escaneo");

          const knownIds = new Set(response.result?.knownPostIds || []);
          for (const { postId } of candidates) {
            if (knownIds.has(postId) || checkpointIds.has(postId)) knownStreak += 1;
            else knownStreak = 0;
          }
          state.scanned += candidates.length;
          state.pendingAdded += Number(response.result?.pendingAdded || 0);
          state.scrollY = Math.round(window.scrollY);
          state = await reportWebSync(state);

          if (response.result?.checkpointHit || knownStreak >= Number(state.knownStreakLimit || 10)) break;
        }

        const reachedLimit = state.limit > 0 && state.scanned >= state.limit;
        if (reachedLimit) break;

        const height = document.documentElement.scrollHeight;
        idleRounds = candidates.length === 0 && height === previousHeight ? idleRounds + 1 : 0;
        previousHeight = height;
        window.scrollBy({ top: Math.max(window.innerHeight * 0.85, 600), behavior: "auto" });
        await delay(candidates.length ? 900 : 1_500);
      }

      const finalStatus = webSyncPaused ? "paused" : "complete";
      await chrome.runtime.sendMessage({
        type: "COMPLETE_WEB_SYNC",
        status: finalStatus,
        details: {
          scanned: state.scanned,
          pendingAdded: state.pendingAdded,
          scrollY: Math.round(window.scrollY),
        },
      });
    } catch (error) {
      await chrome.runtime.sendMessage({
        type: "COMPLETE_WEB_SYNC",
        status: "failed",
        details: { lastError: error.message, scanned: state.scanned, pendingAdded: state.pendingAdded },
      });
    } finally {
      webSyncRunning = false;
    }
  }

  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const saveButton = target?.closest(SAVE_ACTION_SELECTOR);
    if (saveButton) {
      event.preventDefault();
      event.stopPropagation();
      const article = saveButton.closest("article");
      if (!article) return;
      openSectionPicker(article, "original", saveButton).catch((error) => {
        setButtonFeedback(saveButton, "Error", error.message);
        console.warn("X Likes Downloader no pudo abrir las secciones", error);
      });
      return;
    }

    const gifButton = target?.closest(GIF_ACTION_SELECTOR);
    if (gifButton) {
      event.preventDefault();
      event.stopPropagation();
      const article = gifButton.closest("article");
      if (!article) return;
      openSectionPicker(article, "gif", gifButton).catch((error) => {
        setButtonFeedback(gifButton, "Error", error.message);
        console.warn("X Likes Downloader no pudo abrir las secciones GIF", error);
      });
      return;
    }
  }, true);

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && sectionPicker) closeSectionPicker();
  });

  const observer = new MutationObserver(scheduleDecoration);
  function startDecorating() {
    if (!document.documentElement) {
      setTimeout(startDecorating, 0);
      return;
    }
    observer.observe(document.documentElement, { childList: true, subtree: true });
    scheduleDecoration();
  }
  startDecorating();

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "START_LIKES_IMPORT") {
      runLikesImport(message.state).catch(console.error);
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type === "PAUSE_LIKES_IMPORT") {
      importPaused = true;
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type === "START_WEB_SYNC_SCAN") {
      runWebSync({ knownStreakLimit: 10, ...message.state }).catch(console.error);
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type === "PAUSE_WEB_SYNC_SCAN") {
      webSyncPaused = true;
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  chrome.runtime.sendMessage({ type: "GET_IMPORT_STATE" }).then((result) => {
    const state = result?.result;
    if (state?.status === "running" || state?.status === "navigating") {
      runLikesImport(state).catch(console.error);
    }
  });
  chrome.runtime.sendMessage({ type: "GET_WEB_SYNC_STATE" }).then((result) => {
    const state = result?.result;
    if (state?.status === "running") runWebSync(state).catch(console.error);
  });
})();
