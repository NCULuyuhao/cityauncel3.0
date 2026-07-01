const ACTIVE_CLASS_ID_KEY = "cityauncel_active_class_id";

export function readActiveClassId(): number | null {
  if (typeof window === "undefined") return null;
  const value = Number(window.localStorage.getItem(ACTIVE_CLASS_ID_KEY));
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function clearActiveClassId() {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(ACTIVE_CLASS_ID_KEY);
}

export function saveActiveClassId(classId: number | string | null | undefined) {
  if (typeof window === "undefined") return;
  const value = Number(classId || 0);
  if (!Number.isFinite(value) || value <= 0) {
    clearActiveClassId();
    return;
  }
  window.localStorage.setItem(ACTIVE_CLASS_ID_KEY, String(value));
}

export function appendActiveClassQuery(path: string, explicitClassId?: number | string | null): string {
  const classId = Number(explicitClassId || readActiveClassId() || 0);
  if (!Number.isFinite(classId) || classId <= 0) return path;
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}classId=${encodeURIComponent(String(classId))}`;
}
