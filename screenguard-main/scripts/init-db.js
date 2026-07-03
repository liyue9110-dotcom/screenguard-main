const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");

async function main() {
  const sqlPath = path.resolve(__dirname, "../packages/server-app/sql/init.sql");
  const sql = fs.readFileSync(sqlPath, "utf8");

  const connection = await mysql.createConnection({
    host: process.env.MYSQL_HOST || "localhost",
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || "root",
    password: process.env.MYSQL_PASSWORD || "",
    multipleStatements: true
  });

  await connection.query("CREATE USER IF NOT EXISTS 'screenguard'@'localhost' IDENTIFIED BY 'sg_dev_2026';");
  await connection.query("CREATE USER IF NOT EXISTS 'screenguard'@'127.0.0.1' IDENTIFIED BY 'sg_dev_2026';");
  await connection.query("ALTER USER 'screenguard'@'localhost' IDENTIFIED BY 'sg_dev_2026';");
  await connection.query("ALTER USER 'screenguard'@'127.0.0.1' IDENTIFIED BY 'sg_dev_2026';");
  await connection.query("GRANT ALL PRIVILEGES ON screenguard.* TO 'screenguard'@'localhost'; FLUSH PRIVILEGES;");
  await connection.query("GRANT ALL PRIVILEGES ON screenguard.* TO 'screenguard'@'127.0.0.1'; FLUSH PRIVILEGES;");
  await connection.query(sql);

  // Idempotent schema migration from V1 to V2.
  try {
    await connection.query("ALTER TABLE session_logs ADD COLUMN photo_snapshot VARCHAR(500) NULL");
  } catch (_error) {}

  try {
    await connection.query(
      "ALTER TABLE security_alerts MODIFY COLUMN alert_type ENUM('screenshot','recording','camera_block','camera_missing','unknown_device') NOT NULL"
    );
  } catch (_error) {}

  try {
    await connection.query(`CREATE TABLE IF NOT EXISTS voice_call_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      session_id INT NOT NULL,
      initiated_by ENUM('server', 'client') NOT NULL,
      start_time DATETIME NOT NULL,
      end_time DATETIME,
      duration INT DEFAULT 0,
      FOREIGN KEY (session_id) REFERENCES session_logs(id)
    )`);
  } catch (_error) {}

  await connection.end();

  console.log(`Database initialized from ${sqlPath}`);
}

main().catch((error) => {
  console.error("init-db failed:", error.code || error.message || error.sqlMessage || error);
  process.exit(1);
});
