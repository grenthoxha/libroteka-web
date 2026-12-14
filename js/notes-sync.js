/** Note-level merging keeps changes from different devices independent of reading progress. */
const timestamp = (value) => Number(value) || 0;
const noteTime = (note) => timestamp(note.updatedAt || note.createdAt);
const noteContent = (note) => JSON.stringify([
  note.page, note.quote || '', note.note || '', note.color || 'yellow', note.rectsFrac || null,
]);

export function applyHighlightChanges(book, highlights, now = Date.now()) {
  const previous = new Map((book.highlights || []).map((note) => [note.id, note]));
  const deleted = { ...(book.deletedHighlights || {}) };
  const revision = Math.max(now, timestamp(book.notesUpdatedAt) + 1);
  const next = highlights.map((note) => {
    const old = previous.get(note.id);
    previous.delete(note.id);
    const changed = !old || noteContent(old) !== noteContent(note) || deleted[note.id];
    const updatedAt = changed
      ? Math.max(revision, noteTime(old || {}) + 1, timestamp(deleted[note.id]) + 1)
      : noteTime(old);
    delete deleted[note.id];
    return { ...note, updatedAt };
  });
  for (const [id, note] of previous) {
    deleted[id] = Math.max(revision, noteTime(note) + 1);
  }
  return {
    ...book, highlights: next, deletedHighlights: deleted,
    updatedAt: Math.max(revision, timestamp(book.updatedAt)),
    notesUpdatedAt: revision, notesSyncPending: revision,
  };
}

export function mergeDeletedBooks(remoteDeleted = {}, localDeleted = {}) {
  const out = {};
  for (const [id, val] of Object.entries(remoteDeleted || {})) {
    const t = typeof val === 'object' ? timestamp(val?.deletedAt) : timestamp(val);
    if (id && t > 0) out[id] = Math.max(timestamp(out[id]), t);
  }
  for (const [id, val] of Object.entries(localDeleted || {})) {
    const t = typeof val === 'object' ? timestamp(val?.deletedAt) : timestamp(val);
    if (id && t > 0) out[id] = Math.max(timestamp(out[id]), t);
  }
  return out;
}

export function isBookDeleted(book, deletedBooksMap = {}) {
  if (!book?.id || !deletedBooksMap) return false;
  const entry = deletedBooksMap[book.id];
  const delAt = typeof entry === 'object' ? timestamp(entry?.deletedAt) : timestamp(entry);
  if (!delAt) return false;
  return delAt >= timestamp(book.uploadedAt || 0);
}

export function mergeBookRecords(remote, local) {
  if (!remote) return { ...local };
  if (!local) return catalogBook(remote);
  const latest = timestamp(local.updatedAt) >= timestamp(remote.updatedAt) ? local : remote;
  const merged = { ...remote, ...local, ...latest };
  merged.syncedToGithub = Boolean(remote.syncedToGithub || local.syncedToGithub);

  const localBmTime = timestamp(local.bookmarksUpdatedAt || local.updatedAt);
  const remoteBmTime = timestamp(remote.bookmarksUpdatedAt || remote.updatedAt);
  const bmSource = localBmTime >= remoteBmTime ? local : remote;
  merged.bookmarks = Array.isArray(bmSource.bookmarks) ? bmSource.bookmarks : [];
  const maxBmTime = Math.max(timestamp(local.bookmarksUpdatedAt), timestamp(remote.bookmarksUpdatedAt));
  if (maxBmTime > 0) merged.bookmarksUpdatedAt = maxBmTime;

  const localFcTime = timestamp(local.flashcardsUpdatedAt || local.updatedAt);
  const remoteFcTime = timestamp(remote.flashcardsUpdatedAt || remote.updatedAt);
  const fcSource = localFcTime >= remoteFcTime ? local : remote;
  merged.flashcards = Array.isArray(fcSource.flashcards) ? fcSource.flashcards : [];
  const maxFcTime = Math.max(timestamp(local.flashcardsUpdatedAt), timestamp(remote.flashcardsUpdatedAt));
  if (maxFcTime > 0) merged.flashcardsUpdatedAt = maxFcTime;

  const deleted = { ...(remote.deletedHighlights || {}) };
  for (const [id, time] of Object.entries(local.deletedHighlights || {})) {
    deleted[id] = Math.max(timestamp(deleted[id]), timestamp(time));
  }
  const notes = new Map();
  for (const note of [...(remote.highlights || []), ...(local.highlights || [])]) {
    const old = notes.get(note.id);
    if (!old || noteTime(note) > noteTime(old) ||
        (noteTime(note) === noteTime(old) && noteContent(note) > noteContent(old))) {
      notes.set(note.id, { ...note });
    }
  }
  merged.highlights = [...notes.values()].filter((note) =>
    !deleted[note.id] || timestamp(deleted[note.id]) < noteTime(note)
  );
  merged.deletedHighlights = deleted;
  merged.notesUpdatedAt = Math.max(timestamp(remote.notesUpdatedAt), timestamp(local.notesUpdatedAt));
  // Pending work belongs to this device and is never taken from the server.
  if (local.notesSyncPending) merged.notesSyncPending = local.notesSyncPending;
  else delete merged.notesSyncPending;
  if (local.notesRepairBackup) merged.notesRepairBackup = local.notesRepairBackup;
  else delete merged.notesRepairBackup;
  if (local.notesRepairReviewed) merged.notesRepairReviewed = true;
  else delete merged.notesRepairReviewed;
  return merged;
}

