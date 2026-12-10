import { databaseIsReady, queryAddressDatabase } from "./db.js";
import { copyText, showToast } from "./ui.js";
import { buildZeroResultHelpSummary, debounce, highlightMatchSegments, isChinese } from "./utils.js";

let fuseIndices = {};
let pimSearchInFlight = false;
let pimEnterInitialized = false;
let autocompleteInitialized = false;

function initFuse() {
    if (!window.pimDictionary || typeof Fuse === "undefined") return;
    const options = { threshold: 0.3, distance: 100 };

    fuseIndices = {
        distEng: new Fuse(window.pimDictionary.distEng || [], options),
        distChi: new Fuse(window.pimDictionary.distChi || [], options),
        devEng: new Fuse(window.pimDictionary.devEng || [], options),
        devChi: new Fuse(window.pimDictionary.devChi || [], options),
        streetEng: new Fuse(window.pimDictionary.streetEng || [], options),
        streetChi: new Fuse(window.pimDictionary.streetChi || [], options)
    };
}

function selectSuggestion(inputId, listId, value, nextInputId) {
    const inputEl = document.getElementById(inputId);
    const listEl = document.getElementById(listId);
    if (inputEl) {
        inputEl.value = value;
        inputEl.setAttribute("aria-expanded", "false");
        inputEl.removeAttribute("aria-activedescendant");
    }
    if (listEl) listEl.style.display = "none";
    if (nextInputId) document.getElementById(nextInputId)?.focus();
}

function addActiveItem(items, listEl, inputEl) {
    if (!items || items.length === 0) return;
    for (let i = 0; i < items.length; i++) {
        items[i].classList.remove("autocomplete-active");
        items[i].setAttribute("aria-selected", "false");
    }
    if (listEl.currentFocus >= items.length) listEl.currentFocus = 0;
    if (listEl.currentFocus < 0) listEl.currentFocus = items.length - 1;
    const active = items[listEl.currentFocus];
    active.classList.add("autocomplete-active");
    active.setAttribute("aria-selected", "true");
    if (inputEl && active.id) inputEl.setAttribute("aria-activedescendant", active.id);
    active.scrollIntoView({ block: "nearest" });
}

function fetchSuggestions(inputValue, typeCategory, listId, inputId, nextInputId) {
    const listEl = document.getElementById(listId);
    const inputEl = document.getElementById(inputId);
    if (!listEl || !inputEl) return;

    const val = inputValue.trim().toUpperCase();
    const minChars = isChinese(val) ? 2 : 3;
    if (val.length < minChars || !fuseIndices) {
        listEl.style.display = "none";
        inputEl.setAttribute("aria-expanded", "false");
        return;
    }

    const lang = isChinese(val) ? "Chi" : "Eng";
    const fuseInstance = fuseIndices[typeCategory + lang];
    if (!fuseInstance) return;

    const results = fuseInstance.search(val, { limit: 8 });
    listEl.innerHTML = "";
    listEl.currentFocus = -1;
    inputEl.removeAttribute("aria-activedescendant");

    if (results.length > 0) {
        const meta = document.createElement("div");
        meta.className = "autocomplete-meta";
        meta.textContent = `${results.length} suggestion${results.length === 1 ? "" : "s"}`;
        listEl.appendChild(meta);

        results.forEach((res, idx) => {
            const option = document.createElement("div");
            option.className = "autocomplete-option";
            option.id = `${listId}-opt-${idx}`;
            option.setAttribute("role", "option");
            option.setAttribute("aria-selected", "false");

            const segments = highlightMatchSegments(res.item, val);
            segments.forEach((seg) => {
                if (seg.match) {
                    const span = document.createElement("span");
                    span.className = "autocomplete-match";
                    span.textContent = seg.text;
                    option.appendChild(span);
                } else {
                    option.appendChild(document.createTextNode(seg.text));
                }
            });

            option.addEventListener("click", () => {
                selectSuggestion(inputId, listId, res.item, nextInputId);
            });
            listEl.appendChild(option);
        });
    } else {
        const empty = document.createElement("div");
        empty.className = "autocomplete-empty";
        empty.textContent = "No matching suggestions";
        listEl.appendChild(empty);
    }

    listEl.style.display = "block";
    inputEl.setAttribute("aria-expanded", "true");
}

function attachKeyboardNav(inputId, listId) {
    const input = document.getElementById(inputId);
    const listEl = document.getElementById(listId);
    if (!input || !listEl) return;

    input.addEventListener("keydown", (e) => {
        const nodeList = listEl.style.display === "block" ? listEl.querySelectorAll(".autocomplete-option") : null;
        const items = nodeList ? Array.from(nodeList) : null;
        if (!items || items.length === 0) return;

        if (e.key === "ArrowDown") {
            e.preventDefault();
            listEl.currentFocus = (listEl.currentFocus ?? -1) + 1;
            addActiveItem(items, listEl, input);
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            listEl.currentFocus = (listEl.currentFocus ?? 0) - 1;
            addActiveItem(items, listEl, input);
        } else if (e.key === "Enter" && listEl.currentFocus > -1) {
            e.preventDefault();
            e.stopImmediatePropagation();
            items[listEl.currentFocus].click();
        }
    });
}

