import { showToast } from "./ui.js";

const EPSG_2326_DEF =
    "+proj=tmerc +lat_0=22.31213333333334 +lon_0=114.1785555555556 +k=1 +x_0=836694.05 +y_0=819069.8 +ellps=intl +towgs84=-162.619,-276.959,-161.764,0.067753,-2.24365,-1.15883,-1.09425 +units=m +no_defs";

let projInitialized = false;
let miniMap = null;
let mapMarker = null;
let labelLayerEng = null;
let labelLayerChi = null;
let currentMapLang = "en";
let currentLat = null;
let currentLng = null;

function ensureProjDefs() {
    if (projInitialized) return true;
    if (typeof proj4 === "undefined") {
        console.warn("proj4 library is not available.");
        return false;
    }
    proj4.defs("EPSG:2326", EPSG_2326_DEF);
    projInitialized = true;
    return true;
}

/**
 * Renders or updates the Leaflet map for HK1980 Grid easting/northing coordinates.
 * @param {string | number} easting
 * @param {string | number} northing
 */
export function updateMap(easting, northing) {
    if (!easting || !northing) return;
    if (typeof L === "undefined" || !ensureProjDefs()) {
        showToast("Map library is currently unavailable.");
        return;
    }

    const e = parseFloat(String(easting));
    const n = parseFloat(String(northing));
    if (!Number.isFinite(e) || !Number.isFinite(n)) return;

    const placeholder = document.getElementById("mapPlaceholder");
    if (placeholder) placeholder.style.display = "none";

    const wgs84Coords = proj4("EPSG:2326", "EPSG:4326", [e, n]);
    currentLng = wgs84Coords[0];
    currentLat = wgs84Coords[1];

    if (!miniMap) {
        miniMap = L.map("mapContainer", {
            zoomControl: true,
            attributionControl: false,
            gestureHandling: true
        }).setView([currentLat, currentLng], 18);

        L.tileLayer("https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/basemap/WGS84/{z}/{x}/{y}.png", {
            maxZoom: 20
        }).addTo(miniMap);

        labelLayerEng = L.tileLayer("https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/label/hk/en/WGS84/{z}/{x}/{y}.png", {
            maxZoom: 20
        });
        labelLayerChi = L.tileLayer("https://mapapi.hkmapservice.gov.hk/gs/api/v1.0.0/xyz/label/hk/tc/WGS84/{z}/{x}/{y}.png", {
            maxZoom: 20
        });

        if (currentMapLang === "en") labelLayerEng.addTo(miniMap);
        else labelLayerChi.addTo(miniMap);

        const redIcon = new L.Icon({
            iconUrl: "https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-red.png",
            iconSize: [25, 41],
            iconAnchor: [12, 41]
        });
        mapMarker = L.marker([currentLat, currentLng], { icon: redIcon }).addTo(miniMap);
    } else {
        miniMap.setView([currentLat, currentLng], 18);
        mapMarker.setLatLng([currentLat, currentLng]);
    }

    invalidateMapSize(200);
}

/**
 * Invalidates Leaflet container dimensions after layout transitions.
 * @param {number} [delay]
 */
export function invalidateMapSize(delay = 50) {
    if (!miniMap) return;
    setTimeout(() => {
        if (miniMap) miniMap.invalidateSize();
    }, delay);
}

/**
 * Toggles map label tiles between English and Traditional Chinese.
 */
export function toggleMapLang() {
    if (!miniMap) return;
    const btn = document.getElementById("mapLangBtn");
    if (currentMapLang === "en") {
        miniMap.removeLayer(labelLayerEng);
        miniMap.addLayer(labelLayerChi);
        currentMapLang = "tc";
        if (btn) {
            btn.innerHTML = '<span class="map-action-icon" aria-hidden="true">🔠</span><span class="map-action-label"> EN / 中</span>';
        }
    } else {
        miniMap.removeLayer(labelLayerChi);
        miniMap.addLayer(labelLayerEng);
        currentMapLang = "en";
        if (btn) {
            btn.innerHTML = '<span class="map-action-icon" aria-hidden="true">🈯</span><span class="map-action-label"> 中 / EN</span>';
        }
    }
}

export function recenterMap() {
    if (miniMap && currentLat !== null && currentLng !== null) {
        miniMap.setView([currentLat, currentLng], 18);
    }
}

export function openGoogleMaps() {
    if (currentLat !== null && currentLng !== null) {
        window.open(`https://www.google.com/maps/search/?api=1&query=${currentLat},${currentLng}`, "_blank", "noopener,noreferrer");
    }
}

export async function copyCoords() {
    if (currentLat === null || currentLng === null) return;
    const value = `${currentLat}, ${currentLng}`;
    try {
        await navigator.clipboard.writeText(value);
        const btn = document.querySelector('.map-action-btn[aria-label="Copy coordinates"]');
        const label = btn?.querySelector(".map-action-label");
        if (label) {
            const original = label.textContent;
            label.textContent = " Copied";
            setTimeout(() => {
                label.textContent = original;
            }, 1400);
        }
        showToast("Coordinates copied to clipboard");
    } catch (_) {
        showToast(`Coordinates: ${value}`);
    }
}
