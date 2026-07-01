/**
 * CityAuncel maintainability notes
 * 檔案用途：後端 teacher 功能 API 路由，負責接收請求、檢查參數並回傳 JSON 結果。
 * 維護重點：這裡只補充閱讀脈絡與流程責任，避免改動既有功能邏輯。
 */

const express = require("express");
const bcrypt = require("bcrypt");
const { createTeacherLearningDashboardService } = require("../services/teacherLearningDashboard");
const { mapGroupOwnerId, mapClassOwnerId } = require("../services/mapDecisionService");
const {
  ensureClassSchema,
  resolveRequestClassId,
  assertCanAccessClass,
  listClassesForUser,
  createClassCode,
  normalizeRole,
} = require("../services/classScope");

function createTeacherRoutes(dependencies) {
  const {
    pool,
    authenticateToken,
    requireTeacher,
    requireAdmin,
    GROUPS,
    parseJSON,
    mapGroupName,
    publishRealtimeEvent,
    setGameSetting,
    votingService,
    ensureUsersGenderColumn,
    ensureDataCardSourcesTable,
    ensureMapChoicesTable,
    ensureInquiryNormalizedTables,
    ensureLearningDashboardIndexes,
    ensureDecisioncardsTable,
    insertDecisioncardLog,
    buildTeacherDecisioncardsPayload,
    getDecisioncardByGroupId,
    getAllDecisioncards,
    settleCurrentDecisionRound,
    getAcceptedDecisioncards,
  } = dependencies;

  const router = express.Router();

  function normalizeGroupId(value) {
    const groupId = String(value || "").trim();
    if (!groupId || groupId === "unassigned" || groupId === "null") return null;
    return GROUPS[groupId] ? groupId : null;
  }

  async function getMapGroupLockRealtimePayload(extra = {}) {
    const classId = Number(extra.classId || 0) || null;
    const groupParams = [];
    let groupWhere = "group_id IS NOT NULL AND COALESCE(role, 'student') = 'student'";
    if (classId) {
      groupWhere += " AND class_id = ?";
      groupParams.push(classId);
    }
    const [groups] = await pool.query(
      `SELECT group_id AS groupId,
              COUNT(*) AS memberCount,
              SUM(CASE WHEN is_group_leader = 1 THEN 1 ELSE 0 END) AS leaderCount
       FROM users
       WHERE ${groupWhere}
       GROUP BY group_id
       HAVING memberCount > 0
       ORDER BY MIN(id) ASC`,
      groupParams,
    );
    const [lockRows] = await pool.query(
      `SELECT ml.group_id AS groupId, ml.locked_by_user_id AS lockedByUserId, ml.locked_at AS lockedAt
       FROM map_locks ml
       LEFT JOIN users u ON u.id = ml.locked_by_user_id
       WHERE ml.scope = 'group' AND ml.group_id IS NOT NULL
         ${classId ? "AND u.class_id = ?" : ""}`,
      classId ? [classId] : [],
    );
    const locksByGroupId = new Map(lockRows.map((row) => [String(row.groupId), row]));
    const groupLockStatuses = groups.map((group) => {
      const groupId = String(group.groupId);
      const lock = locksByGroupId.get(groupId);
      return {
        groupId,
        groupName: mapGroupName(groupId) || GROUPS[groupId]?.name || `小組 ${groupId}`,
        memberCount: Number(group.memberCount || 0),
        leaderCount: Number(group.leaderCount || 0),
        hasLeader: Number(group.leaderCount || 0) > 0,
        isLocked: Boolean(lock),
        lockedAt: lock?.lockedAt || null,
        lockedByUserId: lock?.lockedByUserId || null,
      };
    });
    const lockedCount = groupLockStatuses.filter((status) => status.isLocked).length;
    const totalCount = groupLockStatuses.length;
    return {
      groupLockStatuses,
      groupLockSummary: {
        lockedCount,
        totalCount,
        unlockedCount: Math.max(totalCount - lockedCount, 0),
        allLocked: totalCount > 0 && lockedCount === totalCount,
      },
      allGroupsLocked: totalCount > 0 && lockedCount === totalCount,
      ...extra,
    };
  }

router.get("/api/teacher/group-card-pack-locks", authenticateToken, requireTeacher, async (req, res) => {
  try {
    const classId = await resolveRequestClassId(req, { required: true });
    res.json(await buildTeacherDecisioncardsPayload({ classId }));
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "讀取各組卡牌決策鎖定狀態失敗" });
  }
});



router.delete("/api/teacher/group-card-pack-locks/:groupId", authenticateToken, requireTeacher, async (req, res) => {
  const connection = await pool.getConnection();
  try {
    const groupId = String(req.params.groupId || "").trim();
    if (!GROUPS[groupId]) return res.status(400).json({ message: "小組不存在" });

    const classId = await resolveRequestClassId(req, { required: true });
    await ensureDecisioncardsTable();

    await connection.beginTransaction();
    const previousLock = await getDecisioncardByGroupId(groupId, { connection, forUpdate: true, classId });

    const [result] = await connection.query(
      "DELETE FROM decisioncards WHERE class_id = ? AND group_id = ?",
      [classId, groupId],
    );

    if (previousLock) {
      await insertDecisioncardLog({
        connection,
        classId,
        groupId,
        actionType: "teacher_unlock_group",
        lockedByUserId: req.user.id,
        selectedCardIds: previousLock.selectedCardIds,
        lockReason: previousLock.reason,
        coreCardId: previousLock.coreCardId,
        roundNo: previousLock.roundNo,
      });
    }

    await connection.commit();

    const payload = {
      message: `${GROUPS[groupId].name} 已解鎖，該組學生會回到九張卡牌畫面`,
      groupId,
      unlockedCount: Number(result?.affectedRows || 0),
      ...(await buildTeacherDecisioncardsPayload({ classId })),
    };
    publishRealtimeEvent("group-card-pack-lock", { classId, groupId, lock: null, groups: payload.groups });
    res.json(payload);
  } catch (error) {
    await connection.rollback();
    console.error(error);
    res.status(500).json({ message: "解除小組卡牌決策鎖定失敗" });
  } finally {
    connection.release();
  }
});

