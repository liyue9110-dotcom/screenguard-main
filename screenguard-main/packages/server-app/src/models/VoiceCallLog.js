const { DataTypes } = require("sequelize");

module.exports = (sequelize) =>
  sequelize.define(
    "VoiceCallLog",
    {
      id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
      session_id: { type: DataTypes.INTEGER, allowNull: false },
      initiated_by: { type: DataTypes.ENUM("server", "client"), allowNull: false },
      start_time: { type: DataTypes.DATE, allowNull: false },
      end_time: { type: DataTypes.DATE },
      duration: { type: DataTypes.INTEGER, defaultValue: 0 }
    },
    {
      tableName: "voice_call_logs",
      underscored: true,
      timestamps: false
    }
  );
