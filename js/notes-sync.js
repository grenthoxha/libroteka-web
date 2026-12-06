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

export function mergeBookRecords(remote, local) {
  if (!remote) return { ...local };
  if (!local) return catalogBook(remote);
  const latest = timestamp(local.updatedAt) >= timestamp(remote.updatedAt) ? local : remote;
  const merged = { ...remote, ...local, ...latest };
  merged.syncedToGithub = Boolean(remote.syncedToGithub || local.syncedToGithub);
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
  return merged;
}

export function catalogBook(book) {
  const { notesSyncPending, ...record } = book;
  return record;
}