router.delete("/api/teacher/group-card-pack-locks", authenticateToken, requireTeacher, async (req, res) => {
  const connection = await pool.getConnection();
  try {
    const classId = await resolveRequestClassId(req, { required: true });
    await ensureDecisioncardsTable();

    await connection.beginTransaction();
    const previousLocks = await getAllDecisioncards({ connection, forUpdate: true, classId });

    const [result] = await connection.query("DELETE FROM decisioncards WHERE class_id = ?", [classId]);

    for (const previousLock of previousLocks) {
      await insertDecisioncardLog({
        connection,
        classId,
        groupId: previousLock.groupId,
        actionType: "teacher_unlock_all",
        lockedByUserId: req.user.id,
        selectedCardIds: previousLock.selectedCardIds,
        lockReason: previousLock.reason,
        coreCardId: previousLock.coreCardId,
        roundNo: previousLock.roundNo,
      });
    }

    await connection.commit();

    const payload = {
      message: "已解除全部小組卡牌決策鎖定，全班學生會回到九張卡牌畫面",
      unlockedCount: Number(result?.affectedRows || 0),
      ...(await buildTeacherDecisioncardsPayload({ classId })),
    };
    publishRealtimeEvent("group-card-pack-lock", { classId, groupId: null, lock: null, groups: payload.groups });
    res.json(payload);
  } catch (error) {
    await connection.rollback();
    console.error(error);
    res.status(500).json({ message: "解除全部卡牌決策鎖定失敗" });
  } finally {
    connection.release();
  }
});



router.post("/api/teacher/decision-card-round/settle", authenticateToken, requireTeacher, async (req, res) => {
  const connection = await pool.getConnection();
  try {
    // 只保留一套結算邏輯：教師端路由只負責交易、呼叫 service、廣播與回應。
    // 真正的規則（通過加分、拒絕扣分、核心加分、通過牌進決策區）都集中在 decisioncards service。
    const classId = await resolveRequestClassId(req, { required: true });
    await ensureDecisioncardsTable();
    await connection.beginTransaction();
    const settlement = await settleCurrentDecisionRound({ connection, classId });
    await connection.commit();

    const teacherPayload = await buildTeacherDecisioncardsPayload({ classId });
    const payload = {
      ...teacherPayload,
      classId,
      message: `第 ${settlement.roundNo} 輪已結算，通過牌已進入決策區，其他牌回到各組手牌。`,
      roundNo: settlement.nextRoundNo,
      settledRoundNo: settlement.roundNo,
      cardResults: settlement.cardResults || [],
      scoresByGroup: settlement.scoresByGroup || {},
      acceptedCards: teacherPayload.acceptedCards || settlement.acceptedCards || [],
      roundHistory: teacherPayload.roundHistory || settlement.roundHistory || [],
      groupScores: teacherPayload.groupScores || settlement.groupScores || [],
      proposals: [],
      votes: [],
      voteSubmissions: [],
      myVotes: [],
    };
    publishRealtimeEvent("decision-card-game", payload);
    publishRealtimeEvent("group-card-pack-lock", { classId, groupId: null, lock: null, groups: teacherPayload.groups });
    res.json(payload);
  } catch (error) {
    await connection.rollback().catch(() => {});
    console.error(error);
    res.status(500).json({ message: "結算本輪決策卡失敗", detail: error?.message || String(error) });
  } finally {
    connection.release();
  }
});

router.get("/api/teacher/players", authenticateToken, requireTeacher, async (req, res) => {
  try {
    await ensureUsersGenderColumn();
    await ensureClassSchema();
    const classId = await resolveRequestClassId(req, { required: true });
    const [rows] = await pool.query(
      `SELECT u.id, u.username, u.display_name, NULL AS email, u.role, u.gender, u.class_id, u.group_id, u.is_group_leader,
              c.class_name AS className, c.class_code AS classCode
       FROM users u
       LEFT JOIN teacher_classes c ON c.id = u.class_id
       WHERE COALESCE(u.role, 'student') = 'student'
         AND u.class_id = ?
       ORDER BY u.group_id ASC, u.is_group_leader DESC, u.id ASC`,
      [classId],
    );
    res.json({
      classId,
      classes: await listClassesForUser(req.user),
      groups: Object.entries(GROUPS).map(([id, group]) => ({ id, name: group.name })),
      players: rows.map((row) => ({
        id: row.id,
        name: row.display_name || row.username,
        username: row.username,
        email: row.email,
        role: row.role || "student",
        gender: row.gender || null,
        classId: row.class_id || null,
        className: row.className || null,
        classCode: row.classCode || null,
        groupId: row.group_id || "unassigned",
        isGroupLeader: Boolean(row.is_group_leader),
      })),
    });
  } catch (error) {
    console.error(error);
    res.status(error.statusCode || 500).json({ message: error.statusCode ? error.message : "讀取學生失敗" });
  }
});

