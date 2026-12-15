/**
 * Staff, roles & permissions, staff performance, audit log and plan modules.
 * Shapes mirror backend/app/api/access.py, admin.py (staff + modules), reports.py (/reports/staff, /reports/me).
 */
import { api } from './client';
import type { TableInfo } from './types';

// --- Permissions & roles -----------------------------------------------------------------------------------

export interface PermissionDef {
  code: string;
  description: string;
  /** Module the permission belongs to (null = always available) */
  feature: string | null;
  /** False when the business's plan lacks (or the owner hid) that module */
  available: boolean;
}

export interface PermissionGroup {
  group: string;
  permissions: PermissionDef[];
}

export interface RoleDef {
  id: string;
  key: string;
  name: string;
  description: string | null;
  permissions: string[];
  is_system: boolean;
  /** False only for the owner role (always full access) */
  editable: boolean;
  /** Active staff with this role */
  staff_count: number;
}

export interface RoleInput {
  name: string;
  description?: string | null;
  permissions: string[];
}

// --- Staff --------------------------------------------------------------------------------------------------

export interface StaffAccount {
  id: string;
  email: string;
  full_name: string | null;
  /** Any role key: built-in (owner, manager, cashier, waiter, kitchen) or a custom role */
  role: string;
  role_name: string;
  is_active: boolean;
  location_id: string | null;
}

export interface StaffCreateInput {
  full_name: string;
  email: string;
  phone?: string | null;
  role: string;
  password: string;
}

export interface StaffUpdateInput {
  full_name?: string;
  role?: string;
  is_active?: boolean;
  password?: string;
}

// --- Performance --------------------------------------------------------------------------------------------

export interface StaffPerformance {
  staff_id: string;
  name: string;
  role?: string | null;
  /** Completed orders taken (waiter on the bill) */
  orders: number;
  sales: number;
  average_bill: number;
  tables_served: number;
  covers: number;
  items: number;
  /** Bills this person closed (collected payment) */
  bills_settled: number;
  collected: number;
  cancelled: number;
}

// --- Audit log ----------------------------------------------------------------------------------------------

export interface AuditEntry {
  id: string;
  action: string;
  label: string;
  actor_name: string | null;
  actor_staff_id: string | null;
  entity_type: string | null;
  entity_id: string | null;
  summary: string | null;
  details: Record<string, unknown> | null;
  created_at: string;
}

export interface AuditPage {
  total: number;
  items: AuditEntry[];
}

export interface AuditQuery {
  action?: string;
  staff_id?: string;
  /** ISO timestamps in UTC (the server compares them without converting time zones) */
  date_from?: string;
  date_to?: string;
  limit?: number;
  offset?: number;
}

// --- Plan modules -------------------------------------------------------------------------------------------

export interface ModuleInfo {
  key: string;
  name: string;
  in_plan: boolean;
  hidden: boolean;
  enabled: boolean;
}

export interface ModulesInfo {
  plan_key: string;
  plan_name: string;
  limits: Record<string, number | null>;
  modules: ModuleInfo[];
}

// --- Tables (waiter assignment) -----------------------------------------------------------------------------

export interface AssignableTable extends TableInfo {
  /** Waiter / captain who looks after this table. Undefined when the server doesn't support assignment yet. */
  assigned_staff_id?: string | null;
}

const enc = encodeURIComponent;

/** Named `teamApi` so it doesn't clash with `accessApi.me()` in endpoints.ts. */
export const teamApi = {
  permissions: () => api.get<PermissionGroup[]>('/access/permissions'),

  roles: () => api.get<RoleDef[]>('/roles'),
  createRole: (body: RoleInput) => api.post<RoleDef>('/roles', body),
  updateRole: (key: string, body: Partial<RoleInput>) => api.put<RoleDef>(`/roles/${enc(key)}`, body),
  resetRole: (key: string) => api.post<RoleDef>(`/roles/${enc(key)}/reset`),
  deleteRole: (key: string) => api.delete<{ success: boolean }>(`/roles/${enc(key)}`),

  staff: () => api.get<StaffAccount[]>('/staff'),
  createStaff: (body: StaffCreateInput) => api.post<StaffAccount>('/staff', body),
  updateStaff: (id: string, body: StaffUpdateInput) => api.put<StaffAccount>(`/staff/${enc(id)}`, body),

  staffPerformance: (date_from?: string, date_to?: string) => api.get<StaffPerformance[]>('/reports/staff', { query: { date_from, date_to } }),
  myPerformance: (date_from?: string, date_to?: string) => api.get<StaffPerformance>('/reports/me', { query: { date_from, date_to } }),

  audit: (q: AuditQuery = {}) => api.get<AuditPage>('/audit', { query: { ...q } }),

  modules: () => api.get<ModulesInfo>('/modules'),
  updateModules: (hidden: string[]) => api.put<ModulesInfo>('/modules', { hidden }),

  tables: () => api.get<AssignableTable[]>('/tables'),
  assignTable: (tableId: string, staffId: string | null) => api.put<AssignableTable>(`/tables/${enc(tableId)}`, { assigned_staff_id: staffId }),
};


// --- Attendance ---------------------------------------------------------------------------------------------
export interface AttendanceRecord {
  id: string;
  staff_id: string;
  work_date: string;
  clock_in: string;
  clock_out: string | null;
  status: string;
  note: string | null;
}

export const attendanceApi = {
  history: (date_from?: string, date_to?: string, staff_id?: string) =>
    api.get<AttendanceRecord[]>('/attendance', { query: { date_from, date_to, staff_id, limit: 200 } }),
  punchIn: () => api.post<AttendanceRecord>('/attendance/punch-in'),
  punchOut: () => api.post<AttendanceRecord>('/attendance/punch-out'),
};


// --- Leave requests -----------------------------------------------------------------------------------------
export interface LeaveRequest {
  id: string; staff_id: string; start_date: string; end_date: string; leave_type: string;
  reason: string | null; status: 'pending' | 'approved' | 'rejected'; review_note: string | null;
  reviewed_at: string | null; created_at: string;
}
export const leaveApi = {
  list: (status?: string) => api.get<LeaveRequest[]>('/leave', { query: { status } }),
  create: (body: { start_date: string; end_date: string; leave_type: string; reason?: string }) => api.post<LeaveRequest>('/leave', body),
  review: (id: string, status: 'approved' | 'rejected', review_note?: string) => api.patch<LeaveRequest>(`/leave/${encodeURIComponent(id)}`, { status, review_note }),
};


// --- Payroll and overtime -----------------------------------------------------------------------------------
export interface PayrollEntry {
  id: string; staff_id: string; period_start: string; period_end: string; base_salary: string;
  overtime_hours: string; overtime_rate: string; overtime_pay: string; bonus: string; deductions: string;
  net_pay: string; currency: string; note: string | null; status: 'draft' | 'approved' | 'paid'; paid_at: string | null;
}
export const payrollApi = {
  list: (staff_id?: string) => api.get<PayrollEntry[]>('/payroll', { query: { staff_id } }),
  create: (body: { staff_id: string; period_start: string; period_end: string; base_salary: string; overtime_hours: string; overtime_rate: string; bonus: string; deductions: string; currency: string; note?: string }) => api.post<PayrollEntry>('/payroll', body),
  setStatus: (id: string, status: 'draft' | 'approved' | 'paid') => api.patch<PayrollEntry>(`/payroll/${encodeURIComponent(id)}`, { status }),
};
