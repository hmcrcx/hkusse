const PRN_PATTERN = /^[A-Z]\d{7}$/;
const CJK_PATTERN = /[\u3400-\u9FBF]/;

export const MAX_SEARCH_LIMIT = 21;

export function hasChinese(str) {
    return CJK_PATTERN.test(String(str || ""));
}

/**
 * Validates and normalizes a Hong Kong Property Reference Number (PRN).
 * @param {unknown} raw
 * @returns {string | null}
 */
export function normalizePrn(raw) {
    const val = String(raw ?? "").trim().toUpperCase();
    return PRN_PATTERN.test(val) ? val : null;
}

/**
 * Trims, uppercases, and bounds a search filter string.
 * @param {unknown} raw
 * @param {number} [maxLen]
 * @returns {string}
 */
export function normalizeFilter(raw, maxLen = 120) {
    return String(raw ?? "").trim().toUpperCase().slice(0, maxLen);
}

/**
 * Counts Unicode code points (safe for CJK characters).
 * @param {string} str
 * @returns {number}
 */
export function charLength(str) {
    return Array.from(String(str || "")).length;
}

/**
 * Escapes a literal substring for safe inclusion inside an FTS5 trigram MATCH phrase.
 * Returns null if the token is too short for trigram indexing (< 3 characters).
 * @param {string} token
 * @returns {string | null}
 */
