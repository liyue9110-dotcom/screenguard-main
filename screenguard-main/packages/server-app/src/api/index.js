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
const updateRoutes = require("./update.routes");
const diagnosticRoutes = require("./diagnostic.routes");
const { requireAdminAuth, requireClientOrAdmin } = require("../middleware/auth.middleware");
const appVersion = require("../../package.json").version;

module.exports = function createApiRouter(mediaRelay, streamController) {
  const router = express.Router();
  const streamRoutes = streamRoutesFactory(mediaRelay, streamController);
  const monitorRoutes = monitorRoutesFactory(mediaRelay);
  const clientAccessRoutes = clientAccessRoutesFactory(mediaRelay);

  router.get("/health", (_req, res) => res.json({
    ok: true,
    version: appVersion,
    stream: mediaRelay.getStatus()
  }));
  router.use("/nda-policy", ndaPolicyRoutes);
  router.use("/updates", updateRoutes);
  router.use("/diagnostics", diagnosticRoutes);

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
