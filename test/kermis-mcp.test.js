"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
    KermisService, normalizeConfig, buildQuery, parseResult, fetchKermissen, isoToday, MIN_REFRESH
} = require("../lib/kermis-mcp");

const now = Date.parse("2027-03-26T23:10:00Z");
const base = { mcpAllowed: true, place: "Helmond", radiusKm: 25, daysAhead: 30 };
const row = (changes = {}) => ({
    naam: "Voorjaarskermis", plaats: "Voorbeeldplaats", gemeente: "Voorbeeld",
    start: "2027-03-27", eind: "2027-03-31", omvang: "kermis",
    locatie: "Marktplein", url: "https://kermis.nl/kermis/voorbeeld/", ...changes
});
const envelope = (rows, extra = {}) => ({
    jsonrpc: "2.0", id: 1,
    result: { content: [{ type: "text", text: JSON.stringify({ bron: "Kermis.nl", kermissen: rows, ...extra }) }] }
});
const quiet = { warn() {} };

test("lokale datum en radiusquery; exact overeenkomend met MCP-toolschema", () => {
    assert.equal(isoToday(now), "2027-03-27");
    assert.deepEqual(buildQuery(normalizeConfig(base), now), {
        name: "kermissen_in_de_buurt",
        arguments: { plaats: "Helmond", straal_km: 25, van: "2027-03-27", tot: "2027-04-26" }
    });
});

test("exacte plaats en provincie gebruiken zoektool", () => {
    assert.equal(buildQuery(normalizeConfig({ ...base, radiusKm: null }), now).name, "kermissen_zoeken");
    const q = buildQuery(normalizeConfig({ province: "Noord-Brabant" }), now);
    assert.equal(q.name, "kermissen_zoeken");
    assert.equal(q.arguments.provincie, "Noord-Brabant");
    assert.equal(q.arguments.straal_km, undefined);
});

test("onbegrensde zoekquery en ongeldige radius/periode zijn uitgesloten", () => {
    assert.throws(() => normalizeConfig({}), /place of province/);
    assert.throws(() => normalizeConfig({ ...base, radiusKm: 51 }), /radiusKm/);
    assert.throws(() => normalizeConfig({ ...base, daysAhead: 367 }), /daysAhead/);
    assert.equal(normalizeConfig({ ...base, refreshInterval: 60000 }).refreshInterval, MIN_REFRESH);
});

test("MCP JSON-tekst wordt genormaliseerd zonder verkeerde omvang af te leiden", () => {
    const data = parseResult(envelope([row()], { afgekapt: true }), "2027-03-27");
    assert.deepEqual(data, { items: [{
        id: "https://kermis.nl/kermis/voorbeeld/",
        locatie: "Voorbeeldplaats", naam: "Voorjaarskermis",
        van: "2027-03-27", tot: "2027-03-31", formaat: null,
        voltooid: false, url: "https://kermis.nl/kermis/voorbeeld/"
    }], truncated: true });
    assert.equal(parseResult(envelope([row({ omvang: "grote kermis" })]), "2027-03-27").items[0].formaat, "groot");
});

test("deduplicatie, interne datums en links controleren; sortering op startdatum", () => {
    const first = row({ start: "2027-03-28", url: "https://kermis.nl/kermis/first/" });
    const data = parseResult(envelope([
        first, row(), first,
        row({ url: "https://kermis.nl/kermis/expired/", start: "2027-03-20", eind: "2027-03-26" }),
        row({ url: "https://fake.example/kermis/evil/" }),
        row({ url: "https://kermis.nl/kermis/invalid/", start: "2027-02-31" })
    ]), "2027-03-27");
    assert.deepEqual(data.items.map(item => item.van), ["2027-03-27", "2027-03-28"]);
});

