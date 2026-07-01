/**
 * CityAuncel maintainability notes
 * 檔案用途：前端 teacherDashboardApi API 封裝，讓頁面與功能模組不用直接撰寫 fetch 細節。
 * 維護重點：這裡只補充閱讀脈絡與流程責任，避免改動既有功能邏輯。
 */

import { requestJson } from "./apiClient";
import { appendActiveClassQuery } from "../storage/classContextStorage";

export function getTeacherLearningDashboard<TDashboard = unknown>(token?: string, classId?: number | string | null) {
  return requestJson<TDashboard>(appendActiveClassQuery("/api/teacher/learning-dashboard", classId), {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
}

export type DashboardClassOption = {
  classId: number;
  className: string;
  classCode: string;
  isActive?: boolean;
};

export function getDashboardClassOptions(token?: string) {
  return requestJson<{ classes?: DashboardClassOption[] }>("/api/admin/classes", {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
}
