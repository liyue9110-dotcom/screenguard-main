CREATE DATABASE IF NOT EXISTS screenguard DEFAULT CHARSET utf8mb4;
USE screenguard;

CREATE TABLE IF NOT EXISTS customers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL COMMENT '客户名称',
  contact VARCHAR(100) COMMENT '联系方式（手机/微信）',
  company VARCHAR(200) COMMENT '所属公司',
  status ENUM('active', 'suspended') DEFAULT 'active' COMMENT '状态',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  notes TEXT COMMENT '备注'
);

CREATE TABLE IF NOT EXISTS channels (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL COMMENT '通道名称（如：1号楼大厅）',
  capture_type ENUM('window', 'region', 'fullscreen') DEFAULT 'region' COMMENT '采集方式',
  capture_config JSON COMMENT '采集参数（坐标/窗口名）',
  resolution VARCHAR(20) DEFAULT '1280x720' COMMENT '分辨率',
  fps INT DEFAULT 15 COMMENT '帧率',
  bitrate INT DEFAULT 1500 COMMENT '码率kbps',
  stream_key VARCHAR(50) UNIQUE COMMENT '推流密钥',
  status ENUM('streaming', 'stopped', 'error') DEFAULT 'stopped' COMMENT '推流状态',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS licenses (
  id INT AUTO_INCREMENT PRIMARY KEY,
  customer_id INT NOT NULL,
  license_key VARCHAR(20) NOT NULL UNIQUE COMMENT '格式SG-XXXX-XXXX-XXXX',
  license_type ENUM('monthly', 'quarterly', 'yearly') NOT NULL COMMENT '授权类型',
  start_date DATE NOT NULL COMMENT '开始日期',
  end_date DATE NOT NULL COMMENT '截止日期',
  channels JSON NOT NULL COMMENT '授权通道ID数组，如[1,3,5]',
  device_id VARCHAR(200) COMMENT '绑定设备硬件指纹',
  max_concurrent INT DEFAULT 1 COMMENT '最大同时登录数',
  status ENUM('active', 'expired', 'suspended', 'revoked') DEFAULT 'active',
  face_photo_url VARCHAR(500) COMMENT '注册人脸照片路径（V2.0用）',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (customer_id) REFERENCES customers(id)
);

CREATE TABLE IF NOT EXISTS session_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  license_id INT NOT NULL,
  login_time DATETIME NOT NULL,
  logout_time DATETIME COMMENT '退出时间',
  ip_address VARCHAR(45) COMMENT '客户端IP',
  device_info JSON COMMENT '设备信息',
  face_snapshot VARCHAR(500) COMMENT '人脸验证截图路径',
  channels_viewed JSON COMMENT '观看过的通道ID列表',
  total_duration INT DEFAULT 0 COMMENT '总观看时长（秒）',
  nda_signed BOOLEAN DEFAULT FALSE COMMENT '是否签署保密条款',
  nda_signed_at DATETIME COMMENT '签署时间',
  FOREIGN KEY (license_id) REFERENCES licenses(id)
);

CREATE TABLE IF NOT EXISTS security_alerts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  license_id INT NOT NULL,
  session_id INT COMMENT '关联会话',
  alert_type ENUM('screenshot', 'recording', 'camera_block', 'face_missing', 'unknown_device') NOT NULL,
  alert_time DATETIME DEFAULT CURRENT_TIMESTAMP,
  snapshot VARCHAR(500) COMMENT '告警截图路径',
  details TEXT COMMENT '详细信息',
  handled BOOLEAN DEFAULT FALSE COMMENT '是否已处理',
  handled_at DATETIME,
  handled_note TEXT COMMENT '处理备注',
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

INSERT INTO customers (name, contact, company)
SELECT * FROM (
  SELECT '测试客户A', '13800001111', '测试公司A'
) AS tmp
WHERE NOT EXISTS (SELECT 1 FROM customers WHERE name = '测试客户A');

INSERT INTO customers (name, contact, company)
SELECT * FROM (
  SELECT '测试客户B', '13800002222', '测试公司B'
) AS tmp
WHERE NOT EXISTS (SELECT 1 FROM customers WHERE name = '测试客户B');

INSERT INTO channels (name, capture_type, resolution, fps, bitrate, stream_key)
SELECT * FROM (
  SELECT '1号楼大厅', 'region', '1280x720', 15, 1500, 'ch_lobby_1'
) AS tmp
WHERE NOT EXISTS (SELECT 1 FROM channels WHERE stream_key = 'ch_lobby_1');

INSERT INTO channels (name, capture_type, resolution, fps, bitrate, stream_key)
SELECT * FROM (
  SELECT '生产车间A', 'window', '1280x720', 15, 1500, 'ch_workshop_a'
) AS tmp
WHERE NOT EXISTS (SELECT 1 FROM channels WHERE stream_key = 'ch_workshop_a');

INSERT INTO channels (name, capture_type, resolution, fps, bitrate, stream_key)
SELECT * FROM (
  SELECT '仓库入口', 'region', '1280x720', 10, 1000, 'ch_warehouse'
) AS tmp
WHERE NOT EXISTS (SELECT 1 FROM channels WHERE stream_key = 'ch_warehouse');

INSERT INTO channels (name, capture_type, resolution, fps, bitrate, stream_key)
SELECT * FROM (
  SELECT '办公区域', 'region', '1280x720', 10, 1000, 'ch_office'
) AS tmp
WHERE NOT EXISTS (SELECT 1 FROM channels WHERE stream_key = 'ch_office');

INSERT INTO licenses (customer_id, license_key, license_type, start_date, end_date, channels)
SELECT * FROM (
  SELECT 1, 'SG-TEST-AAAA-0001', 'monthly', CURDATE(), DATE_ADD(CURDATE(), INTERVAL 30 DAY), '[1,2]'
) AS tmp
WHERE NOT EXISTS (SELECT 1 FROM licenses WHERE license_key = 'SG-TEST-AAAA-0001');

INSERT INTO licenses (customer_id, license_key, license_type, start_date, end_date, channels)
SELECT * FROM (
  SELECT 2, 'SG-TEST-BBBB-0002', 'quarterly', CURDATE(), DATE_ADD(CURDATE(), INTERVAL 90 DAY), '[3,4]'
) AS tmp
WHERE NOT EXISTS (SELECT 1 FROM licenses WHERE license_key = 'SG-TEST-BBBB-0002');
