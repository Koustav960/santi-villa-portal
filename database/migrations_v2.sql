-- Santi Villa PG Billing System — TiDB Cloud (v8.5 MySQL-compatible) v2 Migration SQL
-- Run all statements at once in TiDB SQL Editor (Shift + Ctrl + Enter).

USE santi_villa_pg;

-- ---------------------------------------------------------------------------
-- 1. Security Deposit & Move-out Lifecycle Columns on existing `boarders`
--    (Separate single-action ALTER statements for full TiDB compatibility)
-- ---------------------------------------------------------------------------
ALTER TABLE boarders ADD COLUMN IF NOT EXISTS security_deposit DECIMAL(10, 2) NOT NULL DEFAULT 0.00;
ALTER TABLE boarders ADD COLUMN IF NOT EXISTS join_date DATE NULL;
ALTER TABLE boarders ADD COLUMN IF NOT EXISTS moveout_date DATE NULL;
ALTER TABLE boarders ADD COLUMN IF NOT EXISTS moveout_status ENUM('ACTIVE', 'MOVED_OUT') NOT NULL DEFAULT 'ACTIVE';
ALTER TABLE boarders ADD COLUMN IF NOT EXISTS deposit_refunded DECIMAL(10, 2) NULL;
ALTER TABLE boarders ADD COLUMN IF NOT EXISTS deposit_note VARCHAR(255) NULL;

UPDATE boarders
SET join_date = joining_date
WHERE join_date IS NULL AND joining_date IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Monthly Bills Extensions (PENDING_VERIFICATION + UPI/UTR metadata)
-- ---------------------------------------------------------------------------
ALTER TABLE monthly_bills
    MODIFY COLUMN status ENUM('PENDING', 'UNPAID', 'PENDING_VERIFICATION', 'PAID') NOT NULL DEFAULT 'PENDING';

ALTER TABLE monthly_bills
    MODIFY COLUMN payment_mode VARCHAR(20) NOT NULL DEFAULT 'CASH';

ALTER TABLE monthly_bills ADD COLUMN IF NOT EXISTS utr_number VARCHAR(12) NULL;
ALTER TABLE monthly_bills ADD COLUMN IF NOT EXISTS payment_app VARCHAR(30) NULL;
ALTER TABLE monthly_bills ADD COLUMN IF NOT EXISTS paid_to_upi_id VARCHAR(100) NULL;
ALTER TABLE monthly_bills ADD COLUMN IF NOT EXISTS transaction_ref VARCHAR(64) NULL;
ALTER TABLE monthly_bills ADD COLUMN IF NOT EXISTS utr_submitted_at DATETIME NULL;
ALTER TABLE monthly_bills ADD COLUMN IF NOT EXISTS paid_at DATETIME NULL;

-- ---------------------------------------------------------------------------
-- 3. Performance Indexes on existing tables
--    (TiDB uses standard CREATE INDEX without IF NOT EXISTS)
-- ---------------------------------------------------------------------------
CREATE INDEX idx_bills_boarder_month ON monthly_bills (boarder_id, billing_month);
CREATE INDEX idx_bills_month_status ON monthly_bills (billing_month, status);
CREATE INDEX idx_bills_status ON monthly_bills (status);
CREATE INDEX idx_boarders_room_active ON boarders (room_id, is_active);
CREATE INDEX idx_boarders_moveout_status ON boarders (moveout_status);

-- ---------------------------------------------------------------------------
-- 4. Payments Ledger & 12-Digit UTR Verification Table
-- ---------------------------------------------------------------------------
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
    proof_image MEDIUMTEXT NULL,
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

ALTER TABLE payments ADD COLUMN IF NOT EXISTS proof_image MEDIUMTEXT NULL;

-- ---------------------------------------------------------------------------
-- 5. Financial & Operational Audit Logs Table
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 6. Maintenance / Complaint Tickets Table
-- ---------------------------------------------------------------------------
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
