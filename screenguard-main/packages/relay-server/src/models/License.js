const { DataTypes } = require("sequelize");

module.exports = (sequelize) =>
  sequelize.define(
    "License",
    {
      id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
      customer_id: { type: DataTypes.INTEGER, allowNull: false },
      license_key: { type: DataTypes.STRING(20), allowNull: false, unique: true },
      license_type: { type: DataTypes.ENUM("monthly", "quarterly", "yearly"), allowNull: false },
      start_date: { type: DataTypes.DATEONLY, allowNull: false },
      end_date: { type: DataTypes.DATEONLY, allowNull: false },
      channels: { type: DataTypes.JSON, allowNull: false },
      device_id: { type: DataTypes.STRING(200) },
      max_concurrent: { type: DataTypes.INTEGER, defaultValue: 1 },
      status: { type: DataTypes.ENUM("active", "expired", "suspended", "revoked"), defaultValue: "active" },
      face_photo_url: { type: DataTypes.STRING(500) }
    },
    {
      tableName: "licenses",
      underscored: true,
      timestamps: true,
      createdAt: "created_at",
      updatedAt: false
    }
  );
