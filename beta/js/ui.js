import { detectSearchMode } from "./utils.js";

export const RESULT_FIELDS = [
    "lrAddressText",
    "engAddressText",
    "chiAddressText",
    "bldgEngText",
    "bldgChiText",
    "estateEngText",
    "estateChiText",
    "distEngText",
    "distChiText",
    "csuidText",
    "structureIdText",
    "lotNumText",
    "eastingText",
    "northingText",
    "opNoText",
    "opDateText",
    "permittedUseText",
    "ageText",
    "subHousingTypeText",
    "yearCompText",
    "blockTypeText",
    "haAgeText"
];

let currentSearchMode = "AUTO";

export function getSearchMode() {
    return currentSearchMode;
}

/**
 * Displays a temporary toast message at the bottom of the viewport.
 * @param {string} message
 */
export function showToast(message) {
    let container = document.getElementById("toast-container");
    if (!container) {
        container = document.createElement("div");
        container.id = "toast-container";
        container.className = "toast-container";
        container.setAttribute("role", "status");
        container.setAttribute("aria-live", "polite");
        document.body.appendChild(container);
    }

    const toast = document.createElement("div");
    toast.className = "toast-item";
    toast.textContent = message;
    container.appendChild(toast);

    void toast.offsetWidth;
    toast.classList.add("visible");

    setTimeout(() => {
        toast.classList.remove("visible");
        setTimeout(() => toast.remove(), 300);
    }, 3000);
}

/**
 * Copies the text content of an element (or element ID) to the clipboard.
 * @param {string | HTMLElement} target
 * @param {HTMLElement | null} btn
 */
export async function copyText(target, btn) {
    const el = typeof target === "string" ? document.getElementById(target) : target;
    if (!el) return;
    const text = (el.textContent || "").trim();
    if (!text || text === "--" || text === "N/A" || text.includes("Loading")) return;

    try {
        await navigator.clipboard.writeText(text);
        if (btn) {
            btn.classList.add("copied");
            setTimeout(() => btn.classList.remove("copied"), 2000);
        }
    } catch (err) {
        console.warn("Clipboard write failed:", err);
        showToast("Unable to copy automatically. Please copy manually.");
    }
}

/**
 * Updates loading progress bar, overlay text, and header status text.
 * @param {number} percent
 * @param {string} text
 */
export function updateLoadingProgress(percent, text) {
    const bar = document.getElementById("loadingBar");
    const txt = document.getElementById("loadingText");
    const status = document.getElementById("dbStatus");
    if (bar) bar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
    if (txt) txt.textContent = text;
    if (status) status.textContent = text;
}

/**
 * Switches between USSE and PIM views.
 * @param {'USSE' | 'PIM'} viewName
 * @param {() => void} [onUsseShown]
 */
export function switchAppView(viewName, onUsseShown) {
    const btnUsse = document.getElementById("btnViewUSSE");
    const btnPim = document.getElementById("btnViewPIM");
    const isUsse = viewName === "USSE";

    if (btnUsse) {
        btnUsse.classList.toggle("active", isUsse);
        btnUsse.setAttribute("aria-selected", String(isUsse));
    }
    if (btnPim) {
        btnPim.classList.toggle("active", !isUsse);
        btnPim.setAttribute("aria-selected", String(!isUsse));
    }

    const usseView = document.getElementById("usseView");
    const pimView = document.getElementById("pimView");
    if (!usseView || !pimView) return;

    usseView.classList.remove("view-animate-left", "view-animate-right");
    pimView.classList.remove("view-animate-left", "view-animate-right");
    void usseView.offsetWidth;
    void pimView.offsetWidth;

    if (isUsse) {
        pimView.style.display = "none";
        usseView.style.display = "flex";
        usseView.classList.add("view-animate-left");
        if (onUsseShown) onUsseShown();
    } else {
        usseView.style.display = "none";
        pimView.style.display = "flex";
        pimView.classList.add("view-animate-right");
    }
}

/**
 * Updates the search mode tab and badge.
 * @param {'AUTO' | 'PRN' | 'ADDR' | 'BLDG' | 'OP'} mode
 */
export function setManualMode(mode) {
    currentSearchMode = mode;
    document.querySelectorAll(".tab-btn").forEach((b) => {
        const isActive = b.id === `tab${mode}`;
        b.classList.toggle("active", isActive);
        b.setAttribute("aria-selected", String(isActive));
    });

    const badge = document.getElementById("detectedTypeBadge");
    if (badge) {
        if (mode === "AUTO") {
            badge.textContent = "Mode: Auto-Detect";
            badge.style.color = "var(--accent-green)";
        } else {
            badge.textContent = `Mode: Forced (${mode})`;
            badge.style.color = "#64748b";
        }
    }
    handleAutoDetect();
}

/**
 * Updates the auto-detect badge based on current input value.
 */
export function handleAutoDetect() {
    if (currentSearchMode !== "AUTO") return;
    const input = document.getElementById("unifiedSearchInput");
    const badge = document.getElementById("detectedTypeBadge");
    if (!input || !badge) return;
    const detected = detectSearchMode(input.value);
    badge.textContent = detected.badge;
}

/**
 * Toggles between Data and Map views on mobile breakpoints.
 * @param {'data' | 'map'} view
 * @param {() => void} [onMapShown]
 */
