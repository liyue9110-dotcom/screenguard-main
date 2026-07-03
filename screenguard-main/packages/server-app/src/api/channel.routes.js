const express = require("express");
const { Channel } = require("../models");
const asyncHandler = require("../utils/async-handler");

function toStringArray(list) {
  return Array.isArray(list) ? list.map(String) : [];
}

function getUserChannelIds(user) {
  return toStringArray(user?.channels || []);
}

function parseChannelIds(value) {
  if (Array.isArray(value)) return value.map((id) => Number(id));
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map((id) => Number(id)) : [];
    } catch (_error) {
      return [];
    }
  }
  return [];
}

module.exports = (mediaRelay) => {
  const router = express.Router();

  router.get(
    "/",
    asyncHandler(async (req, res) => {
      const allRows = await Channel.findAll({ order: [["id", "ASC"]] });
      if (req.admin) return res.json(allRows);

      const allowed = new Set(getUserChannelIds(req.user));
      const filtered = allRows.filter((row) => allowed.has(String(row.id)));
      return res.json(filtered);
    })
  );

  router.post(
    "/",
    asyncHandler(async (req, res) => {
      if (!req.admin) return res.status(403).json({ message: "Admin authorization required" });
      const row = await Channel.create(req.body || {});
      return res.status(201).json(row);
    })
  );

  router.put(
    "/:id",
    asyncHandler(async (req, res) => {
      if (!req.admin) return res.status(403).json({ message: "Admin authorization required" });
      const row = await Channel.findByPk(req.params.id);
      if (!row) return res.status(404).json({ message: "Channel not found" });
      await row.update(req.body || {});
      return res.json(row);
    })
  );

  router.get(
    "/status",
    asyncHandler(async (req, res) => {
      const statuses = mediaRelay.getActiveChannels();
      if (req.admin) return res.json(statuses);

      const allowed = new Set(getUserChannelIds(req.user));
      return res.json(statuses.filter((item) => allowed.has(String(item.channelId))));
    })
  );

  router.get(
    "/:id/stream-url",
    asyncHandler(async (req, res) => {
      const row = await Channel.findByPk(req.params.id);
      if (!row) return res.status(404).json({ message: "Channel not found" });

      if (!req.admin) {
        const allowed = new Set(getUserChannelIds(req.user));
        if (!allowed.has(String(row.id))) {
          return res.status(403).json({ message: "No permission for this channel" });
        }
      }

      const channelIds = req.admin ? parseChannelIds(req.query.channels) : parseChannelIds(req.user.channels);
      const channelAllowed = channelIds.length === 0 || channelIds.includes(Number(row.id));
      if (!channelAllowed) {
        return res.status(403).json({ message: "No permission for this channel" });
      }

      return res.json({
        channel_id: row.id,
        name: row.name,
        status: row.status
      });
    })
  );

  return router;
};
