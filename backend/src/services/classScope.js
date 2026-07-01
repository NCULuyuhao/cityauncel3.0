/**
 * 多教師/多班級權限服務。
 * 這裡集中處理班級資料表、teacher/admin 權限判斷，以及 class_id 解析，避免各路由自行拼權限邏輯。
 */

const pool = require("../db");
const { tableHasColumn, tableExists } = require("./schemaUtils");

const DEFAULT_CLASS_CODE = "DEFAULT";
const DEFAULT_CLASS_NAME = "預設班級";

let classSchemaEnsured = false;

async function ensureEnumContains({ tableName, columnName, enumValues, defaultValue }) {
  const [rows] = await pool.query(
    `SELECT COLUMN_TYPE AS columnType, IS_NULLABLE AS isNullable
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = ?
       AND COLUMN_NAME = ?
     LIMIT 1`,
    [tableName, columnName],
  );
  const columnType = String(rows[0]?.columnType || "");
  const missing = enumValues.some((value) => !columnType.includes(`'${value}'`));
  if (!missing) return;
  const nullable = rows[0]?.isNullable === "YES" ? "NULL" : "NOT NULL";
  const safeDefault = String(defaultValue || "").replace(/'/g, "''");
  await pool.query(
    `ALTER TABLE \`${tableName}\`
     MODIFY COLUMN \`${columnName}\` ENUM(${enumValues.map((value) => `'${value}'`).join(",")}) ${nullable} DEFAULT '${safeDefault}'`,
  );
}

async function ensureClassSchema({ force = false } = {}) {
  if (classSchemaEnsured && !force) return;

  await pool.query(
    `CREATE TABLE IF NOT EXISTS teacher_classes (
      id INT NOT NULL AUTO_INCREMENT,
      class_name VARCHAR(120) NOT NULL,
      class_code VARCHAR(40) NOT NULL,
      description TEXT NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_by INT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uk_teacher_classes_code (class_code),
      KEY idx_teacher_classes_active (is_active),
      KEY idx_teacher_classes_created_by (created_by)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='教師可管理的班級/課程場域；學生註冊會透過 class_code 加入。'`,
  );

  await pool.query(
    `CREATE TABLE IF NOT EXISTS teacher_class_members (
      id INT NOT NULL AUTO_INCREMENT,
      teacher_id INT NOT NULL,
      class_id INT NOT NULL,
      role_in_class ENUM('main_teacher','assistant_teacher') NOT NULL DEFAULT 'main_teacher',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uk_teacher_class_member (teacher_id, class_id),
      KEY idx_teacher_class_members_class (class_id),
      CONSTRAINT fk_teacher_class_members_teacher FOREIGN KEY (teacher_id) REFERENCES users(id) ON DELETE CASCADE,
      CONSTRAINT fk_teacher_class_members_class FOREIGN KEY (class_id) REFERENCES teacher_classes(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='teacher 與班級的中介表；支援一位教師管理多個班級。'`,
  );

  await pool.query(
    `CREATE TABLE IF NOT EXISTS class_game_settings (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      class_id INT NOT NULL,
      setting_key VARCHAR(100) NOT NULL,
      setting_value LONGTEXT NOT NULL,
      updated_by INT NULL,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uk_class_game_settings (class_id, setting_key),
      KEY idx_class_game_settings_key (setting_key),
      CONSTRAINT fk_class_game_settings_class FOREIGN KEY (class_id) REFERENCES teacher_classes(id) ON DELETE CASCADE,
      CONSTRAINT fk_class_game_settings_updated_by FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='每個班級各自的流程開關與遊戲狀態。'`,
  );

  if (await tableExists("users")) {
    await ensureEnumContains({
      tableName: "users",
      columnName: "role",
      enumValues: ["student", "teacher", "admin"],
      defaultValue: "student",
    });
    if (!(await tableHasColumn("users", "display_name"))) {
      await pool.query("ALTER TABLE users ADD COLUMN display_name VARCHAR(120) NULL AFTER username");
    }
    if (!(await tableHasColumn("users", "class_id"))) {
      await pool.query("ALTER TABLE users ADD COLUMN class_id INT NULL AFTER gender");
    }
    if (!(await tableHasColumn("users", "is_active"))) {
      await pool.query("ALTER TABLE users ADD COLUMN is_active TINYINT(1) NOT NULL DEFAULT 1 AFTER barrage_coins");
    }
    await pool.query("ALTER TABLE users ADD INDEX IF NOT EXISTS idx_users_class (class_id)").catch(() => {});
    await pool.query("ALTER TABLE users ADD INDEX IF NOT EXISTS idx_users_role_class (role, class_id)").catch(() => {});
  }

  await ensureDefaultClass();
  // 只替舊版升級時沒有 class_id 的學生補到預設班級；教師/admin 不應自動加入 DEFAULT，避免教師端出現不屬於自己的班級。
  await attachExistingStudentsToDefaultClass();

  classSchemaEnsured = true;
}

async function ensureDefaultClass(connection = pool) {
  const [[existing]] = await connection.query(
    "SELECT id FROM teacher_classes WHERE class_code = ? LIMIT 1",
    [DEFAULT_CLASS_CODE],
  );
  if (existing?.id) return Number(existing.id);

  const [result] = await connection.query(
    `INSERT INTO teacher_classes (class_name, class_code, description, is_active)
     VALUES (?, ?, '系統升級前既有學生與教師的預設班級', 1)`,
    [DEFAULT_CLASS_NAME, DEFAULT_CLASS_CODE],
  );
  return Number(result.insertId);
}

async function attachExistingTeachersToDefaultClass(connection = pool) {
  const defaultClassId = await ensureDefaultClass(connection);
  const [teachers] = await connection.query(
    `SELECT id FROM users WHERE COALESCE(role, 'student') IN ('teacher','admin')`,
  );
  for (const teacher of teachers) {
    await connection.query(
      `INSERT IGNORE INTO teacher_class_members (teacher_id, class_id, role_in_class)
       VALUES (?, ?, 'main_teacher')`,
      [teacher.id, defaultClassId],
    );
  }
}

async function attachExistingStudentsToDefaultClass(connection = pool) {
  const defaultClassId = await ensureDefaultClass(connection);
  if (!(await tableHasColumn("users", "class_id"))) return;
  await connection.query(
    `UPDATE users
     SET class_id = ?
     WHERE COALESCE(role, 'student') = 'student'
       AND class_id IS NULL`,
    [defaultClassId],
  );
}

function normalizeRole(role) {
  if (role === "admin") return "admin";
  if (role === "teacher") return "teacher";
  return "student";
}

function isAdmin(user) {
  return normalizeRole(user?.role) === "admin";
}

function isTeacherLike(user) {
  const role = normalizeRole(user?.role);
  return role === "teacher" || role === "admin";
}

function requireAdmin(req, res, next) {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ message: "需要管理員權限" });
  }
  next();
}

