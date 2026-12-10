import { databaseIsReady, queryAddressDatabase } from "./db.js";
import { updateMap } from "./map.js";
import {
    copyText,
    fallbackClearLoading,
    getSearchMode,
    prepareUI,
    setResultSummary,
    showToast,
    updateUIField
} from "./ui.js";
import {
    DUMMY_NUMBERS,
    STREET_SUFFIXES,
    calculateAgeYears,
    cleanChineseNum,
    detectSearchMode,
    escapeXML,
    extractStreetInfo
} from "./utils.js";

let activeSearchController = null;
let activeSearchSeq = 0;

function beginSearch() {
    if (activeSearchController) {
        activeSearchController.abort();
    }
    activeSearchController = new AbortController();
    const seq = ++activeSearchSeq;
    const signal = activeSearchController.signal;
    return {
        signal,
        isStale: () => signal.aborted || seq !== activeSearchSeq
    };
}

function isAbortError(err) {
    return err?.name === "AbortError" || String(err?.message || "").toLowerCase().includes("abort");
}

function renderDynamicStreets(streetsArray) {
    const container = document.getElementById("dynamicStreetsGrid");
    if (!container) return;
    container.innerHTML = "";

    const fragment = document.createDocumentFragment();
    streetsArray.forEach((s, i) => {
        const n = i + 1;

        const group = document.createElement("div");
        group.className = "full-width dynamic-street-group";

        const title = document.createElement("div");
        title.className = "domain-title dynamic-street-title";
        title.textContent = `Street ${n}`;
        group.appendChild(title);

        const grid = document.createElement("div");
        grid.className = "grid-3-col";

        const fields = [
            { label: "Street Name (Eng)", id: `stNameEng_${n}`, value: s.engName || "--", copyLabel: `Copy street ${n} English name` },
            { label: "Street Name (Chi)", id: `stNameChi_${n}`, value: s.chiName || "--", copyLabel: `Copy street ${n} Chinese name` },
            { label: "Street No.", id: `stNo_${n}`, value: s.engNo || "--", copyLabel: `Copy street ${n} number` }
        ];

        fields.forEach((f) => {
            const tile = document.createElement("div");
            tile.className = "result-tile";

            const labelEl = document.createElement("label");
            labelEl.textContent = f.label;

            const valueEl = document.createElement("div");
            valueEl.className = "result-value";
            valueEl.id = f.id;
            valueEl.textContent = f.value;

            const copyBtn = document.createElement("button");
            copyBtn.type = "button";
            copyBtn.className = "icon-copy-btn active-copy";
            copyBtn.setAttribute("aria-label", f.copyLabel);
            copyBtn.innerHTML = '<svg width="15" height="15" aria-hidden="true"><use href="#icon-copy"></use></svg>';
            copyBtn.addEventListener("click", () => copyText(valueEl, copyBtn));

            tile.appendChild(labelEl);
            tile.appendChild(valueEl);
            tile.appendChild(copyBtn);
            grid.appendChild(tile);
        });

        group.appendChild(grid);
        fragment.appendChild(group);
    });

    container.appendChild(fragment);
}

