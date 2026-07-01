-- CityAuncel 多教師 / 管理員 / 班級隔離遷移檔
-- 用途：在既有資料庫上補上 admin 權限、班級代碼、教師班級關係與每班獨立遊戲流程。
-- 說明：新版後端啟動時也會自動檢查並補齊這些欄位；若你想先在 DBeaver / Workbench 手動執行，可使用本檔。

SET NAMES utf8mb4;
USE `cityauncel_game_system`;

DROP PROCEDURE IF EXISTS add_column_if_missing;
DELIMITER $$
CREATE PROCEDURE add_column_if_missing(IN table_name_in VARCHAR(128), IN column_name_in VARCHAR(128), IN ddl_in TEXT)
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = table_name_in
      AND COLUMN_NAME = column_name_in
  ) THEN
    SET @ddl := ddl_in;
    PREPARE stmt FROM @ddl;
    EXECUTE stmt;
    DEALLOCATE PREPARE stmt;
  END IF;
END$$
DELIMITER ;

-- 1) 使用者角色與欄位：student / teacher / admin
ALTER TABLE `users`
  MODIFY COLUMN `role` ENUM('student','teacher','admin') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'student';

CALL add_column_if_missing('users', 'display_name', 'ALTER TABLE `users` ADD COLUMN `display_name` VARCHAR(100) NULL AFTER `password_hash`');
CALL add_column_if_missing('users', 'class_id', 'ALTER TABLE `users` ADD COLUMN `class_id` INT NULL AFTER `role`');
CALL add_column_if_missing('users', 'is_active', 'ALTER TABLE `users` ADD COLUMN `is_active` TINYINT(1) NOT NULL DEFAULT 1 AFTER `barrage_coins`');

-- 2) 班級 / 課程場域
CREATE TABLE IF NOT EXISTS `teacher_classes` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `class_name` VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `class_code` VARCHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `description` TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_by` INT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_teacher_classes_code` (`class_code`),
  KEY `idx_teacher_classes_created_by` (`created_by`),
  KEY `idx_teacher_classes_active` (`is_active`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='多教師版本：每個班級或課程場域一筆。';

-- 3) 教師與班級關係：支援一位教師多班、一班多教師。
CREATE TABLE IF NOT EXISTS `teacher_class_members` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `teacher_id` INT NOT NULL,
  `class_id` INT NOT NULL,
  `role_in_class` ENUM('main_teacher','assistant_teacher') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'main_teacher',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_teacher_class_member` (`teacher_id`, `class_id`),
  KEY `idx_teacher_class_members_class` (`class_id`),
  CONSTRAINT `fk_teacher_class_members_teacher` FOREIGN KEY (`teacher_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_teacher_class_members_class` FOREIGN KEY (`class_id`) REFERENCES `teacher_classes` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='教師可管理哪些班級。';

-- 4) 每個班級自己的遊戲流程狀態，避免不同教師互相影響。
CREATE TABLE IF NOT EXISTS `class_game_settings` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `class_id` INT NOT NULL,
  `setting_key` VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `setting_value` LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `updated_by` INT NULL,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_class_game_settings` (`class_id`, `setting_key`),
  KEY `idx_class_game_settings_key` (`setting_key`),
  CONSTRAINT `fk_class_game_settings_class` FOREIGN KEY (`class_id`) REFERENCES `teacher_classes` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_class_game_settings_updated_by` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='各班級獨立的任務開關、卡包階段與畫面鎖定狀態。';

-- 5) 建立一個預設班級，用來承接既有學生與既有教師。
INSERT INTO `teacher_classes` (`class_name`, `class_code`, `description`, `created_by`)
SELECT '預設班級', 'DEFAULT', '系統遷移時自動建立，用來承接既有帳號。', NULL
WHERE NOT EXISTS (SELECT 1 FROM `teacher_classes` WHERE `class_code` = 'DEFAULT');

SET @default_class_id := (SELECT `id` FROM `teacher_classes` WHERE `class_code` = 'DEFAULT' LIMIT 1);

UPDATE `users`
SET `class_id` = @default_class_id
WHERE `role` = 'student'
  AND (`class_id` IS NULL OR `class_id` = 0);

INSERT IGNORE INTO `teacher_class_members` (`teacher_id`, `class_id`, `role_in_class`)
SELECT `id`, @default_class_id, 'main_teacher'
FROM `users`
WHERE `role` IN ('teacher', 'admin');

-- 6) 讓預設班級先繼承原本全域 game_settings，保留原本遊戲開關狀態。
INSERT IGNORE INTO `class_game_settings` (`class_id`, `setting_key`, `setting_value`)
SELECT @default_class_id, `setting_key`, `setting_value`
FROM `game_settings`;

-- 7) 補上常用索引。若已存在，新版後端也會自動忽略。
DROP PROCEDURE IF EXISTS add_column_if_missing;