function requireTeacherOrAdmin(req, res, next) {
  if (!isTeacherLike(req.user)) {
    return res.status(403).json({ message: "需要教師或管理員權限" });
  }
  next();
}

async function getUserClassMemberships(userId, connection = pool) {
  await ensureClassSchema();
  const [rows] = await connection.query(
    `SELECT c.id AS classId, c.class_name AS className, c.class_code AS classCode,
            m.role_in_class AS roleInClass, c.is_active AS isActive
     FROM teacher_class_members m
     JOIN teacher_classes c ON c.id = m.class_id
     WHERE m.teacher_id = ?
     ORDER BY c.is_active DESC, c.id ASC`,
    [userId],
  );
  return rows.map((row) => ({
    classId: Number(row.classId),
    className: row.className,
    classCode: row.classCode,
    roleInClass: row.roleInClass,
    isActive: Boolean(row.isActive),
  }));
}

async function resolveClassIdFromCode(classCode, connection = pool) {
  await ensureClassSchema();
  const code = String(classCode || "").trim().toUpperCase();
  if (!code) return null;
  const [[row]] = await connection.query(
    `SELECT id, class_name AS className, class_code AS classCode
     FROM teacher_classes
     WHERE UPPER(class_code) = ? AND is_active = 1
     LIMIT 1`,
    [code],
  );
  return row ? { classId: Number(row.id), className: row.className, classCode: row.classCode } : null;
}

