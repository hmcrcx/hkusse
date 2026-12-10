import { formatManifestVersion, isCacheUsable } from "./utils.js";

const DB_STORAGE_NAME = "PRN_App_Storage";
const DB_STORE_NAME = "files";
const DB_CACHE_ID = "masterDB";
const DB_MANIFEST_URL = "database-manifest.json";
const AUTOCOMPLETE_URL = "autocomplete_dict.json";
const DB_R2_URL = "https://pub-7de3fa8b78e54f57a851057cf025b57c.r2.dev/PRN_Data.db.gz";
const OPFS_META_KEY = "usseMobileBetaDbVersion";
const OPFS_WORKER_URL = "sqlite-mobile-worker.js";

let SQL = null;
let activeDB = null;
let localStore = null;
let currentManifest = null;
let mobileSQLiteWorker = null;
let mobileSQLiteReady = false;
let mobileSQLiteRequestId = 0;
const mobileSQLitePending = new Map();

export function databaseIsReady() {
    return mobileSQLiteReady || Boolean(activeDB);
}

export function getCurrentManifest() {
    return currentManifest;
}

function loadDesktopSqlJs() {
    return new Promise((resolve, reject) => {
        if (typeof initSqlJs === "function") {
            resolve();
            return;
        }
        const script = document.createElement("script");
        script.src = "https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.8.0/sql-wasm.js";
        script.crossOrigin = "anonymous";
        script.onload = () => resolve();
        script.onerror = () => reject(new Error("SQLite engine failed to load."));
        document.head.appendChild(script);
    });
}

function mobileWorkerCall(type, payload = {}) {
    return new Promise((resolve, reject) => {
        if (!mobileSQLiteWorker) {
            reject(new Error("Local SQLite worker is not initialized."));
            return;
        }
        const id = ++mobileSQLiteRequestId;
        mobileSQLitePending.set(id, { resolve, reject });
        mobileSQLiteWorker.postMessage({ id, type, ...payload });
    });
}

function terminateMobileWorker() {
    if (mobileSQLiteWorker) {
        try {
            mobileSQLiteWorker.terminate();
        } catch (_) {}
        mobileSQLiteWorker = null;
    }
    mobileSQLiteReady = false;
}

function setupMobileSQLiteWorker(onProgress, onWorkerCrash) {
    return new Promise((resolve, reject) => {
        let settled = false;
        try {
            const worker = new Worker(OPFS_WORKER_URL, { type: "module" });
            mobileSQLiteWorker = worker;

            worker.onmessage = (event) => {
                const msg = event.data || {};
                if (msg.type === "progress") {
                    onProgress(Number(msg.percent) || 0, msg.text || "Loading local database...");
                    return;
                }
                if (!msg.id) return;
                const pending = mobileSQLitePending.get(msg.id);
                if (!pending) return;
                mobileSQLitePending.delete(msg.id);
                if (msg.ok) pending.resolve(msg.result);
                else pending.reject(new Error(msg.error || "Local SQLite operation failed."));
            };

            worker.onerror = (event) => {
                const message = event?.message || "Local SQLite worker crashed.";
                for (const { reject: rejectPending } of mobileSQLitePending.values()) {
                    rejectPending(new Error(message));
                }
                mobileSQLitePending.clear();
                terminateMobileWorker();
                if (!settled) {
                    settled = true;
                    reject(new Error(message));
                } else if (onWorkerCrash) {
                    onWorkerCrash(message);
                }
            };

            settled = true;
            resolve(worker);
        } catch (err) {
            settled = true;
            reject(err);
        }
    });
}

async function initializeMobileSQLite(manifest, onProgress, onWorkerCrash) {
    onProgress(20, "Starting OPFS SQLite engine...");
    await setupMobileSQLiteWorker(onProgress, onWorkerCrash);

    const version = manifest?.database?.sha256 || "";
    const expectedRawBytes = Number(manifest?.database?.rawBytes) || 0;
    const expectedCompressedBytes = Number(manifest?.database?.compressedBytes) || 0;
    const rowCount = Number(manifest?.rowCount) || 0;
    const cachedVersion = localStorage.getItem(OPFS_META_KEY) || "";

    const result = await mobileWorkerCall("open", {
        dbUrl: DB_R2_URL,
        dbPath: "/PRN_Data.db",
        expectedRawBytes,
        expectedCompressedBytes,
        expectedRowCount: rowCount,
        expectedVersion: version,
        cachedVersion
    });

    mobileSQLiteReady = true;
    const resolvedVersion = version || result?.version || "";
    if (resolvedVersion) localStorage.setItem(OPFS_META_KEY, resolvedVersion);

    const records = rowCount ? ` · ${rowCount.toLocaleString()} records` : "";
    const fromCache = result?.fromCache === true;
    const versionText = formatManifestVersion(manifest, result?.version || "");
    const statusText = fromCache
        ? `⚡ Ready · OPFS local database${versionText}${records}`
        : `⚡ Ready · OPFS database cached${versionText}${records}`;

    onProgress(100, "System Ready!");
    return { statusText };
}

