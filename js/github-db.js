/**
 * GitHub Repository Database Engine for Libroteka
 * Uses a GitHub repository (public or private) as a zero-server cloud database:
 *   - library/index.json        -> Book catalog metadata, reading progress, bookmarks, covers
 *   - library/texts/<id>.json   -> Pre-extracted per-page text for instant cross-book search
 *   - library/pdfs/<id>.pdf     -> Raw PDF files (fetched on-demand and cached in IndexedDB)
 *
 * Uses GitHub Git Data API for atomic multi-file commits and large binary downloads (>1MB).
 */

import { catalogBook, isBookDeleted, mergeBookRecords, mergeDeletedBooks } from './notes-sync.js?v=61';

const API_BASE = 'https://api.github.com';
const INDEX_PATH = 'library/index.json';
const MAX_SAFE_PDF_BYTES = 70 * 1024 * 1024; // ~70MB safe ceiling under GitHub's 100MB limit

function encodeBase64Bytes(uint8Array) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < uint8Array.length; i += chunkSize) {
    const chunk = uint8Array.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, chunk);
  }
  return btoa(binary);
}

function encodeBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  return encodeBase64Bytes(bytes);
}

function decodeBase64ToBytes(b64) {
  const clean = b64.replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeBase64Utf8(b64) {
  return new TextDecoder().decode(decodeBase64ToBytes(b64));
}

export class GitHubDatabase {
  constructor(config = {}) {
    this.owner = (config.owner || '').trim();
    this.repo = (config.repo || '').trim();
    this.branch = (config.branch || 'main').trim() || 'main';
    this.token = (config.token || '').trim();
    this.writeQueue = Promise.resolve();
  }

  queueWrite(operation) {
    const result = this.writeQueue.then(async () => {
      for (let attempt = 0; ; attempt++) {
        try { return await operation(); }
        catch (err) {
          if (!err.catalogConflict || attempt >= 2) throw err;
        }
      }
    });
    this.writeQueue = result.catch(() => {});
    return result;
  }

  uploadBook(...args) { return this.queueWrite(() => this.uploadBookNow(...args)); }
  saveIndexCatalog(...args) { return this.queueWrite(() => this.saveIndexCatalogNow(...args)); }
  saveBookTextOnly(...args) { return this.queueWrite(() => this.saveBookTextOnlyNow(...args)); }
  deleteBook(...args) { return this.queueWrite(() => this.deleteBookNow(...args)); }

  isConfigured() {
    return Boolean(this.owner && this.repo && this.token);
  }

  headers(extra = {}) {
    return {
      Authorization: `Bearer ${this.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...extra,
    };
  }

  async apiFetch(path, options = {}) {
    const url = path.startsWith('http') ? path : `${API_BASE}${path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    let res;
    try {
      res = await fetch(url, {
        ...options,
        cache: 'no-store',
        signal: options.signal || controller.signal,
        headers: this.headers(options.headers || {}),
      });
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      let msg = `GitHub API gabim (${res.status})`;
      try {
        const errJson = await res.json();
        if (errJson?.message) msg = `${errJson.message} (${res.status})`;
      } catch {
        // ignore
      }
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return res;
  }

  /**
   * Test repository access and permissions.
   */
  async testConnection() {
    if (!this.isConfigured()) {
      throw new Error('Plotëso Owner, Repository dhe GitHub Token.');
    }
    const res = await this.apiFetch(`/repos/${this.owner}/${this.repo}`);
    const data = await res.json();
    return {
      fullName: data.full_name,
      private: data.private,
      defaultBranch: data.default_branch,
      canPush: Boolean(data.permissions?.push),
    };
  }

  /**
   * Fetch a file's contents (handles >1MB files automatically via Git Blobs API).
   * Returns { exists: boolean, sha?: string, bytes?: Uint8Array }
   */
  async fetchFileBytes(filePath) {
    try {
      const res = await this.apiFetch(
        `/repos/${this.owner}/${this.repo}/contents/${encodeURIComponent(filePath).replace(/%2F/g, '/')}?ref=${encodeURIComponent(this.branch)}`
      );
      const data = await res.json();

      // If GitHub returned base64 content directly (<= 1MB)
      if (data.content && data.encoding === 'base64') {
        return {
          exists: true,
          sha: data.sha,
          bytes: decodeBase64ToBytes(data.content),
        };
      }

      // Larger files (>1MB): fetch via Git Blobs API (works on private repos with CORS!)
      if (data.sha) {
        const blobRes = await this.apiFetch(
          `/repos/${this.owner}/${this.repo}/git/blobs/${data.sha}`
        );
        const blobData = await blobRes.json();
        return {
          exists: true,
          sha: data.sha,
          bytes: decodeBase64ToBytes(blobData.content || ''),
        };
      }

      return { exists: false };
    } catch (err) {
      if (err.status === 404 || err.status === 409) {
        return { exists: false };
      }
      throw err;
    }
  }

  async fetchJson(filePath) {
    const file = await this.fetchFileBytes(filePath);
    if (!file.exists) return { exists: false, data: null, sha: null };
    const text = new TextDecoder().decode(file.bytes);
    return { exists: true, data: JSON.parse(text), sha: file.sha };
  }

  /**
   * Fetch master catalog library/index.json
   */
  async fetchIndex() {
    const result = await this.fetchJson(INDEX_PATH);
    if (!result.exists) {
      return { exists: false, books: [], deletedBooks: {}, sha: null };
    }
    return {
      exists: true,
      books: Array.isArray(result.data?.books) ? result.data.books : [],
      deletedBooks:
        result.data?.deletedBooks && typeof result.data.deletedBooks === 'object'
          ? result.data.deletedBooks
          : {},
      sha: result.sha,
    };
  }

  /**
   * Fetch extracted text JSON for a specific book.
   */
  async fetchBookText(book) {
    const path = book.textPath || `library/texts/${book.id}.json`;
    const result = await this.fetchJson(path);
    if (!result.exists) return null;
    return result.data?.pages || [];
  }

  /**
   * Fetch raw PDF ArrayBuffer for a specific book (on-demand).
   */
  async fetchBookPdf(book) {
    const path = book.pdfPath || `library/pdfs/${book.id}.pdf`;
    const file = await this.fetchFileBytes(path);
    if (!file.exists) {
      throw new Error('Skedari PDF nuk u gjet në GitHub repository.');
    }
    return file.bytes.buffer;
  }

  /**
   * Ensure the repository has at least one commit & branch exists.
   * Empty GitHub repos reject Git Data API calls until initialized via Contents API.
   */
  async ensureBranchInitialized() {
    try {
      const refRes = await this.apiFetch(
        `/repos/${this.owner}/${this.repo}/git/ref/heads/${encodeURIComponent(this.branch)}`
      );
      const refData = await refRes.json();
      return refData.object.sha;
    } catch (err) {
      if (err.status === 404 || err.status === 409) {
        // Repo is empty or branch doesn't exist yet -> bootstrap library/index.json via Contents API
        const initialPayload = JSON.stringify(
          { version: 1, updatedAt: Date.now(), books: [] },
          null,
          2
        );
        await this.apiFetch(`/repos/${this.owner}/${this.repo}/contents/${INDEX_PATH}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: 'Inicializo bazën e të dhënave Libroteka',
            content: encodeBase64Utf8(initialPayload),
            branch: this.branch,
          }),
        });
        const refRes = await this.apiFetch(
          `/repos/${this.owner}/${this.repo}/git/ref/heads/${encodeURIComponent(this.branch)}`
        );
        const refData = await refRes.json();
        return refData.object.sha;
      }
      throw err;
    }
  }

  /**
   * Create a single Git blob (base64 encoded) and return its SHA.
   */
  async createBlob(base64Content) {
    const res = await this.apiFetch(`/repos/${this.owner}/${this.repo}/git/blobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: base64Content,
        encoding: 'base64',
      }),
    });
    const data = await res.json();
    return data.sha;
  }

  /**
   * Commit multiple file additions/updates/deletions atomically in ONE Git commit.
   * files: Array<{ path: string, base64?: string, delete?: boolean }>
   */
  async commitFilesAtomically(files, commitMessage, expectedCommitSha = null) {
    const latestCommitSha = expectedCommitSha || await this.ensureBranchInitialized();

    // 1. Get base tree SHA from latest commit
    const commitRes = await this.apiFetch(
      `/repos/${this.owner}/${this.repo}/git/commits/${latestCommitSha}`
    );
    const commitData = await commitRes.json();
    const baseTreeSha = commitData.tree.sha;

    // 2. If deleting files, inspect actual Git tree (works for >1MB PDFs unlike /contents/ HEAD!)
    let existingTreePaths = null;
    if (files.some((f) => f.delete)) {
      const fullTreeRes = await this.apiFetch(
        `/repos/${this.owner}/${this.repo}/git/trees/${baseTreeSha}?recursive=1`
      );
      const fullTreeData = await fullTreeRes.json();
      existingTreePaths = new Set(
        (fullTreeData.tree || []).filter((e) => e.type === 'blob').map((e) => e.path)
      );
    }

    // 3. Create blobs for each added/updated file & safe null-SHA entries for existing deleted files
    const treeEntries = [];
    const seenPaths = new Set();
    for (const file of files) {
      if (!file?.path || seenPaths.has(file.path)) continue;
      if (file.delete) {
        if (existingTreePaths && !existingTreePaths.has(file.path)) continue;
        seenPaths.add(file.path);
        treeEntries.push({
          path: file.path,
          mode: '100644',
          type: 'blob',
          sha: null, // Setting sha to null removes the file from the tree
        });
      } else {
        seenPaths.add(file.path);
        const blobSha = await this.createBlob(file.base64);
        treeEntries.push({
          path: file.path,
          mode: '100644',
          type: 'blob',
          sha: blobSha,
        });
      }
    }

    if (!treeEntries.length) return latestCommitSha;

    // 3. Create new Git tree
    const treeRes = await this.apiFetch(`/repos/${this.owner}/${this.repo}/git/trees`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        base_tree: baseTreeSha,
        tree: treeEntries,
      }),
    });
    const treeData = await treeRes.json();

    // 4. Create new commit
    const newCommitRes = await this.apiFetch(`/repos/${this.owner}/${this.repo}/git/commits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: commitMessage,
        tree: treeData.sha,
        parents: [latestCommitSha],
      }),
    });
    const newCommit = await newCommitRes.json();

    // 5. Fast-forward branch ref
    try {
      await this.apiFetch(
        `/repos/${this.owner}/${this.repo}/git/refs/heads/${encodeURIComponent(this.branch)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sha: newCommit.sha,
            force: false,
          }),
        }
      );
    } catch (err) {
      if (err.status === 409 || err.status === 422) err.catalogConflict = true;
      throw err;
    }

    return newCommit.sha;
  }

  /**
   * Upload a new book (PDF + extracted text JSON + updated index.json) in ONE atomic commit.
   */
  async uploadBookNow(book, pages, pdfArrayBuffer, allCatalogBooks, onStatus = () => {}) {
    if (pdfArrayBuffer.byteLength > MAX_SAFE_PDF_BYTES) {
      throw new Error(
        `Skedari PDF është shumë i madh (${(pdfArrayBuffer.byteLength / 1024 / 1024).toFixed(1)} MB). GitHub lejon skedarë deri në ~70 MB përmes API.`
      );
    }

    onStatus('Duke përgatitur PDF dhe tekstin për GitHub...');
    const pdfBase64 = encodeBase64Bytes(new Uint8Array(pdfArrayBuffer));
    const textJson = JSON.stringify({ id: book.id, title: book.title, pages });
    const textBase64 = encodeBase64Utf8(textJson);

    // Fetch latest remote index first to avoid overwriting books added from another device
    onStatus('Duke sinkronizuar katalogun në GitHub...');
    const expectedHead = await this.ensureBranchInitialized();
    const remote = await this.fetchIndex();
    const deletedTimestamps = mergeDeletedBooks(remote.deletedBooks, {});
    if (book?.id && (Number(book.uploadedAt) || Date.now()) > (deletedTimestamps[book.id] || 0)) {
      delete deletedTimestamps[book.id];
    }

    const mergedMap = new Map();
    for (const b of remote.books) {
      if (!isBookDeleted(b, deletedTimestamps)) mergedMap.set(b.id, b);
    }
    for (const b of allCatalogBooks) {
      if (isBookDeleted(b, deletedTimestamps) && b.id !== book.id) continue;
      const existing = mergedMap.get(b.id);
      mergedMap.set(b.id, catalogBook({ ...mergeBookRecords(existing, b), syncedToGithub: true }));
    }
    const cleanBook = catalogBook({ ...mergeBookRecords(mergedMap.get(book.id), book), syncedToGithub: true });
    mergedMap.set(book.id, cleanBook);

    const indexJson = JSON.stringify(
      {
        version: 1,
        updatedAt: Date.now(),
        books: Array.from(mergedMap.values()),
        deletedBooks: deletedTimestamps,
      },
      null,
      2
    );

    onStatus('Duke ngarkuar në GitHub (1 commit)...');
    await this.commitFilesAtomically(
      [
        { path: book.pdfPath || `library/pdfs/${book.id}.pdf`, base64: pdfBase64 },
        { path: book.textPath || `library/texts/${book.id}.json`, base64: textBase64 },
        { path: INDEX_PATH, base64: encodeBase64Utf8(indexJson) },
      ],
      `Shto librin: ${book.title}`,
      expectedHead
    );

    return cleanBook;
  }

  /**
   * Update ONLY library/texts/<id>.json (lightweight fast commit after editing book text or OCR).
   */
  async saveBookTextOnlyNow(book, pages, commitMessage = '') {
    const textPath = book.textPath || `library/texts/${book.id}.json`;
    const textJson = JSON.stringify({ id: book.id, title: book.title, pages });
    await this.commitFilesAtomically(
      [{ path: textPath, base64: encodeBase64Utf8(textJson) }],
      commitMessage || `Edito tekstin: ${book.title}`
    );
  }

  /**
   * Update only library/index.json (for reading progress, notes/highlights, bookmarks, flashcards, and offline deletions).
   */
  async saveIndexCatalogNow(localBooks, commitMessage = 'Përditëso katalogun Libroteka', localDeletedMap = {}) {
    const expectedHead = await this.ensureBranchInitialized();
    const remote = await this.fetchIndex();
    const deletedTimestamps = mergeDeletedBooks(remote.deletedBooks, localDeletedMap);

    const mergedMap = new Map();
    for (const b of remote.books) {
      if (!isBookDeleted(b, deletedTimestamps)) mergedMap.set(b.id, b);
    }
    for (const b of localBooks) {
      if (isBookDeleted(b, deletedTimestamps)) continue;
      if (b.syncedToGithub || mergedMap.has(b.id)) {
        const existing = mergedMap.get(b.id);
        mergedMap.set(b.id, catalogBook({ ...mergeBookRecords(existing, b), syncedToGithub: true }));
      }
    }

    const indexJson = JSON.stringify(
      {
        version: 1,
        updatedAt: Date.now(),
        books: Array.from(mergedMap.values()),
        deletedBooks: deletedTimestamps,
      },
      null,
      2
    );

    const filesToCommit = [{ path: INDEX_PATH, base64: encodeBase64Utf8(indexJson) }];

    // If any book was deleted locally while offline (not yet in remote.deletedBooks or still in remote.books),
    // sweep its PDF and text JSON files from the Git tree in the same atomic commit!
    const remoteBookById = new Map(remote.books.map((rb) => [rb.id, rb]));
    for (const [delId, delInfo] of Object.entries(localDeletedMap || {})) {
      if (!remote.deletedBooks?.[delId] || remoteBookById.has(delId)) {
        const rb = remoteBookById.get(delId);
        const entry = typeof delInfo === 'object' ? delInfo : null;
        const pPath = rb?.pdfPath || entry?.pdfPath || `library/pdfs/${delId}.pdf`;
        const tPath = rb?.textPath || entry?.textPath || `library/texts/${delId}.json`;
        filesToCommit.push({ path: pPath, delete: true });
        filesToCommit.push({ path: tPath, delete: true });
      }
    }

    await this.commitFilesAtomically(filesToCommit, commitMessage, expectedHead);
    const out = Array.from(mergedMap.values());
    out.deletedBooks = deletedTimestamps;
    return out;
  }

  /**
   * Delete a book's PDF, text index, and catalog entry from GitHub atomically (works for >1MB PDFs too!).
   */
  async deleteBookNow(book, remainingCatalogBooks, localDeletedMap = {}) {
    const expectedHead = await this.ensureBranchInitialized();
    const remote = await this.fetchIndex();
    const now = Math.max(Date.now(), (Number(book?.uploadedAt) || 0) + 1);
    const deletedTimestamps = mergeDeletedBooks(remote.deletedBooks, {
      ...localDeletedMap,
      [book.id]: now,
    });

    const remoteTarget = remote.books.find((b) => b.id === book.id);
    const remaining = remote.books.filter((b) => b.id !== book.id && !isBookDeleted(b, deletedTimestamps));
    const localById = new Map(
      (remainingCatalogBooks || [])
        .filter((b) => b.id !== book.id && !isBookDeleted(b, deletedTimestamps))
        .map((b) => [b.id, b])
    );
    const updatedBooks = remaining.map((rb) => {
      const lb = localById.get(rb.id);
      return catalogBook({ ...mergeBookRecords(rb, lb), syncedToGithub: true });
    });

    const indexJson = JSON.stringify(
      {
        version: 1,
        updatedAt: Date.now(),
        books: updatedBooks,
        deletedBooks: deletedTimestamps,
      },
      null,
      2
    );

    const filesToCommit = [{ path: INDEX_PATH, base64: encodeBase64Utf8(indexJson) }];

    // Queue PDF & text JSON removal for the deleted book AND any pending deletedBooks tombstones;
    // commitFilesAtomically checks the recursive Git tree so large (>1MB) PDFs are 100% deleted!
    const pushDeletePaths = (id, pdfP, textP) => {
      filesToCommit.push({ path: pdfP || `library/pdfs/${id}.pdf`, delete: true });
      filesToCommit.push({ path: textP || `library/texts/${id}.json`, delete: true });
    };
    pushDeletePaths(
      book.id,
      book.pdfPath || remoteTarget?.pdfPath,
      book.textPath || remoteTarget?.textPath
    );
    for (const [delId, delInfo] of Object.entries(localDeletedMap || {})) {
      if (delId === book.id) continue;
      const entry = typeof delInfo === 'object' ? delInfo : null;
      pushDeletePaths(delId, entry?.pdfPath, entry?.textPath);
    }
    for (const delId of Object.keys(deletedTimestamps)) {
      pushDeletePaths(delId, null, null);
    }

    await this.commitFilesAtomically(filesToCommit, `Fshi librin: ${book.title}`, expectedHead);
    return { books: updatedBooks, deletedBooks: deletedTimestamps };
  }

  async fileExists(filePath) {
    try {
      await this.apiFetch(
        `/repos/${this.owner}/${this.repo}/contents/${encodeURIComponent(filePath).replace(/%2F/g, '/')}?ref=${encodeURIComponent(this.branch)}`,
        { method: 'HEAD' }
      );
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Create the GitHub repository automatically if it doesn't exist yet.
   */
  async ensureRepoExists(isPrivate = true) {
    try {
      const info = await this.testConnection();
      return info;
    } catch (err) {
      if (err.status === 404) {
        const res = await this.apiFetch('/user/repos', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: this.repo,
            private: isPrivate,
            description: 'Libroteka — Biblioteka & Kërkimi PDF (Web + Android APK)',
            auto_init: true,
          }),
        });
        const data = await res.json();
        return {
          fullName: data.full_name,
          private: data.private,
          defaultBranch: data.default_branch || 'main',
          canPush: true,
        };
      }
      throw err;
    }
  }

  /**
   * Publish all Libroteka source & Capacitor APK workflow files directly from the browser
   * to GitHub in 1 atomic commit, triggering GitHub Actions to compile Libroteka.apk!
   */
  async publishAppAndBuildApk(onStatus = () => {}) {
    const APP_FILES = [
      '.github/workflows/build-apk.yml',
      '.gitignore',
      'README.md',
      'capacitor.config.json',
      'package.json',
      'scripts/configure-android.cjs',
      'index.html',
      'manifest.json',
      'sw.js',
      'css/styles.css',
      'icons/icon.svg',
      'icons/icon-192.png',
      'icons/icon-512.png',
      'js/app.js',
      'js/app-version.js',
      'js/flashcards.js',
      'js/github-db.js',
      'js/pdf-direct-editor.js',
      'js/pdf-engine.js',
      'js/qr-sync.js',
      'js/quote-card.js',
      'js/reader-extras.js',
      'js/reader.js',
      'js/runtime-config.js',
      'js/search-engine.js',
      'js/split-reader.js',
      'js/stats.js',
      'js/storage.js',
      'js/notes-sync.js',
      'js/pdf-text-utils.js',
      'vendor/qrcode.min.js',
      'vendor/pdf-lib.min.js',
      'vendor/fontkit.umd.min.js',
      'vendor/fonts/DejaVuSans.ttf',
      'vendor/fonts/DejaVuSans-Bold.ttf',
      'vendor/fonts/DejaVuSerif.ttf',
      'vendor/fonts/DejaVuSansMono.ttf',
      'vendor/fonts/fontsource/arimo/latin-400-italic.ttf',
      'vendor/fonts/fontsource/arimo/latin-400-normal.ttf',
      'vendor/fonts/fontsource/arimo/latin-700-italic.ttf',
      'vendor/fonts/fontsource/arimo/latin-700-normal.ttf',
      'vendor/fonts/fontsource/crimson-pro/latin-400-italic.ttf',
      'vendor/fonts/fontsource/crimson-pro/latin-400-normal.ttf',
      'vendor/fonts/fontsource/crimson-pro/latin-700-italic.ttf',
      'vendor/fonts/fontsource/crimson-pro/latin-700-normal.ttf',
      'vendor/fonts/fontsource/inter/latin-400-italic.ttf',
      'vendor/fonts/fontsource/inter/latin-400-normal.ttf',
      'vendor/fonts/fontsource/inter/latin-700-italic.ttf',
      'vendor/fonts/fontsource/inter/latin-700-normal.ttf',
      'vendor/fonts/fontsource/league-spartan/latin-400-normal.ttf',
      'vendor/fonts/fontsource/league-spartan/latin-700-normal.ttf',
      'vendor/fonts/fontsource/montserrat/latin-400-italic.ttf',
      'vendor/fonts/fontsource/montserrat/latin-400-normal.ttf',
      'vendor/fonts/fontsource/montserrat/latin-700-italic.ttf',
      'vendor/fonts/fontsource/montserrat/latin-700-normal.ttf',
      'vendor/fonts/fontsource/noto-naskh-arabic/latin-400-normal.ttf',
      'vendor/fonts/fontsource/noto-naskh-arabic/latin-700-normal.ttf',
      'vendor/fonts/fontsource/noto-serif/latin-400-italic.ttf',
      'vendor/fonts/fontsource/noto-serif/latin-400-normal.ttf',
      'vendor/fonts/fontsource/noto-serif/latin-700-italic.ttf',
      'vendor/fonts/fontsource/noto-serif/latin-700-normal.ttf',
      'vendor/fonts/fontsource/patrick-hand/latin-400-normal.ttf',
      'vendor/fonts/fontsource/tinos/latin-400-italic.ttf',
      'vendor/fonts/fontsource/tinos/latin-400-normal.ttf',
      'vendor/fonts/fontsource/tinos/latin-700-italic.ttf',
      'vendor/fonts/fontsource/tinos/latin-700-normal.ttf',
      'vendor/pdfjs/pdf.min.mjs',
      'vendor/pdfjs/pdf.worker.min.mjs',
    ];

    onStatus('Duke kontrolluar / krijuar repository-n në GitHub...');
    const repoInfo = await this.ensureRepoExists(true);
    if (repoInfo.defaultBranch && !this.branch) {
      this.branch = repoInfo.defaultBranch;
    }

    const filesPayload = [];
    for (let i = 0; i < APP_FILES.length; i++) {
      const relPath = APP_FILES[i];
      onStatus(`Duke lexuar skedarin (${i + 1}/${APP_FILES.length}): ${relPath}`);
      const resp = await fetch(`./${relPath}`, { cache: 'no-store' });
      if (!resp.ok) {
        throw new Error(`Nuk u gjet skedari lokal: ${relPath} (${resp.status})`);
      }
      const buf = await resp.arrayBuffer();
      filesPayload.push({
        path: relPath,
        base64: encodeBase64Bytes(new Uint8Array(buf)),
      });
    }

    onStatus('Duke ngarkuar të gjithë aplikacionin në GitHub (1 commit)...');
    try {
      await this.commitFilesAtomically(
        filesPayload,
        'Publiko Libroteka Web + Ndërtuesi automatik Android APK'
      );
    } catch (err) {
      if (String(err.message).toLowerCase().includes('workflow')) {
        throw new Error(
          'Token-i nuk ka lejen "workflow". Shto lejen "workflow" te GitHub Token (Classic: repo + workflow) dhe provo sërish.'
        );
      }
      throw err;
    }

    // Safely publish ONLY the static public web app (ZERO token, ZERO books, ZERO APK) to a separate
    // PUBLIC repository (`libroteka-web`) with GitHub Pages enabled for instant real-time updates!
    const publicRepoName = `${this.repo}-web`;
    let publicWebUrl = `https://${this.owner}.github.io/${publicRepoName}/`;
    let publicRepoUrl = `https://github.com/${this.owner}/${publicRepoName}`;
    try {
      await this.publishPublicWebPages(filesPayload, publicRepoName, onStatus);
    } catch (pubErr) {
      console.warn('Public GitHub Pages mirror warning:', pubErr);
    }

    return {
      repoUrl: `https://github.com/${this.owner}/${this.repo}`,
      actionsUrl: `https://github.com/${this.owner}/${this.repo}/actions`,
      apkReleaseUrl: `https://github.com/${this.owner}/${this.repo}/releases/latest`,
      publicRepoUrl,
      publicWebUrl,
    };
  }

  /**
   * Publish ONLY clean static frontend assets (guaranteed ZERO tokens / secrets / books / APK)
   * to a separate PUBLIC repo (`<repo>-web`) and enable GitHub Pages for real-time live web & PWA updates.
   */
  async publishPublicWebPages(filesPayload, publicRepoName, onStatus = () => {}) {
    const EXCLUDED_PUBLIC = new Set([
      '.github/workflows/build-apk.yml',
      '.gitignore',
      'capacitor.config.json',
      'package.json',
      'scripts/configure-android.cjs',
    ]);
    const safeRuntimeJs =
      "export const BUILTIN_DB_CONFIG = { owner: '', repo: '', branch: 'main', token: '' };\n";

    const publicFiles = [];
    for (const f of filesPayload) {
      if (EXCLUDED_PUBLIC.has(f.path) || f.path.startsWith('.github/') || f.path.startsWith('library/')) {
        continue;
      }
      if (f.path === 'js/runtime-config.js') {
        publicFiles.push({ path: f.path, base64: encodeBase64Utf8(safeRuntimeJs) });
      } else {
        publicFiles.push(f);
      }
    }
    publicFiles.push({ path: '.nojekyll', base64: encodeBase64Utf8('\n') });

    const webDb = new GitHubDatabase({
      owner: this.owner,
      repo: publicRepoName,
      branch: 'main',
      token: this.token,
    });

    onStatus(`Duke përgatitur repository-n publik real-time (${publicRepoName})...`);
    let justCreated = false;
    try {
      const existing = await webDb.testConnection();
      if (existing.defaultBranch) webDb.branch = existing.defaultBranch;
    } catch (err) {
      if (err.status === 404) {
        await webDb.ensureRepoExists(false);
        justCreated = true;
        // Brief pause so GitHub finishes creating the initial main branch ref
        await new Promise((r) => setTimeout(r, 1500));
      } else {
        throw err;
      }
    }

    onStatus(`Duke publikuar faqen live në ${publicRepoName} (pa token dhe pa libra)...`);
    await webDb.commitFilesAtomically(publicFiles, 'Publiko Libroteka Web (Real-Time GitHub Pages)');

    onStatus('Duke aktivizuar GitHub Pages (real-time)...');
    try {
      await webDb.apiFetch(`/repos/${this.owner}/${publicRepoName}/pages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: { branch: webDb.branch || 'main', path: '/' },
        }),
      });
    } catch (pagesErr) {
      // HTTP 409 means GitHub Pages is already active — completely normal on updates!
      if (pagesErr.status !== 409) {
        console.warn('GitHub Pages enable notice:', pagesErr);
      }
    }
    return { justCreated };
  }
}
