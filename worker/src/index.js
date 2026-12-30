import { createClient } from "@libsql/client/web";
import { buildSearchQuery, normalizePrn, parseSearchFilters } from "./queries.js";

const CONFIG_CACHE_TTL_MS = 60_000;
let cachedConfig = null;
let cachedConfigAt = 0;

function parseAllowedOrigins(env) {
    return String(env.ALLOWED_ORIGINS || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
}

function resolveCorsOrigin(request, env) {
    const origin = request.headers.get("Origin");
    if (!origin) return null;
    const allowed = parseAllowedOrigins(env);
    if (allowed.includes(origin)) return origin;
    if (env.ALLOW_LOCALHOST === "true" && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
        return origin;
    }
    return null;
}

function jsonResponse(data, { status = 200, corsOrigin = null, cacheControl = "no-store" } = {}) {
    const headers = {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": cacheControl,
        "Vary": "Origin",
    };
    if (corsOrigin) {
        headers["Access-Control-Allow-Origin"] = corsOrigin;
        headers["Access-Control-Allow-Methods"] = "GET, OPTIONS";
        headers["Access-Control-Allow-Headers"] = "Content-Type, Accept";
        headers["Access-Control-Max-Age"] = "86400";
    }
    return new Response(JSON.stringify(data), { status, headers });
}

async function getActiveConfig(env) {
    const now = Date.now();
    if (cachedConfig && now - cachedConfigAt < CONFIG_CACHE_TTL_MS) {
        return cachedConfig;
    }

    const [activeDbUrl, activeDbName, rawMeta] = await Promise.all([
        env.USSE_CONFIG.get("active_db_url"),
        env.USSE_CONFIG.get("active_db_name"),
        env.USSE_CONFIG.get("active_db_meta"),
    ]);

    let meta = {};
    if (rawMeta) {
        try {
            meta = JSON.parse(rawMeta);
        } catch {
            meta = {};
        }
    }

    cachedConfig = { activeDbUrl, activeDbName, meta };
    cachedConfigAt = now;
    return cachedConfig;
}

function getDbClient(dbUrl, env) {
    if (!dbUrl) throw new Error("active_db_url is not configured in USSE_CONFIG KV.");
    if (!env.TURSO_READ_TOKEN) throw new Error("TURSO_READ_TOKEN secret is not configured.");
    return createClient({
        url: dbUrl,
        authToken: env.TURSO_READ_TOKEN,
    });
}

async function executeWithWakeRetry(db, stmt) {
    try {
        return await db.execute(stmt);
    } catch (err) {
        // Retry once in case a free-tier Turso DB is waking from idle archive.
        const msg = String(err?.message || err);
        if (/timeout|network|fetch|502|503|504|temporar|archiv/i.test(msg)) {
            await new Promise((resolve) => setTimeout(resolve, 600));
            return await db.execute(stmt);
        }
        throw err;
    }
}

async function handleMeta(env, corsOrigin) {
    const { activeDbName, meta } = await getActiveConfig(env);
    return jsonResponse(
        {
            schemaVersion: meta.schemaVersion ?? 3,
            builtAtUtc: meta.builtAtUtc ?? null,
            rowCount: meta.rowCount ?? null,
            version: activeDbName ?? meta.version ?? null,
            autocompleteSha256: meta.autocompleteSha256 ?? null,
            autocompleteUrl: meta.autocompleteUrl || env.PUBLIC_AUTOCOMPLETE_URL || null,
        },
        {
            corsOrigin,
            cacheControl: "public, max-age=60, s-maxage=60",
        }
    );
}

async function handlePrnLookup(rawPrn, env, corsOrigin) {
    const prn = normalizePrn(rawPrn);
    if (!prn) {
        return jsonResponse(
            { error: "Invalid PRN format. Expected one letter followed by 7 digits (e.g. D0735222)." },
            { status: 400, corsOrigin }
        );
    }

    const { activeDbUrl } = await getActiveConfig(env);
    const db = getDbClient(activeDbUrl, env);

    const direct = await executeWithWakeRetry(db, {
        sql: "SELECT * FROM addresses WHERE PRN = ? LIMIT 1",
        args: [prn],
    });
    if (direct.rows.length > 0) {
        return jsonResponse(
            { found: true, isLotPrnFallback: false, row: direct.rows[0] },
            { corsOrigin, cacheControl: "public, max-age=300, s-maxage=3600" }
        );
    }

    const fallback = await executeWithWakeRetry(db, {
        sql: "SELECT * FROM addresses WHERE FIRST_REFERENCE_LOT_PRN = ? LIMIT 1",
        args: [prn],
    });
    if (fallback.rows.length > 0) {
        return jsonResponse(
            { found: true, isLotPrnFallback: true, row: fallback.rows[0] },
            { corsOrigin, cacheControl: "public, max-age=300, s-maxage=3600" }
        );
    }

    return jsonResponse(
        { found: false, isLotPrnFallback: false, row: null },
        { corsOrigin, cacheControl: "public, max-age=60, s-maxage=300" }
    );
}

async function handleSearch(url, env, corsOrigin) {
    const filters = parseSearchFilters(url.searchParams);
    const ftsScope = env.FTS_SCOPE === "addr" ? "addr" : "all";

    const primaryPlan = buildSearchQuery(filters, { mode: "exact", ftsScope });
    if ("error" in primaryPlan) {
        return jsonResponse({ error: primaryPlan.error }, { status: primaryPlan.status, corsOrigin });
    }

    const { activeDbUrl } = await getActiveConfig(env);
    const db = getDbClient(activeDbUrl, env);

    let rs = await executeWithWakeRetry(db, { sql: primaryPlan.sql, args: primaryPlan.args });
    let queryMode = primaryPlan.mode;

    // If exact index match on Building/Street returns nothing, retry once with FTS5 trigram substring match.
    if (rs.rows.length === 0 && primaryPlan.canFallbackToFts) {
        const fallbackPlan = buildSearchQuery(filters, { mode: "fts", ftsScope });
        if (!("error" in fallbackPlan)) {
            rs = await executeWithWakeRetry(db, { sql: fallbackPlan.sql, args: fallbackPlan.args });
            queryMode = fallbackPlan.mode;
        }
    }

    const hasMore = rs.rows.length > 20;
    const results = hasMore ? rs.rows.slice(0, 20) : rs.rows;

    return jsonResponse(
        { results, hasMore, queryMode },
        { corsOrigin, cacheControl: "public, max-age=60, s-maxage=300" }
    );
}

async function dispatchGitHubRebuild(env, payload) {
    if (!env.GITHUB_DISPATCH_PAT) {
        throw new Error("GITHUB_DISPATCH_PAT secret is not configured.");
    }
    const owner = env.GITHUB_OWNER;
    const repo = env.GITHUB_REPO;
    const url = `https://api.github.com/repos/${owner}/${repo}/dispatches`;

    const response = await fetch(url, {
        method: "POST",
        headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${env.GITHUB_DISPATCH_PAT}`,
            "Content-Type": "application/json",
            "User-Agent": "USSE-R2-Trigger-Worker",
            "X-GitHub-Api-Version": "2022-11-28",
        },
        body: JSON.stringify({
            event_type: "prn-csv-ready",
            client_payload: payload,
        }),
    });

    if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(`GitHub dispatch failed (${response.status}): ${detail}`);
    }
}

export default {
    async fetch(request, env) {
        const corsOrigin = resolveCorsOrigin(request, env);
        const url = new URL(request.url);

        if (request.method === "OPTIONS") {
            return new Response(null, {
                status: corsOrigin ? 204 : 403,
                headers: corsOrigin
                    ? {
                        "Access-Control-Allow-Origin": corsOrigin,
                        "Access-Control-Allow-Methods": "GET, OPTIONS",
                        "Access-Control-Allow-Headers": "Content-Type, Accept",
                        "Access-Control-Max-Age": "86400",
                        Vary: "Origin",
                    }
                    : {},
            });
        }

        if (request.method !== "GET") {
            return jsonResponse({ error: "Method not allowed." }, { status: 405, corsOrigin });
        }

        try {
            if (url.pathname === "/api/meta" || url.pathname === "/api/health") {
                return await handleMeta(env, corsOrigin);
            }

            if (url.pathname.startsWith("/api/prn/")) {
                const rawPrn = decodeURIComponent(url.pathname.slice("/api/prn/".length));
                return await handlePrnLookup(rawPrn, env, corsOrigin);
            }

            if (url.pathname === "/api/search") {
                return await handleSearch(url, env, corsOrigin);
            }

            return jsonResponse({ error: "Not found." }, { status: 404, corsOrigin });
        } catch (err) {
            console.error("USSE API error:", err);
            return jsonResponse(
                { error: "Database API request failed. Please try again." },
                { status: 500, corsOrigin }
            );
        }
    },

    async queue(batch, env) {
        const triggerKey = env.TRIGGER_KEY || "raw-csvs/_READY";
        const validActions = new Set(["PutObject", "CopyObject", "CompleteMultipartUpload"]);

        for (const message of batch.messages) {
            try {
                const event = message.body || {};
                const action = event.action || "";
                const key = event.object?.key || "";

                if (!validActions.has(action) || key !== triggerKey) {
                    message.ack();
                    continue;
                }

                await dispatchGitHubRebuild(env, {
                    bucket: event.bucket || "",
                    key,
                    size: event.object?.size ?? null,
                    triggeredAt: event.eventTime || new Date().toISOString(),
                });
                message.ack();
            } catch (err) {
                console.error("R2 queue trigger error:", err);
                message.retry();
            }
        }
    },
};