export function closeAllAutocomplete() {
    document.querySelectorAll(".autocomplete-list").forEach((el) => {
        el.style.display = "none";
    });
    document.querySelectorAll(".pim-input[aria-expanded='true']").forEach((el) => {
        el.setAttribute("aria-expanded", "false");
        el.removeAttribute("aria-activedescendant");
    });
}

export function setupAutocomplete() {
    if (autocompleteInitialized || !window.pimDictionary) return;
    initFuse();

    const configs = [
        { inp: "inpDistrict", list: "suggestDistrict", cat: "dist", next: "inpDev" },
        { inp: "inpDev", list: "suggestDev", cat: "dev", next: "inpStreet" },
        { inp: "inpStreet", list: "suggestStreet", cat: "street", next: "inpStreetNo" }
    ];

    configs.forEach((cfg) => {
        const inputEl = document.getElementById(cfg.inp);
        if (!inputEl) return;
        inputEl.addEventListener(
            "input",
            debounce((e) => fetchSuggestions(e.target.value, cfg.cat, cfg.list, cfg.inp, cfg.next), 200)
        );
        attachKeyboardNav(cfg.inp, cfg.list);
    });

    document.addEventListener("click", (e) => {
        if (!e.target.closest(".input-wrapper")) {
            closeAllAutocomplete();
        }
    });

    autocompleteInitialized = true;
}

export function setupEnterToSearchPIM(onSearch) {
    if (pimEnterInitialized) return;
    document.querySelectorAll(".pim-input").forEach((el) => {
        el.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
                closeAllAutocomplete();
                onSearch();
            }
        });
    });
    pimEnterInitialized = true;
}

export function resetPIMForm() {
    document.querySelectorAll(".pim-input").forEach((input) => {
        input.value = "";
    });
    closeAllAutocomplete();
    const resultsCard = document.getElementById("pimResultsCard");
    const tbody = document.getElementById("resultsTableBody");
    const warning = document.getElementById("resultsWarning");
    const summary = document.getElementById("pimResultsSummary");
    if (resultsCard) resultsCard.style.display = "none";
    if (tbody) tbody.innerHTML = "";
    if (warning) warning.style.display = "none";
    if (summary) summary.textContent = "--";
    document.getElementById("inpDistrict")?.focus();
}

function renderZeroResultBanner(warningBanner, values) {
    const { usedSummary, tips } = buildZeroResultHelpSummary(values);
    warningBanner.className = "warning-red";
    warningBanner.innerHTML = "";
    warningBanner.appendChild(document.createTextNode("No matching PRNs found."));

    const helpBox = document.createElement("div");
    helpBox.className = "pim-zero-help";

    const usedStrong = document.createElement("strong");
    usedStrong.textContent = "Search used: ";
    helpBox.appendChild(usedStrong);
    helpBox.appendChild(document.createTextNode(usedSummary));
    helpBox.appendChild(document.createElement("br"));

    const tryStrong = document.createElement("strong");
    tryStrong.textContent = "Try: ";
    helpBox.appendChild(tryStrong);
    helpBox.appendChild(document.createTextNode(tips));

    warningBanner.appendChild(helpBox);
    warningBanner.style.display = "block";
}

/**
 * Executes a filtered PRN Finder query against the local SQLite database.
 * @param {(prnCode: string) => void} onSelectPrn
 */