export function setMobileResultView(view, onMapShown) {
    const container = document.getElementById("resultsContainer");
    const dataBtn = document.getElementById("mobileDataBtn");
    const mapBtn = document.getElementById("mobileMapBtn");
    if (!container || !dataBtn || !mapBtn) return;

    const isMap = view === "map";
    container.classList.toggle("mobile-map-view", isMap);
    container.classList.toggle("mobile-data-view", !isMap);
    dataBtn.classList.toggle("active", !isMap);
    mapBtn.classList.toggle("active", isMap);
    dataBtn.setAttribute("aria-selected", String(!isMap));
    mapBtn.setAttribute("aria-selected", String(isMap));

    if (isMap && onMapShown) onMapShown();
}

/**
 * Updates the summary banner at the top of the result data column.
 * @param {string} title
 * @param {string} text
 * @param {string} [icon]
 */
export function setResultSummary(title, text, icon = "✓") {
    const card = document.getElementById("resultSummary");
    const titleEl = document.getElementById("resultSummaryTitle");
    const textEl = document.getElementById("resultSummaryText");
    const iconEl = card?.querySelector(".result-summary-icon");
    if (!card || !titleEl || !textEl) return;

    titleEl.textContent = title || "";
    textEl.textContent = text || "";
    if (iconEl) iconEl.textContent = icon;
    card.style.display = "flex";
}

/**
 * Sets a single result tile value and toggles its copy button visibility.
 * @param {string} textId
 * @param {unknown} value
 */
export function updateUIField(textId, value) {
    const textEl = document.getElementById(textId);
    if (!textEl) return;
    const btnEl = textEl.parentElement?.querySelector(".icon-copy-btn");

    if (value !== null && value !== undefined && String(value).trim() !== "") {
        textEl.textContent = String(value);
        textEl.classList.remove("empty-state");
        if (btnEl) btnEl.classList.add("active-copy");
    } else {
        textEl.textContent = "--";
        textEl.classList.add("empty-state");
        if (btnEl) btnEl.classList.remove("active-copy");
    }
}

/**
 * Resets result tiles and reveals the dashboard layout before executing a search.
 * @param {string} query
 */
export function prepareUI(query) {
    const welcome = document.getElementById("welcomeState");
    const results = document.getElementById("resultsContainer");
    const mobileToggle = document.getElementById("mobileResultToggle");

    if (welcome) welcome.style.display = "none";
    if (results) {
        results.classList.add("active");
        results.classList.remove("mobile-map-view");
        results.classList.add("mobile-data-view");
    }
    if (mobileToggle) mobileToggle.classList.add("visible");

    const dataBtn = document.getElementById("mobileDataBtn");
    const mapBtn = document.getElementById("mobileMapBtn");
    dataBtn?.classList.add("active");
    mapBtn?.classList.remove("active");
    dataBtn?.setAttribute("aria-selected", "true");
    mapBtn?.setAttribute("aria-selected", "false");

    const spinner = document.getElementById("searchSpinner");
    if (spinner) spinner.style.display = "inline-block";

    setResultSummary("Searching…", query ? `Looking up: ${query}` : "Preparing results…", "⌕");

    RESULT_FIELDS.forEach((fieldId) => {
        const el = document.getElementById(fieldId);
        if (el) {
            el.textContent = "Loading...";
            el.classList.remove("empty-state");
        }
        const btnEl = el?.parentElement?.querySelector(".icon-copy-btn");
        if (btnEl) btnEl.classList.remove("active-copy");
    });

    const dynamicStreets = document.getElementById("dynamicStreetsGrid");
    if (dynamicStreets) dynamicStreets.innerHTML = "";

    const mapPlaceholder = document.getElementById("mapPlaceholder");
    if (mapPlaceholder) mapPlaceholder.style.display = "flex";

    const bdBlock = document.getElementById("bdDomainBlock");
    const haBlock = document.getElementById("haDomainBlock");
    const noBldg = document.getElementById("noBldgDataMsg");
    if (bdBlock) bdBlock.style.display = "none";
    if (haBlock) haBlock.style.display = "none";
    if (noBldg) noBldg.style.display = "block";
}

/**
 * Clears any remaining "Loading..." placeholders after all async lookups settle.
 * @param {string} query
 * @param {{ hadError?: boolean, aborted?: boolean }} [options]
 */
export function fallbackClearLoading(query, options = {}) {
    if (options.aborted) return;

    RESULT_FIELDS.forEach((fieldId) => {
        const el = document.getElementById(fieldId);
        if (el && el.textContent === "Loading...") {
            el.textContent = "--";
            el.classList.add("empty-state");
            const btnEl = el.parentElement?.querySelector(".icon-copy-btn");
            if (btnEl) btnEl.classList.remove("active-copy");
        }
    });

    const spinner = document.getElementById("searchSpinner");
    if (spinner) spinner.style.display = "none";

    const summaryTitle = document.getElementById("resultSummaryTitle");
    if (!summaryTitle || summaryTitle.textContent === "Searching…") {
        if (options.hadError) {
            setResultSummary("Search error", "One or more upstream lookups failed.", "!");
        } else {
            const hasAddress = document.getElementById("engAddressText")?.textContent !== "--"
                || document.getElementById("lrAddressText")?.textContent !== "--"
                || document.getElementById("opNoText")?.textContent !== "--";
            if (hasAddress) {
                setResultSummary("Search complete", query ? `Results for: ${query}` : "Results ready", "✓");
            } else {
                setResultSummary("No matching record", query ? `No property details found for: ${query}` : "Try a different identifier or address", "—");
            }
        }
    }
}
