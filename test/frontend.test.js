"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function element(tag) {
    return { tag, children: [], style: {}, appendChild(child) { this.children.push(child); } };
}
function frontend() {
    let module;
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../MMM-Kermis.js"), "utf8"), {
        Module: { register(name, definition) { assert.equal(name, "MMM-Kermis"); module = definition; } },
        document: { createElement: element, createTextNode: text => ({ text }) }
    });
    module.config = { ...module.defaults };
    module.todayIso = () => "2027-03-27";
    module.status = "ok";
    return module;
}
const item = {
    locatie: "Voorbeeld", naam: "Voorjaarskermis",
    formaat: null, van: "2027-03-27", tot: "2027-03-31",
    url: "https://kermis.nl/kermis/voorbeeld/"
};

test("originele iconen, CSS-classes, datum en countdown blijven behouden", () => {
    const mod = frontend();
    for (const [size, emoji] of [["klein", "🎪"], ["middel", "🎠"], ["groot", "🎡"]]) {
        const card = mod.createItem({ ...item, formaat: size });
        assert.equal(card.className, "kermis-item " + size);
        assert.equal(card.children[0].innerText, emoji);
        assert.equal(card.children[1].children[1].innerText, "27-03-2027 t/m 31-03-2027");
        assert.equal(card.children[2].innerText, "Vandaag!");
        const link = card.children[1].children[0].children[0];
        assert.equal(link.innerText, "Voorbeeld");
        assert.equal(link.href, item.url);
    }
});

test("onbekende grootte gebruikt grijze kaart en kaartjesicoon", () => {
    const mod = frontend();
    for (const formaat of [null, undefined, "", "kermis", "onbekend"]) {
        const card = mod.createItem({ ...item, formaat });
        assert.equal(mod.getSize({ ...item, formaat }), "onbekend");
        assert.equal(card.className, "kermis-item onbekend");
        assert.equal(card.children[0].innerText, "🎟️");
    }
    const css = fs.readFileSync(path.join(__dirname, "../MMM-Kermis.css"), "utf8");
    assert.match(css, /\.MMM-Kermis \.kermis-item\.onbekend\s*\{\s*border-left: 5px solid #9e9e9e;/);
});

test("handmatige overrides blijven werken en hebben voorrang", () => {
    const mod = frontend();
    assert.equal(mod.getSize(item), "onbekend");
    mod.config.sizeOverrides = { Voorbeeld: "groot", Voorjaarskermis: "middel", [item.url]: "klein" };
    assert.equal(mod.getSize(item), "klein");
    delete mod.config.sizeOverrides[item.url];
    assert.equal(mod.getSize(item), "middel");
    delete mod.config.sizeOverrides.Voorjaarskermis;
    assert.equal(mod.getSize(item), "groot");
});

test("showMaxItems behoudt limiet; bronvermelding blijft zichtbaar", () => {
    const mod = frontend();
    mod.config.showMaxItems = 1;
    mod.items = [{ ...item, van: "2027-03-29" }, item, { ...item, tot: "2027-03-26" }];
    const wrapper = mod.getDom();
    assert.equal(wrapper.children.length, 2);
    assert.equal(wrapper.children[0].children[2].innerText, "Vandaag!");
    assert.equal(wrapper.children[1].className, "kermis-bron");
});

test("aftelling blijft correct over zomertijdwissel", () => {
    const mod = frontend();
    assert.equal(mod.calculateDaysUntil("2027-03-29"), 2);
    assert.equal(mod.calculateDaysUntil("2027-03-26"), 0);
});

test("statusmeldingen en lege lijst", () => {
    const mod = frontend();
    mod.status = "disabled";
    assert.match(mod.getDom().children[0].innerText, /niet geactiveerd/);
    mod.status = "error";
    assert.match(mod.getDom().children[0].innerText, /niet beschikbaar/);
    mod.status = "ok"; mod.items = [];
    assert.match(mod.getDom().children[0].innerText, /Geen actuele/);
    assert.equal(mod.getDom().children[1].className, "kermis-bron");
});