export function sanitizeFtsPhrase(token) {
    const cleaned = String(token || "")
        .replace(/["\u0000-\u001F]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    if (charLength(cleaned) < 3) return null;
    return `"${cleaned}"`;
}

/**
 * Normalizes query params from a URLSearchParams instance or plain object.
 * @param {URLSearchParams | Record<string, string>} input
 */
export function parseSearchFilters(input) {
    const get = (key) => {
        if (input instanceof URLSearchParams) return input.get(key) || "";
        return input?.[key] || "";
    };

    return {
        district: normalizeFilter(get("district"), 80),
        dev: normalizeFilter(get("dev"), 120),
        street: normalizeFilter(get("street"), 120),
        q: normalizeFilter(get("q"), 160),
        streetNo: normalizeFilter(get("streetNo"), 40),
        block: normalizeFilter(get("block"), 24),
        floor: normalizeFilter(get("floor"), 24),
        flat: normalizeFilter(get("flat"), 24),
    };
}

/**
 * Builds parameterized SQL for the PIM Property Finder.
 *
 * Strategy:
 * - "exact" mode (default fast path): uses B-tree indexes on district/dev/street
 *   and FTS5 trigram for 3+ char free-format tokens.
 * - "fts" mode (fallback when exact dev/street returns 0 rows): uses FTS5 trigram
 *   column filters when available (`ftsScope === "all"`), or scoped LIKE when
 *   narrowed by another indexed condition.
 *
 * @param {ReturnType<typeof parseSearchFilters>} filters
 * @param {{ mode?: "exact" | "fts", ftsScope?: "all" | "addr" }} [options]
 * @returns {{ sql: string, args: string[], mode: "exact" | "fts", canFallbackToFts: boolean } | { error: string, status: number }}
 */
export function buildSearchQuery(filters, options = {}) {
    const mode = options.mode === "fts" ? "fts" : "exact";
    const ftsScope = options.ftsScope === "addr" ? "addr" : "all";

    const { district, dev, street, q, streetNo, block, floor, flat } = filters;
    if (!dev && !street && !q) {
        return {
            status: 400,
            error: "Please enter at least a Building/Estate Name, Street Name, or Free Format Search.",
        };
    }

    const ftsClauses = [];
    const whereClauses = [];
    const whereArgs = [];
    let hasNarrowIndexAnchor = false;
    let canFallbackToFts = false;

    const addExactOrFts = (fieldValue, engCol, chnCol, allowFtsColumn) => {
        if (!fieldValue) return;
        const isCjk = hasChinese(fieldValue);
        const col = isCjk ? chnCol : engCol;
        const phrase = sanitizeFtsPhrase(fieldValue);

        if (mode === "exact") {
            if (isCjk) {
                whereClauses.push(`a."${col}" = ?`);
            } else {
                whereClauses.push(`a."${col}" = ? COLLATE NOCASE`);
            }
            whereArgs.push(fieldValue);
            hasNarrowIndexAnchor = true;
            if (phrase) canFallbackToFts = true;
            return;
        }

        // Fallback mode: prefer FTS5 trigram column search when available.
        if (allowFtsColumn && ftsScope === "all" && phrase) {
            ftsClauses.push(`${col} : ${phrase}`);
            hasNarrowIndexAnchor = true;
            return;
        }

        whereClauses.push(`a."${col}" LIKE ?`);
        whereArgs.push(`%${fieldValue}%`);
    };

    if (district) {
        if (hasChinese(district)) {
            whereClauses.push(`a."AREA_DESC_CHN" = ?`);
        } else {
            whereClauses.push(`a."AREA_DESC_ENG" = ? COLLATE NOCASE`);
        }
        whereArgs.push(district);
    }

    addExactOrFts(dev, "DEV_NAME_ENG", "DEV_NAME_CHN", true);
    addExactOrFts(street, "STREET_NAME_ENG", "STREET_NAME_CHN", true);

    if (q) {
        const tokens = q.split(/\s+/).filter(Boolean).slice(0, 8);
        for (const token of tokens) {
            const isCjk = hasChinese(token);
            const col = isCjk ? "FREE_FORMAT_ADDR_CHN" : "FREE_FORMAT_ADDR_ENG";
            const phrase = sanitizeFtsPhrase(token);

            if (phrase) {
                ftsClauses.push(`${col} : ${phrase}`);
                hasNarrowIndexAnchor = true;
            } else {
                // Tokens shorter than 3 chars cannot match FTS5 trigram directly;
                // post-filter with LIKE only when another indexed anchor narrows rows.
                whereClauses.push(`a."${col}" LIKE ?`);
                whereArgs.push(`%${token}%`);
            }
        }
    }

    if (!hasNarrowIndexAnchor) {
        if (district) {
            // District is low-cardinality (18-ish areas); allow short q/partial fallback
            // only if the caller provided district + short dev/street/q.
            hasNarrowIndexAnchor = true;
        } else {
            return {
                status: 400,
                error: "Please enter at least 3 characters or add a District, Building, or Street to narrow your search.",
            };
        }
    }

    if (streetNo) {
        whereClauses.push(`a."HOUSE_NUM_PREFIX" LIKE ?`);
        whereArgs.push(`%${streetNo}%`);
    }
    if (block) {
        whereClauses.push(`a."BLOCK" = ? COLLATE NOCASE`);
        whereArgs.push(block);
    }
    if (floor) {
        whereClauses.push(`a."FLOOR" = ? COLLATE NOCASE`);
        whereArgs.push(floor);
    }
    if (flat) {
        whereClauses.push(`a."FLAT" = ? COLLATE NOCASE`);
        whereArgs.push(flat);
    }

    const args = [];
    let sql;
    if (ftsClauses.length > 0) {
        args.push(ftsClauses.join(" AND "));
        args.push(...whereArgs);
        const whereSql = whereClauses.length ? ` AND ${whereClauses.join(" AND ")}` : "";
        sql =
            `SELECT a.PRN, a.FREE_FORMAT_ADDR_ENG, a.FREE_FORMAT_ADDR_CHN ` +
            `FROM addresses_fts f ` +
            `JOIN addresses a ON a.rowid = f.rowid ` +
            `WHERE addresses_fts MATCH ?${whereSql} ` +
            `LIMIT ${MAX_SEARCH_LIMIT}`;
    } else {
        args.push(...whereArgs);
        const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(" AND ")} ` : "";
        sql =
            `SELECT a.PRN, a.FREE_FORMAT_ADDR_ENG, a.FREE_FORMAT_ADDR_CHN ` +
            `FROM addresses a ` +
            `${whereSql}` +
            `LIMIT ${MAX_SEARCH_LIMIT}`;
    }

    return { sql, args, mode, canFallbackToFts };
}