async function saveTeacherGroupAssignments({ req, res, successMessage }) {
  const connection = await pool.getConnection();
  try {
    const { assignments } = req.body;
    if (!Array.isArray(assignments)) return res.status(400).json({ message: "assignments 必須是陣列" });
    await ensureClassSchema();
    const classId = await resolveRequestClassId(req, { required: true, connection });
    await assertCanAccessClass(req.user, classId, connection);

    if (ensureMapChoicesTable) await ensureMapChoicesTable(connection);

    await connection.beginTransaction();
    const affectedGroupIds = new Set();
    const movedUserIds = new Set();

    for (const item of assignments) {
      const userId = Number(item.userId);
      if (!Number.isInteger(userId) || userId <= 0) {
        throw Object.assign(new Error("學生 ID 格式錯誤"), { statusCode: 400 });
      }

      const [[oldUser]] = await connection.query(
        "SELECT group_id, is_group_leader, class_id FROM users WHERE id = ? AND COALESCE(role, 'student') = 'student' FOR UPDATE",
        [userId],
      );
      if (!oldUser || Number(oldUser.class_id || 0) !== Number(classId)) {
        throw Object.assign(new Error("學生不屬於這位教師目前管理的班級"), { statusCode: 403 });
      }
      const oldGroupId = oldUser?.group_id || null;
      const oldIsGroupLeader = Boolean(oldUser?.is_group_leader);
      const groupId = normalizeGroupId(item.groupId);
      const isGroupLeader = groupId && item.isGroupLeader ? 1 : 0;
      if (oldGroupId) affectedGroupIds.add(oldGroupId);
      if (groupId) affectedGroupIds.add(groupId);
      if (String(oldGroupId || "") !== String(groupId || "")) movedUserIds.add(userId);
      if (oldIsGroupLeader !== Boolean(isGroupLeader)) {
        if (oldGroupId) affectedGroupIds.add(oldGroupId);
        if (groupId) affectedGroupIds.add(groupId);
      }

      await connection.query(
        `UPDATE users SET group_id = ?, is_group_leader = ?
         WHERE id = ? AND class_id = ? AND COALESCE(role, 'student') = 'student'`,
        [groupId, isGroupLeader, userId, classId],
      );
    }

    const [groupIds] = await connection.query(
      `SELECT DISTINCT group_id FROM users WHERE group_id IS NOT NULL AND class_id = ? AND COALESCE(role, 'student') = 'student'`,
      [classId],
    );
    for (const row of groupIds) {
      const [leaders] = await connection.query(
        `SELECT id FROM users
         WHERE group_id = ? AND class_id = ? AND is_group_leader = 1 AND COALESCE(role, 'student') = 'student'
         ORDER BY id ASC`,
        [row.group_id, classId],
      );
      if (leaders.length > 1) {
        await connection.query(
          `UPDATE users SET is_group_leader = 0
           WHERE group_id = ? AND class_id = ? AND id <> ? AND COALESCE(role, 'student') = 'student'`,
          [row.group_id, classId, leaders[0].id],
        );
      }
    }

    if (affectedGroupIds.size > 0) {
      const affectedGroupOwners = [...affectedGroupIds].map((groupId) => mapGroupOwnerId(classId, groupId));
      await connection.query(
        `DELETE FROM map_choices WHERE scope = 'group' AND owner_id IN (?)`,
        [affectedGroupOwners],
      );
      await connection.query(
        `DELETE FROM map_locks WHERE scope = 'group' AND owner_id IN (?)`,
        [affectedGroupOwners],
      );
    }
    if (movedUserIds.size > 0) {
      await connection.query(
        `DELETE FROM map_locks WHERE scope = 'personal' AND user_id IN (?)`,
        [[...movedUserIds]],
      );
    }
    await connection.query("DELETE FROM map_choices WHERE scope = 'class' AND owner_id = ?", [mapClassOwnerId(classId)]);
    await connection.commit();

    publishRealtimeEvent(
      "map-lock-updated",
      await getMapGroupLockRealtimePayload({
        scope: "assignment",
        classId,
        affectedGroupIds: [...affectedGroupIds],
        movedUserIds: [...movedUserIds],
      }),
    );

    res.json({ message: movedUserIds.size > 0 ? `${successMessage}，已重置移組學生的個人地圖鎖定狀態` : successMessage });
  } catch (error) {
    await connection.rollback();
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    console.error(error);
    res.status(500).json({ message: "儲存分組失敗" });
  } finally {
    connection.release();
  }
}

router.put("/api/teacher/players/groups", authenticateToken, requireTeacher, async (req, res) => {
  await saveTeacherGroupAssignments({ req, res, successMessage: "分組與組長儲存成功，地圖決策已重新整理" });
});





const teacherLearningDashboardService = createTeacherLearningDashboardService({
  pool,
  GROUPS,
  parseJSON,
  mapGroupName,
  ensureUsersGenderColumn,
  ensureDataCardSourcesTable,
  ensureMapChoicesTable,
  ensureInquiryNormalizedTables,
  ensureLearningDashboardIndexes,
  ensureDecisioncardsTable,
});

router.get(
  "/api/teacher/learning-dashboard",
  authenticateToken,
  requireAdmin,
  teacherLearningDashboardService.getLearningDashboard,
);





const CLEAR_DATABASE_CONFIRM_TEXT = "清空資料表";
const TEACHER_PRESERVED_TABLES_WHEN_CLEARING = ["users", "game_settings", "teacher_classes", "teacher_class_members", "class_game_settings"];

async function getTeacherClearableTables(connection) {
  const [rows] = await connection.query(
    `SELECT TABLE_NAME AS tableName
     FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_TYPE = 'BASE TABLE'
       AND TABLE_NAME NOT IN (?)
     ORDER BY TABLE_NAME`,
    [TEACHER_PRESERVED_TABLES_WHEN_CLEARING],
  );

  return rows.map((row) => row.tableName);
}

