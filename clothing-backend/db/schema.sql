-- Dopewear MySQL schema. Matches the queries in src/.
CREATE TABLE IF NOT EXISTS brands (
  brand_id INT AUTO_INCREMENT PRIMARY KEY,
  brand_name VARCHAR(100) NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS departments (
  department_id INT AUTO_INCREMENT PRIMARY KEY,
  department_name VARCHAR(50) NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS categories (
  category_id INT AUTO_INCREMENT PRIMARY KEY,
  category_name VARCHAR(191) NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS products (
  product_id INT AUTO_INCREMENT PRIMARY KEY,
  brand_ext_id VARCHAR(100) NOT NULL,
  brand_id INT NOT NULL,
  department_id INT NOT NULL,
  category_id INT NULL,
  product_name VARCHAR(255) NOT NULL,
  product_price DECIMAL(10,2) NOT NULL,
  original_price DECIMAL(10,2) NULL,
  currency CHAR(3) NOT NULL DEFAULT 'TRY',
  product_link VARCHAR(1000) NOT NULL,
  product_color VARCHAR(255) NULL,
  product_description TEXT NULL,
  product_composition TEXT NULL,
  is_campaign_hero TINYINT(1) NOT NULL DEFAULT 0,
  available TINYINT(1) NOT NULL DEFAULT 1,
  last_seen_at TIMESTAMP NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_products_brand_ext (brand_id, brand_ext_id),
  KEY idx_products_browse (available, department_id, brand_id, product_price),
  KEY idx_products_updated (brand_id, department_id, updated_at),
  FOREIGN KEY (brand_id) REFERENCES brands(brand_id),
  FOREIGN KEY (department_id) REFERENCES departments(department_id),
  FOREIGN KEY (category_id) REFERENCES categories(category_id)
);
CREATE TABLE IF NOT EXISTS images (
  image_id INT AUTO_INCREMENT PRIMARY KEY,
  product_id INT NOT NULL,
  image_url VARCHAR(1000) NOT NULL,
  FOREIGN KEY (product_id) REFERENCES products(product_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS videos (
  video_id INT AUTO_INCREMENT PRIMARY KEY,
  product_id INT NOT NULL,
  video_url VARCHAR(1000) NOT NULL,
  FOREIGN KEY (product_id) REFERENCES products(product_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS sizes (
  size_id INT AUTO_INCREMENT PRIMARY KEY,
  product_id INT NOT NULL,
  size_label VARCHAR(100) NOT NULL,
  FOREIGN KEY (product_id) REFERENCES products(product_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS price_history (
  history_id INT AUTO_INCREMENT PRIMARY KEY,
  product_id INT NOT NULL,
  price_value DECIMAL(10,2) NOT NULL,
  recorded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_price_history (product_id, recorded_at),
  FOREIGN KEY (product_id) REFERENCES products(product_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS users (
  user_id INT AUTO_INCREMENT PRIMARY KEY,
  user_name VARCHAR(255) NOT NULL,
  user_email VARCHAR(255) NOT NULL UNIQUE,
  user_password VARCHAR(255) NULL,
  role ENUM('user','admin') NOT NULL DEFAULT 'user',
  auth_provider ENUM('local','google') NOT NULL DEFAULT 'local',
  google_id VARCHAR(255) NULL UNIQUE,
  is_verified TINYINT(1) NOT NULL DEFAULT 0,
  verification_token VARCHAR(10) NULL,
  verification_expires TIMESTAMP NULL,
  price_alert_enabled TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS watchlists (
  watchlist_id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  product_id INT NOT NULL,
  tracked_price DECIMAL(10,2) NOT NULL,
  target_price DECIMAL(10,2) NULL,
  added_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_watchlist (user_id, product_id),
  FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
  FOREIGN KEY (product_id) REFERENCES products(product_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS scraper_runs (
  run_id INT AUTO_INCREMENT PRIMARY KEY,
  brand_id INT NOT NULL,
  status ENUM('running','success','error') NOT NULL DEFAULT 'running',
  new_items INT NOT NULL DEFAULT 0,
  updated_items INT NOT NULL DEFAULT 0,
  error_count INT NOT NULL DEFAULT 0,
  duration_ms INT NULL,
  started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TIMESTAMP NULL,
  FOREIGN KEY (brand_id) REFERENCES brands(brand_id)
);
INSERT IGNORE INTO brands (brand_name) VALUES ('Zara'), ('Mango'), ('Massimo Dutti');
INSERT IGNORE INTO departments (department_name) VALUES ('MAN'), ('WOMAN');
