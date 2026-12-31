"use strict";

const NodeHelper = require("node_helper");
const { KermisService } = require("./lib/kermis-mcp");

module.exports = NodeHelper.create({
    start() {
        this.service = new KermisService();
    },

    async socketNotificationReceived(notification, payload) {
        if (notification !== "GET_KERMIS_DATA" || !payload || typeof payload.identifier !== "string") return;
        const result = await this.service.get(payload.config || {});
        this.sendSocketNotification("KERMIS_DATA", { identifier: payload.identifier, ...result });
    }
});
