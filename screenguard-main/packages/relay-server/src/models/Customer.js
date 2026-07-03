const { DataTypes } = require("sequelize");

module.exports = (sequelize) =>
  sequelize.define(
    "Customer",
    {
      id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
      name: { type: DataTypes.STRING(100), allowNull: false },
      contact: { type: DataTypes.STRING(100) },
      company: { type: DataTypes.STRING(200) },
      status: { type: DataTypes.ENUM("active", "suspended"), defaultValue: "active" },
      notes: { type: DataTypes.TEXT }
    },
    {
      tableName: "customers",
      underscored: true,
      timestamps: true,
      createdAt: "created_at",
      updatedAt: "updated_at"
    }
  );
