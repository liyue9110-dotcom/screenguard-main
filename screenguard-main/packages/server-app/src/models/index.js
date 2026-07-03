const { Sequelize } = require("sequelize");
const config = require("../utils/app-config");

const CustomerDef = require("./Customer");
const LicenseDef = require("./License");
const SessionLogDef = require("./SessionLog");
const SecurityAlertDef = require("./SecurityAlert");
const CameraSnapshotDef = require("./CameraSnapshot");
const VoiceCallLogDef = require("./VoiceCallLog");

const sequelize = new Sequelize(
  config.get("database.database"),
  config.get("database.user"),
  config.get("database.password"),
  {
    host: config.get("database.host"),
    port: config.get("database.port"),
    dialect: "mysql",
    dialectModule: require("mysql2"),
    logging: false,
    timezone: "+08:00"
  }
);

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