async function checkSubsidizedHousing(engEstate, engDist, chiEstate, chiDist, ctx) {
    if (!engEstate && !chiEstate) return null;

    const cleanChi = chiEstate
        ? chiEstate.replace(/(?:第[一二三四五六七八九十百零0-9]+[期階段])/g, "").replace(/[A-Z0-9]+座/g, "").trim().replace(/'/g, "''")
        : "";
    const distChi = chiDist ? chiDist.replace(/區$/, "").trim().replace(/'/g, "''") : "";
    const cleanEng = engEstate
        ? engEstate.replace(/\b(?:PHASE|STAGE)\s*[IVX0-9A-Z]+\b/gi, "").replace(/\bBLOCK\s+[A-Z0-9]+\b/gi, "").trim().toUpperCase().replace(/'/g, "''")
        : "";
    const distEng = engDist ? engDist.toUpperCase().replace(/\s*DISTRICT/gi, "").trim().replace(/'/g, "''") : "";

    function getVal(obj, possibleKeys) {
        const keys = Object.keys(obj);
        for (const pk of possibleKeys) {
            const target = pk.toLowerCase().replace(/[^a-z0-9]/g, "");
            for (const k of keys) {
                if (k.toLowerCase().replace(/[^a-z0-9]/g, "") === target) return obj[k];
            }
        }
        return null;
    }

    async function fetchHA(url) {
        try {
            const res = await fetch(url, { signal: ctx.signal });
            if (res.ok) {
                const json = await res.json();
                if (json?.data?.length > 0) return json.data[0];
            }
        } catch (err) {
            if (isAbortError(err)) throw err;
        }
        return null;
    }

    if (cleanEng) {
        const qpPrh = distEng
            ? ` WHERE Estate_Name LIKE('%${cleanEng}%') AND District_Name LIKE('%${distEng}%')`
            : ` WHERE Estate_Name LIKE('%${cleanEng}%')`;
        const qpHos = distEng
            ? ` WHERE estate_name LIKE('%${cleanEng}%') AND district_name LIKE('%${distEng}%')`
            : ` WHERE estate_name LIKE('%${cleanEng}%')`;

        const [dataPrh, dataHos] = await Promise.all([
            fetchHA(`https://data.housingauthority.gov.hk/psi/rest/criteriafilter/prh-estates/en/json?qp=${encodeURIComponent(qpPrh)}`),
            fetchHA(`https://data.housingauthority.gov.hk/psi/rest/criteriafilter/hos-courts/en/json?qp=${encodeURIComponent(qpHos)}`)
        ]);

        if (dataPrh) {
            return {
                type: getVal(dataPrh, ["typeofestate", "Type of Estate"]) || "Public Rental Housing",
                year: getVal(dataPrh, ["yearofintake", "Year of Intake"]),
                blocks: getVal(dataPrh, ["typeofblock", "type_of_block", "typesofblocks", "Type(s) of Block(s)"])
            };
        }
        if (dataHos) {
            return {
                type: getVal(dataHos, ["soldunder", "sold_under", "Sold Under"]),
                year: getVal(dataHos, ["yearofcompletion", "year_of_completion", "Year of Completion"]),
                blocks: getVal(dataHos, ["typeofblock", "type_of_block", "typesofblocks", "Type(s) of Block(s)"])
            };
        }
    }

    if (cleanChi) {
        const qpPrh = distChi
            ? ` WHERE Estate_Name LIKE('%${cleanChi}%') AND District_Name LIKE('%${distChi}%')`
            : ` WHERE Estate_Name LIKE('%${cleanChi}%')`;
        const qpHos = distChi
            ? ` WHERE estate_name LIKE('%${cleanChi}%') AND district_name LIKE('%${distChi}%')`
            : ` WHERE estate_name LIKE('%${cleanChi}%')`;

        const [dataPrh, dataHos] = await Promise.all([
            fetchHA(`https://data.housingauthority.gov.hk/psi/rest/criteriafilter/prh-estates/tc/json?qp=${encodeURIComponent(qpPrh)}`),
            fetchHA(`https://data.housingauthority.gov.hk/psi/rest/criteriafilter/hos-courts/tc/json?qp=${encodeURIComponent(qpHos)}`)
        ]);

        if (dataPrh) {
            return {
                type: getVal(dataPrh, ["屋邨類別", "Type of Estate"]) || "Public Rental Housing",
                year: getVal(dataPrh, ["入伙年份", "Year of Intake"]),
                blocks: getVal(dataPrh, ["樓宇類型", "Type(s) of Block(s)"])
            };
        }
        if (dataHos) {
            return {
                type: getVal(dataHos, ["出售計劃", "Sold Under"]),
                year: getVal(dataHos, ["落成年份", "Year of Completion"]),
                blocks: getVal(dataHos, ["樓宇類型", "Type(s) of Block(s)"])
            };
        }
    }

    return null;
}

async function fetchCSDIInfo(csuid, ctx, options = {}) {
    if (ctx.isStale()) return;
    updateUIField("csuidText", csuid);
    if (!csuid) return;

    const { preserveBD = false } = options;

    try {
        const filter1 = `<Filter><PropertyIsEqualTo><PropertyName>BuildingCSUID</PropertyName><Literal>'${escapeXML(csuid)}'</Literal></PropertyIsEqualTo></Filter>`;
        const url1 = `https://portal.csdi.gov.hk/server/services/common/landsd_rcd_1637211194312_35158/MapServer/WFSServer?service=wfs&request=GetFeature&typenames=BuildingRelateOPStructure&outputFormat=geojson&count=10&filter=${encodeURIComponent(filter1)}`;
        const res1 = await fetch(url1, { signal: ctx.signal });
        if (!res1.ok) return;
        const json1 = await res1.json();
        if (ctx.isStale()) return;

        let structureId = "";
        if (json1.features?.length > 0) {
            for (const f of json1.features) {
                if (f.properties?.BuildingStructureID) {
                    structureId = f.properties.BuildingStructureID;
                    break;
                }
            }
        }
        if (!preserveBD || structureId) {
            updateUIField("structureIdText", structureId);
        }

        if (!structureId) return;

        const filter2 = `<Filter><PropertyIsEqualTo><PropertyName>BuildingStructureID</PropertyName><Literal>${escapeXML(structureId)}</Literal></PropertyIsEqualTo></Filter>`;
        const url2 = `https://portal.csdi.gov.hk/server/services/common/landsd_rcd_1637211194312_35158/MapServer/WFSServer?service=wfs&request=GetFeature&typenames=OPStructure&outputFormat=geojson&count=10&filter=${encodeURIComponent(filter2)}`;
        const res2 = await fetch(url2, { signal: ctx.signal });
        if (!res2.ok) return;
        const json2 = await res2.json();
        if (ctx.isStale()) return;

        let opNo = "";
        if (json2.features?.length > 0) {
            for (const f of json2.features) {
                if (f.properties?.OPNo) {
                    opNo = f.properties.OPNo;
                    break;
                }
            }
        }
        if (!preserveBD || opNo) {
            updateUIField("opNoText", opNo);
        }

        if (!opNo) return;

        let hasBDRow = preserveBD;
        let foundOpDate = preserveBD && document.getElementById("opDateText")?.textContent !== "Loading..."
            ? document.getElementById("opDateText").textContent
            : "";

        if (!preserveBD) {
            const filterBD = `<Filter><PropertyIsEqualTo><PropertyName>NSEARCH2_E</PropertyName><Literal>'${escapeXML(opNo)}'</Literal></PropertyIsEqualTo></Filter>`;
            const urlBD = `https://portal.csdi.gov.hk/server/services/common/bd_rcd_1631167534872_19764/MapServer/WFSServer?service=wfs&request=GetFeature&typenames=BDBIAR&outputFormat=geojson&count=1&filter=${encodeURIComponent(filterBD)}`;

            try {
                const resBD = await fetch(urlBD, { signal: ctx.signal });
                if (resBD.ok) {
                    const jsonBD = await resBD.json();
                    if (ctx.isStale()) return;
                    if (jsonBD.features?.length > 0) {
                        const bdRow = jsonBD.features[0].properties;
                        hasBDRow = true;

                        const permittedUse = bdRow.NSEARCH5_E;
                        const opDate = bdRow.NSEARCH3_E;

                        if (permittedUse) updateUIField("permittedUseText", permittedUse);
                        if (opDate) {
                            foundOpDate = String(opDate);
                            updateUIField("opDateText", opDate);
                            const age = calculateAgeYears(opDate);
                            if (age) updateUIField("ageText", age);
                        }
                    }
                }
            } catch (err) {
                if (isAbortError(err)) throw err;
            }
        }

        // Only query LandsD OP fallback if BDBIAR did not already supply an OP Date
        if (!foundOpDate || foundOpDate === "--") {
            const url3 = `https://portal.csdi.gov.hk/server/services/common/landsd_rcd_1637211194312_35158/MapServer/WFSServer?service=wfs&request=GetFeature&typenames=OP&outputFormat=geojson&count=10&filter=${encodeURIComponent(`<Filter><PropertyIsEqualTo><PropertyName>OPNo</PropertyName><Literal>'${escapeXML(opNo)}'</Literal></PropertyIsEqualTo></Filter>`)}`;
            const res3 = await fetch(url3, { signal: ctx.signal });
            if (res3.ok) {
                const json3 = await res3.json();
                if (ctx.isStale()) return;
                let fallbackOpDate = "";
                if (json3.features?.length > 0) {
                    for (const f of json3.features) {
                        if (f.properties?.OPDate) {
                            fallbackOpDate = f.properties.OPDate;
                            break;
                        }
                    }
                }
                if (fallbackOpDate) {
                    hasBDRow = true;
                    updateUIField("opDateText", fallbackOpDate);
                    const age = calculateAgeYears(fallbackOpDate);
                    if (age) updateUIField("ageText", age);
                }
            }
        }

        if (hasBDRow && !ctx.isStale()) {
            const bdBlock = document.getElementById("bdDomainBlock");
            const noBldg = document.getElementById("noBldgDataMsg");
            if (bdBlock) bdBlock.style.display = "block";
            if (noBldg) noBldg.style.display = "none";
        }
    } catch (err) {
        if (isAbortError(err)) throw err;
    }
}

function cleanAddressForALS(rawAddress) {
    let searchStrUpper = String(rawAddress || "").toUpperCase();
    let specificEntrance = "";

    const bracketMatch = searchStrUpper.match(/\(([^)]+)\)/);
    if (bracketMatch) {
        const insideBracket = bracketMatch[1];
        const ignoreRegex = /\b(FORMERLY|KNOWN AS|A\.K\.A\.?|AKA)\b/i;
        if (!ignoreRegex.test(insideBracket) && new RegExp(`(${STREET_SUFFIXES.join("|")})`).test(insideBracket)) {
            specificEntrance = insideBracket.replace(/\bNOS?\.?\s*/g, "").trim();
        }
    }

    searchStrUpper = searchStrUpper
        .replace(/^.*(?:FLOOR|\bG\/F\b|\bM\/F\b|\bU\/F\b|\bLG\/F\b|\bUG\/F\b|\d+\/F\b|\bLEVEL\s*\d+\b|\bBASEMENT\b)\s*(?:OF\s+)?/i, "")
        .replace(/^[,\s]+/, "")
        .trim();

    if (specificEntrance) {
        const streetCutRegex = new RegExp(`\\b(?:NOS?\\.?\\s*\\d|\\d+[-/A-Z\\d\\s]*?\\s+(?:${STREET_SUFFIXES.join("|")})\\b)`, "i");
        const cutMatch = searchStrUpper.match(streetCutRegex);
        if (cutMatch) searchStrUpper = searchStrUpper.substring(0, cutMatch.index).trim();
        searchStrUpper = searchStrUpper.replace(/\bNOS?\.?\s*$/i, "").trim();
        return `${searchStrUpper} ${specificEntrance}`.trim();
    }

    return searchStrUpper.replace(/\bNOS?\.?\s*/g, "").trim();
}

async function fetchALSAndCSDI(cleanSearchAddress, row, primaryStreet, fullPrimaryNum, isCodeSearch, ctx, options = {}) {
    const queryAddress = isCodeSearch ? cleanSearchAddress : cleanAddressForALS(cleanSearchAddress);
    const apiUrl = isCodeSearch
        ? `https://www.als.gov.hk/galookup?ga=${encodeURIComponent(queryAddress)}`
        : `https://www.als.gov.hk/lookup?q=${encodeURIComponent(queryAddress)}`;

    const response = await fetch(apiUrl, {
        headers: { Accept: "application/json", "Accept-Language": "en,zh-Hant" },
        signal: ctx.signal
    });
    if (!response.ok) throw new Error(`ALS HTTP ${response.status}`);
    const json = await response.json();
    if (ctx.isStale()) return;

    if (!json.SuggestedAddress || json.SuggestedAddress.length === 0) return;

    const premises = json.SuggestedAddress[0].Address.PremisesAddress;
    const eng = premises.EngPremisesAddress || {};
    const chi = premises.ChiPremisesAddress || {};

    updateUIField("bldgEngText", eng.BuildingName);
    updateUIField("bldgChiText", chi.BuildingName);
    updateUIField("estateEngText", eng.EngEstate?.EstateName);
    updateUIField("estateChiText", chi.ChiEstate?.EstateName);
    updateUIField("distEngText", eng.EngDistrict?.DcDistrict);
    updateUIField("distChiText", chi.ChiDistrict?.DcDistrict);

    const geo = Array.isArray(premises.GeospatialInformation)
        ? premises.GeospatialInformation[0]
        : (premises.GeospatialInformation || {});
    updateUIField("eastingText", geo.Easting);
    updateUIField("northingText", geo.Northing);
    if (geo.Easting && geo.Northing) updateMap(geo.Easting, geo.Northing);

    const addressStr = row?.FREE_FORMAT_ADDR_ENG ? row.FREE_FORMAT_ADDR_ENG.toUpperCase() : queryAddress.toUpperCase();
    const engAddrParts = [];
    const blockStrEng = row?.BLOCK?.trim()
        ? `BLK ${row.BLOCK.trim().toUpperCase()}`
        : (eng.EngBlock?.BlockNo ? `${eng.EngBlock.BlockDescriptor || "BLK"} ${eng.EngBlock.BlockNo}`.trim().toUpperCase() : "");
    if (blockStrEng) engAddrParts.push(blockStrEng);
    if (eng.BuildingName) engAddrParts.push(eng.BuildingName.toUpperCase());
    if (eng.EngEstate?.EstateName) engAddrParts.push(eng.EngEstate.EstateName.toUpperCase());

    let stNoEng = eng.EngStreet?.BuildingNoFrom || "";
    if (eng.EngStreet?.BuildingNoTo) stNoEng += `-${eng.EngStreet.BuildingNoTo}`;
    const fullStreetEng = `${stNoEng} ${eng.EngStreet?.StreetName || ""}`.trim().toUpperCase();
    if (fullStreetEng) engAddrParts.push(fullStreetEng);
    if (eng.EngVillage?.VillageName) engAddrParts.push(eng.EngVillage.VillageName.toUpperCase());
    if (eng.EngArea?.AreaName) engAddrParts.push(eng.EngArea.AreaName.toUpperCase());

    let regionEng = eng.Region ? eng.Region.toUpperCase() : "";
    if (!regionEng) {
        regionEng = addressStr.includes("KOWLOON") ? "KOWLOON" : addressStr.includes("NEW TERRITORIES") ? "NEW TERRITORIES" : "HONG KONG";
    }
    if (regionEng === "KLN") regionEng = "KOWLOON";
    else if (regionEng === "NT" || regionEng === "N.T.") regionEng = "NEW TERRITORIES";
    if (regionEng) engAddrParts.push(regionEng);
    updateUIField("engAddressText", engAddrParts.join(" "));

    const addressStrForStreets = addressStr.replace(/\([^)]*\)/g, " ");
    const parts = addressStrForStreets.match(new RegExp(`(?:.*?(?:\\b${STREET_SUFFIXES.join("\\b|\\b")}\\b))`, "g")) || [addressStrForStreets];
    const extractedStreets = parts.map((p) => extractStreetInfo(p)).filter(Boolean);
    const streetsData = [];
    let primaryFound = false;

    for (const ext of extractedStreets) {
        if ((primaryStreet.includes(ext.name) || ext.name.includes(primaryStreet)) && !primaryFound) {
            streetsData.push({
                isPrimary: true,
                engName: ext.name,
                engNo: ext.num.replace(/\s+/g, " "),
                chiName: chi.ChiStreet?.StreetName || "--"
            });
            primaryFound = true;
        } else {
            streetsData.push({
                isPrimary: false,
                engName: ext.name,
                engNo: ext.num.replace(/\s+/g, " ")
            });
        }
    }

    if (!primaryFound && streetsData.length > 0) {
        streetsData[0].isPrimary = true;
    } else if (!primaryFound && primaryStreet) {
        streetsData.unshift({
            isPrimary: true,
            engName: primaryStreet,
            engNo: fullPrimaryNum.replace(/\([^)]*\)/g, "").replace(/\s+/g, " "),
            chiName: chi.ChiStreet?.StreetName || "--"
        });
    }

    if (streetsData.length === 0 && eng.EngStreet) {
        streetsData.push({
            isPrimary: true,
            engName: eng.EngStreet.StreetName || "--",
            engNo: (eng.EngStreet.BuildingNoFrom || "") + (eng.EngStreet.BuildingNoTo ? `-${eng.EngStreet.BuildingNoTo}` : ""),
            chiName: chi.ChiStreet?.StreetName || "--"
        });
    }

    const eName = eng.EngEstate?.EstateName || (eng.BuildingName && (eng.BuildingName.includes("COURT") || eng.BuildingName.includes("ESTATE")) ? eng.BuildingName : null);
    const cName = chi.ChiEstate?.EstateName || (chi.BuildingName && (chi.BuildingName.includes("苑") || chi.BuildingName.includes("邨")) ? chi.BuildingName : null);

    const csdiTask = premises.GeoAddress
        ? fetchCSDIInfo(premises.GeoAddress, ctx, options)
        : Promise.resolve();

    const haTask = checkSubsidizedHousing(eName, eng.EngDistrict?.DcDistrict, cName, chi.ChiDistrict?.DcDistrict, ctx)
        .then((subData) => {
            if (!subData || ctx.isStale()) return;
            const haBlock = document.getElementById("haDomainBlock");
            const noBldg = document.getElementById("noBldgDataMsg");
            if (haBlock) haBlock.style.display = "block";
            if (noBldg) noBldg.style.display = "none";
            updateUIField("subHousingTypeText", subData.type);
            updateUIField("yearCompText", subData.year);
            updateUIField("blockTypeText", subData.blocks);
            const haAge = calculateAgeYears(subData.year);
            if (haAge) updateUIField("haAgeText", haAge);
        });

    const secondaryStreetsTask = Promise.all(
        streetsData.map(async (s) => {
            if (s.isPrimary) return;
            try {
                const secResp = await fetch(`https://www.als.gov.hk/lookup?q=${encodeURIComponent(`${s.engNo}${s.engName}`)}`, {
                    headers: { Accept: "application/json", "Accept-Language": "en,zh-Hant" },
                    signal: ctx.signal
                });
                if (!secResp.ok) {
                    s.chiName = "--";
                    return;
                }
                const secJson = await secResp.json();
                s.chiName = secJson.SuggestedAddress?.[0]?.Address?.PremisesAddress?.ChiPremisesAddress?.ChiStreet?.StreetName || "--";
            } catch (err) {
                if (isAbortError(err)) throw err;
                s.chiName = "--";
            }
        })
    ).then(() => {
        if (ctx.isStale()) return;

        if (premises.ChiPremisesAddress) {
            const regionStr = chi.Region || (addressStr.includes("KOWLOON") ? "九龍" : addressStr.includes("NEW TERRITORIES") ? "新界" : "香港");
            let primaryStrChi = "";
            let secondaryStrChi = "";
            const pStreet = streetsData.find((s) => s.isPrimary);
            if (pStreet?.chiName && pStreet.chiName !== "--") {
                primaryStrChi = pStreet.chiName + (pStreet.engNo ? `${cleanChineseNum(pStreet.engNo)}號` : "");
            }
            for (const s of streetsData) {
                if (!s.isPrimary && s.chiName && s.chiName !== "--") {
                    secondaryStrChi += s.chiName + (s.engNo ? `${cleanChineseNum(s.engNo)}號` : "");
                }
            }

            const chiParts = [
                regionStr,
                chi.ChiArea?.AreaName,
                chi.ChiVillage?.VillageName,
                primaryStrChi,
                secondaryStrChi,
                chi.ChiEstate?.EstateName,
                chi.BuildingName
            ];
            const blockStrChi = row?.BLOCK?.trim()
                ? `${row.BLOCK.replace(/\([^)]*\)/g, "").trim()}座`
                : (chi.ChiBlock?.BlockNo ? `${cleanChineseNum(chi.ChiBlock.BlockNo)}${chi.ChiBlock.BlockDescriptor || "座"}` : "");
            if (blockStrChi) chiParts.push(blockStrChi);
            if (row?.FLOOR?.trim()) chiParts.push(`${row.FLOOR.replace(/\([^)]*\)/g, "").trim()}字樓`);
            if (row?.FLAT?.trim()) chiParts.push(`${row.FLAT.replace(/\([^)]*\)/g, "").trim()}室`);

            updateUIField("chiAddressText", chiParts.filter(Boolean).join(""));
        }

        renderDynamicStreets(streetsData);
    });

    await Promise.allSettled([csdiTask, haTask, secondaryStreetsTask]);
}

async function fetchLotRegister(refPrn, ctx) {
    if (!refPrn || ctx.isStale()) return;
    try {
        const filter = `<Filter><PropertyIsEqualTo><PropertyName>PRN</PropertyName><Literal>'${escapeXML(refPrn)}'</Literal></PropertyIsEqualTo></Filter>`;
        const lotResp = await fetch(
            `https://portal.csdi.gov.hk/server/services/common/landsd_rcd_1637217253134_22729/MapServer/WFSServer?service=wfs&request=GetFeature&typenames=LotRegister&outputFormat=geojson&count=10&filter=${encodeURIComponent(filter)}`,
            { signal: ctx.signal }
        );
        if (!lotResp.ok) return;
        const lotJson = await lotResp.json();
        if (ctx.isStale()) return;

        if (lotJson.features?.length > 0) {
            const props = lotJson.features[0].properties;
            const lotParts = [];
            if (props.LotType) lotParts.push(props.LotType);
            if (props.LotNumber) lotParts.push(props.LotNumber);
            const addPart = (px, v) => {
                if (v) {
                    const cv = String(v).trim();
                    lotParts.push(cv === "(RP)" || cv === "RP" ? "RP" : px + cv);
                }
            };
            addPart("S.", props.Section1);
            addPart("SS.", props.SubSection1);
            addPart("S.", props.Section2);
            addPart("SS.", props.SubSection2);
            addPart("S.", props.Section3);
            addPart("SS.", props.SubSection3);
            addPart("S.", props.Section4);
            addPart("", props.Extension);
            addPart("", props.MiscellaneousItem);
            updateUIField("lotNumText", lotParts.join(" "));
        }
    } catch (err) {
        if (isAbortError(err)) throw err;
    }
}

async function executePRNSearch(val, ctx) {
    let hadError = false;
    try {
        let row = null;
        let isLotPrnFallback = false;

        const directRows = await queryAddressDatabase("SELECT * FROM addresses WHERE PRN = ?", [val]);
        if (ctx.isStale()) return;
        if (directRows.length) row = directRows[0];

        if (!row) {
            const fallbackRows = await queryAddressDatabase("SELECT * FROM addresses WHERE FIRST_REFERENCE_LOT_PRN = ? LIMIT 1", [val]);
            if (ctx.isStale()) return;
            if (fallbackRows.length) {
                row = fallbackRows[0];
                isLotPrnFallback = true;
            }
        }

        const refPrn = row && !isLotPrnFallback
            ? (row.FIRST_REFERENCE_LOT_PRN ? String(row.FIRST_REFERENCE_LOT_PRN).trim() : "")
            : val;

        const lotPromise = refPrn ? fetchLotRegister(refPrn, ctx) : Promise.resolve();
        let alsPromise = Promise.resolve();

        if (row) {
            updateUIField("lrAddressText", row.FREE_FORMAT_ADDR_ENG);
            setResultSummary("Search complete", `${val} · ${row.FREE_FORMAT_ADDR_ENG || "Address found"}`, "✓");

            let pStr = row.STREET_NAME_ENG ? String(row.STREET_NAME_ENG).trim() : "";
            let pNum = (row.HOUSE_NUM_PREFIX ? String(row.HOUSE_NUM_PREFIX).trim() : "") +
                (row.HOUSE_NUM_SUFFIX ? String(row.HOUSE_NUM_SUFFIX).trim() : "");

            let cleanAddr = row.FREE_FORMAT_ADDR_ENG
                ? row.FREE_FORMAT_ADDR_ENG.toUpperCase()
                : [
                    row.ESTATE_NAME_ENG || "",
                    row.BLDG_NAME_ENG || row.BUILDING_NAME_ENG || "",
                    (pNum === "" || DUMMY_NUMBERS.includes(pNum)) ? pStr : `${pNum} ${pStr}`
                ].filter(Boolean).join(", ");

            DUMMY_NUMBERS.forEach((d) => {
                cleanAddr = cleanAddr.replace(new RegExp(`\\b${d}\\b`, "g"), " ").replace(/\s{2,}/g, " ").trim();
            });

            if (!pStr && row.FREE_FORMAT_ADDR_ENG) {
                const ex = extractStreetInfo(cleanAddr);
                if (ex) {
                    pStr = ex.name;
                    pNum = ex.num;
                }
            }

            if (cleanAddr) {
                alsPromise = fetchALSAndCSDI(cleanAddr, row, pStr, pNum, false, ctx);
            }
        }

        const settled = await Promise.allSettled([lotPromise, alsPromise]);
        if (settled.some((r) => r.status === "rejected" && !isAbortError(r.reason))) {
            hadError = true;
        }
    } catch (err) {
        if (!isAbortError(err)) {
            hadError = true;
            console.error("PRN search failed:", err);
            showToast("Failed to query the local database.");
        }
    } finally {
        fallbackClearLoading(val, { hadError, aborted: ctx.isStale() });
    }
}

async function executeADDRSearch(rawInput, isCode, ctx) {
    let hadError = false;
    try {
        await fetchALSAndCSDI(rawInput, null, "", "", isCode, ctx);
    } catch (err) {
        if (!isAbortError(err)) {
            hadError = true;
            console.error("Address search failed:", err);
            showToast("Address lookup service did not respond.");
        }
    } finally {
        fallbackClearLoading(rawInput, { hadError, aborted: ctx.isStale() });
    }
}

async function executeBDOpSearch(type, val, ctx) {
    let hadError = false;
    try {
        const propName = type === "BLDG" ? "NSEARCH1_E" : "NSEARCH2_E";
        const filterVal = type === "BLDG" ? escapeXML(val) : `'${escapeXML(val)}'`;
        const filterBD = `<Filter><PropertyIsEqualTo><PropertyName>${propName}</PropertyName><Literal>${filterVal}</Literal></PropertyIsEqualTo></Filter>`;
        const urlBD = `https://portal.csdi.gov.hk/server/services/common/bd_rcd_1631167534872_19764/MapServer/WFSServer?service=wfs&request=GetFeature&typenames=BDBIAR&outputFormat=geojson&count=1&filter=${encodeURIComponent(filterBD)}`;

        const res = await fetch(urlBD, { signal: ctx.signal });
        if (!res.ok) throw new Error(`CSDI BD HTTP ${res.status}`);
        const json = await res.json();
        if (ctx.isStale()) return;

        const row = json.features?.length > 0 ? json.features[0].properties : null;
        if (row) {
            const bdBlock = document.getElementById("bdDomainBlock");
            const noBldg = document.getElementById("noBldgDataMsg");
            if (bdBlock) bdBlock.style.display = "block";
            if (noBldg) noBldg.style.display = "none";

            const bldgId = row.NSEARCH1_E || (type === "BLDG" ? val : "");
            const opNum = row.NSEARCH2_E;
            const opDate = row.NSEARCH3_E;
            const permUse = row.NSEARCH5_E;

            if (bldgId) updateUIField("structureIdText", bldgId);
            if (opNum) updateUIField("opNoText", opNum);
            if (permUse) updateUIField("permittedUseText", permUse);
            if (opDate) {
                updateUIField("opDateText", opDate);
                const age = calculateAgeYears(opDate);
                if (age) updateUIField("ageText", age);
            }

            if (bldgId) {
                const relateFilter = `<Filter><PropertyIsEqualTo><PropertyName>BuildingStructureID</PropertyName><Literal>${escapeXML(bldgId)}</Literal></PropertyIsEqualTo></Filter>`;
                const url = `https://portal.csdi.gov.hk/server/services/common/landsd_rcd_1637211194312_35158/MapServer/WFSServer?service=wfs&request=GetFeature&typenames=BuildingRelateOPStructure&outputFormat=geojson&count=1&filter=${encodeURIComponent(relateFilter)}`;
                const relRes = await fetch(url, { signal: ctx.signal });
                if (relRes.ok) {
                    const relJson = await relRes.json();
                    if (ctx.isStale()) return;

                    let csuid = "";
                    if (relJson.features?.length > 0) {
                        for (const f of relJson.features) {
                            if (f.properties?.BuildingCSUID) {
                                csuid = f.properties.BuildingCSUID;
                                break;
                            }
                        }
                    }

                    if (csuid) {
                        updateUIField("csuidText", csuid);
                        await fetchALSAndCSDI(csuid, null, "", "", true, ctx, { preserveBD: true });
                    }
                }
            }
        }
    } catch (err) {
        if (!isAbortError(err)) {
            hadError = true;
            console.error("BD/OP search failed:", err);
            showToast("Buildings Department lookup failed.");
        }
    } finally {
        fallbackClearLoading(val, { hadError, aborted: ctx.isStale() });
    }
}

/**
 * Executes a search in the Universal Spatial Search Engine based on current mode and input.
 */
export function executeUnifiedSearch() {
    if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
    }
    const input = document.getElementById("unifiedSearchInput");
    const rawInput = input ? input.value.trim() : "";
    if (!rawInput || !databaseIsReady()) return;

    const val = rawInput.toUpperCase();
    const mode = getSearchMode();
    const detected = detectSearchMode(rawInput);
    const targetAction = mode === "AUTO" ? detected.action : mode;

    prepareUI(rawInput);
    const ctx = beginSearch();

    if (targetAction === "PRN") {
        executePRNSearch(val, ctx);
    } else if (targetAction === "ADDR") {
        executeADDRSearch(rawInput, mode === "AUTO" ? detected.isGeoCode : /^\d{10}[A-Z0-9]+$/.test(val), ctx);
    } else {
        executeBDOpSearch(targetAction, val, ctx);
    }
}