export async function queryAddressDatabase(sql, params = []) {
    if (mobileSQLiteReady) {
        return await mobileWorkerCall("query", { sql, params });
    }
    if (!activeDB) throw new Error("Database is not ready.");
    const stmt = activeDB.prepare(sql);
    try {
        stmt.bind(params);
        const rows = [];
        while (stmt.step()) rows.push(stmt.getAsObject());
        return rows;
    } finally {
        stmt.free();
    }
}

function ensureFilesStore(db) {
    if (!db.objectStoreNames.contains(DB_STORE_NAME)) {
        db.createObjectStore(DB_STORE_NAME, { keyPath: "id" });
    }
}

function openLocalDatabase() {
    return new Promise((resolve, reject) => {
        if (typeof indexedDB === "undefined") {
            reject(new Error("IndexedDB unavailable."));
            return;
        }
        const req = indexedDB.open(DB_STORAGE_NAME);
        req.onupgradeneeded = (e) => ensureFilesStore(e.target.result);
        req.onsuccess = () => {
            const db = req.result;
            db.onversionchange = () => db.close();

            if (db.objectStoreNames.contains(DB_STORE_NAME)) {
                resolve(db);
                return;
            }

            const nextVersion = db.version + 1;
            db.close();
            const upgradeReq = indexedDB.open(DB_STORAGE_NAME, nextVersion);
            upgradeReq.onupgradeneeded = (e) => ensureFilesStore(e.target.result);
            upgradeReq.onsuccess = () => {
                const upgradedDb = upgradeReq.result;
                upgradedDb.onversionchange = () => upgradedDb.close();
                resolve(upgradedDb);
            };
            upgradeReq.onerror = () => reject(upgradeReq.error || new Error("IndexedDB migration failed."));
            upgradeReq.onblocked = () => reject(new Error("IndexedDB migration is blocked by another tab."));
        };
        req.onerror = () => reject(req.error || new Error("IndexedDB could not be opened."));
        req.onblocked = () => reject(new Error("IndexedDB is blocked by another tab."));
    });
}

async function fetchDatabaseManifest() {
    try {
        const response = await fetch(DB_MANIFEST_URL, {
            cache: "no-store",
            headers: { Accept: "application/json" }
        });
        if (!response.ok) throw new Error(`Manifest HTTP ${response.status}`);
        const manifest = await response.json();
        if (!manifest?.database?.file) {
            throw new Error("database-manifest.json is missing required database metadata.");
        }
        return manifest;
    } catch (err) {
        console.warn("Database manifest unavailable; continuing with cache/R2 fallback.", err);
        return null;
    }
}

async function fetchAutocompleteDictionary(manifest) {
    try {
        let dictUrl = AUTOCOMPLETE_URL;
        const dictHash = manifest?.autocomplete?.sha256;
        if (dictHash) dictUrl += `?v=${encodeURIComponent(dictHash)}`;

        const response = await fetch(dictUrl, {
            cache: "force-cache",
            headers: { Accept: "application/json" }
        });
        if (!response.ok) throw new Error(`Autocomplete dictionary HTTP ${response.status}`);

        const dictionary = await response.json();
        if (!dictionary || typeof dictionary !== "object") {
            throw new Error("Autocomplete dictionary is not a JSON object.");
        }

        window.pimDictionary = dictionary;
        return true;
    } catch (err) {
        console.warn("Autocomplete dictionary unavailable.", err);
        window.pimDictionary = null;
        return false;
    }
}

