const express = require("express");
const authRoutes = require("./auth.routes");
const customerRoutes = require("./customer.routes");
const licenseRoutes = require("./license.routes");
const sessionRoutes = require("./session.routes");
const securityRoutes = require("./security.routes");
const ndaPolicyRoutes = require("./nda-policy.routes");
const clientAccessRoutesFactory = require("./client-access.routes");
const streamRoutesFactory = require("./stream.routes");
const monitorRoutesFactory = require("./monitor.routes");
const { requireAdminAuth, requireClientOrAdmin } = require("../middleware/auth.middleware");

module.exports = function createApiRouter(mediaRelay, streamController) {
  const router = express.Router();
  const streamRoutes = streamRoutesFactory(mediaRelay, streamController);
  const monitorRoutes = monitorRoutesFactory(mediaRelay);
  const clientAccessRoutes = clientAccessRoutesFactory(mediaRelay);

  router.get("/health", (_req, res) => res.json({ ok: true, version: "2.0.0" }));
  router.use("/nda-policy", ndaPolicyRoutes);

  router.use("/auth", authRoutes);
  router.use("/licenses", requireAdminAuth, licenseRoutes);
  router.use("/client-access", requireAdminAuth, clientAccessRoutes);
  router.use("/customers", requireAdminAuth, customerRoutes);
  router.use("/sessions", requireClientOrAdmin, sessionRoutes);
  router.use("/security", requireClientOrAdmin, securityRoutes);
  router.use("/stream", requireClientOrAdmin, streamRoutes);
  router.use("/monitor", requireAdminAuth, monitorRoutes);

  return router;
};
