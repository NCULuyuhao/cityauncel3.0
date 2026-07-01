/**
 * CityAuncel maintainability notes
 * 檔案用途：前端 controlApi API 封裝，讓頁面與功能模組不用直接撰寫 fetch 細節。
 * 維護重點：這裡只補充閱讀脈絡與流程責任，避免改動既有功能邏輯。
 */

import { authHeaders, requestJson } from "./apiClient";
import { appendActiveClassQuery } from "../storage/classContextStorage";
import type {
  ApiRecord,
  FinalDecisionSettlementApi,
  OpenStatusApi,
  ScreenLockStatusApi,
  VotingStatusApi,
} from "./homeApi";

export type TeacherControlStatuses = {
  inquiryTask: OpenStatusApi;
  mapTask: OpenStatusApi;
  cardPack: OpenStatusApi;
  voting: VotingStatusApi;
  screenLock: ScreenLockStatusApi;
  finalDecision: FinalDecisionSettlementApi;
};

export type TeacherGroupCardPackLockApi = ApiRecord & {
  groupId:
    | "environment"
    | "government"
    | "farming"
    | "animal"
    | "greenEnergy"
    | "education";
  groupName: string;
  isLocked: boolean;
  selectedCardIds: string[];
  reason?: string;
  lockedBy?: number | string | null;
  lockedAt?: string | null;
  unlockVersion?: string | null;
};

export type TeacherGroupCardPackLocksApi = ApiRecord & {
  locks?: TeacherGroupCardPackLockApi[];
  groups?: TeacherGroupCardPackLockApi[];
};

export type TeacherPlayersApi = ApiRecord & {
  players?: Array<{
    id: number | string;
    name?: string;
    username?: string;
    email?: string;
    groupId?: string | number | null;
    isGroupLeader?: boolean;
  }>;
};

export type TeacherActionMessageApi = ApiRecord & {
  message?: string;
  title?: string;
  groups?: TeacherGroupCardPackLockApi[];
};

export async function getTeacherControlStatuses(
  token: string,
  classId?: number | string | null,
): Promise<TeacherControlStatuses> {
  const headers = { Authorization: `Bearer ${token}` };
  const [inquiryTask, mapTask, cardPack, voting, screenLock, finalDecision] =
    await Promise.all([
      requestJson<OpenStatusApi>(
        appendActiveClassQuery("/api/inquiry-task-status", classId),
        { headers },
      ),
      requestJson<OpenStatusApi>(
        appendActiveClassQuery("/api/map-task-status", classId),
        { headers },
      ),
      requestJson<OpenStatusApi>(
        appendActiveClassQuery("/api/card-pack-status", classId),
        { headers },
      ),
      requestJson<VotingStatusApi>(
        appendActiveClassQuery("/api/suspect-voting-status", classId),
        { headers },
      ),
      requestJson<ScreenLockStatusApi>(
        appendActiveClassQuery("/api/student-screen-lock", classId),
        { headers },
      ),
      requestJson<FinalDecisionSettlementApi>(
        appendActiveClassQuery("/api/final-decision-settlement", classId),
        { headers },
      ),
    ]);
  return { inquiryTask, mapTask, cardPack, voting, screenLock, finalDecision };
}

export function getTeacherGroupCardPackLocks(
  token: string,
  classId?: number | string | null,
) {
  return requestJson<TeacherGroupCardPackLocksApi>(
    appendActiveClassQuery("/api/teacher/group-card-pack-locks", classId),
    {
      headers: { Authorization: `Bearer ${token}` },
    },
  );
}

