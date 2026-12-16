import { Hono } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";

const ops = new Hono<BusinessAuthEnv>();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (v: unknown): v is string => { if (typeof v !== "string" || !DATE_RE.test(v)) return false; const parsed = Date.parse(v + "T00:00:00Z"); return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === v; };
ops.use("*", requireBusinessAuth);

ops.get("/staff", requireBusinessPermission("staff.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const result = await c.env.DB.prepare("SELECT id,username,full_name,role,location_id,is_active,created_at FROM users WHERE tenant_id=? ORDER BY full_name COLLATE NOCASE")
    .bind(tenantId).all<Record<string, unknown>>();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load staff" } }, 503);
  return c.json({ success: true, items: result.results });
});

ops.get("/attendance", requireBusinessPermission("attendance.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const staffId = c.req.query("staff_id");
  const from = c.req.query("from");
  const to = c.req.query("to");
  if ((staffId && !UUID_RE.test(staffId)) || (from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to)) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid attendance filters" } }, 400);
  }
  const where = ["a.tenant_id=?"]; const values: unknown[] = [tenantId];
  if (staffId) { where.push("a.staff_id=?"); values.push(staffId); }
  if (from) { where.push("a.work_date>=?"); values.push(from); }
  if (to) { where.push("a.work_date<=?"); values.push(to); }
  const result = await c.env.DB.prepare(`SELECT a.id,a.staff_id,u.full_name,u.username,a.work_date,a.clock_in,a.clock_out,a.status,a.note
    FROM attendance_records a INNER JOIN users u ON u.id=a.staff_id AND u.tenant_id=a.tenant_id
    WHERE ${where.join(" AND ")} ORDER BY a.work_date DESC,a.clock_in DESC LIMIT 500`).bind(...values).all();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load attendance" } }, 503);
  return c.json({ success: true, items: result.results });
});

ops.post("/attendance/clock-in", requireBusinessPermission("attendance.clock"), async (c) => {
  const principal = c.get("businessPrincipal");
  const body = await c.req.json<unknown>().catch(() => ({}));
  const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
  const staffId = input.staff_id === undefined ? principal.staffId : input.staff_id;
  const workDate = input.work_date === undefined ? new Date().toISOString().slice(0,10) : input.work_date;
  const note = input.note;
  if (typeof staffId !== "string" || !UUID_RE.test(staffId) || !validDate(workDate) ||
      (note !== undefined && note !== null && (typeof note !== "string" || note.length > 500))) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid staff, work date or note" } }, 400);
  }
  if (staffId !== principal.staffId && principal.role !== "owner" && principal.role !== "manager") return c.json({ success: false, error: { code: "FORBIDDEN", message: "You can only clock in for your own account" } }, 403);
  const staff = await c.env.DB.prepare("SELECT id FROM users WHERE id=? AND tenant_id=? AND is_active=1").bind(staffId, principal.tenantId).first();
  if (!staff) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Active staff member not found" } }, 404);
  const id = crypto.randomUUID();
  // Insert only when this staff member has no open shift. The predicate is evaluated
  // by SQLite in the same statement, preventing duplicate open shifts from concurrent requests.
  const result = await c.env.DB.prepare(`INSERT INTO attendance_records (id,tenant_id,staff_id,work_date,clock_in,note)
    SELECT ?,?,?,?,CURRENT_TIMESTAMP,?
    WHERE NOT EXISTS (
      SELECT 1 FROM attendance_records
      WHERE tenant_id=? AND staff_id=? AND clock_out IS NULL
    )`).bind(id, principal.tenantId, staffId, workDate, note ?? null, principal.tenantId, staffId).run();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not record clock-in" } }, 503);
  if ((result.meta?.changes ?? 0) !== 1) return c.json({ success: false, error: { code: "SHIFT_ALREADY_OPEN", message: "This staff member already has an open attendance shift" } }, 409);
  return c.json({ success: true, attendance_id: id, staff_id: staffId, work_date: workDate, status: "clocked_in" }, 201);
});

