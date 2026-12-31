Module.register("MMM-Kermis", {

    defaults: {
        refreshInterval: 12 * 60 * 60 * 1000, // API: minimaal 6 uur
        showMaxItems: null,
        mcpAllowed: false, // Pas true na toestemming van Kermis.nl
        persistCache: false, // Pas true na toestemming voor lokale opslag
        place: "",
        province: "",
        radiusKm: 25, // null = alleen de opgegeven plaats
        daysAhead: 90,
        sizeOverrides: {} // plaatsnaam, evenementnaam of kermis-URL: klein/middel/groot
    },

    getStyles() {
        return ["MMM-Kermis.css"];
    },

    start() {
        this.items = [];
        this.status = "loading";
        this.truncated = false;
        this.requestData();
        // De helper bewaakt het API-interval. De minuut-tik werkt de afteller bij.
        this.kermisTimer = setInterval(() => {
            this.requestData();
        }, 60 * 1000);
    },

    requestData() {
        this.sendSocketNotification("GET_KERMIS_DATA", {
            identifier: this.identifier,
            config: this.config
        });
    },

    socketNotificationReceived(notification, payload) {
        if (notification === "KERMIS_DATA" && payload && payload.identifier === this.identifier) {
            this.items = payload.items || [];
            this.status = payload.status;
            this.message = payload.message;
            this.truncated = payload.truncated === true;
            this.updateDom();
        }
    },

    todayIso() {
        const parts = new Intl.DateTimeFormat("en-CA", {
            timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit"
        }).formatToParts(new Date());
        const get = type => parts.find(part => part.type === type).value;
        return get("year") + "-" + get("month") + "-" + get("day");
    },

    emptyStatus(wrapper, text) {
        const element = document.createElement("div");
        element.className = "kermis-leeg";
        element.innerText = text;
        wrapper.appendChild(element);
    },

    appendSource(wrapper) {
        const source = document.createElement("div");
        source.className = "kermis-bron";
        const link = document.createElement("a");
        link.href = "https://kermis.nl/";
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.innerText = "Kermis.nl";
        source.appendChild(document.createTextNode("Bron: "));
        source.appendChild(link);
        source.appendChild(document.createTextNode(" · Controleer actuele datums op Kermis.nl."));
        if (this.truncated) source.appendChild(document.createTextNode(" Max. 25 resultaten van de bron."));
        if (this.status === "stale") source.appendChild(document.createTextNode(" · Laatst opgehaalde gegevens."));
        wrapper.appendChild(source);
    },

    getSize(item) {
        const overrides = this.config.sizeOverrides || {};
        for (const key of [item.url, item.naam, item.locatie]) {
            if (typeof key === "string" && Object.prototype.hasOwnProperty.call(overrides, key) &&
                ["klein", "middel", "groot"].includes(overrides[key])) return overrides[key];
        }
        return ["klein", "middel", "groot"].includes(item.formaat) ? item.formaat : "onbekend";
    },

    getDom() {
        const wrapper = document.createElement("div");
        wrapper.className = "kermis-wrapper";

        const messages = {
            loading: "Kermissen ophalen…",
            disabled: "Automatisch ophalen nog niet geactiveerd",
            config: this.message || "Controleer de configuratie",
            error: "Kermisgegevens tijdelijk niet beschikbaar"
        };
        if (messages[this.status]) {
            this.emptyStatus(wrapper, messages[this.status]);
            return wrapper;
        }

        const vandaag = this.todayIso();
        let zichtbaar = this.items
            .filter(item => !item.voltooid && item.tot >= vandaag)
            .sort((a, b) => a.van.localeCompare(b.van));

        // Limiteer aantal items als showMaxItems is ingesteld
        if (this.config.showMaxItems && zichtbaar.length > this.config.showMaxItems) {
            zichtbaar = zichtbaar.slice(0, this.config.showMaxItems);
        }

        if (!zichtbaar.length) {
            this.emptyStatus(wrapper, "Geen actuele kermissen");
            this.appendSource(wrapper);
            return wrapper;
        }

        zichtbaar.forEach(item => {
            wrapper.appendChild(this.createItem(item));
        });

        this.appendSource(wrapper);
        return wrapper;
    },

    createItem(item) {
        const container = document.createElement("div");
        const formaat = this.getSize(item);
        container.className = `kermis-item ${formaat}`;
        container.style.display = "flex";
        container.style.alignItems = "center";
        container.style.justifyContent = "space-between";
        container.style.gap = "12px";

        const icoonMap = {
            klein: "🎪",
            middel: "🎠",
            groot: "🎡",
            onbekend: "🎟️"
        };

        const icoon = document.createElement("span");
        icoon.className = "kermis-icoon";
        icoon.innerText = icoonMap[formaat] || icoonMap.onbekend;

        const tekst = document.createElement("div");
        tekst.style.display = "flex";
        tekst.style.flexDirection = "column";

        const titel = document.createElement("strong");
        const link = document.createElement("a");
        link.className = "kermis-link";
        link.href = item.url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.title = item.naam || item.locatie;
        link.innerText = item.locatie;
        titel.appendChild(link);

        const datum = document.createElement("div");
        datum.className = "kermis-datum";
        datum.innerText = `${this.formatDate(item.van)} t/m ${this.formatDate(item.tot)}`;

        tekst.appendChild(titel);
        tekst.appendChild(datum);

        const aftel = document.createElement("div");
        aftel.className = "kermis-aftel";
        const dagen = this.calculateDaysUntil(item.van);
        aftel.innerText = dagen === 0 ? "Vandaag!" : `Nog ${dagen} dagen`;

        container.appendChild(icoon);
        container.appendChild(tekst);
        container.appendChild(aftel);

        return container;
    },

    calculateDaysUntil(dateString) {
        const start = Date.parse(dateString + "T00:00:00Z");
        const today = Date.parse(this.todayIso() + "T00:00:00Z");
        return Math.max(0, (start - today) / (1000 * 60 * 60 * 24));
    },

    formatDate(dateString) {
        const [year, month, day] = dateString.split("-");
        return day + "-" + month + "-" + year;
    }

});