export function catalogBook(book) {
  const { notesSyncPending, notesRepairBackup, notesRepairReviewed, ...record } = book;
  return record;
}

export function repairHighlightGroups(book, groups, expectedHighlights, now = Date.now()) {
  if (JSON.stringify(book.highlights || []) !== JSON.stringify(expectedHighlights)) {
    throw new Error('Shënimet ndryshuan ndërkohë. Provo përsëri bashkimin.');
  }
  const byId = new Map((book.highlights || []).map((note) => [note.id, note]));
  const originals = [];
  const replacements = [];
  const absorbed = new Set();
  for (const group of groups) {
    const ids = [...new Set(group.mergedIds || [])];
    if (ids.length < 2) continue;
    if (!ids.includes(group.id) || ids.some((id) => !byId.has(id) || absorbed.has(id))) {
      throw new Error('Pjesët e këtij shënimi nuk mund të bashkohen.');
    }
    for (const id of ids) {
      absorbed.add(id);
      originals.push(byId.get(id));
    }
    const { mergedIds, ...replacement } = group;
    replacements.push(replacement);
  }
  if (!replacements.length) return book;
  const next = applyHighlightChanges(book, [
    ...replacements, ...(book.highlights || []).filter((note) => !absorbed.has(note.id)),
  ], now);
  const replacementIds = new Set(replacements.map((note) => note.id));
  next.notesRepairBackup = {
    createdAt: now,
    originals,
    replacements: next.highlights.filter((note) => replacementIds.has(note.id)),
  };
  next.notesRepairReviewed = true;
  return next;
}

export function undoHighlightRepair(book, now = Date.now()) {
  const backup = book.notesRepairBackup;
  if (!backup) return book;
  const current = new Map((book.highlights || []).map((note) => [note.id, note]));
  for (const replacement of backup.replacements) {
    const note = current.get(replacement.id);
    if (!note || noteContent(note) !== noteContent(replacement)) {
      throw new Error('Shënimi i bashkuar është ndryshuar ose fshirë. Kopja e mëparshme ruhet në pajisje.');
    }
  }
  const replacementIds = new Set(backup.replacements.map((note) => note.id));
  const originalIds = new Set(backup.originals.map((note) => note.id));
  const unrelated = (book.highlights || []).filter((note) => !replacementIds.has(note.id));
  if (unrelated.some((note) => originalIds.has(note.id))) {
    throw new Error('Një pjesë e vjetër është ndryshuar ndërkohë. Kopja e mëparshme ruhet në pajisje.');
  }
  const restored = applyHighlightChanges(book, [...backup.originals, ...unrelated], now);
  delete restored.notesRepairBackup;
  return restored;
}
