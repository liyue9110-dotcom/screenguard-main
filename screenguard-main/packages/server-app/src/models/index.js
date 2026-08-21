const { Sequelize } = require("sequelize");
const fs = require("fs");
const path = require("path");
const config = require("../utils/app-config");

const CustomerDef = require("./Customer");
const LicenseDef = require("./License");
const SessionLogDef = require("./SessionLog");
const SecurityAlertDef = require("./SecurityAlert");
const CameraSnapshotDef = require("./CameraSnapshot");
const VoiceCallLogDef = require("./VoiceCallLog");

function getConfig(key, fallbackValue) {
  try {
    return config.has(key) ? config.get(key) : fallbackValue;
  } catch (_error) {
    return fallbackValue;
  }
}

function loadSqliteDriver() {
  const candidates = [
    process.resourcesPath
      ? path.join(process.resourcesPath, "sqlite-runtime", "node_modules", "sqlite3")
      : null,
    path.resolve(__dirname, "../../../../.sqlite-deps/node_modules/sqlite3"),
    "sqlite3"
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch (_error) { /* try next location */ }
  }
  throw new Error("EMBEDDED_SQLITE_DRIVER_NOT_FOUND");
}

function createSequelize() {
  const dialect = String(getConfig("database.dialect", "sqlite")).toLowerCase();
  if (dialect === "mysql") {
    return new Sequelize(
      getConfig("database.database", "screenguard"),
      getConfig("database.user", "screenguard"),
      getConfig("database.password", ""),
      {
        host: getConfig("database.host", "127.0.0.1"),
        port: Number(getConfig("database.port", 3306)),
        dialect: "mysql",
        dialectModule: require("mysql2"),
        logging: false,
        timezone: "+08:00"
      }
    );
  }

  const dataDir = process.env.SG_DATA_DIR || path.resolve(__dirname, "../../data");
  const databaseDir = path.join(dataDir, "data");
  fs.mkdirSync(databaseDir, { recursive: true });
  const configuredStorage = String(getConfig("database.storage", "screenguard.sqlite"));
  const storage = path.isAbsolute(configuredStorage)
    ? configuredStorage
    : path.join(databaseDir, configuredStorage);
  return new Sequelize({
    dialect: "sqlite",
    storage,
    dialectModule: loadSqliteDriver(),
    logging: false
  });
}

const sequelize = createSequelize();

const Customer = CustomerDef(sequelize);
const License = LicenseDef(sequelize);
const SessionLog = SessionLogDef(sequelize);
const SecurityAlert = SecurityAlertDef(sequelize);
const CameraSnapshot = CameraSnapshotDef(sequelize);
const VoiceCallLog = VoiceCallLogDef(sequelize);

Customer.hasMany(License, { foreignKey: "customer_id" });
License.belongsTo(Customer, { foreignKey: "customer_id" });

License.hasMany(SessionLog, { foreignKey: "license_id" });
SessionLog.belongsTo(License, { foreignKey: "license_id" });

SessionLog.hasMany(CameraSnapshot, { foreignKey: "session_id" });
CameraSnapshot.belongsTo(SessionLog, { foreignKey: "session_id" });

SessionLog.hasMany(VoiceCallLog, { foreignKey: "session_id" });
VoiceCallLog.belongsTo(SessionLog, { foreignKey: "session_id" });

License.hasMany(SecurityAlert, { foreignKey: "license_id" });
SecurityAlert.belongsTo(License, { foreignKey: "license_id" });

module.exports = {
  sequelize,
  Customer,
  License,
  SessionLog,
  SecurityAlert,
  CameraSnapshot,
  VoiceCallLog
};
