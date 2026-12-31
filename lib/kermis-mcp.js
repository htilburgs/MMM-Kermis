"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const ENDPOINT = "https://kermis.nl/mcp";
const PROTOCOL = "2025-03-26";
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const MIN_REFRESH = 6 * HOUR;
const DEFAULT_REFRESH = 12 * HOUR;
const DEFAULT_RETRY = HOUR;
const MAX_STALE = 48 * HOUR;
const MAX_BODY = 256 * 1024;
const MAX_QUERIES = 8;

function isoToday(now = Date.now()) {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(now);
    const get = type => parts.find(part => part.type === type).value;
    return get("year") + "-" + get("month") + "-" + get("day");
}

function validDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const time = Date.parse(value + "T00:00:00Z");
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function normalizeConfig(config = {}) {
    const place = typeof config.place === "string" ? config.place.trim() : "";
    const province = typeof config.province === "string" ? config.province.trim() : "";
    const radiusKm = config.radiusKm === undefined ? 25 : config.radiusKm;
    const daysAhead = config.daysAhead === undefined ? 90 : config.daysAhead;
    const refresh = Number(config.refreshInterval);
    const refreshInterval = Number.isFinite(refresh) && refresh > 0
        ? Math.max(MIN_REFRESH, refresh) : DEFAULT_REFRESH;

    if (!place && !province) throw new Error("Stel place of province in.");
    if (place.length > 80 || province.length > 40) throw new Error("Plaats/provincie is te lang.");
    if (radiusKm !== null && (!Number.isFinite(radiusKm) || radiusKm < 1 || radiusKm > 50)) {
        throw new Error("radiusKm moet 1–50 of null zijn.");
    }
    if (!Number.isInteger(daysAhead) || daysAhead < 1 || daysAhead > 366) {
        throw new Error("daysAhead moet een geheel getal van 1–366 zijn.");
    }
    // Provincie is een zoekfilter, geen middelpunt voor een straal.
    const nearby = Boolean(place && !province && radiusKm !== null);
    return { place, province, radiusKm: nearby ? radiusKm : null, daysAhead, refreshInterval, nearby };
}

function buildQuery(settings, now = Date.now()) {
    const van = isoToday(now);
    const tot = new Date(Date.parse(van + "T00:00:00Z") + settings.daysAhead * DAY).toISOString().slice(0, 10);
    const args = { van, tot };
    if (settings.place) args.plaats = settings.place;
    if (settings.nearby) {
        args.straal_km = settings.radiusKm;
        return { name: "kermissen_in_de_buurt", arguments: args };
    }
    if (settings.province) args.provincie = settings.province;
    return { name: "kermissen_zoeken", arguments: args };
}

function safeUrl(value) {
    try {
        const url = new URL(value);
        if (url.protocol === "https:" && url.hostname === "kermis.nl" && !url.port &&
            !url.username && !url.password && /^\/kermis\/[^/]+\/?$/.test(url.pathname)) {
            return url.href;
        }
    } catch { /* Ongeldige URL. */ }
    return null;
}

function normalizeSize(value) {
    const size = String(value || "").trim().toLowerCase();
    if (["klein", "kleine kermis"].includes(size)) return "klein";
    if (["middel", "middelgroot", "middelgrote kermis"].includes(size)) return "middel";
    if (["groot", "grote kermis"].includes(size)) return "groot";
    return null;
}

function parseResult(response, today) {
    if (!response || response.jsonrpc !== "2.0" || response.id !== 1 || response.error || !response.result || response.result.isError) {
        throw new Error("Kermis.nl gaf een MCP-fout terug.");
    }
    const result = response.result;
    let data = result.structuredContent;
    if (!data || !Array.isArray(data.kermissen)) {
        const content = Array.isArray(result.content) && result.content.find(part => part.type === "text");
        if (!content || typeof content.text !== "string") throw new Error("MCP-antwoord bevat geen gegevens.");
        data = JSON.parse(content.text);
    }
    if (!data || !Array.isArray(data.kermissen)) throw new Error("Onbekend formaat van MCP-antwoord.");
    const found = new Map();
    let validCount = 0;
    for (const item of data.kermissen.slice(0, 25)) {
        if (!item || typeof item !== "object") continue;
        const locatie = (typeof item.plaats === "string" && item.plaats.trim()) ||
            (typeof item.naam === "string" && item.naam.trim());
        const url = safeUrl(item.url);
        if (!locatie || !url || !validDate(item.start) || !validDate(item.eind) || item.start > item.eind) continue;
        validCount++;
        if (item.eind < today) continue;
        found.set(url, {
            id: url,
            locatie,
            naam: typeof item.naam === "string" ? item.naam.trim() : "",
            van: item.start,
            tot: item.eind,
            formaat: normalizeSize(item.omvang),
            voltooid: false,
            url
        });
    }
    if (data.kermissen.length && !validCount) throw new Error("Geen geldige kermisrecords in MCP-antwoord.");
    const items = [...found.values()].sort((a, b) => a.van.localeCompare(b.van) || a.locatie.localeCompare(b.locatie, "nl"));
    return { items, truncated: data.afgekapt === true || data.kermissen.length > 25 };
}