async function getExistingTables(connection, tableNames) {
  if (!Array.isArray(tableNames) || tableNames.length === 0) return [];

  const [rows] = await connection.query(
    `SELECT TABLE_NAME AS tableName
     FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME IN (?)`,
    [tableNames],
  );
  const existing = new Set(rows.map((row) => row.tableName));
  return tableNames.filter((tableName) => existing.has(tableName));
}

async function getAutoIncrementTables(connection, tableNames) {
  if (!Array.isArray(tableNames) || tableNames.length === 0) return new Set();

  const [rows] = await connection.query(
    `SELECT TABLE_NAME AS tableName
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME IN (?)
       AND EXTRA LIKE '%auto_increment%'`,
    [tableNames],
  );
  return new Set(rows.map((row) => row.tableName));
}

router.delete("/api/teacher/database-data", authenticateToken, requireAdmin, async (req, res) => {
  const connection = await pool.getConnection();
  try {
    const confirmText = String(req.body?.confirmText || "").trim();
    if (confirmText !== CLEAR_DATABASE_CONFIRM_TEXT) {
      return res.status(400).json({ message: "確認文字錯誤，請輸入「清空資料表」。" });
    }

    const existingTables = await getTeacherClearableTables(connection);
    const autoIncrementTables = await getAutoIncrementTables(connection, existingTables);

    await connection.query("SET FOREIGN_KEY_CHECKS = 0");
    try {
      for (const tableName of existingTables) {
        await connection.query(`DELETE FROM \`${tableName}\``);
        if (autoIncrementTables.has(tableName)) {
          await connection.query(`ALTER TABLE \`${tableName}\` AUTO_INCREMENT = 1`);
        }
      }
    } finally {
      await connection.query("SET FOREIGN_KEY_CHECKS = 1");
    }

    // 保留帳號、班級、教師班級關係與班級流程設定；其他實體資料表會清空。

    const payload = {
      clearedTables: existingTables,
      preservedTables: TEACHER_PRESERVED_TABLES_WHEN_CLEARING,
      clearedAt: new Date().toISOString(),
    };
    publishRealtimeEvent("database-data-cleared", payload);

    res.json({
      message: `資料表已清空，共清空 ${existingTables.length} 個資料表，並保留 users、teacher_classes、teacher_class_members、game_settings 與 class_game_settings。`,
      ...payload,
    });
  } catch (error) {
    try {
      await connection.query("SET FOREIGN_KEY_CHECKS = 1");
    } catch {}
    console.error(error);
    res.status(500).json({ message: "清空資料表失敗" });
  } finally {
    connection.release();
  }
});

// 管理員：班級與帳號權限管理。這些 API 不會顯示給一般 teacher 使用。
router.get("/api/admin/classes", authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureClassSchema();
    const classes = await listClassesForUser(req.user);
    const [teacherRows] = await pool.query(
      `SELECT m.class_id AS classId, u.id AS teacherId, u.username, u.display_name AS displayName, m.role_in_class AS roleInClass
       FROM teacher_class_members m
       JOIN users u ON u.id = m.teacher_id
       WHERE COALESCE(u.role, 'student') = 'teacher'
       ORDER BY m.class_id ASC, u.id ASC`,
    );
    const teachersByClass = new Map();
    teacherRows.forEach((row) => {
      const key = Number(row.classId);
      const current = teachersByClass.get(key) || [];
      current.push({
        teacherId: Number(row.teacherId),
        username: row.username,
        displayName: row.displayName || row.username,
        roleInClass: row.roleInClass,
      });
      teachersByClass.set(key, current);
    });
    res.json({
      classes: classes.map((item) => ({ ...item, teachers: teachersByClass.get(Number(item.classId)) || [] })),
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "讀取班級清單失敗" });
  }
});

router.post("/api/admin/classes", authenticateToken, requireAdmin, async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await ensureUsersGenderColumn();
    await ensureClassSchema();
    const className = String(req.body?.className || "").trim();
    const teacherUsername = String(req.body?.teacherUsername || "").trim();
    const teacherPassword = String(req.body?.teacherPassword || "");
    const teacherDisplayName = String(req.body?.teacherDisplayName || teacherUsername).trim() || teacherUsername;

    if (!className) return res.status(400).json({ message: "請輸入班級名稱" });
    if (!teacherUsername || !teacherPassword) return res.status(400).json({ message: "請輸入教師帳號與教師密碼" });
    if (teacherPassword.length < 4) return res.status(400).json({ message: "教師密碼至少需要 4 碼" });

    const classCode = createClassCode(req.body?.classCode);
    const description = String(req.body?.description || "").trim() || null;
    const passwordHash = await bcrypt.hash(teacherPassword, 10);

    await connection.beginTransaction();
    const [classResult] = await connection.query(
      `INSERT INTO teacher_classes (class_name, class_code, description, is_active, created_by)
       VALUES (?, ?, ?, 1, ?)`,
      [className, classCode, description, req.user.id],
    );
    const classId = Number(classResult.insertId);

    const [teacherResult] = await connection.query(
      `INSERT INTO users (username, display_name, password_hash, role, gender, class_id, group_id, is_group_leader, is_active)
       VALUES (?, ?, ?, 'teacher', NULL, NULL, NULL, 0, 1)`,
      [teacherUsername, teacherDisplayName, passwordHash],
    );
    const teacherId = Number(teacherResult.insertId);

    await connection.query(
      `INSERT INTO teacher_class_members (teacher_id, class_id, role_in_class)
       VALUES (?, ?, 'main_teacher')`,
      [teacherId, classId],
    );

    await connection.commit();
    res.json({
      message: "班級代碼已建立，教師帳號已建立並自動綁定到班級",
      classId,
      className,
      classCode,
      teachers: [{ teacherId, username: teacherUsername, displayName: teacherDisplayName, roleInClass: "main_teacher" }],
    });
  } catch (error) {
    await connection.rollback().catch(() => {});
    console.error(error);
    if (error.code === "ER_DUP_ENTRY") return res.status(409).json({ message: "班級代碼或教師帳號已被使用，請換一組" });
    res.status(500).json({ message: "建立班級與教師帳號失敗" });
  } finally {
    connection.release();
  }
});