test("lege geldige respons onderscheiden van fouten", () => {
    assert.deepEqual(parseResult(envelope([]), "2027-03-27"), { items: [], truncated: false });
    assert.throws(() => parseResult({ jsonrpc: "2.0", id: 1, error: {} }, "2027-03-27"));
    assert.throws(() => parseResult(envelope([row({ url: "javascript:alert(1)" })]), "2027-03-27"));
    assert.throws(() => parseResult({ jsonrpc: "2.0", id: 1, result: { isError: true } }, "2027-03-27"));
});

test("HTTP JSON-RPC POST met vast endpoint en veilige transportopties", async () => {
    const result = await fetchKermissen(normalizeConfig(base), { now, fetchImpl: async (url, opts) => {
        assert.equal(url, "https://kermis.nl/mcp");
        assert.equal(opts.method, "POST");
        assert.equal(opts.redirect, "error");
        assert.equal(opts.headers["MCP-Protocol-Version"], "2025-03-26");
        assert.ok(opts.signal instanceof AbortSignal);
        const body = JSON.parse(opts.body);
        assert.equal(body.method, "tools/call");
        assert.deepEqual(body.params, buildQuery(normalizeConfig(base), now));
        return new Response(JSON.stringify(envelope([row()])), { headers: { "content-type": "application/json" } });
    }});
    assert.equal(result.items.length, 1);
});

test("HTTP 429 leest Retry-After", async () => {
    await assert.rejects(fetchKermissen(normalizeConfig(base), { now, fetchImpl: async () =>
        new Response("limited", { status: 429, headers: { "retry-after": "7200" } })
    }), error => error.retryAfter === 7200000);
});

test("geen API-verzoek zolang toestemming of zoekgebied ontbreekt", async () => {
    let calls = 0;
    const service = new KermisService({ fetcher: async () => { calls++; }, logger: quiet });
    assert.equal((await service.get({ ...base, mcpAllowed: false })).status, "disabled");
    assert.equal((await service.get({ mcpAllowed: true })).status, "config");
    assert.equal(calls, 0);
});

test("cache deelt gelijktijdige verzoeken en dwingt minimuminterval af", async () => {
    let calls = 0, clock = now;
    const service = new KermisService({ fetcher: async () => {
        calls++;
        return parseResult(envelope([row()]), isoToday(clock));
    }, clock: () => clock, logger: quiet });
    const config = { ...base, refreshInterval: 60000 };
    const [a, b] = await Promise.all([service.get(config), service.get(config)]);
    assert.equal(a.status, "ok"); assert.deepEqual(a, b); assert.equal(calls, 1);
    clock += 60000;
    await service.get(config); assert.equal(calls, 1);
    clock = now + MIN_REFRESH;
    await service.get(config); assert.equal(calls, 2);
});

test("storingen houden cache vast, respecteren Retry-After en wissen oude resultaten", async () => {
    let calls = 0, clock = now;
    const service = new KermisService({ fetcher: async () => {
        calls++;
        if (calls > 1) throw Object.assign(new Error("429"), { retryAfter: 2 * 3600000 });
        return parseResult(envelope([row({ eind: "2027-04-05" })]), isoToday(clock));
    }, clock: () => clock, logger: quiet });
    const config = { ...base, refreshInterval: 60000 };
    assert.equal((await service.get(config)).status, "ok");
    clock += MIN_REFRESH;
    assert.equal((await service.get(config)).status, "stale");
    assert.equal((await service.get(config)).items.length, 1);
    clock += 3600000;
    await service.get(config);
    assert.equal(calls, 2);
    clock = now + 49 * 3600000;
    assert.equal((await service.get(config)).status, "error");
});

test("verlopen kermissen worden ook bij een gecachet resultaat gefilterd", async () => {
    let clock = now;
    const service = new KermisService({ fetcher: async () =>
        parseResult(envelope([row({ eind: "2027-03-27" })]), "2027-03-27"),
        clock: () => clock, logger: quiet });
    assert.equal((await service.get(base)).items.length, 1);
    clock += 24 * 3600000;
    assert.equal((await service.get(base)).items.length, 0);
});