export async function executePIMSearch(onSelectPrn) {
    if (!databaseIsReady() || pimSearchInFlight) return;
    if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
    }

    const district = (document.getElementById("inpDistrict")?.value || "").trim().toUpperCase();
    const dev = (document.getElementById("inpDev")?.value || "").trim().toUpperCase();
    const street = (document.getElementById("inpStreet")?.value || "").trim().toUpperCase();
    const freeFormat = (document.getElementById("inpFreeFormat")?.value || "").trim().toUpperCase();
    const streetNo = (document.getElementById("inpStreetNo")?.value || "").trim().toUpperCase();
    const block = (document.getElementById("inpBlock")?.value || "").trim().toUpperCase();
    const floor = (document.getElementById("inpFloor")?.value || "").trim().toUpperCase();
    const flat = (document.getElementById("inpFlat")?.value || "").trim().toUpperCase();

    if (!dev && !street && !freeFormat) {
        showToast("Please enter at least a Building/Estate Name, Street Name, or Free Format Search to anchor the search.");
        return;
    }

    const btn = document.getElementById("pimSearchBtn");
    const spinner = document.getElementById("pimSearchSpinner");
    const btnText = document.getElementById("pimSearchBtnText");
    const warningBanner = document.getElementById("resultsWarning");

    pimSearchInFlight = true;
    if (btn) btn.disabled = true;
    if (spinner) spinner.style.display = "inline-block";
    if (btnText) btnText.textContent = "Searching...";
    if (warningBanner) warningBanner.style.display = "none";

    await new Promise((resolve) => setTimeout(resolve, 10));

    let query = "SELECT PRN, FREE_FORMAT_ADDR_ENG, FREE_FORMAT_ADDR_CHN FROM addresses WHERE 1=1";
    const params = [];

    if (district) {
        query += isChinese(district) ? " AND AREA_DESC_CHN LIKE ?" : " AND AREA_DESC_ENG LIKE ?";
        params.push(`%${district}%`);
    }
    if (dev) {
        query += isChinese(dev) ? " AND DEV_NAME_CHN LIKE ?" : " AND DEV_NAME_ENG LIKE ?";
        params.push(`%${dev}%`);
    }
    if (street) {
        query += isChinese(street) ? " AND STREET_NAME_CHN LIKE ?" : " AND STREET_NAME_ENG LIKE ?";
        params.push(`%${street}%`);
    }
    if (freeFormat) {
        const tokens = freeFormat.split(/\s+/).filter(Boolean);
        tokens.forEach((token) => {
            query += isChinese(token) ? " AND FREE_FORMAT_ADDR_CHN LIKE ?" : " AND FREE_FORMAT_ADDR_ENG LIKE ?";
            params.push(`%${token}%`);
        });
    }
    if (streetNo) {
        query += " AND HOUSE_NUM_PREFIX LIKE ?";
        params.push(`%${streetNo}%`);
    }
    if (block) {
        query += " AND BLOCK COLLATE NOCASE = ?";
        params.push(block);
    }
    if (floor) {
        query += " AND FLOOR COLLATE NOCASE = ?";
        params.push(floor);
    }
    if (flat) {
        query += " AND FLAT COLLATE NOCASE = ?";
        params.push(flat);
    }

    query += " LIMIT 21";

    try {
        const tbody = document.getElementById("resultsTableBody");
        const resultsCard = document.getElementById("pimResultsCard");
        const summaryEl = document.getElementById("pimResultsSummary");
        if (!tbody || !resultsCard || !warningBanner || !summaryEl) return;

        tbody.innerHTML = "";
        const results = await queryAddressDatabase(query, params);
        const displayCount = Math.min(results.length, 20);

        summaryEl.textContent = results.length > 0
            ? `${displayCount} shown${results.length > 20 ? " of 20+" : ""}`
            : "No matches";

        if (results.length > 20) {
            warningBanner.className = "warning-red";
            warningBanner.textContent = "⚠️ Showing the first 20 matches. Add Block, Floor or Flat to narrow the result set.";
            warningBanner.style.display = "block";
        } else if (results.length > 0) {
            warningBanner.className = "warning-green";
            warningBanner.textContent = `✅ Found ${results.length} match${results.length === 1 ? "" : "es"}.`;
            warningBanner.style.display = "block";
        } else {
            renderZeroResultBanner(warningBanner, { district, dev, street, freeFormat, streetNo, block, floor, flat });
        }

        const fragment = document.createDocumentFragment();
        for (let i = 0; i < displayCount; i++) {
            const row = results[i];
            const tr = document.createElement("tr");

            const prnCell = document.createElement("td");
            prnCell.className = "pim-prn-cell";

            const prnLink = document.createElement("a");
            prnLink.className = "prn-link";
            prnLink.href = `#prn=${encodeURIComponent(row.PRN || "")}`;
            prnLink.textContent = row.PRN || "";
            prnLink.id = `pim-prn-${i}`;
            prnLink.addEventListener("click", (e) => {
                e.preventDefault();
                if (row.PRN) onSelectPrn(row.PRN);
            });

            const copyBtn = document.createElement("button");
            copyBtn.type = "button";
            copyBtn.className = "pim-icon-copy-btn";
            copyBtn.title = "Copy PRN";
            copyBtn.setAttribute("aria-label", `Copy PRN ${row.PRN || ""}`);
            copyBtn.innerHTML = '<svg width="15" height="15" aria-hidden="true"><use href="#icon-copy"></use></svg>';
            copyBtn.addEventListener("click", () => copyText(prnLink, copyBtn));

            prnCell.appendChild(prnLink);
            prnCell.appendChild(copyBtn);

            const engCell = document.createElement("td");
            engCell.textContent = row.FREE_FORMAT_ADDR_ENG || "N/A";

            const chiCell = document.createElement("td");
            chiCell.textContent = row.FREE_FORMAT_ADDR_CHN || "N/A";

            tr.appendChild(prnCell);
            tr.appendChild(engCell);
            tr.appendChild(chiCell);
            fragment.appendChild(tr);
        }

        if (results.length === 0) {
            const emptyRow = document.createElement("tr");
            const emptyCell = document.createElement("td");
            emptyCell.colSpan = 3;
            emptyCell.className = "pim-empty-cell";
            emptyCell.textContent = "No matching PRNs found for this combination. Try broadening your search or check your spelling.";
            emptyRow.appendChild(emptyCell);
            fragment.appendChild(emptyRow);
        }

        tbody.appendChild(fragment);
        resultsCard.style.display = "block";
    } catch (err) {
        console.error("PIM search error:", err);
        showToast("An error occurred while searching the database.");
    } finally {
        pimSearchInFlight = false;
        if (btn) btn.disabled = false;
        if (spinner) spinner.style.display = "none";
        if (btnText) btnText.textContent = "Identify PRN";
    }
}
