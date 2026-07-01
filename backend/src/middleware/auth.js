/**
 * CityAuncel maintainability notes
 * 檔案用途：提供 JWT 驗證、登入者解析與教師/管理員權限檢查 middleware。
 */

const jwt = require("jsonwebtoken");
const pool = require("../db");
const {
  ensureClassSchema,
  getUserClassMemberships,
  normalizeRole,
  requireAdmin,
  requireTeacherOrAdmin,
} = require("../services/classScope");

async function authenticateToken(req, res, next) {
  const token = req.headers.authorization?.split(" ")[1];
  if (!token) return res.status(401).json({ message: "未登入" });

  let decodedUser;
  try {
    decodedUser = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return res.status(403).json({ message: "登入過期，請重新登入" });
  }

  try {
    await ensureClassSchema();
    const [rows] = await pool.query(
      `SELECT id, username, display_name, NULL AS email, role, gender, class_id, group_id, is_group_leader, is_active
       FROM users
       WHERE id = ?
       LIMIT 1`,
      [decodedUser.id],
    );
    const user = rows[0];

    if (!user) {
      return res.status(401).json({ message: "帳號資料不存在，請重新登入" });
    }
    if (Number(user.is_active) === 0) {
      return res.status(403).json({ message: "此帳號已停用" });
    }

    const role = normalizeRole(user.role || decodedUser.role || "student");
    const classes = role === "teacher" || role === "admin"
      ? await getUserClassMemberships(user.id)
      : [];
    const activeClass = classes.find((item) => item.isActive) || classes[0] || null;
    const classId = user.class_id || activeClass?.classId || null;

    req.user = {
      ...decodedUser,
      id: user.id,
      username: user.username,
      displayName: user.display_name || user.username,
      email: user.email,
      role,
      gender: user.gender || null,
      class_id: classId,
      classId,
      classes,
      group_id: user.group_id || null,
      groupId: user.group_id || null,
      is_group_leader: Boolean(user.is_group_leader),
      isGroupLeader: Boolean(user.is_group_leader),
    };
    next();
  } catch (error) {
    console.error("驗證登入狀態失敗：", error);
    return res.status(500).json({ message: "驗證登入狀態失敗" });
  }
}

function requireTeacher(req, res, next) {
  return requireTeacherOrAdmin(req, res, next);
}

module.exports = {
  authenticateToken,
  requireTeacher,
  requireTeacherOrAdmin,
  requireAdmin,
};