router.post("/api/admin/users", authenticateToken, requireAdmin, async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await ensureUsersGenderColumn();
    await ensureClassSchema();

    const username = String(req.body?.username || "").trim();
    const displayName = String(req.body?.displayName || username).trim() || username;
    const password = String(req.body?.password || "");
    const role = normalizeRole(req.body?.role || "teacher");
    const gender = req.body?.gender === "male" || req.body?.gender === "female" ? req.body.gender : null;
    const requestedClassId = Number(req.body?.classId || 0) || null;

    if (!username || !password) return res.status(400).json({ message: "請輸入帳號與密碼" });
    if (password.length < 4) return res.status(400).json({ message: "密碼至少需要 4 碼" });
    if (!["student", "teacher", "admin"].includes(role)) return res.status(400).json({ message: "角色格式錯誤" });

    let classId = null;
    if (role === "student" || role === "teacher") {
      if (!requestedClassId) return res.status(400).json({ message: role === "student" ? "建立學生帳號需指定班級" : "建立教師帳號需指定管理班級" });
      const [[classRow]] = await connection.query(
        "SELECT id FROM teacher_classes WHERE id = ? AND is_active = 1",
        [requestedClassId],
      );
      if (!classRow) return res.status(400).json({ message: "指定班級不存在或已停用" });
      classId = requestedClassId;
    }
    if (role === "student" && !gender) return res.status(400).json({ message: "建立學生帳號需選擇性別" });

    const passwordHash = await bcrypt.hash(password, 10);
    await connection.beginTransaction();
    const [result] = await connection.query(
      `INSERT INTO users (username, display_name, password_hash, role, gender, class_id, group_id, is_group_leader, is_active)
       VALUES (?, ?, ?, ?, ?, ?, NULL, 0, 1)`,
      [username, displayName, passwordHash, role, role === "student" ? gender : null, role === "student" ? classId : null],
    );
    const userId = Number(result.insertId);

    if (role === "teacher") {
      await connection.query(
        `INSERT INTO teacher_class_members (teacher_id, class_id, role_in_class)
         VALUES (?, ?, 'main_teacher')`,
        [userId, classId],
      );
    }

    await connection.commit();
    res.json({
      message: role === "teacher" ? "教師帳號已建立並指派到班級" : role === "admin" ? "管理員帳號已建立" : "學生帳號已建立",
      userId,
      username,
      role,
      classId: role === "student" || role === "teacher" ? classId : null,
    });
  } catch (error) {
    await connection.rollback().catch(() => {});
    console.error(error);
    if (error.code === "ER_DUP_ENTRY") return res.status(409).json({ message: "帳號已被使用" });
    res.status(500).json({ message: "建立使用者失敗" });
  } finally {
    connection.release();
  }
});

router.get("/api/admin/users", authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureUsersGenderColumn();
    await ensureClassSchema();
    const [rows] = await pool.query(
      `SELECT u.id, u.username, u.display_name AS displayName, u.role, u.gender, u.class_id AS classId,
              u.group_id AS groupId, u.is_group_leader AS isGroupLeader, u.is_active AS isActive,
              c.class_name AS className, c.class_code AS classCode
       FROM users u
       LEFT JOIN teacher_classes c ON c.id = u.class_id
       ORDER BY FIELD(COALESCE(u.role, 'student'), 'admin', 'teacher', 'student'), u.id ASC`,
    );
    res.json({
      users: rows.map((row) => ({
        id: Number(row.id),
        username: row.username,
        displayName: row.displayName || row.username,
        role: normalizeRole(row.role || "student"),
        gender: row.gender || null,
        classId: row.classId || null,
        className: row.className || null,
        classCode: row.classCode || null,
        groupId: row.groupId || null,
        isGroupLeader: Boolean(row.isGroupLeader),
        isActive: Number(row.isActive) !== 0,
      })),
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "讀取帳號清單失敗" });
  }
});

