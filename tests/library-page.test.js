const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("section picker exposes the full library action", () => {
  const content = read("content.js");
  assert.match(content, /xld-section-library/);
  assert.match(content, /OPEN_LIBRARY/);
});

test("extension ships a full library page with exploration controls", () => {
  const html = read("library.html");
  for (const id of [
    "sections", "librarySearch", "typeFilter", "statusFilter", "sortOrder",
    "items", "itemCount", "refreshLibrary",
  ]) assert.match(html, new RegExp(`id=["']${id}["']`));
  assert.match(html, /library\.css/);
  assert.match(html, /library\.js/);
});

test("library page renders safely and exposes source and file actions", () => {
  const source = read("library.js");
  assert.doesNotMatch(source, /innerHTML\s*=/);
  assert.match(source, /OPEN_POST_SOURCE/);
  assert.match(source, /SHOW_LIBRARY_FILE/);
  assert.match(source, /GET_LIBRARY/);
});

test("background exposes library, source and local-file handlers", () => {
  const background = read("background.js");
  const database = read("db.js");
  assert.match(background, /GET_LIBRARY/);
  assert.match(background, /OPEN_LIBRARY/);
  assert.match(background, /OPEN_POST_SOURCE/);
  assert.match(background, /SHOW_LIBRARY_FILE/);
  assert.match(background, /chrome\.downloads\.show\(/);
  assert.match(background, /recentArchive/);
  assert.match(database, /async function recentArchive/);
});

test("native helper can reveal a trusted downloaded file", () => {
  const nativeHost = read(path.join("native-host", "XLikesNativeHost.cs"));
  assert.match(nativeHost, /action == "reveal"/);
  assert.match(nativeHost, /explorer\.exe/);
  assert.match(nativeHost, /SafeDownloadPath/);
});

test("queued jobs retain publication metadata for the library", () => {
  const queue = read("queue-core.js");
  assert.match(queue, /postUrl:\s*post\.url/);
  assert.match(queue, /thumbnailUrl:\s*post\.thumbnailUrl/);
  assert.match(queue, /author:\s*post\.author/);
});

test("section groups are persisted dynamically and migrate old records", () => {
  const background = read("background.js");
  assert.match(background, /DEFAULT_SECTION_GROUPS[\s\S]*CuteAnim[\s\S]*OIro[\s\S]*IrlCos/);
  assert.match(background, /SECTION_GROUPS_META_KEY/);
  assert.match(background, /getSectionGroups/);
  assert.match(background, /getSectionData/);
  assert.match(background, /normalizeSectionGroup/);
  assert.match(background, /groupId:\s*normalizeSectionGroup/);
  assert.match(background, /CREATE_SECTION:[\s\S]*message\.groupId/);
  assert.match(background, /UPDATE_SECTION:[\s\S]*message\.groupId/);
  assert.match(background, /CREATE_GROUP/);
  assert.match(background, /UPDATE_GROUP/);
});

test("section picker filters, creates and edits sections by group", () => {
  const content = read("content.js");
  assert.match(content, /xld-section-groups/);
  assert.match(content, /GET_SECTION_DATA/);
  assert.match(content, /xld-group-editor/);
  assert.match(content, /CREATE_GROUP/);
  assert.match(content, /UPDATE_GROUP/);
  assert.match(content, /CREATE_SECTION[\s\S]*groupId:\s*sectionPicker\.activeGroup/);
  assert.match(content, /UPDATE_SECTION[\s\S]*groupId:/);
  assert.match(content, /section\.groupId\s*===\s*picker\.activeGroup/);
});

test("library exposes group visibility controls and sends active groups", () => {
  const html = read("library.html");
  const source = read("library.js");
  const background = read("background.js");
  const database = read("db.js");
  assert.match(html, /id=["']groupFilters["']/);
  assert.match(html, /id=["']newGroup["']/);
  assert.match(html, /id=["']groupDialog["']/);
  assert.match(html, /id=["']groupName["']/);
  assert.doesNotMatch(html, /value=["']CuteAnim["']/);
  assert.match(source, /groups:\s*\[\]/);
  assert.match(source, /visibleGroups:\s*new Set/);
  assert.match(source, /renderGroupFilters/);
  assert.match(source, /CREATE_GROUP/);
  assert.match(source, /UPDATE_GROUP/);
  assert.match(source, /groupIds:[^\n]*\[\.\.\.state\.visibleGroups\]/);
  assert.match(source, /section\.groupId/);
  assert.match(source, /item\.groupId/);
  assert.match(background, /visibleSectionIds/);
  assert.match(database, /sectionIds/);
  assert.match(database, /includeUnsectioned/);
});

test("library exposes web sync controls and pending liked posts", () => {
  const html = read("library.html");
  const source = read("library.js");
  const background = read("background.js");
  const content = read("content.js");
  assert.match(html, /id=["']webSyncPanel["']/);
  assert.match(html, /id=["']startWebSync["']/);
  assert.match(html, /id=["']webSyncPending["']/);
  assert.match(source, /START_WEB_SYNC/);
  assert.match(source, /GET_WEB_SYNC_DASHBOARD/);
  assert.match(source, /ARCHIVE_PENDING_LIKE_TO_SECTION/);
  assert.match(background, /WEB_SYNC_STATE_KEY/);
  assert.match(background, /WEB_SYNC_PENDING_KEY/);
  assert.match(background, /WEB_SYNC_KNOWN_KEY/);
  assert.match(background, /START_WEB_SYNC/);
  assert.match(background, /REGISTER_WEB_SYNC_POSTS/);
  assert.match(background, /COMPLETE_WEB_SYNC/);
  assert.match(content, /START_WEB_SYNC_SCAN/);
  assert.match(content, /REGISTER_WEB_SYNC_POSTS/);
  assert.match(content, /knownStreakLimit:\s*10/);
});