async function resolveRequestClassId(req, { required = false, allowAdminAll = false, connection = pool } = {}) {
  await ensureClassSchema();
  const queryClassId = Number(req.query?.classId || req.body?.classId || req.params?.classId || 0);
  const userRole = normalizeRole(req.user?.role);

  if (userRole === "student") {
    const classId = Number(req.user?.class_id || req.user?.classId || 0) || null;
    if (required && !classId) throw Object.assign(new Error("學生尚未加入班級"), { statusCode: 400 });
    return classId;
  }

  if (userRole === "admin") {
    if (queryClassId > 0) return queryClassId;
    if (allowAdminAll) return null;
    const [[firstClass]] = await connection.query(
      "SELECT id FROM teacher_classes WHERE is_active = 1 ORDER BY id ASC LIMIT 1",
    );
    const classId = Number(firstClass?.id || 0) || null;
    if (required && !classId) throw Object.assign(new Error("尚未建立班級"), { statusCode: 400 });
    return classId;
  }

  if (userRole === "teacher") {
    if (queryClassId > 0) {
      const [rows] = await connection.query(
        `SELECT class_id FROM teacher_class_members
         WHERE teacher_id = ? AND class_id = ?
         LIMIT 1`,
        [req.user.id, queryClassId],
      );
      if (!rows.length) throw Object.assign(new Error("你沒有管理這個班級的權限"), { statusCode: 403 });
      return queryClassId;
    }

    const [[firstClass]] = await connection.query(
      `SELECT class_id AS classId
       FROM teacher_class_members m
       JOIN teacher_classes c ON c.id = m.class_id
       WHERE m.teacher_id = ? AND c.is_active = 1
       ORDER BY m.id ASC
       LIMIT 1`,
      [req.user.id],
    );
    const classId = Number(firstClass?.classId || req.user?.class_id || req.user?.classId || 0) || null;
    if (required && !classId) throw Object.assign(new Error("教師尚未被指派班級"), { statusCode: 403 });
    return classId;
  }

  if (required) throw Object.assign(new Error("沒有班級權限"), { statusCode: 403 });
  return null;
}

async function assertCanAccessClass(user, classId, connection = pool) {
  await ensureClassSchema();
  const role = normalizeRole(user?.role);
  const targetClassId = Number(classId || 0);
  if (!targetClassId) throw Object.assign(new Error("缺少班級 ID"), { statusCode: 400 });
  if (role === "admin") return true;
  if (role === "student") {
    if (Number(user?.class_id || user?.classId || 0) === targetClassId) return true;
    throw Object.assign(new Error("你不能存取其他班級資料"), { statusCode: 403 });
  }
  if (role === "teacher") {
    const [rows] = await connection.query(
      `SELECT id FROM teacher_class_members WHERE teacher_id = ? AND class_id = ? LIMIT 1`,
      [user.id, targetClassId],
    );
    if (rows.length) return true;
  }
  throw Object.assign(new Error("你沒有管理這個班級的權限"), { statusCode: 403 });
}

async function listClassesForUser(user, connection = pool) {
  await ensureClassSchema();
  if (isAdmin(user)) {
    const [rows] = await connection.query(
      `SELECT c.id AS classId, c.class_name AS className, c.class_code AS classCode,
              c.is_active AS isActive, COUNT(u.id) AS studentCount
       FROM teacher_classes c
       LEFT JOIN users u ON u.class_id = c.id AND COALESCE(u.role, 'student') = 'student'
       GROUP BY c.id, c.class_name, c.class_code, c.is_active
       ORDER BY c.is_active DESC, c.id ASC`,
    );
    return rows.map((row) => ({
      classId: Number(row.classId),
      className: row.className,
      classCode: row.classCode,
      isActive: Boolean(row.isActive),
      studentCount: Number(row.studentCount || 0),
    }));
  }
  if (isTeacherLike(user)) return getUserClassMemberships(user.id, connection);
  if (user?.class_id || user?.classId) {
    const [[row]] = await connection.query(
      `SELECT id AS classId, class_name AS className, class_code AS classCode, is_active AS isActive
       FROM teacher_classes WHERE id = ? LIMIT 1`,
      [user.class_id || user.classId],
    );
    return row ? [{ classId: Number(row.classId), className: row.className, classCode: row.classCode, isActive: Boolean(row.isActive) }] : [];
  }
  return [];
}

function createClassCode(rawValue) {
  const normalized = String(rawValue || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  if (normalized) return normalized.slice(0, 40);
  return `CLASS${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
}

module.exports = {
  DEFAULT_CLASS_CODE,
  DEFAULT_CLASS_NAME,
  ensureClassSchema,
  ensureDefaultClass,
  getUserClassMemberships,
  resolveClassIdFromCode,
  resolveRequestClassId,
  assertCanAccessClass,
  listClassesForUser,
  createClassCode,
  normalizeRole,
  isAdmin,
  isTeacherLike,
  requireAdmin,
  requireTeacherOrAdmin,
};
