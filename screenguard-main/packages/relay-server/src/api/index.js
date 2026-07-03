const express = require("express");
const authRoutes = require("./auth.routes");
const customerRoutes = require("./customer.routes");
const licenseRoutes = require("./license.routes");
const channelRoutesFactory = require("./channel.routes");
const sessionRoutes = require("./session.routes");
const securityRoutes = require("./security.routes");
const {
  requireAdminAuth,
  requireClientOrAdmin
} = require("../middleware/auth.middleware");

module.exports = function createApiRouter(mediaRelay) {
  const router = express.Router();

  router.get("/health", (_req, res) => res.json({ ok: true }));

  router.use("/auth", authRoutes);
  router.use("/customers", requireAdminAuth, customerRoutes);
  router.use("/licenses", requireAdminAuth, licenseRoutes);

  const channelRoutes = channelRoutesFactory(mediaRelay);
  router.use("/channels", requireClientOrAdmin, channelRoutes);

  router.use(
    "/sessions",
    requireClientOrAdmin,
    (req, res, next) => {
      if (req.admin && req.method !== "GET") {
        return res.status(403).json({ message: "Admin cannot create/close client session directly" });
      }
      return next();
    },
    sessionRoutes
  );

  router.use("/security", requireClientOrAdmin, securityRoutes);

  return router;
};
