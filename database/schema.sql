-- Defines the MySQL/TiDB database schema for the Santi Villa Billing System.
-- Includes rooms, boarders, monthly_bills, payments (UPI UTR), expenses, audit_logs, and tickets.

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
    join_date DATE NULL,
    moveout_date DATE NULL,
    moveout_status ENUM('ACTIVE', 'MOVED_OUT') NOT NULL DEFAULT 'ACTIVE',
    security_deposit DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    deposit_refunded DECIMAL(10, 2) NULL,
    deposit_note VARCHAR(255) NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_boarders_room
        FOREIGN KEY (room_id) REFERENCES rooms(id)
        ON UPDATE CASCADE
        ON DELETE RESTRICT,
    INDEX idx_boarders_room_active (room_id, is_active),
    INDEX idx_boarders_moveout_status (moveout_status)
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
    status ENUM('PENDING', 'UNPAID', 'PENDING_VERIFICATION', 'PAID') NOT NULL DEFAULT 'PENDING',
    payment_mode VARCHAR(20) NOT NULL DEFAULT 'CASH',
    utr_number VARCHAR(12) NULL,
    payment_app VARCHAR(30) NULL,
    paid_to_upi_id VARCHAR(100) NULL,
    transaction_ref VARCHAR(64) NULL,
    utr_submitted_at DATETIME NULL,
    paid_at DATETIME NULL,
    CONSTRAINT fk_monthly_bills_boarder
        FOREIGN KEY (boarder_id) REFERENCES boarders(id)
        ON UPDATE CASCADE
        ON DELETE RESTRICT,
    CONSTRAINT uq_boarder_month
        UNIQUE (boarder_id, billing_month),
    INDEX idx_bills_boarder_month (boarder_id, billing_month),
    INDEX idx_bills_month_status (billing_month, status),
    INDEX idx_bills_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payments (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    bill_id INT NOT NULL,
    boarder_id INT NOT NULL,
    method ENUM('CASH', 'UPI_UTR') NOT NULL DEFAULT 'CASH',
    amount DECIMAL(10, 2) NOT NULL,
    utr_number VARCHAR(12) NULL,
    active_utr VARCHAR(12) NULL UNIQUE,
    payment_app VARCHAR(30) NULL,
    paid_to_upi_id VARCHAR(100) NULL,
    status ENUM('PENDING_VERIFICATION', 'SUCCESS', 'REJECTED', 'UNDONE') NOT NULL,
    student_note VARCHAR(255) NULL,
    admin_note VARCHAR(255) NULL,
    verified_by VARCHAR(100) NULL,
    verified_at DATETIME NULL,
    created_at DATETIME NOT NULL,
    CONSTRAINT fk_payments_bill
        FOREIGN KEY (bill_id) REFERENCES monthly_bills(id)
        ON UPDATE CASCADE
        ON DELETE RESTRICT,
    CONSTRAINT fk_payments_boarder
        FOREIGN KEY (boarder_id) REFERENCES boarders(id)
        ON UPDATE CASCADE
        ON DELETE RESTRICT,
    INDEX idx_payments_bill_status (bill_id, status),
    INDEX idx_payments_boarder (boarder_id),
    INDEX idx_payments_status_created (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS expenses (
    id INT AUTO_INCREMENT PRIMARY KEY,
    expense_month VARCHAR(7) NOT NULL,
    category VARCHAR(60) NOT NULL,
    description VARCHAR(200) NOT NULL,
    amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audit_logs (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    actor_role ENUM('ADMIN', 'STUDENT', 'SYSTEM') NOT NULL,
    actor_id VARCHAR(100) NOT NULL,
    action VARCHAR(50) NOT NULL,
    target_table VARCHAR(50) NOT NULL,
    target_id VARCHAR(50) NOT NULL,
    old_value TEXT NULL,
    new_value TEXT NULL,
    created_at DATETIME NOT NULL,
    INDEX idx_audit_created_at (created_at),
    INDEX idx_audit_action (action),
    INDEX idx_audit_target (target_table, target_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tickets (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    boarder_id INT NOT NULL,
    room_id INT NOT NULL,
    category ENUM('Wi-Fi', 'Water', 'Electricity', 'Cleaning', 'Other') NOT NULL DEFAULT 'Other',
    title VARCHAR(120) NOT NULL,
    description TEXT NOT NULL,
    status ENUM('OPEN', 'IN_PROGRESS', 'RESOLVED') NOT NULL DEFAULT 'OPEN',
    admin_note VARCHAR(255) NULL,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    CONSTRAINT fk_tickets_boarder
        FOREIGN KEY (boarder_id) REFERENCES boarders(id)
        ON UPDATE CASCADE
        ON DELETE RESTRICT,
    CONSTRAINT fk_tickets_room
        FOREIGN KEY (room_id) REFERENCES rooms(id)
        ON UPDATE CASCADE
        ON DELETE RESTRICT,
    INDEX idx_tickets_status_created (status, created_at),
    INDEX idx_tickets_boarder (boarder_id),
    INDEX idx_tickets_room (room_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