function readCachedDatabase() {
    return new Promise((resolve, reject) => {
        if (!localStore) {
            resolve(null);
            return;
        }
        let tx;
        try {
            tx = localStore.transaction([DB_STORE_NAME], "readonly");
        } catch (err) {
            reject(err);
            return;
        }
        const req = tx.objectStore(DB_STORE_NAME).get(DB_CACHE_ID);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error || new Error("Unable to read the local database cache."));
    });
}

function deleteCachedDatabase() {
    return new Promise((resolve) => {
        if (!localStore) {
            resolve();
            return;
        }
        try {
            const tx = localStore.transaction([DB_STORE_NAME], "readwrite");
            tx.objectStore(DB_STORE_NAME).delete(DB_CACHE_ID);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
            tx.onabort = () => resolve();
        } catch (_) {
            resolve();
        }
    });
}

function saveCachedDatabase(binary, cacheVersion) {
    return new Promise((resolve, reject) => {
        if (!localStore) {
            resolve(false);
            return;
        }
        let tx;
        try {
            tx = localStore.transaction([DB_STORE_NAME], "readwrite");
            tx.objectStore(DB_STORE_NAME).put({
                id: DB_CACHE_ID,
                data: binary.buffer,
                version: cacheVersion || null,
                rawBytes: binary.byteLength,
                cachedAtUtc: new Date().toISOString()
            });
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error || new Error("Local database cache write failed."));
            tx.onabort = () => reject(tx.error || new Error("Local database cache write was aborted."));
        } catch (err) {
            reject(err);
        }
    });
}

function normalizeBinary(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    throw new Error("Cached database payload is not a valid binary buffer.");
}

async function decodeDatabasePayload(response, manifest) {
    const payload = new Uint8Array(await response.arrayBuffer());
    if (!payload.length) throw new Error("Cloudflare returned an empty database payload.");

    const isGzip = payload.length >= 2 && payload[0] === 0x1f && payload[1] === 0x8b;
    const expectedCompressedSha = manifest?.database?.sha256;
    const expectedCompressedBytes = Number(manifest?.database?.compressedBytes);

    if (isGzip) {
        if (Number.isFinite(expectedCompressedBytes) && expectedCompressedBytes > 0 && payload.byteLength !== expectedCompressedBytes) {
            throw new Error(`Database compressed-size mismatch: expected ${expectedCompressedBytes.toLocaleString()} bytes, received ${payload.byteLength.toLocaleString()} bytes.`);
        }
        if (expectedCompressedSha && window.crypto?.subtle) {
            const digest = await crypto.subtle.digest("SHA-256", payload);
            const actualCompressedSha = Array.from(new Uint8Array(digest))
                .map((b) => b.toString(16).padStart(2, "0"))
                .join("");
            if (actualCompressedSha.toLowerCase() !== String(expectedCompressedSha).toLowerCase()) {
                throw new Error(`Database SHA-256 mismatch: expected ${expectedCompressedSha}, received ${actualCompressedSha}.`);
            }
        }
    }

    let binary;
    if (isGzip) {
        if (typeof DecompressionStream === "undefined") {
            throw new Error("This browser does not support gzip decompression required for the database.");
        }
        try {
            const ds = new DecompressionStream("gzip");
            const stream = new Response(payload).body.pipeThrough(ds);
            binary = new Uint8Array(await new Response(stream).arrayBuffer());
        } catch (err) {
            throw new Error(`Database gzip decompression failed: ${err.message || err}`);
        }
    } else {
        binary = payload;
    }

    const expectedBytesRaw = Number(manifest?.database?.rawBytes);
    const expectedBytes = Number.isFinite(expectedBytesRaw) && expectedBytesRaw > 0 ? expectedBytesRaw : null;
    if (expectedBytes && binary.byteLength !== expectedBytes) {
        throw new Error(`Database size mismatch: expected ${expectedBytes.toLocaleString()} bytes, received ${binary.byteLength.toLocaleString()} bytes.`);
    }

    const expectedRawSha = manifest?.database?.rawSha256;
    if (expectedRawSha && window.crypto?.subtle) {
        const digest = await crypto.subtle.digest("SHA-256", binary);
        const actualRawSha = Array.from(new Uint8Array(digest))
            .map((b) => b.toString(16).padStart(2, "0"))
            .join("");
        if (actualRawSha.toLowerCase() !== String(expectedRawSha).toLowerCase()) {
            throw new Error(`Database raw SHA-256 mismatch: expected ${expectedRawSha}, received ${actualRawSha}.`);
        }
    }

    return binary;
}

