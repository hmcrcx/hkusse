import test from "node:test";
import assert from "node:assert/strict";
import {
    buildSearchQueryParams,
    buildZeroResultHelpSummary,
    calculateAgeYears,
    cleanChineseNum,
    detectSearchMode,
    escapeXML,
    extractStreetInfo,
    formatManifestVersion,
    highlightMatchSegments,
    isCacheUsable,
    isChinese,
    shouldImportOPFS
} from "../js/utils.js";

test("detectSearchMode identifies PRN, Structure ID, GeoAddress, OP No., and Address", () => {
    assert.equal(detectSearchMode("").badge, "Mode: Auto-Detect");
    assert.deepEqual(detectSearchMode("d0735222"), { action: "PRN", badge: "Detected: PRN", isGeoCode: false });
    assert.deepEqual(detectSearchMode("123456"), { action: "BLDG", badge: "Detected: Structure ID", isGeoCode: false });
    assert.deepEqual(detectSearchMode("4090519420T20050430"), {
        action: "ADDR",
        badge: "Detected: GeoAddress (CSUID)",
        isGeoCode: true
    });
    assert.deepEqual(detectSearchMode("NK29/98"), { action: "OP", badge: "Detected: OP No.", isGeoCode: false });
    assert.deepEqual(detectSearchMode("5 GLOUCESTER ROAD"), {
        action: "ADDR",
        badge: "Detected: Address string",
        isGeoCode: false
    });
});

test("extractStreetInfo parses numbered and unnumbered streets in any case", () => {
    assert.deepEqual(extractStreetInfo("5 GLOUCESTER ROAD, WAN CHAI"), {
        name: "GLOUCESTER ROAD",
        num: "5"
    });
    assert.deepEqual(extractStreetInfo("5 Gloucester Road"), {
        name: "GLOUCESTER ROAD",
        num: "5"
    });
    assert.deepEqual(extractStreetInfo("NO. 12-14 TAI PO ROAD"), {
        name: "TAI PO ROAD",
        num: "12-14"
    });
    assert.deepEqual(extractStreetInfo("FLAT A, 10/F, BLOCK 2, 18 NATHAN ROAD"), {
        name: "NATHAN ROAD",
        num: "18"
    });
    assert.equal(extractStreetInfo("CENTRAL GOVERNMENT OFFICES"), null);
});

test("cleanChineseNum formats connectors properly", () => {
    assert.equal(cleanChineseNum("12 AND 14"), "12及14");
    assert.equal(cleanChineseNum("12 & 14 - 16 / A"), "12及14-16/A");
    assert.equal(cleanChineseNum(""), "");
});

test("escapeXML escapes special XML/HTML characters", () => {
    assert.equal(escapeXML(`A & B <"tag"> 'x'`), "A &amp; B &lt;&quot;tag&quot;&gt; &apos;x&apos;");
});

test("highlightMatchSegments safely splits matches without corrupting HTML entities", () => {
    const segs = highlightMatchSegments("ATRIUM & AMPHITHEATRE", "AMP");
    assert.deepEqual(segs, [
        { text: "ATRIUM & ", match: false },
        { text: "AMP", match: true },
        { text: "HITHEATRE", match: false }
    ]);

    const segs2 = highlightMatchSegments("A & B", "AMP");
    assert.deepEqual(segs2, [{ text: "A & B", match: false }]);
});

test("calculateAgeYears handles dates and rejects invalid years", () => {
    assert.equal(calculateAgeYears("1998-05-12", 2026), "28 Years");
    assert.equal(calculateAgeYears("2026", 2026), "0 Years");
    assert.equal(calculateAgeYears("not-a-date", 2026), "");
});

test("shouldImportOPFS reuses cached DB when offline (missing expectedVersion)", () => {
    assert.equal(
        shouldImportOPFS({ fileExists: true, cachedVersion: "abc123", expectedVersion: "" }),
        false
    );
    assert.equal(
        shouldImportOPFS({ fileExists: true, cachedVersion: "abc123", expectedVersion: "abc123" }),
        false
    );
    assert.equal(
        shouldImportOPFS({ fileExists: true, cachedVersion: "abc123", expectedVersion: "def456" }),
        true
    );
    assert.equal(
        shouldImportOPFS({ fileExists: false, cachedVersion: "abc123", expectedVersion: "" }),
        true
    );
    assert.equal(
        shouldImportOPFS({ fileExists: true, cachedVersion: "", expectedVersion: "abc123" }),
        true
    );
});

test("isCacheUsable validates IndexedDB cache entries against manifest", () => {
    const manifest = { database: { sha256: "v1", rawBytes: 100 } };
    assert.equal(isCacheUsable({ data: new Uint8Array(100), version: "v1", rawBytes: 100 }, manifest), true);
    assert.equal(isCacheUsable({ data: new Uint8Array(100), version: "v0", rawBytes: 100 }, manifest), false);
    assert.equal(isCacheUsable({ data: new Uint8Array(50), version: "v1", rawBytes: 50 }, manifest), false);
    assert.equal(isCacheUsable({ data: new Uint8Array(100), rawBytes: 100 }, manifest), false);
    assert.equal(isCacheUsable({ data: new Uint8Array(100), rawBytes: 100 }, null), true);
});

test("formatManifestVersion formats builtAtUtc or sha256 consistently", () => {
    assert.equal(
        formatManifestVersion({ builtAtUtc: "2026-10-07T04:49:43Z", database: { sha256: "7868627fd5" } }),
        " [DB ver.: 2026-10-07]"
    );
    assert.equal(
        formatManifestVersion(null, "7868627fd54861ab"),
        " [DB ver.: 7868627f]"
    );
    assert.equal(formatManifestVersion(null, "fallback_trigger"), "");
});

test("isChinese detects CJK characters and buildZeroResultHelpSummary builds tips", () => {
    assert.equal(isChinese("沙田"), true);
    assert.equal(isChinese("SHA TIN"), false);

    const help = buildZeroResultHelpSummary({
        district: "SHA TIN",
        dev: "LE PRIME",
        street: "",
        freeFormat: "",
        streetNo: "",
        block: "A",
        floor: "10",
        flat: "B"
    });
    assert.equal(help.usedSummary, "District: SHA TIN · Building: LE PRIME · Block: A · Floor: 10 · Flat: B");
    assert.equal(help.tips, "remove Flat · remove Floor · remove Block");
});

test("buildSearchQueryParams normalizes and omits empty filters", () => {
    const params = buildSearchQueryParams({
        district: " sha tin ",
        dev: "le prime",
        street: "",
        freeFormat: "tower 1",
        streetNo: "5",
        block: "a",
        floor: " ",
        flat: "b"
    });
    assert.equal(params.get("district"), "SHA TIN");
    assert.equal(params.get("dev"), "LE PRIME");
    assert.equal(params.get("street"), null);
    assert.equal(params.get("q"), "TOWER 1");
    assert.equal(params.get("streetNo"), "5");
    assert.equal(params.get("block"), "A");
    assert.equal(params.get("floor"), null);
    assert.equal(params.get("flat"), "B");
});
