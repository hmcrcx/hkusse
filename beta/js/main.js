import { initializeDatabase } from "./db.js";
import { copyCoords, invalidateMapSize, openGoogleMaps, recenterMap, toggleMapLang } from "./map.js";
import { closeAllAutocomplete, executePIMSearch, resetPIMForm, setupAutocomplete, setupEnterToSearchPIM } from "./pim.js";
import { executeUnifiedSearch } from "./search.js";
import {
    copyText,
    handleAutoDetect,
    setManualMode,
    setMobileResultView,
    showToast,
    switchAppView,
    updateLoadingProgress
} from "./ui.js";

let dbInitInProgress = false;

function setControlsEnabled(enabled) {
    const unifiedInput = document.getElementById("unifiedSearchInput");
    const unifiedBtn = document.getElementById("unifiedSearchBtn");
    const pimBtn = document.getElementById("pimSearchBtn");

    if (unifiedInput) unifiedInput.disabled = !enabled;
    if (unifiedBtn) unifiedBtn.disabled = !enabled;
    if (pimBtn) pimBtn.disabled = !enabled;

    document.querySelectorAll(".pim-input").forEach((el) => {
        el.disabled = !enabled;
    });
    document.querySelectorAll(".example-chip").forEach((el) => {
        el.disabled = !enabled;
    });
}

function hideLoadingOverlay() {
    setTimeout(() => {
        const overlay = document.getElementById("loadingOverlay");
        if (!overlay) return;
        overlay.style.opacity = "0";
        setTimeout(() => {
            overlay.style.display = "none";
        }, 500);
    }, 300);
}

function showInitializationError(message) {
    console.error(message);
    updateLoadingProgress(0, message);
    const status = document.getElementById("dbStatus");
    if (status) {
        status.className = "status";
        status.textContent = "Database initialization failed";
        status.title = message;
    }
    const errActions = document.getElementById("loadingErrorActions");
    if (errActions) errActions.classList.add("visible");
}

function launchUsseSearch(prnCode) {
    switchAppView("USSE", () => invalidateMapSize(200));
    setManualMode("PRN");
    const input = document.getElementById("unifiedSearchInput");
    if (input) input.value = prnCode;
    executeUnifiedSearch();
}

function useSearchExample(value) {
    const input = document.getElementById("unifiedSearchInput");
    if (!input || input.disabled) return;
    setManualMode("AUTO");
    input.value = value;
    handleAutoDetect();
    executeUnifiedSearch();
}

function viewResultMap() {
    if (window.innerWidth <= 992) {
        setMobileResultView("map", () => invalidateMapSize(50));
    } else {
        document.getElementById("mapSection")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
}

async function startDatabaseInit() {
    if (dbInitInProgress) return;
    dbInitInProgress = true;

    const errActions = document.getElementById("loadingErrorActions");
    if (errActions) errActions.classList.remove("visible");

    try {
        await initializeDatabase({
            onProgress: (percent, text) => updateLoadingProgress(percent, text),
            onReady: ({ statusText }) => {
                const statusEl = document.getElementById("dbStatus");
                if (statusEl) {
                    statusEl.className = "status success";
                    statusEl.textContent = statusText;
                }
                setControlsEnabled(true);
                setupAutocomplete();
                setupEnterToSearchPIM(() => executePIMSearch(launchUsseSearch));
                hideLoadingOverlay();
            },
            onError: (message) => {
                showInitializationError(message);
            },
            onWorkerCrash: (message) => {
                const statusEl = document.getElementById("dbStatus");
                if (statusEl) {
                    statusEl.className = "status";
                    statusEl.textContent = "Database worker stopped — reload to recover";
                    statusEl.title = message;
                }
                showToast("Local database worker stopped unexpectedly. Please reload the page.");
            }
        });
    } finally {
        dbInitInProgress = false;
    }
}

function bindEvents() {
    document.getElementById("btnViewUSSE")?.addEventListener("click", () => {
        switchAppView("USSE", () => invalidateMapSize(200));
    });
    document.getElementById("btnViewPIM")?.addEventListener("click", () => {
        switchAppView("PIM");
    });

    const modeMap = {
        tabAUTO: "AUTO",
        tabPRN: "PRN",
        tabADDR: "ADDR",
        tabBLDG: "BLDG",
        tabOP: "OP"
    };
    Object.entries(modeMap).forEach(([id, mode]) => {
        document.getElementById(id)?.addEventListener("click", () => setManualMode(mode));
    });

    const unifiedInput = document.getElementById("unifiedSearchInput");
    unifiedInput?.addEventListener("input", handleAutoDetect);
    unifiedInput?.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !unifiedInput.disabled) {
            e.preventDefault();
            executeUnifiedSearch();
        }
    });
    document.getElementById("unifiedSearchBtn")?.addEventListener("click", executeUnifiedSearch);

    document.querySelectorAll(".example-chip").forEach((chip) => {
        chip.addEventListener("click", () => {
            const value = chip.dataset.example || chip.textContent || "";
            useSearchExample(value.trim());
        });
    });

    document.getElementById("mobileDataBtn")?.addEventListener("click", () => {
        setMobileResultView("data");
    });
    document.getElementById("mobileMapBtn")?.addEventListener("click", () => {
        setMobileResultView("map", () => invalidateMapSize(50));
    });
    document.getElementById("resultSummaryMapBtn")?.addEventListener("click", viewResultMap);

    document.querySelectorAll(".icon-copy-btn[data-copy-target]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const targetId = btn.getAttribute("data-copy-target");
            if (targetId) copyText(targetId, btn);
        });
    });

    document.getElementById("mapLangBtn")?.addEventListener("click", toggleMapLang);
    document.getElementById("recenterMapBtn")?.addEventListener("click", recenterMap);
    document.getElementById("openGmapsBtn")?.addEventListener("click", openGoogleMaps);
    document.getElementById("copyCoordsBtn")?.addEventListener("click", copyCoords);

    document.getElementById("pimSearchBtn")?.addEventListener("click", () => {
        executePIMSearch(launchUsseSearch);
    });
    document.getElementById("pimResetBtn")?.addEventListener("click", resetPIMForm);
    document.getElementById("retryInitBtn")?.addEventListener("click", startDatabaseInit);

    document.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
            const search = document.getElementById("unifiedSearchInput");
            if (search && !search.disabled) {
                e.preventDefault();
                search.focus();
                search.select();
            }
        }
        if (e.key === "Escape") {
            closeAllAutocomplete();
        }
    });
}

bindEvents();
setControlsEnabled(false);
startDatabaseInit();