ops.post("/attendance/clock-out", requireBusinessPermission("attendance.clock"), async (c) => {
  const principal = c.get("businessPrincipal");
  const body = await c.req.json<unknown>().catch(() => ({}));
  const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
  const staffId = input.staff_id === undefined ? principal.staffId : input.staff_id;
  if (typeof staffId !== "string" || !UUID_RE.test(staffId)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid staff_id" } }, 400);
  if (staffId !== principal.staffId && principal.role !== "owner" && principal.role !== "manager") return c.json({ success: false, error: { code: "FORBIDDEN", message: "You can only clock out your own account" } }, 403);
  const result = await c.env.DB.prepare("UPDATE attendance_records SET clock_out=CURRENT_TIMESTAMP,status='present',updated_at=CURRENT_TIMESTAMP WHERE id=(SELECT id FROM attendance_records WHERE tenant_id=? AND staff_id=? AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 1) AND tenant_id=? AND staff_id=? AND clock_out IS NULL")
    .bind(principal.tenantId, staffId, principal.tenantId, staffId).run();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not record clock-out" } }, 503);
  if ((result.meta?.changes ?? 0) !== 1) return c.json({ success: false, error: { code: "NO_OPEN_SHIFT", message: "No open attendance shift was found" } }, 409);
  return c.json({ success: true, staff_id: staffId, status: "clocked_out" });
});

ops.get("/leave-requests", requireBusinessPermission("leave.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const status = c.req.query("status");
  if (status && !["pending","approved","rejected","cancelled"].includes(status)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid leave status" } }, 400);
  const where = ["l.tenant_id=?"]; const values: unknown[] = [tenantId];
  if (status) { where.push("l.status=?"); values.push(status); }
  const result = await c.env.DB.prepare(`SELECT l.id,l.staff_id,u.full_name,u.username,l.start_date,l.end_date,l.leave_type,l.reason,l.status,l.review_note,l.reviewed_at,l.created_at
    FROM leave_requests l INNER JOIN users u ON u.id=l.staff_id AND u.tenant_id=l.tenant_id
    WHERE ${where.join(" AND ")} ORDER BY l.created_at DESC LIMIT 300`).bind(...values).all();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load leave requests" } }, 503);
  return c.json({ success: true, items: result.results });
});

ops.post("/leave-requests", requireBusinessPermission("leave.request"), async (c) => {
  const principal = c.get("businessPrincipal");
  const body = await c.req.json<unknown>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "A JSON object is required" } }, 400);
  const input = body as Record<string, unknown>;
  const start = input.start_date; const end = input.end_date; const kind = input.leave_type ?? "annual"; const reason = input.reason;
  if (!validDate(start) || !validDate(end) || start > end ||
      typeof kind !== "string" || !["annual","sick","casual","unpaid","other"].includes(kind) ||
      (reason !== undefined && reason !== null && (typeof reason !== "string" || reason.length > 1000))) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid leave dates, type or reason" } }, 400);
  }
  const id = crypto.randomUUID();
  const result = await c.env.DB.prepare("INSERT INTO leave_requests (id,tenant_id,staff_id,start_date,end_date,leave_type,reason) VALUES (?,?,?,?,?,?,?)")
    .bind(id, principal.tenantId, principal.staffId, start, end, kind, reason ?? null).run();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not submit leave request" } }, 503);
  return c.json({ success: true, leave_request_id: id, status: "pending" }, 201);
});

