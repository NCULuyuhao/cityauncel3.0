/**
 * CityAuncel maintainability notes
 * 檔案用途：後端 gameStatus 功能 API 路由；任務開關改為依班級隔離。
 */

const express = require("express");

const { authenticateToken, requireTeacher } = require("../middleware/auth");
const { resolveRequestClassId } = require("../services/classScope");

function createGameStatusRoutes({ getGameSetting, setGameSetting, publishRealtimeEvent }) {
  const router = express.Router();

  async function getClassId(req, options = {}) {
    return resolveRequestClassId(req, { required: false, ...options });
  }

  function withClass(payload, classId) {
    return { ...payload, classId: classId || null };
  }

  router.get("/api/map-task-status", authenticateToken, async (req, res) => {
    try {
      const classId = await getClassId(req);
      const status = await getGameSetting("map_task_status", { isOpen: false }, { classId });
      res.json(withClass({ isOpen: Boolean(status.isOpen) }, classId));
    } catch (error) {
      console.error(error);
      res.status(500).json({ message: "讀取地圖任務狀態失敗" });
    }
  });

  router.put("/api/map-task-status", authenticateToken, requireTeacher, async (req, res) => {
    try {
      const classId = await getClassId(req, { required: true });
      const isOpen = Boolean(req.body?.isOpen);
      await setGameSetting("map_task_status", { isOpen }, { classId, updatedBy: req.user.id });
      const payload = withClass({ message: isOpen ? "地圖任務已開啟" : "地圖任務已關閉", isOpen }, classId);
      publishRealtimeEvent("map-task-status", payload);
      publishRealtimeEvent("teacher-controls", { mapTaskOpen: isOpen, classId });
      res.json(payload);
    } catch (error) {
      console.error(error);
      res.status(error.statusCode || 500).json({ message: error.statusCode ? error.message : "更新地圖任務狀態失敗" });
    }
  });

  router.get("/api/inquiry-task-status", authenticateToken, async (req, res) => {
    try {
      const classId = await getClassId(req);
      const status = await getGameSetting("inquiry_task_status", { isOpen: true }, { classId });
      res.json(withClass({ isOpen: status.isOpen !== false }, classId));
    } catch (error) {
      console.error(error);
      res.status(500).json({ message: "讀取探究調查狀態失敗" });
    }
  });

  router.put("/api/inquiry-task-status", authenticateToken, requireTeacher, async (req, res) => {
    try {
      const classId = await getClassId(req, { required: true });
      const isOpen = Boolean(req.body?.isOpen);
      await setGameSetting("inquiry_task_status", { isOpen }, { classId, updatedBy: req.user.id });
      const payload = withClass({ message: isOpen ? "探究調查已開啟" : "探究調查已關閉", isOpen }, classId);
      publishRealtimeEvent("inquiry-task-status", payload);
      publishRealtimeEvent("teacher-controls", { inquiryTaskOpen: isOpen, classId });
      res.json(payload);
    } catch (error) {
      console.error(error);
      res.status(error.statusCode || 500).json({ message: error.statusCode ? error.message : "更新探究調查狀態失敗" });
    }
  });

  router.get("/api/card-pack-status", authenticateToken, async (req, res) => {
    try {
      const classId = await getClassId(req);
      const status = await getGameSetting("card_pack_status", { isOpen: false }, { classId });
      res.json(withClass({ isOpen: Boolean(status.isOpen) }, classId));
    } catch (error) {
      console.error(error);
      res.status(500).json({ message: "讀取石虎卡包狀態失敗" });
    }
  });

  router.put("/api/card-pack-status", authenticateToken, requireTeacher, async (req, res) => {
    try {
      const classId = await getClassId(req, { required: true });
      const isOpen = Boolean(req.body?.isOpen);
      await setGameSetting("card_pack_status", {
        isOpen,
        updatedAt: new Date().toISOString(),
      }, { classId, updatedBy: req.user.id });
      const payload = withClass({ message: isOpen ? "抽卡已開啟" : "抽卡已關閉", isOpen }, classId);
      publishRealtimeEvent("card-pack-status", payload);
      publishRealtimeEvent("teacher-controls", { cardPackOpen: isOpen, classId });
      res.json(payload);
    } catch (error) {
      console.error(error);
      res.status(error.statusCode || 500).json({ message: error.statusCode ? error.message : "更新石虎卡包狀態失敗" });
    }
  });

  router.get("/api/student-screen-lock", authenticateToken, async (req, res) => {
    try {
      const classId = await getClassId(req);
      const status = await getGameSetting("student_screen_lock", { locked: false, isLocked: false }, { classId });
      const locked = Boolean(status.locked ?? status.isLocked);
      res.json(withClass({ locked, isLocked: locked }, classId));
    } catch (error) {
      console.error(error);
      res.status(500).json({ message: "讀取學生畫面鎖定狀態失敗" });
    }
  });

  router.put("/api/student-screen-lock", authenticateToken, requireTeacher, async (req, res) => {
    try {
      const classId = await getClassId(req, { required: true });
      const locked = typeof req.body?.locked === "boolean" ? req.body.locked : Boolean(req.body?.isLocked);
      await setGameSetting("student_screen_lock", { locked, isLocked: locked, updatedAt: new Date().toISOString() }, { classId, updatedBy: req.user.id });
      const payload = withClass({ message: locked ? "學生畫面已鎖定" : "學生畫面已解鎖", locked, isLocked: locked }, classId);
      publishRealtimeEvent("student-screen-lock", payload);
      publishRealtimeEvent("teacher-controls", { studentScreenLocked: locked, classId });
      res.json(payload);
    } catch (error) {
      console.error(error);
      res.status(error.statusCode || 500).json({ message: error.statusCode ? error.message : "更新學生畫面鎖定狀態失敗" });
    }
  });

  return router;
}

module.exports = createGameStatusRoutes;
