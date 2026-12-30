import { buildSearchQueryParams, formatManifestVersion } from "./utils.js";

// Replace with your deployed Cloudflare Worker URL (or custom domain, e.g. https://api.yourdomain.com).
// Can also be overridden at runtime via `window.USSE_API_BASE_URL` for local staging.
const DEFAULT_API_BASE_URL = "https://usse-prn-api.<YOUR_SUBDOMAIN>.workers.dev";
const LOCAL_AUTOCOMPLETE_URL = "autocomplete_dict.json";

let apiReady = false;
let currentManifest = null;

function getApiBaseUrl() {
    const override = typeof window !== "undefined" ? window.USSE_API_BASE_URL : "";
    const raw = String(override || DEFAULT_API_BASE_URL).trim();
    return raw.replace(/\/+$/, "");
}

function isPlaceholderApiUrl(url) {
    return !url || url.includes("<YOUR_SUBDOMAIN>");
}

export function databaseIsReady() {
    return apiReady;
}

export function getCurrentManifest() {
    return currentManifest;
}

async function fetchJson(url, { signal, cache = "no-store" } = {}) {
    const response = await fetch(url, {
        signal,
        cache,
        headers: { Accept: "application/json" }
    });

    let body = null;
    try {
        body = await response.json();
    } catch (_) {
        body = null;
    }

    if (!response.ok) {
        const message = body?.error || `Request failed with HTTP ${response.status}.`;
        const err = new Error(message);
        err.status = response.status;
        throw err;
    }

    return body;
}

async function fetchAutocompleteDictionary(meta) {
    const dictHash = meta?.autocompleteSha256 || meta?.autocomplete?.sha256 || "";
    const query = dictHash ? `?v=${encodeURIComponent(dictHash)}` : "";
    const candidates = [];

    if (meta?.autocompleteUrl) {
        candidates.push(`${meta.autocompleteUrl}${query}`);
    }
    candidates.push(`${LOCAL_AUTOCOMPLETE_URL}${query}`);

    for (const url of candidates) {
        try {
            const dictionary = await fetchJson(url, { cache: dictHash ? "force-cache" : "no-store" });
            if (dictionary && typeof dictionary === "object") {
                window.pimDictionary = dictionary;
                return true;
            }
        } catch (err) {
            console.warn(`Autocomplete dictionary fetch failed (${url}):`, err);
        }
    }

    window.pimDictionary = null;
    return false;
}

/**
 * Looks up an address by PRN (falling back server-side to FIRST_REFERENCE_LOT_PRN).
 * @param {string} prn
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ found: boolean, isLotPrnFallback: boolean, row: Record<string, any> | null }>}
 */
export async function lookupAddressByPrn(prn, options = {}) {
    if (!apiReady) throw new Error("Database API is not ready.");
    const url = `${getApiBaseUrl()}/api/prn/${encodeURIComponent(String(prn || "").trim().toUpperCase())}`;
    return await fetchJson(url, { signal: options.signal, cache: "default" });
}

/**
 * Searches Hong Kong PRN addresses through the Cloudflare Worker API.
 * @param {Record<string, string | undefined>} filters
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ results: Array<{ PRN: string, FREE_FORMAT_ADDR_ENG: string, FREE_FORMAT_ADDR_CHN: string }>, hasMore: boolean, queryMode?: string }>}
 */
export async function searchAddresses(filters, options = {}) {
    if (!apiReady) throw new Error("Database API is not ready.");
    const params = buildSearchQueryParams(filters);
    const url = `${getApiBaseUrl()}/api/search?${params.toString()}`;
    return await fetchJson(url, { signal: options.signal, cache: "default" });
}

/**
 * Initializes the online PRN API connection and loads the lightweight autocomplete dictionary.
 * @param {{ onProgress: (pct: number, text: string) => void, onReady: (info: { statusText: string }) => void, onError: (msg: string) => void }} handlers
 */
export async function initializeDatabase({ onProgress, onReady, onError }) {
    try {
        const baseUrl = getApiBaseUrl();
        if (isPlaceholderApiUrl(baseUrl)) {
            throw new Error(
                "Worker API URL is not configured yet. Set DEFAULT_API_BASE_URL in beta/js/db.js after deploying worker/."
            );
        }

        onProgress(25, "Connecting to online PRN API...");
        const meta = await fetchJson(`${baseUrl}/api/meta`, { cache: "no-store" });
        currentManifest = meta;

        onProgress(70, "Loading autocomplete dictionary...");
        await fetchAutocompleteDictionary(meta);

        apiReady = true;

        const versionDisplay = formatManifestVersion(meta, meta?.version || "");
        const rowCount = Number(meta?.rowCount);
        const recordNote = Number.isFinite(rowCount) && rowCount > 0
            ? ` · ${rowCount.toLocaleString()} records`
            : "";

        const statusText = `⚡ Ready · Online API${versionDisplay}${recordNote}`;
        onProgress(100, `System Ready!${versionDisplay}`);
        onReady({ statusText });
    } catch (err) {
        apiReady = false;
        currentManifest = null;
        onError(`Startup failed: ${err?.message || err}`);
    }
}