ops.patch("/leave-requests/:id/review", requireBusinessPermission("leave.manage"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const reviewer = c.get("businessPrincipal").staffId;
  const id = c.req.param("id");
  const body = await c.req.json<unknown>().catch(() => null);
  if (!UUID_RE.test(id) || !body || typeof body !== "object" || Array.isArray(body)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid leave request" } }, 400);
  const input = body as Record<string, unknown>;
  if (!["approved","rejected"].includes(String(input.status)) || (input.review_note !== undefined && input.review_note !== null && (typeof input.review_note !== "string" || input.review_note.length > 1000))) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Review status or note is invalid" } }, 400);
  const result = await c.env.DB.prepare("UPDATE leave_requests SET status=?,reviewer_staff_id=?,review_note=?,reviewed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=? AND status='pending'")
    .bind(input.status, reviewer, input.review_note ?? null, id, tenantId).run();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not review leave request" } }, 503);
  if ((result.meta?.changes ?? 0) !== 1) return c.json({ success: false, error: { code: "NOT_FOUND_OR_REVIEWED", message: "Pending leave request not found" } }, 409);
  return c.json({ success: true, leave_request_id: id, status: input.status });
});

ops.get("/payroll", requireBusinessPermission("payroll.view"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const from = c.req.query("period_start"); const to = c.req.query("period_end");
  if ((from && !validDate(from)) || (to && !validDate(to))) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid payroll period" } }, 400);
  const where = ["p.tenant_id=?"]; const values: unknown[] = [tenantId];
  if (from) { where.push("p.period_start>=?"); values.push(from); }
  if (to) { where.push("p.period_end<=?"); values.push(to); }
  const result = await c.env.DB.prepare(`SELECT p.id,p.staff_id,u.full_name,p.period_start,p.period_end,p.base_salary,p.overtime_hours,p.overtime_rate,p.bonus,p.deductions,p.currency,p.note,p.status,p.paid_at,p.created_at
    FROM payroll_entries p INNER JOIN users u ON u.id=p.staff_id AND u.tenant_id=p.tenant_id
    WHERE ${where.join(" AND ")} ORDER BY p.period_start DESC,p.created_at DESC LIMIT 300`).bind(...values).all();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not load payroll" } }, 503);
  return c.json({ success: true, items: result.results });
});

ops.post("/payroll", requireBusinessPermission("payroll.manage"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const body = await c.req.json<unknown>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "A JSON object is required" } }, 400);
  const input = body as Record<string, unknown>;
  const staffId = input.staff_id; const start = input.period_start; const end = input.period_end;
  const base = input.base_salary; const hours = input.overtime_hours ?? 0; const rate = input.overtime_rate ?? 0;
  const bonus = input.bonus ?? 0; const deductions = input.deductions ?? 0; const currency = input.currency ?? "LKR"; const note = input.note;
  if (typeof staffId !== "string" || !UUID_RE.test(staffId) || !validDate(start) || !validDate(end) || start > end ||
      typeof base !== "number" || !Number.isFinite(base) || base < 0 ||
      typeof hours !== "number" || !Number.isFinite(hours) || hours < 0 ||
      typeof rate !== "number" || !Number.isFinite(rate) || rate < 0 ||
      typeof bonus !== "number" || !Number.isFinite(bonus) || bonus < 0 ||
      typeof deductions !== "number" || !Number.isFinite(deductions) || deductions < 0 ||
      typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency) ||
      (note !== undefined && note !== null && (typeof note !== "string" || note.length > 1000))) {
    return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid payroll details" } }, 400);
  }
  const staff = await c.env.DB.prepare("SELECT id FROM users WHERE id=? AND tenant_id=? AND is_active=1").bind(staffId, tenantId).first();
  if (!staff) return c.json({ success: false, error: { code: "NOT_FOUND", message: "Active staff member not found" } }, 404);
  const gross = base + hours * rate + bonus;
  if (deductions > gross) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Deductions cannot exceed gross salary" } }, 400);
  const id = crypto.randomUUID();
  const result = await c.env.DB.prepare("INSERT INTO payroll_entries (id,tenant_id,staff_id,period_start,period_end,base_salary,overtime_hours,overtime_rate,bonus,deductions,currency,note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
    .bind(id, tenantId, staffId, start, end, base, hours, rate, bonus, deductions, currency, note ?? null).run();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not create payroll entry (check for an existing period)" } }, 503);
  return c.json({ success: true, payroll_id: id, gross, net: gross - deductions, status: "draft" }, 201);
});

ops.patch("/payroll/:id/mark-paid", requireBusinessPermission("payroll.manage"), async (c) => {
  const tenantId = c.get("businessPrincipal").tenantId;
  const id = c.req.param("id");
  if (!UUID_RE.test(id)) return c.json({ success: false, error: { code: "VALIDATION_ERROR", message: "Invalid payroll id" } }, 400);
  const result = await c.env.DB.prepare("UPDATE payroll_entries SET status='paid',paid_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=? AND status='draft'")
    .bind(id, tenantId).run();
  if (!result.success) return c.json({ success: false, error: { code: "DATABASE_ERROR", message: "Could not mark payroll paid" } }, 503);
  if ((result.meta?.changes ?? 0) !== 1) return c.json({ success: false, error: { code: "NOT_FOUND_OR_PAID", message: "Draft payroll entry not found" } }, 409);
  return c.json({ success: true, payroll_id: id, status: "paid" });
});

export default ops;
