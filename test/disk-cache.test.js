"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { DiskCache, KermisService, MIN_REFRESH } = require("../lib/kermis-mcp");

const HOUR = 3600000;
const start = Date.parse("2027-03-26T23:10:00Z");
const base = {
    mcpAllowed: true, persistCache: true, place: "Helmond", radiusKm: 25,
    daysAhead: 30, refreshInterval: MIN_REFRESH
};
const silent = { warn() {} };
const snapshot = {
    truncated: false,
    items: [{
        id: "https://kermis.nl/kermis/voorbeeld/",
        locatie: "Voorbeeldplaats", naam: "Voorjaarskermis", formaat: "klein",
        van: "2027-03-27", tot: "2027-04-04", voltooid: false,
        url: "https://kermis.nl/kermis/voorbeeld/"
    }]
};

function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mmm-kermis-test-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, "kermisdata.json");
    let time = start, calls = 0;
    const disk = new DiskCache(file, silent);
    function makeService(fetcher = async () => snapshot) {
        return new KermisService({
            diskCache: disk, clock: () => time, logger: silent,
            fetcher: async (...args) => { calls++; return fetcher(...args); }
        });
    }
    return {
        dir, file, disk, makeService,
        advance(hours) { time += hours * HOUR; },
        calls: () => calls,
        read: () => JSON.parse(fs.readFileSync(file, "utf8"))
    };
}

test("opslag vereist zowel mcpAllowed als persistCache", async t => {
    const f = fixture(t);
    const svc = f.makeService();
    assert.equal((await svc.get({ ...base, mcpAllowed: false })).status, "disabled");
    assert.equal(f.calls(), 0);
    assert.equal((await svc.get({ ...base, persistCache: false })).status, "ok");
    assert.equal(fs.existsSync(f.file), false);
    await svc.get(base);
    assert.equal(f.calls(), 1);
    assert.equal(f.read().items.length, 1);
});

test("vers resultaat wordt opgeslagen en bij herstart hergebruikt", async t => {
    const f = fixture(t);
    const svc = f.makeService();
    assert.equal((await svc.get(base)).status, "ok");
    assert.equal(f.read().source, "Kermis.nl");
    assert.equal(f.read().fetchedAt, new Date(start).toISOString());
    assert.equal(f.read().query.place, "Helmond");
    assert.deepEqual(f.read().items, snapshot.items);
    f.advance(1);
    const second = f.makeService(() => { throw new Error("mag niet ophalen"); });
    assert.deepEqual((await second.get(base)).items, snapshot.items);
    assert.equal(f.calls(), 1);
});

test("oude handmatige JSON wordt eenmalig veilig geback-upt", async t => {
    const f = fixture(t);
    const original = JSON.stringify([{ locatie: "Mijn handmatige kermis", van: "2027-06-01" }]);
    fs.writeFileSync(f.file, original);
    const svc = f.makeService();
    await svc.get(base);
    const backups = fs.readdirSync(f.dir).filter(v => v.endsWith(".bak"));
    assert.equal(backups.length, 1);
    assert.equal(fs.readFileSync(path.join(f.dir, backups[0]), "utf8"), original);
    f.advance(6);
    await svc.get(base);
    assert.equal(fs.readdirSync(f.dir).filter(v => v.endsWith(".bak")).length, 1);
    assert.equal(f.read().fetchedAt, new Date(start + 6 * HOUR).toISOString());
    assert.equal(fs.readdirSync(f.dir).some(v => v.endsWith(".tmp")), false);
});

test("netwerkfout na herstart laat eerder resultaat bruikbaar en bestand ongewijzigd", async t => {
    const f = fixture(t);
    await f.makeService().get(base);
    const content = fs.readFileSync(f.file, "utf8");
    f.advance(7);
    const svc = f.makeService(async () => { throw new Error("offline"); });
    const data = await svc.get(base);
    assert.equal(data.status, "stale");
    assert.equal(data.items.length, 1);
    assert.equal(fs.readFileSync(f.file, "utf8"), content);
    f.advance(42);
    assert.equal((await svc.get(base)).status, "error");
    assert.equal(fs.readFileSync(f.file, "utf8"), content);
});

test("cache ouder dan 48 uur of met andere regio wordt niet gebruikt", async t => {
    const f = fixture(t);
    await f.makeService().get(base);
    const failing = () => { throw new Error("offline"); };
    f.advance(1);
    assert.equal((await f.makeService(failing).get({ ...base, place: "Breda" })).status, "error");
    f.advance(48);
    assert.equal((await f.makeService(failing).get(base)).status, "error");
});

test("cache uitschakelen leest of overschrijft bestaand bestand niet", async t => {
    const f = fixture(t);
    await f.makeService().get(base);
    const saved = fs.readFileSync(f.file, "utf8");
    const result = await f.makeService(() => { throw new Error("offline"); })
        .get({ ...base, persistCache: false });
    assert.equal(result.status, "error");
    assert.equal(fs.readFileSync(f.file, "utf8"), saved);
});

test("beschadigde cache wordt bij succes vervangen, met backup", async t => {
    const f = fixture(t);
    fs.writeFileSync(f.file, "{onvolledig");
    assert.equal((await f.makeService().get(base)).status, "ok");
    assert.deepEqual(f.read().items, snapshot.items);
    const backup = fs.readdirSync(f.dir).find(v => v.endsWith(".bak"));
    assert.ok(backup);
    assert.equal(fs.readFileSync(path.join(f.dir, backup), "utf8"), "{onvolledig");
});

test("een schrijffout blokkeert de normale weergave niet", async t => {
    const f = fixture(t);
    // Een map in plaats van een bestand veroorzaakt een veilige I/O-fout.
    fs.mkdirSync(f.file);
    assert.equal((await f.makeService().get(base)).status, "ok");
    assert.ok(fs.statSync(f.file).isDirectory());
});

test("meerdere zoekgebieden houden geen schijfhistorie bij", async t => {
    const f = fixture(t);
    const svc = f.makeService();
    await svc.get(base);
    f.advance(1);
    await svc.get({ ...base, place: "Breda" });
    assert.equal(f.read().query.place, "Breda");
    assert.deepEqual(fs.readdirSync(f.dir), ["kermisdata.json"]);
    await svc.get(base);
    assert.equal(f.read().query.place, "Breda"); // oude RAM-cache overschrijft de nieuwere niet
});

test("verlopen kermis blijft bij herstart onzichtbaar binnen geldige cache", async t => {
    const f = fixture(t);
    const short = { ...snapshot, items: [{ ...snapshot.items[0], tot: "2027-03-27" }] };
    await f.makeService(async () => short).get({ ...base, refreshInterval: 48 * HOUR });
    f.advance(25);
    const result = await f.makeService(() => { throw new Error("mag niet ophalen"); })
        .get({ ...base, refreshInterval: 48 * HOUR });
    assert.equal(result.status, "ok");
    assert.deepEqual(result.items, []);
    assert.equal(f.calls(), 1);
});