router.patch("/api/admin/users/:userId/role", authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureClassSchema();
    const userId = Number(req.params.userId);
    const role = normalizeRole(req.body?.role);
    if (!Number.isInteger(userId) || userId <= 0) return res.status(400).json({ message: "使用者 ID 格式錯誤" });
    if (!['student', 'teacher', 'admin'].includes(role)) return res.status(400).json({ message: "角色格式錯誤" });
    if (userId === req.user.id && role !== "admin") return res.status(400).json({ message: "不能移除自己的 admin 權限" });

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [[target]] = await connection.query("SELECT id, role FROM users WHERE id = ? FOR UPDATE", [userId]);
      if (!target) {
        await connection.rollback();
        return res.status(404).json({ message: "找不到使用者" });
      }

      await connection.query(
        `UPDATE users
         SET role = ?,
             class_id = CASE WHEN ? <> 'student' THEN NULL ELSE class_id END,
             group_id = CASE WHEN ? <> 'student' THEN NULL ELSE group_id END,
             is_group_leader = CASE WHEN ? <> 'student' THEN 0 ELSE is_group_leader END
         WHERE id = ?`,
        [role, role, role, role, userId],
      );

      if (role === "teacher") {
        const classId = Number(req.body?.classId || 0) || null;
        if (!classId) {
          await connection.rollback();
          return res.status(400).json({ message: "設定為 teacher 時必須指定教師要管理的班級" });
        }
        const [[classRow]] = await connection.query("SELECT id FROM teacher_classes WHERE id = ? AND is_active = 1", [classId]);
        if (!classRow) {
          await connection.rollback();
          return res.status(400).json({ message: "指定班級不存在或已停用" });
        }
        await connection.query("DELETE FROM teacher_class_members WHERE teacher_id = ?", [userId]);
        await connection.query(
          `INSERT INTO teacher_class_members (teacher_id, class_id, role_in_class)
           VALUES (?, ?, 'main_teacher')`,
          [userId, classId],
        );
      } else {
        await connection.query("DELETE FROM teacher_class_members WHERE teacher_id = ?", [userId]);
      }

      await connection.commit();
      res.json({ message: "使用者角色已更新", userId, role });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    console.error(error);
    res.status(error.statusCode || 500).json({ message: error.statusCode ? error.message : "更新使用者角色失敗" });
  }
});

router.post("/api/admin/classes/:classId/teachers", authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureClassSchema();
    const classId = Number(req.params.classId);
    const teacherId = Number(req.body?.teacherId);
    if (!Number.isInteger(classId) || classId <= 0 || !Number.isInteger(teacherId) || teacherId <= 0) {
      return res.status(400).json({ message: "班級或教師 ID 格式錯誤" });
    }
    const [[teacher]] = await pool.query("SELECT id, role FROM users WHERE id = ?", [teacherId]);
    if (!teacher) return res.status(404).json({ message: "找不到教師帳號" });
    if (normalizeRole(teacher.role) === "student") {
      await pool.query("UPDATE users SET role = 'teacher', group_id = NULL, is_group_leader = 0 WHERE id = ?", [teacherId]);
    }
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.query("DELETE FROM teacher_class_members WHERE teacher_id = ?", [teacherId]);
      await connection.query(
        `INSERT INTO teacher_class_members (teacher_id, class_id, role_in_class)
         VALUES (?, ?, 'main_teacher')`,
        [teacherId, classId],
      );
      await connection.commit();
    } catch (error) {
      await connection.rollback().catch(() => {});
      throw error;
    } finally {
      connection.release();
    }
    res.json({ message: "已將教師指派到班級", classId, teacherId });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "指派教師失敗" });
  }
});

router.delete("/api/admin/classes/:classId/teachers/:teacherId", authenticateToken, requireAdmin, async (req, res) => {
  try {
    const classId = Number(req.params.classId);
    const teacherId = Number(req.params.teacherId);
    if (!Number.isInteger(classId) || classId <= 0 || !Number.isInteger(teacherId) || teacherId <= 0) {
      return res.status(400).json({ message: "班級或教師 ID 格式錯誤" });
    }
    await pool.query("DELETE FROM teacher_class_members WHERE class_id = ? AND teacher_id = ?", [classId, teacherId]);
    res.json({ message: "已移除教師與班級的管理關係", classId, teacherId });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "移除教師失敗" });
  }
});

async function queryIfExists(connection, sql, params = []) {
  try {
    return await connection.query(sql, params);
  } catch (error) {
    if (error?.code === "ER_BAD_FIELD_ERROR" || error?.code === "ER_NO_SUCH_TABLE") return [[], []];
    throw error;
  }
}

async function moveUserGameDataToClass(connection, userId, nextClassId) {
  const normalizedUserId = Number(userId || 0);
  const normalizedClassId = Number(nextClassId || 0) || null;
  if (!normalizedUserId) return;

  const directUserTables = [
    "inquiry_records",
    "student_rewards",
    "student_unlocked_cards",
    "student_activity_logs",
    "map_choices",
    "map_locks",
    "map_action_logs",
    "barrages",
    "suspect_votes",
    "ai_helper_unlocks",
    "ai_helper_records",
  ];

  for (const tableName of directUserTables) {
    await queryIfExists(
      connection,
      `UPDATE \`${tableName}\` SET class_id = ? WHERE user_id = ?`,
      [normalizedClassId, normalizedUserId],
    );
  }
}

