const { DataTypes } = require("sequelize");

module.exports = (sequelize) =>
  sequelize.define(
    "SessionLog",
    {
      id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
      license_id: { type: DataTypes.INTEGER, allowNull: false },
      login_time: { type: DataTypes.DATE, allowNull: false },
      logout_time: { type: DataTypes.DATE },
      ip_address: { type: DataTypes.STRING(45) },
      device_info: { type: DataTypes.JSON },
      photo_snapshot: { type: DataTypes.STRING(500) },
      total_duration: { type: DataTypes.INTEGER, defaultValue: 0 },
      nda_signed: { type: DataTypes.BOOLEAN, defaultValue: false },
      nda_signed_at: { type: DataTypes.DATE },
      // Stored as ISO-8601 string to preserve millisecond precision in SQLite.
      // DATE columns on SQLite round to second precision which causes heartbeat
      // boundary races (see "SESSION_ACTIVE_ON_OTHER_DEVICE" false-positive
      // reproduction in the test logs).
      last_heartbeat_at: { type: DataTypes.STRING(30), allowNull: true },
      device_id: { type: DataTypes.STRING(200), allowNull: true }
    },
    {
      tableName: "session_logs",
      underscored: true,
      timestamps: false
    }
  );
