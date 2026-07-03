const { DataTypes } = require("sequelize");

module.exports = (sequelize) =>
  sequelize.define(
    "Channel",
    {
      id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
      name: { type: DataTypes.STRING(100), allowNull: false },
      capture_type: { type: DataTypes.ENUM("window", "region", "fullscreen"), defaultValue: "region" },
      capture_config: { type: DataTypes.JSON },
      resolution: { type: DataTypes.STRING(20), defaultValue: "1280x720" },
      fps: { type: DataTypes.INTEGER, defaultValue: 15 },
      bitrate: { type: DataTypes.INTEGER, defaultValue: 1500 },
      stream_key: { type: DataTypes.STRING(50), unique: true },
      status: { type: DataTypes.ENUM("streaming", "stopped", "error"), defaultValue: "stopped" }
    },
    {
      tableName: "channels",
      underscored: true,
      timestamps: true,
      createdAt: "created_at",
      updatedAt: false
    }
  );
