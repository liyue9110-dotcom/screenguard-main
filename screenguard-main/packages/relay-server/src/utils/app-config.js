const path = require("path");

if (!process.env.NODE_CONFIG_DIR) {
  process.env.NODE_CONFIG_DIR = path.resolve(__dirname, "../../../../config");
}

module.exports = require("config");
