/**
 * CityAuncel maintainability notes
 * 檔案用途：後端 auth 功能 API 路由，負責註冊、登入與 /me 同步。
 */

const express = require("express");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");

const pool = require("../db");
const { authenticateToken } = require("../middleware/auth");
const { insertStudentActivityLog } = require("../services/activityLog");
const {
  ensureClassSchema,
  ensureDefaultClass,
  getUserClassMemberships,
  listClassesForUser,
  normalizeRole,
  resolveClassIdFromCode,
} = require("../services/classScope");

function createAuthRoutes({
  ensureUsersGenderColumn,
  ensureStudentCoinBalance,
  getRequestUserProfile,
  mapGroupName,
}) {
  const router = express.Router();

  router.post("/api/register", async (req, res) => {
    try {
      await ensureUsersGenderColumn();
      await ensureClassSchema();
      const { username, password, gender, classCode, displayName } = req.body;
      const trimmedUsername = String(username || "").trim();
      const trimmedDisplayName = String(displayName || trimmedUsername).trim();
      if (!trimmedUsername || !password || !["male", "female"].includes(String(gender || ""))) {
        return res.status(400).json({ message: "請填寫完整資料，並選擇性別" });
      }

      const trimmedClassCode = String(classCode || "").trim();
      if (!trimmedClassCode) {
        return res.status(400).json({ message: "請輸入老師提供的班級代碼" });
      }

      const classInfo = await resolveClassIdFromCode(trimmedClassCode);
      if (!classInfo) {
        return res.status(400).json({ message: "班級代碼不存在或已停用，請向老師確認" });
      }

      const passwordHash = await bcrypt.hash(password, 10);
      const [result] = await pool.query(
        `INSERT INTO users (username, display_name, password_hash, role, gender, class_id, group_id, is_group_leader)
         VALUES (?, ?, ?, 'student', ?, ?, NULL, 0)`,
        [trimmedUsername, trimmedDisplayName || trimmedUsername, passwordHash, String(gender), classInfo.classId],
      );

      await ensureStudentCoinBalance(result.insertId);
      res.json({ message: "註冊成功", className: classInfo.className, classCode: classInfo.classCode });
    } catch (error) {
      console.error(error);
      if (error.code === "ER_DUP_ENTRY") {
        return res.status(409).json({ message: "帳號已被使用" });
      }
      res.status(500).json({ message: "伺服器錯誤" });
    }
  });

  router.post("/api/login", async (req, res) => {
    try {
      await ensureUsersGenderColumn();
      await ensureClassSchema();
      const { account, password } = req.body;
      if (!account || !password) {
        return res.status(400).json({ message: "請輸入帳號與密碼" });
      }

      const [users] = await pool.query(
        `SELECT u.id, u.username, u.display_name, NULL AS email, u.password_hash, u.role, u.gender,
                u.class_id, c.class_name AS class_name, c.class_code AS class_code,
                u.group_id, u.is_group_leader, u.is_active
         FROM users u
         LEFT JOIN teacher_classes c ON c.id = u.class_id
         WHERE u.username = ?`,
        [account],
      );

      if (users.length === 0) return res.status(401).json({ message: "帳號或密碼錯誤" });

      const user = users[0];
      if (Number(user.is_active) === 0) return res.status(403).json({ message: "此帳號已停用" });

      const isMatch = await bcrypt.compare(password, user.password_hash);
      if (!isMatch) return res.status(401).json({ message: "帳號或密碼錯誤" });

      const role = normalizeRole(user.role || "student");
      if (role === "student") {
        await ensureStudentCoinBalance(user.id);
      }

      const classes = role === "teacher" || role === "admin" ? await getUserClassMemberships(user.id) : [];
      const activeClass = classes.find((item) => item.isActive) || classes[0] || null;
      const classId = user.class_id || activeClass?.classId || null;

      const token = jwt.sign(
        { id: user.id, username: user.username, email: user.email, role, classId },
        process.env.JWT_SECRET,
        { expiresIn: "7d" },
      );

      if (role === "student") {
        insertStudentActivityLog({
          userId: user.id,
          username: user.username,
          role,
          gender: user.gender || null,
          groupId: user.group_id || null,
          eventType: "login",
          eventLabel: "學生登入",
          metadata: { account, classId: user.class_id || null },
        });
      }

      res.json({
        message: "登入成功",
        token,
        user: {
          id: user.id,
          username: user.username,
          displayName: user.display_name || user.username,
          email: user.email,
          role,
          classId,
          className: user.class_name || activeClass?.className || null,
          classCode: user.class_code || activeClass?.classCode || null,
          classes,
          groupId: user.group_id || null,
          groupName: mapGroupName(user.group_id),
          isGroupLeader: Boolean(user.is_group_leader),
          gender: user.gender || null,
        },
      });
    } catch (error) {
      console.error(error);
      res.status(500).json({ message: "伺服器錯誤" });
    }
  });

  router.get("/api/me", authenticateToken, async (req, res) => {
    try {
      const user = await getRequestUserProfile(req.user.id);
      if (!user) return res.status(404).json({ message: "找不到使用者" });

      const role = normalizeRole(user.role || "student");
      const groupId = user.group_id || null;
      const classId = user.class_id || req.user.classId || null;
      const classes = await listClassesForUser({ ...req.user, role, class_id: classId });
      let groupMembers = [];
      if (groupId) {
        const [memberRows] = await pool.query(
          `SELECT id, username, display_name, NULL AS email, is_group_leader
           FROM users
           WHERE group_id = ?
             AND COALESCE(role, 'student') = 'student'
             AND (class_id <=> ?)
           ORDER BY is_group_leader DESC, id ASC`,
          [groupId, classId],
        );
        groupMembers = memberRows.map((member) => ({
          id: member.id,
          username: member.username,
          name: member.display_name || member.username,
          email: member.email,
          isGroupLeader: Boolean(member.is_group_leader),
        }));
      }

      const activeClass = classes.find((item) => Number(item.classId) === Number(classId)) || classes[0] || null;
      res.json({
        user: {
          id: user.id,
          username: user.username,
          displayName: user.display_name || user.username,
          email: user.email,
          role,
          classId,
          className: activeClass?.className || null,
          classCode: activeClass?.classCode || null,
          classes,
          groupId,
          groupName: mapGroupName(groupId),
          isGroupLeader: Boolean(user.is_group_leader),
          groupMembers,
        },
      });
    } catch (error) {
      console.error(error);
      res.status(500).json({ message: "同步使用者資料失敗" });
    }
  });

  return router;
}

module.exports = createAuthRoutes;
