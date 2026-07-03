CREATE DATABASE IF NOT EXISTS screenguard DEFAULT CHARSET utf8mb4;
USE screenguard;

CREATE TABLE IF NOT EXISTS customers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  contact VARCHAR(100),
  company VARCHAR(200),
  status ENUM('active', 'suspended') DEFAULT 'active',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS licenses (
  id INT AUTO_INCREMENT PRIMARY KEY,
  customer_id INT NOT NULL,
  license_key VARCHAR(20) NOT NULL UNIQUE,
  license_type ENUM('monthly', 'quarterly', 'yearly') NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  device_id VARCHAR(200),
  allowed_ip VARCHAR(45),
  status ENUM('active', 'expired', 'suspended', 'revoked') DEFAULT 'active',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (customer_id) REFERENCES customers(id)
);

CREATE TABLE IF NOT EXISTS session_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  license_id INT NOT NULL,
  login_time DATETIME NOT NULL,
  logout_time DATETIME,
  ip_address VARCHAR(45),
  device_info JSON,
  photo_snapshot VARCHAR(500),
  total_duration INT DEFAULT 0,
  nda_signed BOOLEAN DEFAULT FALSE,
  nda_signed_at DATETIME,
  FOREIGN KEY (license_id) REFERENCES licenses(id)
);

CREATE TABLE IF NOT EXISTS security_alerts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  license_id INT NOT NULL,
  session_id INT,
  alert_type ENUM('screenshot', 'recording', 'camera_block', 'camera_missing', 'unknown_device') NOT NULL,
  alert_time DATETIME DEFAULT CURRENT_TIMESTAMP,
  snapshot VARCHAR(500),
  details TEXT,
  handled BOOLEAN DEFAULT FALSE,
  handled_at DATETIME,
  handled_note TEXT,
  FOREIGN KEY (license_id) REFERENCES licenses(id),
  FOREIGN KEY (session_id) REFERENCES session_logs(id)
);

CREATE TABLE IF NOT EXISTS camera_snapshots (
  id INT AUTO_INCREMENT PRIMARY KEY,
  session_id INT NOT NULL,
  snapshot_url VARCHAR(500) NOT NULL,
  captured_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (session_id) REFERENCES session_logs(id)
);

CREATE TABLE IF NOT EXISTS voice_call_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  session_id INT NOT NULL,
  initiated_by ENUM('server', 'client') NOT NULL,
  start_time DATETIME NOT NULL,
  end_time DATETIME,
  duration INT DEFAULT 0,
  FOREIGN KEY (session_id) REFERENCES session_logs(id)
);

INSERT INTO customers (name, contact, company)
SELECT 'Test Customer', '13800001111', 'Test Company'
WHERE NOT EXISTS (SELECT 1 FROM customers WHERE name = 'Test Customer');

INSERT INTO licenses (customer_id, license_key, license_type, start_date, end_date)
SELECT 1, 'SG-TEST-AAAA-0001', 'monthly', CURDATE(), DATE_ADD(CURDATE(), INTERVAL 30 DAY)
WHERE NOT EXISTS (SELECT 1 FROM licenses WHERE license_key = 'SG-TEST-AAAA-0001');
