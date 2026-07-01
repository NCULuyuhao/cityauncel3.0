/**
 * CityAuncel maintainability notes
 * 檔案用途：後端 gameSettings 共用服務；現在支援全域設定與班級專屬設定。
 */

const pool = require("../db");
const { parseJSON } = require("./schemaUtils");
const { ensureClassSchema } = require("./classScope");

async function getGameSetting(key, fallback, options = {}) {
  const classId = Number(options?.classId || 0) || null;
  if (classId) {
    await ensureClassSchema();
    const [classRows] = await pool.query(
      "SELECT setting_value FROM class_game_settings WHERE class_id = ? AND setting_key = ?",
      [classId, key],
    );
    if (classRows.length > 0) return parseJSON(classRows[0].setting_value, fallback);
  }

  const [rows] = await pool.query(
    "SELECT setting_value FROM game_settings WHERE setting_key = ?",
    [key],
  );
  if (rows.length === 0) return fallback;
  return parseJSON(rows[0].setting_value, fallback);
}

async function setGameSetting(key, value, options = {}) {
  const classId = Number(options?.classId || 0) || null;
  const updatedBy = Number(options?.updatedBy || 0) || null;
  const serializedValue = JSON.stringify(value);

  if (classId) {
    await ensureClassSchema();
    await pool.query(
      `INSERT INTO class_game_settings (class_id, setting_key, setting_value, updated_by)
       VALUES (?, ?, ?, ?) AS new_setting
       ON DUPLICATE KEY UPDATE
         setting_value = new_setting.setting_value,
         updated_by = new_setting.updated_by,
         updated_at = CURRENT_TIMESTAMP`,
      [classId, key, serializedValue, updatedBy],
    );
    return;
  }

  await pool.query(
    `INSERT INTO game_settings (setting_key, setting_value)
     VALUES (?, ?) AS new_setting
     ON DUPLICATE KEY UPDATE
       setting_value = new_setting.setting_value,
       updated_at = CURRENT_TIMESTAMP`,
    [key, serializedValue],
  );
}

module.exports = {
  getGameSetting,
  setGameSetting,
};