async function deleteClassGameData(connection, classId) {
  const normalizedClassId = Number(classId || 0);
  if (!normalizedClassId) throw Object.assign(new Error("缺少班級 ID"), { statusCode: 400 });

  const [studentRows] = await connection.query(
    "SELECT id FROM users WHERE class_id = ? AND COALESCE(role, 'student') = 'student'",
    [normalizedClassId],
  );
  const [inquiryRows] = await queryIfExists(connection, "SELECT id FROM inquiry_records WHERE class_id = ?", [normalizedClassId]);
  const inquiryIds = inquiryRows.map((row) => Number(row.id)).filter(Boolean);

  const [aiRows] = await queryIfExists(connection, "SELECT id FROM ai_helper_records WHERE class_id = ?", [normalizedClassId]);
  const aiRecordIds = aiRows.map((row) => Number(row.id)).filter(Boolean);
  if (aiRecordIds.length) {
    await queryIfExists(connection, "DELETE FROM ai_helper_record_cards WHERE ai_helper_record_id IN (?)", [aiRecordIds]);
  }

  if (inquiryIds.length) {
    await queryIfExists(connection, "DELETE FROM inquiry_collection_note_cards WHERE note_id IN (SELECT id FROM inquiry_collection_notes WHERE inquiry_record_id IN (?))", [inquiryIds]);
    await queryIfExists(connection, "DELETE FROM inquiry_collection_notes WHERE inquiry_record_id IN (?)", [inquiryIds]);
    await queryIfExists(connection, "DELETE FROM inquiry_record_cards WHERE inquiry_record_id IN (?)", [inquiryIds]);
    await queryIfExists(connection, "DELETE FROM inquiry_orientation_responses WHERE inquiry_record_id IN (?)", [inquiryIds]);
    await queryIfExists(connection, "DELETE FROM inquiry_records WHERE id IN (?)", [inquiryIds]);
  }

  for (const tableName of [
    "student_rewards",
    "student_unlocked_cards",
    "student_activity_logs",
    "map_action_logs",
    "map_locks",
    "map_choices",
    "barrages",
    "suspect_votes",
    "ai_helper_unlocks",
    "ai_helper_records",
  ]) {
    await queryIfExists(connection, `DELETE FROM \`${tableName}\` WHERE class_id = ?`, [normalizedClassId]);
  }

  const ownerPrefix = `${normalizedClassId}:%`;
  await queryIfExists(connection, "DELETE FROM map_choices WHERE owner_id LIKE ? OR owner_id = ?", [ownerPrefix, `${normalizedClassId}:class`]);
  await queryIfExists(connection, "DELETE FROM map_locks WHERE owner_id LIKE ?", [ownerPrefix]);

  for (const tableName of [
    "decisioncards",
    "decisioncard_votes",
    "decisioncard_vote_submissions",
    "decisioncard_vote_records",
    "decisioncard_accepted_cards",
    "decisioncard_round_results",
    "decisioncard_group_scores",
    "decisioncard_round_state",
    "decisioncard_logs",
  ]) {
    await queryIfExists(connection, `DELETE FROM \`${tableName}\` WHERE class_id = ?`, [normalizedClassId]);
  }
  await queryIfExists(connection, "DELETE FROM class_game_settings WHERE class_id = ?", [normalizedClassId]);

  return { studentCount: studentRows.length, inquiryCount: inquiryIds.length };
}

router.delete("/api/admin/classes/:classId/game-data", authenticateToken, requireAdmin, async (req, res) => {
  const connection = await pool.getConnection();
  try {
    const classId = Number(req.params.classId);
    const confirmText = String(req.body?.confirmText || "").trim();
    if (!Number.isInteger(classId) || classId <= 0) return res.status(400).json({ message: "班級 ID 格式錯誤" });
    if (confirmText !== CLEAR_DATABASE_CONFIRM_TEXT) {
      return res.status(400).json({ message: "確認文字錯誤，請輸入「清空資料表」。" });
    }

    await connection.beginTransaction();
    const [[classRow]] = await connection.query("SELECT class_name AS className FROM teacher_classes WHERE id = ? FOR UPDATE", [classId]);
    if (!classRow) {
      await connection.rollback();
      return res.status(404).json({ message: "找不到班級" });
    }
    const stats = await deleteClassGameData(connection, classId);
    await connection.commit();

    const payload = { classId, className: classRow.className, clearedAt: new Date().toISOString(), ...stats };
    publishRealtimeEvent("database-data-cleared", payload);
    res.json({ message: `已清空「${classRow.className}」的遊戲資料，保留班級、教師與學生帳號。`, ...payload });
  } catch (error) {
    await connection.rollback().catch(() => {});
    console.error(error);
    res.status(error.statusCode || 500).json({ message: error.statusCode ? error.message : "清空班級資料失敗" });
  } finally {
    connection.release();
  }
});

router.patch("/api/admin/classes/:classId", authenticateToken, requireAdmin, async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await ensureClassSchema();
    const classId = Number(req.params.classId);
    if (!Number.isInteger(classId) || classId <= 0) return res.status(400).json({ message: "班級 ID 格式錯誤" });
    const fields = [];
    const params = [];
    const shouldSyncAccountActive = typeof req.body?.isActive === "boolean";
    const nextActiveValue = req.body?.isActive ? 1 : 0;

    if (typeof req.body?.className === "string" && req.body.className.trim()) {
      fields.push("class_name = ?");
      params.push(req.body.className.trim());
    }
    if (typeof req.body?.classCode === "string" && req.body.classCode.trim()) {
      fields.push("class_code = ?");
      params.push(createClassCode(req.body.classCode));
    }
    if (shouldSyncAccountActive) {
      fields.push("is_active = ?");
      params.push(nextActiveValue);
    }
    if (!fields.length) return res.status(400).json({ message: "沒有需要更新的班級欄位" });

    await connection.beginTransaction();
    const [[classRow]] = await connection.query(
      "SELECT id, class_name AS className FROM teacher_classes WHERE id = ? LIMIT 1 FOR UPDATE",
      [classId],
    );
    if (!classRow) {
      await connection.rollback();
      return res.status(404).json({ message: "找不到班級" });
    }

    params.push(classId);
    await connection.query(`UPDATE teacher_classes SET ${fields.join(", ")} WHERE id = ?`, params);

    let affectedStudents = 0;
    let affectedTeachers = 0;
    if (shouldSyncAccountActive) {
      const [studentResult] = await connection.query(
        `UPDATE users
         SET is_active = ?
         WHERE class_id = ?
           AND COALESCE(role, 'student') = 'student'`,
        [nextActiveValue, classId],
      );
      affectedStudents = Number(studentResult.affectedRows || 0);

      const [teacherResult] = await connection.query(
        `UPDATE users u
         JOIN teacher_class_members m ON m.teacher_id = u.id
         SET u.is_active = ?
         WHERE m.class_id = ?
           AND COALESCE(u.role, 'student') = 'teacher'`,
        [nextActiveValue, classId],
      );
      affectedTeachers = Number(teacherResult.affectedRows || 0);
    }

    await connection.commit();
    res.json({
      message: shouldSyncAccountActive
        ? `${req.body.isActive ? "已啟用" : "已停用"}班級，並同步${req.body.isActive ? "啟用" : "停用"}該班教師與學生帳號`
        : "班級資料已更新",
      classId,
      accountSync: shouldSyncAccountActive
        ? { isActive: Boolean(req.body.isActive), affectedTeachers, affectedStudents }
        : undefined,
    });
  } catch (error) {
    await connection.rollback().catch(() => {});
    console.error(error);
    if (error.code === "ER_DUP_ENTRY") return res.status(409).json({ message: "班級代碼已被使用" });
    res.status(500).json({ message: "更新班級失敗" });
  } finally {
    connection.release();
  }
});

