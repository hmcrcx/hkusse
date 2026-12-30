/**
 * Pure utility functions shared between the browser app and unit tests.
 */

export const DUMMY_NUMBERS = ["1111", "2222", "3333", "4444", "5555", "6666", "7777", "8888", "9999"];

export const STREET_SUFFIXES = [
    "STREET",
    "ROAD",
    "LANE",
    "PATH",
    "DRIVE",
    "AVENUE",
    "CIRCUIT",
    "CRESCENT",
    "TERRACE",
    "BOULEVARD",
    "SQUARE"
];

/**
 * Escapes XML/HTML special characters.
 * @param {unknown} str
 * @returns {string}
 */
export function escapeXML(str) {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

/**
 * Returns true if the input contains CJK Unified Ideographs.
 * @param {string} str
 * @returns {boolean}
 */
export function isChinese(str) {
    return /[\u3400-\u9FBF]/.test(String(str || ""));
}

/**
 * Normalizes street number connectors into Traditional Chinese equivalents.
 * @param {string} str
 * @returns {string}
 */
export function cleanChineseNum(str) {
    if (!str) return "";
    return String(str)
        .replace(/\s+AND\s+/g, "及")
        .replace(/\s*&\s*/g, "及")
        .replace(/\s*-\s*/g, "-")
        .replace(/\s*\/\s*/g, "/");
}

/**
 * Debounces calls to `func` by `delay` ms.
 * @template {(...args: any[]) => any} T
 * @param {T} func
 * @param {number} delay
 * @returns {T}
 */
export function debounce(func, delay) {
    let timeout;
    return /** @type {T} */ (function (...args) {
        clearTimeout(timeout);
        timeout = setTimeout(() => func.apply(this, args), delay);
    });
}

/**
 * Detects the search mode and UI badge label from raw user input.
 * @param {string} rawInput
 * @returns {{ action: 'PRN' | 'BLDG' | 'ADDR' | 'OP', badge: string, isGeoCode: boolean }}
 */
export function detectSearchMode(rawInput) {
    const val = String(rawInput || "").trim().toUpperCase();
    if (!val) {
        return { action: "ADDR", badge: "Mode: Auto-Detect", isGeoCode: false };
    }
    if (/^[A-Z]\d{7}$/.test(val)) {
        return { action: "PRN", badge: "Detected: PRN", isGeoCode: false };
    }
    if (/^\d{3,8}$/.test(val)) {
        return { action: "BLDG", badge: "Detected: Structure ID", isGeoCode: false };
    }
    if (/^\d{10}[A-Z0-9]+$/.test(val)) {
        return { action: "ADDR", badge: "Detected: GeoAddress (CSUID)", isGeoCode: true };
    }
    if (/^[A-Z]{1,3}\d{1,5}\/\d{2,4}(?:\(OP\)|\/OP)?$/i.test(val)) {
        return { action: "OP", badge: "Detected: OP No.", isGeoCode: false };
    }
    return { action: "ADDR", badge: "Detected: Address string", isGeoCode: false };
}

/**
 * Extracts street name and street number from an English address segment.
 * @param {string} addressPart
 * @returns {{ name: string, num: string } | null}
 */
export function extractStreetInfo(addressPart) {
    if (!addressPart) return null;
    const words = String(addressPart).toUpperCase().replace(/,/g, " ").split(/\s+/).filter(Boolean);
    const streetWords = [];
    const numberWords = [];
    let suffixIndex = -1;

    for (let i = words.length - 1; i >= 0; i--) {
        if (STREET_SUFFIXES.includes(words[i])) {
            suffixIndex = i;
            break;
        }
    }
    if (suffixIndex === -1) return null;

    for (let i = suffixIndex; i >= 0; i--) {
        if (/\d/.test(words[i])) break;
        streetWords.unshift(words[i]);
    }

    const streetName = streetWords.join(" ");
    const numberEndIndex = suffixIndex - streetWords.length;

    for (let i = numberEndIndex; i >= 0; i--) {
        const w = words[i];
        if (/(?:\/F|FLAT|ROOM|RM|BLK|BLOCK|PHASE|STAGE|LEVEL|TOWER|UNIT)\b/i.test(w)) break;
        const prev = i > 0 ? words[i - 1] : "";
        if (/^(?:FLAT|ROOM|RM|BLK|BLOCK|PHASE|STAGE|LEVEL|TOWER|UNIT)$/i.test(prev)) break;
        if (/\d/.test(w) || /^NO\.?$|^NOS\.?$|^-?$|^\/?$|^&$|^AND$/.test(w)) {
            numberWords.unshift(w);
        } else {
            break;
        }
    }

    return {
        name: streetName,
        num: numberWords.join(" ").replace(/^(?:(?:NOS?\.?|&|AND|-|\/)\s*)+/i, "").trim()
    };
}

/**
 * Splits `text` into plain and matched segments for safe DOM highlighting without innerHTML entity bugs.
 * @param {string} text
 * @param {string} query
 * @returns {Array<{ text: string, match: boolean }>}
 */
export function highlightMatchSegments(text, query) {
    const rawText = String(text ?? "");
    const safeQuery = String(query || "").trim();
    if (!safeQuery || !rawText) {
        return rawText ? [{ text: rawText, match: false }] : [];
    }

    const escapedRegex = safeQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(escapedRegex, "ig");
    const segments = [];
    let lastIndex = 0;
    let m;

    while ((m = re.exec(rawText)) !== null) {
        if (m.index > lastIndex) {
            segments.push({ text: rawText.slice(lastIndex, m.index), match: false });
        }
        segments.push({ text: m[0], match: true });
        lastIndex = re.lastIndex;
        if (m[0].length === 0) re.lastIndex++;
    }

    if (lastIndex < rawText.length) {
        segments.push({ text: rawText.slice(lastIndex), match: false });
    }

    return segments;
}

/**
 * Computes human-readable age in years from a date or year string.
 * @param {unknown} dateStr
 * @param {number} [currentYear]
 * @returns {string}
 */
export function calculateAgeYears(dateStr, currentYear = new Date().getFullYear()) {
    if (!dateStr) return "";
    const match = String(dateStr).match(/\b(18\d{2}|19\d{2}|20\d{2})\b/) || String(dateStr).match(/\d{4}/);
    if (!match) return "";
    const year = parseInt(match[0], 10);
    if (!Number.isFinite(year) || year < 1800 || year > currentYear + 5) return "";
    const diff = Math.max(0, currentYear - year);
    return `${diff} Years`;
}

/**
 * Formats a concise summary and relaxation tips for zero-result PIM searches.
 * @param {Record<string, string>} values
 * @returns {{ usedSummary: string, tips: string }}
 */
export function buildZeroResultHelpSummary(values) {
    const labels = [
        ["District", values.district],
        ["Building", values.dev],
        ["Street", values.street],
        ["Free Format", values.freeFormat],
        ["Street No.", values.streetNo],
        ["Block", values.block],
        ["Floor", values.floor],
        ["Flat", values.flat]
    ];
    const usedSummary = labels
        .filter(([, value]) => Boolean(value))
        .map(([label, value]) => `${label}: ${value}`)
        .join(" · ");

    const suggestions = [];
    if (values.flat) suggestions.push("remove Flat");
    if (values.floor) suggestions.push("remove Floor");
    if (values.streetNo) suggestions.push("remove Street No.");
    if (values.block) suggestions.push("remove Block");
    if (!values.freeFormat) suggestions.push("try Free Format Search");

    return {
        usedSummary: usedSummary || "No filters",
        tips: suggestions.slice(0, 3).join(" · ") || "broaden the wording or check spelling"
    };
}

/**
 * Decides whether the OPFS worker needs to download & import the database.
 * When offline (expectedVersion is empty), an already-cached database is reused.
 * @param {{ fileExists: boolean, cachedVersion: string, expectedVersion: string }} params
 * @returns {boolean}
 */
export function shouldImportOPFS({ fileExists, cachedVersion, expectedVersion }) {
    if (!fileExists || !cachedVersion) return true;
    if (expectedVersion && cachedVersion !== expectedVersion) return true;
    return false;
}

/**
 * Checks whether an IndexedDB cached binary entry matches the manifest.
 * @param {any} cached
 * @param {any} manifest
 * @returns {boolean}
 */
export function isCacheUsable(cached, manifest) {
    if (!cached || !cached.data) return false;

    const expectedBytesRaw = Number(manifest?.database?.rawBytes);
    const expectedBytes = Number.isFinite(expectedBytesRaw) && expectedBytesRaw > 0 ? expectedBytesRaw : null;
    const cachedBytes = Number(cached.rawBytes || (cached.data.byteLength ?? cached.data.length) || 0);

    if (manifest) {
        const expectedVersion = manifest?.database?.sha256 || null;
        if (expectedVersion && cached.version && cached.version !== expectedVersion) return false;
        if (expectedVersion && !cached.version) return false;
        if (expectedBytes && cachedBytes !== expectedBytes) return false;
    }

    return cachedBytes > 0;
}

/**
 * Formats a consistent DB version tag for status badges across OPFS and sql.js paths.
 * @param {any} manifest
 * @param {string} [fallbackVersion]
 * @returns {string}
 */
export function formatManifestVersion(manifest, fallbackVersion = "") {
    const builtAt = manifest?.builtAtUtc;
    if (builtAt) {
        const dateMatch = String(builtAt).match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (dateMatch) return ` [DB ver.: ${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}]`;
    }
    const sha = manifest?.database?.sha256 || fallbackVersion;
    if (sha && sha !== "fallback_trigger") {
        const clean = String(sha).replace(/^r2:/, "").slice(0, 8);
        if (clean) return ` [DB ver.: ${clean}]`;
    }
    return "";
}

/**
 * Builds clean query parameters for the Worker `/api/search` endpoint.
 * @param {Record<string, string | undefined>} filters
 * @returns {URLSearchParams}
 */
export function buildSearchQueryParams(filters = {}) {
    const params = new URLSearchParams();
    const mappings = [
        ["district", filters.district],
        ["dev", filters.dev],
        ["street", filters.street],
        ["q", filters.freeFormat ?? filters.q],
        ["streetNo", filters.streetNo],
        ["block", filters.block],
        ["floor", filters.floor],
        ["flat", filters.flat]
    ];

    for (const [key, value] of mappings) {
        const normalized = String(value || "").trim().toUpperCase();
        if (normalized) params.set(key, normalized);
    }

    return params;
}