function retryAfterMs(value, now) {
    if (!value) return 0;
    if (/^\d+$/.test(value)) return Number(value) * 1000;
    const time = Date.parse(value);
    return Number.isFinite(time) ? Math.max(0, time - now) : 0;
}

async function readJson(response) {
    const reader = response.body.getReader();
    const parts = [];
    let length = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.byteLength;
            if (length > MAX_BODY) {
                await reader.cancel();
                throw new Error("MCP-antwoord is te groot.");
            }
            parts.push(Buffer.from(value));
        }
    } finally {
        reader.releaseLock();
    }
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

async function fetchKermissen(settings, { fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
    const response = await fetchImpl(ENDPOINT, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            "MCP-Protocol-Version": PROTOCOL
        },
        redirect: "error",
        signal: AbortSignal.timeout(20000),
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: buildQuery(settings, now) })
    });
    if (!response.ok) {
        const error = new Error("Kermis.nl HTTP " + response.status);
        error.retryAfter = retryAfterMs(response.headers.get("retry-after"), now);
        if (response.body) await response.body.cancel().catch(() => {});
        throw error;
    }
    if (!response.headers.get("content-type")?.toLowerCase().includes("application/json") || !response.body) {
        if (response.body) await response.body.cancel().catch(() => {});
        throw new Error("Kermis.nl gaf geen JSON-antwoord terug.");
    }
    return parseResult(await readJson(response), isoToday(now));
}

// Alleen het laatste regionale resultaat; geen historie of verzameling per regio.
const CACHE_VERSION = 1;

class DiskCache {
    constructor(file, logger = console) {
        this.file = file;
        this.logger = logger;
    }

    readFile() {
        let stat;
        try { stat = fs.lstatSync(this.file); }
        catch (error) {
            if (error.code === "ENOENT") return null;
            throw error;
        }
        if (!stat.isFile()) throw new Error("kermisdata.json is geen regulier bestand.");
        // Lees te grote of beschadigde bestanden niet in het geheugen.
        if (stat.size > MAX_BODY) return { document: null };
        try {
            return { document: JSON.parse(fs.readFileSync(this.file, "utf8")) };
        } catch (error) {
            if (error instanceof SyntaxError) return { document: null };
            throw error;
        }
    }

    isCache(document) {
        return Boolean(document && document.schemaVersion === CACHE_VERSION &&
            document.source === "Kermis.nl" && document.query &&
            typeof document.query === "object" && Array.isArray(document.items) &&
            typeof document.fetchedAt === "string" &&
            Number.isFinite(Date.parse(document.fetchedAt)));
    }

    read(key, now) {
        const existing = this.readFile();
        if (!existing) return null;
        const document = existing.document;
        if (!this.isCache(document) || JSON.stringify(document.query) !== key) return null;
        const updated = Date.parse(document.fetchedAt);
        if (updated > now || now - updated > MAX_STALE || document.items.length > 25) return null;
        // De schijfcache doorloopt dezelfde datum- en URL-validatie als de API.
        const items = document.items.map(item => ({
            naam: item?.naam, plaats: item?.locatie, start: item?.van,
            eind: item?.tot, omvang: item?.formaat, url: item?.url
        }));
        const snapshot = parseResult({
            jsonrpc: "2.0", id: 1,
            result: { structuredContent: { kermissen: items, afgekapt: document.truncated === true } }
        }, isoToday(now));
        return { snapshot, updated };
    }

    write(key, updated, snapshot) {
        const existing = this.readFile();
        if (existing && !this.isCache(existing.document)) {
            // Oud handmatig bestand of onverwacht formaat: eerst een unieke kopie.
            const backup = this.file + ".backup-" + randomUUID() + ".bak";
            fs.copyFileSync(this.file, backup, fs.constants.COPYFILE_EXCL);
            this.logger.warn("[MMM-Kermis] Bestaand gegevensbestand bewaard als " + path.basename(backup));
        }
        const data = {
            schemaVersion: CACHE_VERSION,
            source: "Kermis.nl",
            fetchedAt: new Date(updated).toISOString(),
            query: JSON.parse(key),
            truncated: snapshot.truncated === true,
            items: snapshot.items
        };
        // Atomaire vervanging: een mislukte schrijfactie beschadigt de vorige cache niet.
        const temporary = this.file + "." + randomUUID() + ".tmp";
        let created = false;
        try {
            const fd = fs.openSync(temporary, "wx", 0o600);
            created = true;
            try {
                fs.writeFileSync(fd, JSON.stringify(data, null, 2) + "\n", "utf8");
                fs.fsyncSync(fd);
            } finally { fs.closeSync(fd); }
            fs.renameSync(temporary, this.file);
            created = false;
        } finally {
            if (created) fs.rmSync(temporary, { force: true });
        }
    }
}