export function unlockTeacherGroupCardPack(
  token: string,
  groupId: string,
  classId?: number | string | null,
) {
  return requestJson<TeacherActionMessageApi>(
    appendActiveClassQuery(
      `/api/teacher/group-card-pack-locks/${encodeURIComponent(groupId)}`,
      classId,
    ),
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
}

export function unlockAllTeacherGroupCardPacks(
  token: string,
  classId?: number | string | null,
) {
  return requestJson<TeacherActionMessageApi>(
    appendActiveClassQuery("/api/teacher/group-card-pack-locks", classId),
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
}

export function updateStudentScreenLock(
  token: string,
  isLocked: boolean,
  classId?: number | string | null,
) {
  return requestJson<ScreenLockStatusApi>(
    appendActiveClassQuery("/api/student-screen-lock", classId),
    {
      method: "PUT",
      headers: authHeaders(token),
      body: JSON.stringify({ isLocked }),
    },
  );
}

export function updateInquiryTaskStatus(
  token: string,
  isOpen: boolean,
  classId?: number | string | null,
) {
  return requestJson<OpenStatusApi>(
    appendActiveClassQuery("/api/inquiry-task-status", classId),
    {
      method: "PUT",
      headers: authHeaders(token),
      body: JSON.stringify({ isOpen }),
    },
  );
}

export function updateMapTaskStatus(
  token: string,
  isOpen: boolean,
  classId?: number | string | null,
) {
  return requestJson<OpenStatusApi>(
    appendActiveClassQuery("/api/map-task-status", classId),
    {
      method: "PUT",
      headers: authHeaders(token),
      body: JSON.stringify({ isOpen }),
    },
  );
}

export function updateCardPackStatus(
  token: string,
  isOpen: boolean,
  classId?: number | string | null,
) {
  return requestJson<OpenStatusApi>(
    appendActiveClassQuery("/api/card-pack-status", classId),
    {
      method: "PUT",
      headers: authHeaders(token),
      body: JSON.stringify({ isOpen }),
    },
  );
}

export function updateSuspectVotingStatus(
  token: string,
  isOpen: boolean,
  classId?: number | string | null,
) {
  return requestJson<VotingStatusApi>(
    appendActiveClassQuery("/api/suspect-voting-status", classId),
    {
      method: "PUT",
      headers: authHeaders(token),
      body: JSON.stringify({ isOpen }),
    },
  );
}

export function finishSuspectVotingApi(
  token: string,
  classId?: number | string | null,
) {
  return requestJson<VotingStatusApi>(
    appendActiveClassQuery("/api/suspect-voting-finish", classId),
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
}

export function finalizeDecisionSettlementApi(
  token: string,
  classId?: number | string | null,
) {
  return requestJson<FinalDecisionSettlementApi>(
    appendActiveClassQuery("/api/final-decision-settlement", classId),
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
}

export function closeDecisionSettlementApi(
  token: string,
  classId?: number | string | null,
) {
  return requestJson<FinalDecisionSettlementApi>(
    appendActiveClassQuery("/api/final-decision-settlement/close", classId),
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
}

export function clearTeacherDatabaseData(token: string, confirmText: string) {
  return requestJson<TeacherActionMessageApi>("/api/teacher/database-data", {
    method: "DELETE",
    headers: authHeaders(token),
    body: JSON.stringify({ confirmText }),
  });
}

export function getTeacherPlayers(
  token: string,
  classId?: number | string | null,
) {
  return requestJson<TeacherPlayersApi>(
    appendActiveClassQuery("/api/teacher/players", classId),
    {
      headers: { Authorization: `Bearer ${token}` },
    },
  );
}

export function saveTeacherPlayerGroups(
  token: string,
  assignments: unknown[],
  classId?: number | string | null,
) {
  return requestJson<TeacherActionMessageApi>(
    appendActiveClassQuery("/api/teacher/players/groups", classId),
    {
      method: "PUT",
      headers: authHeaders(token),
      body: JSON.stringify({ assignments }),
    },
  );
}

export function settleTeacherDecisionCardRound(
  token: string,
  classId?: number | string | null,
) {
  return requestJson<TeacherActionMessageApi>(
    appendActiveClassQuery("/api/teacher/decision-card-round/settle", classId),
    {
      method: "POST",
      headers: authHeaders(token),
    },
    60000,
  );
}

export type AdminClassApi = ApiRecord & {
  classId: number;
  className: string;
  classCode: string;
  isActive?: boolean;
  studentCount?: number;
  teachers?: Array<{
    teacherId: number;
    username: string;
    displayName?: string;
    roleInClass?: string;
  }>;
};

export type AdminUserApi = ApiRecord & {
  id: number;
  username: string;
  displayName?: string;
  role: "student" | "teacher" | "admin";
  gender?: "male" | "female" | null;
  classId?: number | null;
  className?: string | null;
  classCode?: string | null;
  groupId?: string | null;
  isGroupLeader?: boolean;
  isActive?: boolean;
};

export function getAdminClasses(token: string) {
  return requestJson<{ classes: AdminClassApi[] }>("/api/admin/classes", {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export function createAdminClass(
  token: string,
  payload: {
    className: string;
    classCode?: string;
    description?: string;
    teacherUsername?: string;
    teacherDisplayName?: string;
    teacherPassword?: string;
  },
) {
  return requestJson<AdminClassApi & { message?: string }>(
    "/api/admin/classes",
    {
      method: "POST",
      headers: authHeaders(token),
      body: JSON.stringify(payload),
    },
  );
}

export function getAdminUsers(token: string) {
  return requestJson<{ users: AdminUserApi[] }>("/api/admin/users", {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export function createAdminUser(
  token: string,
  payload: {
    username: string;
    password: string;
    displayName?: string;
    role: "student" | "teacher" | "admin";
    classId?: number | null;
    gender?: "male" | "female" | null;
  },
) {
  return requestJson<{ message?: string; userId: number; username: string; role: string; classId?: number | null }>(
    "/api/admin/users",
    {
      method: "POST",
      headers: authHeaders(token),
      body: JSON.stringify(payload),
    },
  );
}

export function updateAdminUserRole(
  token: string,
  userId: number,
  role: "student" | "teacher" | "admin",
  classId?: number | null,
) {
  return requestJson<{ message?: string; userId: number; role: string }>(
    `/api/admin/users/${encodeURIComponent(userId)}/role`,
    {
      method: "PATCH",
      headers: authHeaders(token),
      body: JSON.stringify({ role, classId }),
    },
  );
}

export function assignTeacherToAdminClass(
  token: string,
  classId: number,
  teacherId: number,
) {
  return requestJson<{ message?: string; classId: number; teacherId: number }>(
    `/api/admin/classes/${encodeURIComponent(classId)}/teachers`,
    {
      method: "POST",
      headers: authHeaders(token),
      body: JSON.stringify({ teacherId }),
    },
  );
}

export function removeTeacherFromAdminClass(
  token: string,
  classId: number,
  teacherId: number,
) {
  return requestJson<{ message?: string; classId: number; teacherId: number }>(
    `/api/admin/classes/${encodeURIComponent(classId)}/teachers/${encodeURIComponent(teacherId)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
}

export function clearAdminClassGameData(
  token: string,
  classId: number,
  confirmText: string,
) {
  return requestJson<TeacherActionMessageApi>(
    `/api/admin/classes/${encodeURIComponent(classId)}/game-data`,
    {
      method: "DELETE",
      headers: authHeaders(token),
      body: JSON.stringify({ confirmText }),
    },
  );
}

export function updateAdminUserProfile(
  token: string,
  userId: number,
  payload: {
    displayName?: string;
    classId?: number | null;
    gender?: "male" | "female" | null;
    isActive?: boolean;
  },
) {
  return requestJson<{ message?: string; userId: number }>(
    `/api/admin/users/${encodeURIComponent(userId)}`,
    {
      method: "PATCH",
      headers: authHeaders(token),
      body: JSON.stringify(payload),
    },
  );
}

export function resetAdminUserPassword(
  token: string,
  userId: number,
  password: string,
) {
  return requestJson<{ message?: string; userId: number }>(
    `/api/admin/users/${encodeURIComponent(userId)}/password`,
    {
      method: "PATCH",
      headers: authHeaders(token),
      body: JSON.stringify({ password }),
    },
  );
}

export function updateAdminClass(
  token: string,
  classId: number,
  payload: { className?: string; classCode?: string; isActive?: boolean },
) {
  return requestJson<AdminClassApi & { message?: string }>(
    `/api/admin/classes/${encodeURIComponent(classId)}`,
    {
      method: "PATCH",
      headers: authHeaders(token),
      body: JSON.stringify(payload),
    },
  );
}