async function downloadAndCachePayload(manifest, onProgress) {
    onProgress(30, "Downloading database from Cloudflare...");
    const response = await fetch(DB_R2_URL, { cache: "no-store" });
    if (!response.ok) throw new Error(`Database download failed with HTTP ${response.status}.`);

    onProgress(60, "Decompressing database...");
    const finalBinary = await decodeDatabasePayload(response, manifest);

    const cacheVersion = manifest?.database?.sha256 || `r2:${DB_R2_URL}`;
    onProgress(85, "Caching database to local storage...");

    let cacheSaved = false;
    try {
        cacheSaved = await saveCachedDatabase(finalBinary, cacheVersion);
    } catch (cacheErr) {
        console.warn("Database cache write failed; continuing in memory.", cacheErr);
    }

    return { binary: finalBinary, fromCache: false, cacheSaved, version: cacheVersion };
}

async function loadDatabaseFromCacheOrNetwork(manifest, onProgress) {
    let cached = null;
    try {
        cached = await readCachedDatabase();
    } catch (cacheErr) {
        console.warn("Local cache read failed; attempting network.", cacheErr);
    }

    if (isCacheUsable(cached, manifest)) {
        try {
            onProgress(50, "Loading database from local cache...");
            const cachedVersion = cached.version || manifest?.database?.sha256 || "";
            return { binary: normalizeBinary(cached.data), fromCache: true, cacheSaved: true, version: cachedVersion };
        } catch (cacheErr) {
            console.warn("Cached database payload is unusable; rebuilding cache.", cacheErr);
            await deleteCachedDatabase();
        }
    }

    return await downloadAndCachePayload(manifest, onProgress);
}

/**
 * Initializes local IndexedDB, manifest, autocomplete dictionary, and SQLite engine (OPFS with sql.js fallback).
 * @param {{ onProgress: (pct: number, text: string) => void, onReady: (info: { statusText: string }) => void, onError: (msg: string) => void, onWorkerCrash?: (msg: string) => void }} handlers
 */
export async function initializeDatabase({ onProgress, onReady, onError, onWorkerCrash }) {
    try {
        if (!localStore) {
            try {
                localStore = await openLocalDatabase();
            } catch (err) {
                console.warn("IndexedDB is unavailable; running without persistent cache.", err);
                localStore = null;
            }
        }

        onProgress(10, "Loading database configuration...");
        const manifest = await fetchDatabaseManifest();
        currentManifest = manifest;

        const dictPromise = fetchAutocompleteDictionary(manifest);

        try {
            const [, opfsResult] = await Promise.all([
                dictPromise,
                initializeMobileSQLite(manifest, onProgress, onWorkerCrash)
            ]);
            onReady({ statusText: opfsResult.statusText });
            return;
        } catch (workerErr) {
            console.warn("OPFS worker unavailable or failed. Falling back to in-memory SQLite:", workerErr);
            terminateMobileWorker();
        }

        onProgress(10, "Loading SQLite Engine...");
        await loadDesktopSqlJs();
        SQL = await initSqlJs({
            locateFile: (filename) => `https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.8.0/${filename}`
        });

        const [dbResult] = await Promise.all([
            loadDatabaseFromCacheOrNetwork(manifest, onProgress),
            dictPromise
        ]);

        onProgress(90, "Initializing Spatial Engine...");
        activeDB = new SQL.Database(dbResult.binary);

        const versionDisplay = formatManifestVersion(manifest, dbResult.version);
        const recordNote = Number.isFinite(Number(manifest?.rowCount))
            ? ` · ${Number(manifest.rowCount).toLocaleString()} records`
            : "";

        let statusText;
        if (dbResult.fromCache) {
            statusText = `⚡ Ready · Local cache${versionDisplay}${recordNote}`;
        } else if (dbResult.cacheSaved === false) {
            statusText = `⚡ Ready · Session only${versionDisplay}${recordNote}`;
        } else {
            statusText = `⚡ Ready · Cached locally${versionDisplay}${recordNote}`;
        }

        onProgress(100, `System Ready!${versionDisplay}`);
        onReady({ statusText });
    } catch (err) {
        activeDB = null;
        terminateMobileWorker();
        onError(`Startup failed: ${err?.message || err}`);
    }
}
