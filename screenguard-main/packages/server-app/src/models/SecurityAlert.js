const { DataTypes } = require("sequelize");

module.exports = (sequelize) =>
  sequelize.define(
    "SecurityAlert",
    {
      id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
      license_id: { type: DataTypes.INTEGER, allowNull: false },
      session_id: { type: DataTypes.INTEGER },
      alert_type: {
        type: DataTypes.ENUM("screenshot", "recording", "camera_block", "camera_missing", "unknown_device"),
        allowNull: false
      },
      alert_time: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
      snapshot: { type: DataTypes.STRING(500) },
      details: { type: DataTypes.TEXT },
      handled: { type: DataTypes.BOOLEAN, defaultValue: false },
      handled_at: { type: DataTypes.DATE },
      handled_note: { type: DataTypes.TEXT }
    },
    {
      tableName: "security_alerts",
      underscored: true,
      timestamps: false
    }
  );
