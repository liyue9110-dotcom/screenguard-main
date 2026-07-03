const express = require("express");
const asyncHandler = require("../utils/async-handler");
const {
  getAccessState,
  getLocalIpv4List,
  updateAccessState
} = require("../services/client-access.service");

module.exports = function createClientAccessRoutes(mediaRelay) {
  const router = express.Router();

router.get(
  "/",
  asyncHandler(async (_req, res) => {
    res.json({
      ...getAccessState(),
      serverIps: getLocalIpv4List()
    });
  })
);

router.put(
  "/",
  asyncHandler(async (req, res) => {
    const state = {
      ...updateAccessState({
        allowedIps: req.body?.allowedIps,
        persist: req.body?.persist !== false
      }),
      serverIps: getLocalIpv4List()
    };
    if (mediaRelay && typeof mediaRelay.dropViewers === "function") {
      mediaRelay.dropViewers("client-access-updated");
    }
    res.json(state);
  })
);

  return router;
};
