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
      face_snapshot: { type: DataTypes.STRING(500) },
      channels_viewed: { type: DataTypes.JSON },
      total_duration: { type: DataTypes.INTEGER, defaultValue: 0 },
      nda_signed: { type: DataTypes.BOOLEAN, defaultValue: false },
      nda_signed_at: { type: DataTypes.DATE }
    },
    {
      tableName: "session_logs",
      underscored: true,
      timestamps: false
    }
  );
