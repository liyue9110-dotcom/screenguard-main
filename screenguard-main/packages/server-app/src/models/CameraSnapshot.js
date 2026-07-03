const { DataTypes } = require("sequelize");

module.exports = (sequelize) =>
  sequelize.define(
    "CameraSnapshot",
    {
      id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
      session_id: { type: DataTypes.INTEGER, allowNull: false },
      snapshot_url: { type: DataTypes.STRING(500), allowNull: false },
      captured_at: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
    },
    {
      tableName: "camera_snapshots",
      underscored: true,
      timestamps: false
    }
  );