class KermisService {
    constructor({ fetcher = fetchKermissen, clock = Date.now, logger = console, diskCache = null } = {}) {
        this.fetcher = fetcher;
        this.clock = clock;
        this.logger = logger;
        this.diskCache = diskCache;
        this.cache = new Map();
        this.blockedUntil = 0;
    }

    async get(config = {}) {
        if (config.mcpAllowed !== true) return { status: "disabled", items: [] };
        let settings;
        try {
            settings = normalizeConfig(config);
        } catch (error) {
            return { status: "config", items: [], message: error.message };
        }
        const { refreshInterval, ...query } = settings;
        const key = JSON.stringify(query);
        let entry = this.cache.get(key);
        if (!entry) {
            if (this.cache.size >= MAX_QUERIES) return { status: "config", items: [], message: "Te veel verschillende zoekgebieden. Herstart MagicMirror." };
            entry = {
                snapshot: null, updated: null, lastAttempt: null, nextRetry: 0,
                pending: null, failed: false, diskChecked: false, lastWriteAttempt: null
            };
            this.cache.set(key, entry);
        }
        const now = this.clock();
        const persist = config.persistCache === true && this.diskCache !== null;
        if (persist && !entry.diskChecked) {
            entry.diskChecked = true;
            if (!entry.snapshot && !entry.pending) {
                try {
                    const saved = this.diskCache.read(key, now);
                    if (saved) {
                        entry.snapshot = saved.snapshot;
                        entry.updated = saved.updated;
                        entry.lastAttempt = saved.updated;
                        entry.lastWriteAttempt = saved.updated;
                    }
                } catch (error) {
                    this.logger.warn("[MMM-Kermis] Bestandscache lezen mislukt: " + error.message);
                }
            }
        }
        if (entry.pending) {
            const result = await entry.pending;
            if (persist) this.saveSnapshot(key, entry);
            return result;
        }
        if (now < this.blockedUntil || now < entry.nextRetry ||
            (!entry.failed && entry.lastAttempt !== null && now - entry.lastAttempt < refreshInterval)) {
            if (persist) this.saveSnapshot(key, entry);
            return this.view(entry, now);
        }

        entry.lastAttempt = now;
        entry.pending = (async () => {
            try {
                entry.snapshot = await this.fetcher(settings, { now });
                entry.updated = this.clock();
                entry.failed = false;
                entry.nextRetry = 0;
            } catch (error) {
                entry.failed = true;
                entry.nextRetry = this.clock() + Math.max(DEFAULT_RETRY, Number(error.retryAfter) || 0);
                if (error.retryAfter) this.blockedUntil = Math.max(this.blockedUntil, entry.nextRetry);
                this.logger.warn("[MMM-Kermis] Ophalen mislukt: " + error.message);
            }
            return this.view(entry, this.clock());
        })();
        try {
            const result = await entry.pending;
            if (persist) this.saveSnapshot(key, entry);
            return result;
        } finally { entry.pending = null; }
    }

    saveSnapshot(key, entry) {
        if (!entry.snapshot || entry.failed || entry.lastWriteAttempt === entry.updated) return;
        // Geen herhaalde schrijfpogingen bij iedere minuut-tik na een I/O-fout.
        entry.lastWriteAttempt = entry.updated;
        try {
            this.diskCache.write(key, entry.updated, entry.snapshot);
        } catch (error) {
            this.logger.warn("[MMM-Kermis] Bestandscache opslaan mislukt: " + error.message);
        }
    }

    view(entry, now) {
        if (!entry.snapshot || (entry.failed && now - entry.updated > MAX_STALE)) return { status: "error", items: [] };
        return {
            status: entry.failed ? "stale" : "ok",
            items: entry.snapshot.items.filter(item => item.tot >= isoToday(now)),
            truncated: entry.snapshot.truncated
        };
    }
}

module.exports = { DiskCache, KermisService, normalizeConfig, buildQuery, parseResult, fetchKermissen, isoToday, MIN_REFRESH, DEFAULT_REFRESH };