router.patch("/api/admin/users/:userId", authenticateToken, requireAdmin, async (req, res) => {
  const connection = await pool.getConnection();
  try {
    const userId = Number(req.params.userId);
    if (!Number.isInteger(userId) || userId <= 0) return res.status(400).json({ message: "使用者 ID 格式錯誤" });

    const fields = [];
    const params = [];
    let nextClassId;
    let nextDisplayName;
    let hasActiveUpdate = false;
    const hasClassIdUpdate = Object.prototype.hasOwnProperty.call(req.body || {}, "classId");
    const hasDisplayNameUpdate = typeof req.body?.displayName === "string";

    if (hasDisplayNameUpdate) {
      nextDisplayName = req.body.displayName.trim() || null;
      fields.push("display_name = ?");
      params.push(nextDisplayName);
    }
    if (hasClassIdUpdate) {
      nextClassId = Number(req.body.classId || 0) || null;
      if (nextClassId) {
        const [[classRow]] = await connection.query("SELECT id FROM teacher_classes WHERE id = ? AND is_active = 1", [nextClassId]);
        if (!classRow) return res.status(400).json({ message: "找不到可用的目標班級" });
      }
      fields.push("class_id = ?");
      params.push(nextClassId);
    }
    if (req.body?.gender === "male" || req.body?.gender === "female" || req.body?.gender === null) {
      fields.push("gender = ?");
      params.push(req.body.gender);
    }
    if (typeof req.body?.isActive === "boolean") {
      if (userId === req.user.id && !req.body.isActive) return res.status(400).json({ message: "不能停用自己的帳號" });
      hasActiveUpdate = true;
      fields.push("is_active = ?");
      params.push(req.body.isActive ? 1 : 0);
    }
    if (!fields.length) return res.status(400).json({ message: "沒有需要更新的帳號欄位" });

    await connection.beginTransaction();
    const [[targetUser]] = await connection.query("SELECT id, role, class_id AS classId FROM users WHERE id = ? FOR UPDATE", [userId]);
    if (!targetUser) {
      await connection.rollback();
      return res.status(404).json({ message: "找不到使用者" });
    }

    params.push(userId);
    await connection.query(`UPDATE users SET ${fields.join(", ")} WHERE id = ?`, params);

    // 管理員調整學生班級時，代表「完整改班」：
    // 這位學生已產生的遊戲與研究紀錄也必須同步改到新班級，
    // 並清空原本的小組/組長身分，讓新班級教師重新分組。
    const movedExistingRecords = Boolean(hasClassIdUpdate);
    if (movedExistingRecords) {
      await moveUserGameDataToClass(connection, userId, nextClassId);
      await connection.query(
        `UPDATE users SET group_id = NULL, is_group_leader = 0 WHERE id = ? AND COALESCE(role, 'student') = 'student'`,
        [userId],
      );
    }

    await connection.commit();

    if (movedExistingRecords || hasDisplayNameUpdate || hasActiveUpdate) {
      publishRealtimeEvent("user-profile-updated", {
        userId,
        classId: nextClassId ?? targetUser.classId ?? null,
        previousClassId: targetUser.classId || null,
        displayName: nextDisplayName,
        groupId: movedExistingRecords ? null : undefined,
        changedBy: req.user.id,
        updatedAt: new Date().toISOString(),
      });
    }

    res.json({
      message: movedExistingRecords
        ? "使用者班級已完整更新，既有遊戲紀錄也已同步搬移到新班級，原小組身分已清空"
        : "使用者資料已更新",
      userId,
      movedExistingRecords,
    });
  } catch (error) {
    await connection.rollback().catch(() => {});
    console.error(error);
    res.status(500).json({ message: "更新使用者資料失敗" });
  } finally {
    connection.release();
  }
});

router.patch("/api/admin/users/:userId/password", authenticateToken, requireAdmin, async (req, res) => {
  try {
    const userId = Number(req.params.userId);
    const password = String(req.body?.password || "");
    if (!Number.isInteger(userId) || userId <= 0) return res.status(400).json({ message: "使用者 ID 格式錯誤" });
    if (password.length < 4) return res.status(400).json({ message: "新密碼至少需要 4 個字元" });
    const passwordHash = await bcrypt.hash(password, 10);
    await pool.query("UPDATE users SET password_hash = ? WHERE id = ?", [passwordHash, userId]);
    res.json({ message: "密碼已重設", userId });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "重設密碼失敗" });
  }
});





  return router;
}

module.exports = createTeacherRoutes;
