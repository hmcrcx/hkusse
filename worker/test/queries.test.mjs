import test from "node:test";
import assert from "node:assert/strict";
import {
    buildSearchQuery,
    normalizePrn,
    parseSearchFilters,
    sanitizeFtsPhrase,
} from "../src/queries.js";

test("normalizePrn accepts valid HK PRNs and rejects invalid strings", () => {
    assert.equal(normalizePrn("d0735222"), "D0735222");
    assert.equal(normalizePrn("  A1234567  "), "A1234567");
    assert.equal(normalizePrn("12345678"), null);
    assert.equal(normalizePrn("D073522"), null);
    assert.equal(normalizePrn("D0735222; DROP TABLE addresses"), null);
});

test("sanitizeFtsPhrase strips quotes/control chars and rejects < 3 chars", () => {
    assert.equal(sanitizeFtsPhrase("AB"), null);
    assert.equal(sanitizeFtsPhrase("沙田"), null);
    assert.equal(sanitizeFtsPhrase('TAI "KOO" / WEST'), '"TAI KOO / WEST"');
    assert.equal(sanitizeFtsPhrase("源禾路"), '"源禾路"');
});

test("buildSearchQuery requires dev, street, or q", () => {
    const res = buildSearchQuery(parseSearchFilters({ district: "SHA TIN" }));
    assert.equal(res.status, 400);
});

test("buildSearchQuery uses exact B-tree index in default mode for dev/street/district", () => {
    const res = buildSearchQuery(
        parseSearchFilters({
            district: "SHA TIN",
            dev: "LE PRIME",
            block: "A",
            floor: "10",
            flat: "B",
        })
    );
    assert.equal(res.mode, "exact");
    assert.equal(res.canFallbackToFts, true);
    assert.ok(res.sql.includes('a."AREA_DESC_ENG" = ? COLLATE NOCASE'));
    assert.ok(res.sql.includes('a."DEV_NAME_ENG" = ? COLLATE NOCASE'));
    assert.ok(res.sql.includes("LIMIT 21"));
    assert.deepEqual(res.args, ["SHA TIN", "LE PRIME", "A", "10", "B"]);
});

test("buildSearchQuery uses FTS5 trigram fallback for partial dev names", () => {
    const res = buildSearchQuery(parseSearchFilters({ dev: "PRIME" }), { mode: "fts", ftsScope: "all" });
    assert.equal(res.mode, "fts");
    assert.ok(res.sql.includes("FROM addresses_fts f"));
    assert.deepEqual(res.args, ['DEV_NAME_ENG : "PRIME"']);
});

test("buildSearchQuery handles 2-char CJK free-format token when anchored by indexed field", () => {
    const unanchored = buildSearchQuery(parseSearchFilters({ q: "沙田" }));
    assert.equal(unanchored.status, 400);

    const anchored = buildSearchQuery(parseSearchFilters({ district: "沙田", q: "中環" }));
    assert.ok(anchored.sql.includes('a."AREA_DESC_CHN" = ?'));
    assert.ok(anchored.sql.includes('a."FREE_FORMAT_ADDR_CHN" LIKE ?'));
    assert.deepEqual(anchored.args, ["沙田", "%中環%"]);
});
