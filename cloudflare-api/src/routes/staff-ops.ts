import { Hono, type Context } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";
import { fromMinorUnits, toMinorUnits } from "../lib/decimal";

const ops = new Hono<BusinessAuthEnv>();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (v: unknown): v is string => {
  if (typeof v !== "string" || !DATE_RE.test(v)) return false;
  const parsed = Date.parse(v + "T00:00:00Z");
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === v;
};
const jsonObject = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const todayInBusinessZone = (timezone?: string) => {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone || "Asia/Colombo", year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(new Date());
    const part = (type: string) => parts.find((p) => p.type === type)?.value || "";
    return `${part("year")}-${part("month")}-${part("day")}`;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
};
const decimalString = (value: unknown, maxDigits: number): string | null => {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const text = String(value).trim();
  if (!/^(0|[1-9]\\d*)(?:\\.\\d{1,2})?$/.test(text) || text.replace(".", "").length > maxDigits) return null;
  try {
    const minor = toMinorUnits(text, 2);
    return minor < 0n ? null : fromMinorUnits(minor, 2);
  } catch { return null; }
};
const multiplyMoney = (left: string, right: string): bigint => {
  const product = toMinorUnits(left, 2) * toMinorUnits(right, 2);
  const quotient = product / 100n, remainder = product % 100n;
  return quotient + (remainder >= 50n ? 1n : 0n);
};
const attendanceItem = (row: Record<string, unknown>) => ({
  id: row.id, staff_id: row.staff_id, work_date: row.work_date,
  clock_in: row.clock_in, clock_out: row.clock_out ?? null, status: row.status, note: row.note ?? null,
});
const leaveItem = (row: Record<string, unknown>) => ({
  id: row.id, staff_id: row.staff_id, start_date: row.start_date, end_date: row.end_date,
  leave_type: row.leave_type, reason: row.reason ?? null, status: row.status,
  review_note: row.review_note ?? null, reviewed_at: row.reviewed_at ?? null, created_at: row.created_at,
});
const payrollItem = (row: Record<string, unknown>) => {
  const base = toMinorUnits(String(row.base_salary ?? "0"), 2);
  const hours = String(row.overtime_hours ?? "0");
  const rate = String(row.overtime_rate ?? "0");
  const bonus = toMinorUnits(String(row.bonus ?? "0"), 2);
  const deductions = toMinorUnits(String(row.deductions ?? "0"), 2);
  const overtime = multiplyMoney(hours, rate);
  return {
    id: row.id, staff_id: row.staff_id, period_start: row.period_start, period_end: row.period_end,
    base_salary: fromMinorUnits(base, 2), overtime_hours: fromMinorUnits(toMinorUnits(hours, 2), 2),
    overtime_rate: fromMinorUnits(toMinorUnits(rate, 2), 2),
    overtime_pay: fromMinorUnits(overtime, 2), bonus: fromMinorUnits(bonus, 2), deductions: fromMinorUnits(deductions, 2),
    net_pay: fromMinorUnits(base + overtime + bonus - deductions, 2), currency: row.currency,
    note: row.note ?? null, status: row.status, paid_at: row.paid_at ?? null,
  };
};

ops.use("/staff", requireBusinessAuth);
ops.use("/staff/*", requireBusinessAuth);
ops.use("/attendance", requireBusinessAuth);
ops.use("/attendance/*", requireBusinessAuth);
ops.use("/leave", requireBusinessAuth);
ops.use("/leave/*", requireBusinessAuth);
ops.use("/leave-requests", requireBusinessAuth);
ops.use("/leave-requests/*", requireBusinessAuth);
ops.use("/payroll", requireBusinessAuth);
ops.use("/payroll/*", requireBusinessAuth);

