"use strict";

const NodeHelper = require("node_helper");
const path = require("node:path");
const { DiskCache, KermisService } = require("./lib/kermis-mcp");

module.exports = NodeHelper.create({
    start() {
        this.service = new KermisService({
            diskCache: new DiskCache(path.join(__dirname, "kermisdata.json"))
        });
    },

    async socketNotificationReceived(notification, payload) {
        if (notification !== "GET_KERMIS_DATA" || !payload || typeof payload.identifier !== "string") return;
        const result = await this.service.get(payload.config || {});
        this.sendSocketNotification("KERMIS_DATA", { identifier: payload.identifier, ...result });
    }
});
