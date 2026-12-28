-- Defines the MySQL database schema for the Santi Villa Billing System.
-- Includes rooms, boarders (profile & deposit), monthly_bills (arrears & UTR), and expenses.

CREATE DATABASE IF NOT EXISTS santi_villa_pg
    CHARACTER SET utf8mb4
    COLLATE utf8mb4_unicode_ci;

USE santi_villa_pg;

CREATE TABLE IF NOT EXISTS rooms (
    id INT AUTO_INCREMENT PRIMARY KEY,
    room_no VARCHAR(20) NOT NULL UNIQUE,
    floor VARCHAR(30) NOT NULL DEFAULT 'Ground Floor',
    max_beds INT NOT NULL DEFAULT 3,
    base_rent DECIMAL(10, 2) NOT NULL DEFAULT 2200.00
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS boarders (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    phone VARCHAR(15) NOT NULL UNIQUE,
    room_id INT NOT NULL,
    food_opt_in BOOLEAN NOT NULL DEFAULT TRUE,
    pin_code VARCHAR(255) NOT NULL,
    guardian_phone VARCHAR(15) NULL,
    joining_date DATE NULL,
    security_deposit DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_boarders_room
        FOREIGN KEY (room_id) REFERENCES rooms(id)
        ON UPDATE CASCADE
        ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS monthly_bills (
    id INT AUTO_INCREMENT PRIMARY KEY,
    boarder_id INT NOT NULL,
    billing_month VARCHAR(7) NOT NULL,
    rent DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    electricity_share DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    water_share DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    food_charge DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    previous_due DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    total_amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    status ENUM('PENDING', 'PAID') NOT NULL DEFAULT 'PENDING',
    payment_mode ENUM('CASH', 'UPI') NOT NULL DEFAULT 'CASH',
    transaction_ref VARCHAR(64) NULL,
    utr_submitted_at DATETIME NULL,
    paid_at DATETIME NULL,
    CONSTRAINT fk_monthly_bills_boarder
        FOREIGN KEY (boarder_id) REFERENCES boarders(id)
        ON UPDATE CASCADE
        ON DELETE RESTRICT,
    CONSTRAINT uq_boarder_month
        UNIQUE (boarder_id, billing_month)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS expenses (
    id INT AUTO_INCREMENT PRIMARY KEY,
    expense_month VARCHAR(7) NOT NULL,
    category VARCHAR(60) NOT NULL,
    description VARCHAR(200) NOT NULL,
    amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