// Staff directory: return the same raw-array shape consumed by teamApi.staff().
ops.get("/staff", requireBusinessPermission("staff.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const result = await c.env.DB.prepare(`SELECT u.id,u.username AS email,u.full_name,u.role,
    COALESCE(r.name,u.role) AS role_name,u.location_id,u.is_active
    FROM users u LEFT JOIN roles r ON r.tenant_id=u.tenant_id AND r.key=u.role
    WHERE u.tenant_id=? ORDER BY u.full_name COLLATE NOCASE`)
    .bind(tenantId).all<Record<string, unknown>>();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load staff" } }, 503);
  return c.json(result.results);
});

// Attendance: the app uses /punch-in and /punch-out and expects raw records.
ops.get("/attendance", requireBusinessPermission("staff.self"), async (c) => {
  const principal = c.get("businessPrincipal");
  const staffId = c.req.query("staff_id");
  const from = c.req.query("date_from") ?? c.req.query("from");
  const to = c.req.query("date_to") ?? c.req.query("to");
  const limitRaw = Number(c.req.query("limit") ?? 100);
  const offsetRaw = Number(c.req.query("offset") ?? 0);
  if ((staffId && !UUID_RE.test(staffId)) || (from && !validDate(from)) || (to && !validDate(to)) ||
      (from && to && from > to) || !Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 500 ||
      !Number.isInteger(offsetRaw) || offsetRaw < 0) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid attendance filters" } }, 400);
  }
  const where = ["a.tenant_id=?"]; const values: unknown[] = [principal.tenantId];
  if (principal.role !== "owner") {
    if (!principal.staffId) return c.json({ success: false, error: { code: "FORBIDDEN", message: "Staff profile required" } }, 403);
    where.push("a.staff_id=?"); values.push(principal.staffId);
  } else if (staffId) { where.push("a.staff_id=?"); values.push(staffId); }
  if (from) { where.push("a.work_date>=?"); values.push(from); }
  if (to) { where.push("a.work_date<=?"); values.push(to); }
  const result = await c.env.DB.prepare(`SELECT a.id,a.staff_id,a.work_date,a.clock_in,a.clock_out,a.status,a.note
    FROM attendance_records a WHERE ${where.join(" AND ")}
    ORDER BY a.work_date DESC,a.clock_in DESC LIMIT ? OFFSET ?`)
    .bind(...values, limitRaw, offsetRaw).all<Record<string, unknown>>();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load attendance" } }, 503);
  return c.json(result.results.map(attendanceItem));
});

const punchIn = async (c: Context<BusinessAuthEnv>) => {
  const principal = c.get("businessPrincipal");
  if (!principal.staffId) return c.json({ success: false, error: { code: "FORBIDDEN", message: "This account is not linked to a staff profile" } }, 403);
  const body = jsonObject(await c.req.json<unknown>().catch(() => null));
  const note = body?.note;
  if (note !== undefined && note !== null && (typeof note !== "string" || note.length > 500))
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid attendance note" } }, 400);
  const id = crypto.randomUUID();
  const result = await c.env.DB.prepare(`INSERT INTO attendance_records (id,tenant_id,staff_id,work_date,clock_in,status,note)
    SELECT ?,?,?,?,CURRENT_TIMESTAMP,'present',?
    WHERE EXISTS (SELECT 1 FROM users WHERE id=? AND tenant_id=? AND is_active=1)
      AND NOT EXISTS (SELECT 1 FROM attendance_records WHERE tenant_id=? AND staff_id=? AND clock_out IS NULL)`)
    .bind(id, principal.tenantId, principal.staffId, todayInBusinessZone(c.env.TIMEZONE), note ?? null,
      principal.staffId, principal.tenantId, principal.tenantId, principal.staffId).run();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not record clock-in" } }, 503);
  if ((result.meta?.changes ?? 0) !== 1) return c.json({ success: false, error: { code: "SHIFT_ALREADY_OPEN", message: "You are already clocked in or your staff profile is inactive" } }, 409);
  const row = await c.env.DB.prepare("SELECT id,staff_id,work_date,clock_in,clock_out,status,note FROM attendance_records WHERE id=? AND tenant_id=?")
    .bind(id, principal.tenantId).first<Record<string, unknown>>();
  return c.json(row ? attendanceItem(row) : { id, staff_id: principal.staffId, work_date: todayInBusinessZone(c.env.TIMEZONE), clock_in: new Date().toISOString(), clock_out: null, status: "present", note: note ?? null }, 201);
};
const punchOut = async (c: Context<BusinessAuthEnv>) => {
  const principal = c.get("businessPrincipal");
  if (!principal.staffId) return c.json({ success: false, error: { code: "FORBIDDEN", message: "This account is not linked to a staff profile" } }, 403);
  const result = await c.env.DB.prepare(`UPDATE attendance_records SET clock_out=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP
    WHERE id=(SELECT id FROM attendance_records WHERE tenant_id=? AND staff_id=? AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 1)
      AND tenant_id=? AND staff_id=? AND clock_out IS NULL`)
    .bind(principal.tenantId, principal.staffId, principal.tenantId, principal.staffId).run();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not record clock-out" } }, 503);
  if ((result.meta?.changes ?? 0) !== 1) return c.json({ success: false, error: { code: "NO_OPEN_SHIFT", message: "No active clock-in found" } }, 409);
  const row = await c.env.DB.prepare("SELECT id,staff_id,work_date,clock_in,clock_out,status,note FROM attendance_records WHERE tenant_id=? AND staff_id=? ORDER BY clock_in DESC LIMIT 1")
    .bind(principal.tenantId, principal.staffId).first<Record<string, unknown>>();
  return c.json(row ? attendanceItem(row) : { success: true });
};
ops.post("/attendance/punch-in", requireBusinessPermission("staff.self"), punchIn);
ops.post("/attendance/punch-out", requireBusinessPermission("staff.self"), punchOut);
// Keep the previous Worker paths as backward-compatible aliases.
ops.post("/attendance/clock-in", requireBusinessPermission("attendance.clock"), punchIn);
ops.post("/attendance/clock-out", requireBusinessPermission("attendance.clock"), punchOut);

// Leave: mirror /leave raw-array contract and prevent past/overlapping requests.
ops.get("/leave", requireBusinessPermission("staff.self"), async (c) => {
  const principal = c.get("businessPrincipal");
  const status = c.req.query("status");
  if (status && !["pending", "approved", "rejected"].includes(status))
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid leave status" } }, 400);
  const where = ["l.tenant_id=?"]; const values: unknown[] = [principal.tenantId];
  if (principal.role !== "owner") {
    if (!principal.staffId) return c.json({ success: false, error: { code: "FORBIDDEN", message: "Staff profile required" } }, 403);
    where.push("l.staff_id=?"); values.push(principal.staffId);
  }
  if (status) { where.push("l.status=?"); values.push(status); }
  const result = await c.env.DB.prepare(`SELECT l.id,l.staff_id,l.start_date,l.end_date,l.leave_type,l.reason,l.status,l.review_note,l.reviewed_at,l.created_at
    FROM leave_requests l WHERE ${where.join(" AND ")} ORDER BY l.created_at DESC LIMIT 300`)
    .bind(...values).all<Record<string, unknown>>();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load leave requests" } }, 503);
  return c.json(result.results.map(leaveItem));
});
ops.post("/leave", requireBusinessPermission("leave.request"), async (c) => {
  const principal = c.get("businessPrincipal");
  if (!principal.staffId) return c.json({ success: false, error: { code: "FORBIDDEN", message: "Staff profile required" } }, 403);
  const input = jsonObject(await c.req.json<unknown>().catch(() => null));
  const start = input?.start_date; const end = input?.end_date;
  const kind = input?.leave_type ?? "annual"; const reason = input?.reason;
  if (!validDate(start) || !validDate(end) || start > end || start < todayInBusinessZone(c.env.TIMEZONE) ||
      typeof kind !== "string" || kind.length < 2 || kind.length > 30 ||
      (reason !== undefined && reason !== null && (typeof reason !== "string" || reason.length > 1000)))
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid leave dates, type or reason" } }, 400);
  const id = crypto.randomUUID();
  // Keep overlap detection inside the write statement so concurrent requests cannot
  // both pass a separate read-before-write check for the same staff member.
  const result = await c.env.DB.prepare(`INSERT INTO leave_requests
    (id,tenant_id,staff_id,start_date,end_date,leave_type,reason,status)
    SELECT ?,?,?,?,?,?,?,'pending'
    WHERE EXISTS (SELECT 1 FROM users WHERE id=? AND tenant_id=? AND is_active=1)
      AND NOT EXISTS (
        SELECT 1 FROM leave_requests WHERE tenant_id=? AND staff_id=?
          AND status IN ('pending','approved') AND start_date<=? AND end_date>=?
      )`)
    .bind(id, principal.tenantId, principal.staffId, start, end, kind, reason ?? null,
      principal.staffId, principal.tenantId, principal.tenantId, principal.staffId, end, start).run();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not submit leave request" } }, 503);
  if ((result.meta?.changes ?? 0) !== 1) return c.json({ success: false, error: { code: "LEAVE_OVERLAP_OR_INACTIVE_STAFF", message: "A pending or approved leave request overlaps these dates, or the staff profile is inactive" } }, 409);
  const row = await c.env.DB.prepare("SELECT id,staff_id,start_date,end_date,leave_type,reason,status,review_note,reviewed_at,created_at FROM leave_requests WHERE id=? AND tenant_id=?")
    .bind(id, principal.tenantId).first<Record<string, unknown>>();
  return c.json(row ? leaveItem(row) : { id, staff_id: principal.staffId, start_date: start, end_date: end, leave_type: kind, reason: reason ?? null, status: "pending" }, 201);
});
ops.patch("/leave/:id", requireBusinessPermission("leave.manage"), async (c) => {
  const principal = c.get("businessPrincipal");
  const id = c.req.param("id"); const input = jsonObject(await c.req.json<unknown>().catch(() => null));
  if (!UUID_RE.test(id) || !input || !["approved", "rejected"].includes(String(input.status)) ||
      (input.review_note !== undefined && input.review_note !== null && (typeof input.review_note !== "string" || input.review_note.length > 1000)))
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid leave review" } }, 400);
  if (principal.role !== "owner") return c.json({ success: false, error: { code: "FORBIDDEN", message: "Only the owner can review leave requests" } }, 403);
  // Approval must re-check other approved requests in the same write statement;
  // this mirrors the FastAPI rule and avoids approving overlapping leave periods.
  const result = await c.env.DB.prepare(`UPDATE leave_requests SET status=?,reviewer_staff_id=?,review_note=?,
    reviewed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP
    WHERE id=? AND tenant_id=? AND status='pending'
      AND (? <> 'approved' OR NOT EXISTS (
        SELECT 1 FROM leave_requests other
        WHERE other.tenant_id=leave_requests.tenant_id
          AND other.staff_id=leave_requests.staff_id
          AND other.id<>leave_requests.id AND other.status='approved'
          AND other.start_date<=leave_requests.end_date
          AND other.end_date>=leave_requests.start_date
      ))`)
    .bind(input.status, principal.staffId, input.review_note ?? null, id, principal.tenantId, input.status).run();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not review leave request" } }, 503);
  if ((result.meta?.changes ?? 0) !== 1) return c.json({ success: false, error: { code: "NOT_FOUND_OR_REVIEWED", message: "Leave request not found or already reviewed" } }, 409);
  const row = await c.env.DB.prepare("SELECT id,staff_id,start_date,end_date,leave_type,reason,status,review_note,reviewed_at,created_at FROM leave_requests WHERE id=? AND tenant_id=?")
    .bind(id, principal.tenantId).first<Record<string, unknown>>();
  return c.json(row ? leaveItem(row) : { success: true });
});

// Payroll: staff see only their own entries; owner manages and transitions draft -> approved -> paid.
ops.get("/payroll", requireBusinessPermission("staff.self"), async (c) => {
  const principal = c.get("businessPrincipal");
  const staffId = c.req.query("staff_id"); const periodStart = c.req.query("period_start");
  if (staffId && !UUID_RE.test(staffId)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid staff_id" } }, 400);
  const where = ["p.tenant_id=?"]; const values: unknown[] = [principal.tenantId];
  if (principal.role !== "owner") {
    if (!principal.staffId) return c.json({ success: false, error: { code: "FORBIDDEN", message: "Staff profile required" } }, 403);
    where.push("p.staff_id=?"); values.push(principal.staffId);
  } else if (staffId) { where.push("p.staff_id=?"); values.push(staffId); }
  if (periodStart) { if (!validDate(periodStart)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid period_start" } }, 400); where.push("p.period_start=?"); values.push(periodStart); }
  const result = await c.env.DB.prepare(`SELECT p.id,p.staff_id,p.period_start,p.period_end,p.base_salary,p.overtime_hours,p.overtime_rate,p.bonus,p.deductions,p.currency,p.note,p.status,p.paid_at
    FROM payroll_entries p WHERE ${where.join(" AND ")} ORDER BY p.period_start DESC LIMIT 300`)
    .bind(...values).all<Record<string, unknown>>();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load payroll" } }, 503);
  return c.json(result.results.map(payrollItem));
});
ops.post("/payroll", requireBusinessPermission("payroll.manage"), async (c) => {
  const principal = c.get("businessPrincipal");
  if (principal.role !== "owner") return c.json({ success: false, error: { code: "FORBIDDEN", message: "Only the owner can create payroll entries" } }, 403);
  const input = jsonObject(await c.req.json<unknown>().catch(() => null));
  const staffId = input?.staff_id; const start = input?.period_start; const end = input?.period_end;
  const base = input?.base_salary; const hours = input?.overtime_hours ?? 0; const rate = input?.overtime_rate ?? 0;
  const bonus = input?.bonus ?? 0; const deductions = input?.deductions ?? 0; const currency = input?.currency ?? "LKR"; const note = input?.note;
  const baseValue = decimalString(base, 12), hoursValue = decimalString(hours, 8), rateValue = decimalString(rate, 12);
  const bonusValue = decimalString(bonus, 12), deductionsValue = decimalString(deductions, 12);
  const numeric = [baseValue, hoursValue, rateValue, bonusValue, deductionsValue];
  if (typeof staffId !== "string" || !UUID_RE.test(staffId) || !validDate(start) || !validDate(end) || start > end ||
      numeric.some((v) => v === null) ||
      typeof currency !== "string" || !/^[A-Za-z]{3,8}$/.test(currency) ||
      (note !== undefined && note !== null && (typeof note !== "string" || note.length > 1000)))
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid payroll details" } }, 400);
  const staff = await c.env.DB.prepare("SELECT id FROM users WHERE id=? AND tenant_id=? AND is_active=1").bind(staffId, principal.tenantId).first();
  if (!staff) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Active staff member not found" } }, 404);
  const gross = toMinorUnits(baseValue!, 2) + multiplyMoney(hoursValue!, rateValue!) + toMinorUnits(bonusValue!, 2);
  if (toMinorUnits(deductionsValue!, 2) > gross) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Deductions cannot exceed gross salary" } }, 400);
  const id = crypto.randomUUID();
  const result = await c.env.DB.prepare("INSERT INTO payroll_entries (id,tenant_id,staff_id,period_start,period_end,base_salary,overtime_hours,overtime_rate,bonus,deductions,currency,note,status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'draft')")
    .bind(id, principal.tenantId, staffId, start, end, baseValue, hoursValue, rateValue, bonusValue, deductionsValue, currency.toUpperCase(), note ?? null).run();
  if (!result.success) return c.json({ success: false, error: { code: "PAYROLL_CONFLICT", message: "Could not create payroll entry; this staff member may already have an entry for that period" } }, 409);
  const row = await c.env.DB.prepare("SELECT id,staff_id,period_start,period_end,base_salary,overtime_hours,overtime_rate,bonus,deductions,currency,note,status,paid_at FROM payroll_entries WHERE id=? AND tenant_id=?")
    .bind(id, principal.tenantId).first<Record<string, unknown>>();
  return c.json(row ? payrollItem(row) : { id, staff_id: staffId, period_start: start, period_end: end, status: "draft" }, 201);
});
ops.patch("/payroll/:id", requireBusinessPermission("payroll.manage"), async (c) => {
  const principal = c.get("businessPrincipal");
  const id = c.req.param("id"); const input = jsonObject(await c.req.json<unknown>().catch(() => null));
  const status = input?.status;
  if (!UUID_RE.test(id) || !["draft", "approved", "paid"].includes(String(status)))
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid payroll status" } }, 400);
  if (principal.role !== "owner") return c.json({ success: false, error: { code: "FORBIDDEN", message: "Only the owner can update payroll status" } }, 403);
  const row = await c.env.DB.prepare("SELECT status FROM payroll_entries WHERE id=? AND tenant_id=?").bind(id, principal.tenantId).first<{ status: string }>();
  if (!row) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Payroll entry not found" } }, 404);
  const allowed: Record<string, string[]> = { draft: ["draft", "approved"], approved: ["approved", "paid"], paid: ["paid"] };
  if (!allowed[row.status]?.includes(String(status)))
    return c.json({ success: false, error: { code: "INVALID_STATUS_TRANSITION", message: "Payroll status can only move draft → approved → paid" } }, 409);
  const result = await c.env.DB.prepare("UPDATE payroll_entries SET status=?,paid_at=CASE WHEN ?='paid' THEN COALESCE(paid_at,CURRENT_TIMESTAMP) ELSE paid_at END,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=? AND status=?")
    .bind(status, status, id, principal.tenantId, row.status).run();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not update payroll status" } }, 503);
  if ((result.meta?.changes ?? 0) !== 1) return c.json({ success: false, error: { code: "CONCURRENT_UPDATE", message: "Payroll entry changed; reload and try again" } }, 409);
  const updated = await c.env.DB.prepare("SELECT id,staff_id,period_start,period_end,base_salary,overtime_hours,overtime_rate,bonus,deductions,currency,note,status,paid_at FROM payroll_entries WHERE id=? AND tenant_id=?")
    .bind(id, principal.tenantId).first<Record<string, unknown>>();
  return c.json(updated ? payrollItem(updated) : { success: true });
});

// Compatibility aliases retained for existing Worker clients.
ops.get("/leave-requests", requireBusinessPermission("leave.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const result = await c.env.DB.prepare("SELECT id,staff_id,start_date,end_date,leave_type,reason,status,review_note,reviewed_at,created_at FROM leave_requests WHERE tenant_id=? ORDER BY created_at DESC LIMIT 300").bind(tenantId).all<Record<string, unknown>>();
  return c.json(result.results.map(leaveItem));
});
ops.post("/leave-requests", requireBusinessPermission("leave.request"), async (c) => c.redirect("/api/v1/leave", 307));

export default ops;
