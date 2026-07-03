const express = require("express");
const cors = require("cors");
const morgan = require("morgan");
const fs = require("fs");
const path = require("path");
const config = require("./utils/app-config");
const { sequelize } = require("./models");
const createApiRouter = require("./api");
const MediaRelay = require("./media-server");
const authService = require("./services/auth.service");

async function bootstrap() {
  await sequelize.authenticate();

  const mediaRelay = new MediaRelay(authService);
  mediaRelay.start();

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: "10mb" }));
  app.use(express.urlencoded({ extended: true }));
  app.use(morgan("dev"));

  const uploadDir = path.resolve(__dirname, "../uploads");
  fs.mkdirSync(uploadDir, { recursive: true });
  app.use("/uploads", express.static(uploadDir));

  app.use("/api", createApiRouter(mediaRelay));

  app.use((error, _req, res, _next) => {
    // eslint-disable-next-line no-console
    console.error(error);
    res.status(500).json({ message: "Internal server error", detail: error.message });
  });

  const apiPort = config.get("server.apiPort");
  app.listen(apiPort, config.get("server.host"), () => {
    // eslint-disable-next-line no-console
    console.info(`Relay API listening on http://${config.get("server.host")}:${apiPort}`);
  });
}

bootstrap().catch((error) => {
  // eslint-disable-next-line no-console
  console.error("Failed to start relay-server", error);
  process.exit(1);
});
