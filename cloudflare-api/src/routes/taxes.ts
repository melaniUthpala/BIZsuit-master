import { Hono } from "hono";
import { requireBusinessAuth, requireBusinessPermission, type BusinessAuthEnv } from "../lib/business-auth";

const r = new Hono<BusinessAuthEnv>();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const dateValue = (v: unknown): string | null => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(v)) return null;
  const n = Date.parse(v);
  return Number.isFinite(n) ? new Date(n).toISOString() : null;
};
const object = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
const fail = (c: any, status: 400 | 403 | 404 | 409 | 422 | 503, code: string, message: string) =>
  c.json({ success: false, error: { code, message } }, status);
const number = (v: unknown) => typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : Number.NaN;
const split = (rate: number) => rate === 0 ? [] : [
  { name: "CGST", rate: Math.round(rate * 500) / 1000 },
  { name: "SGST", rate: Math.round(rate * 500) / 1000 },
];
const parse = <T>(v: unknown, fallback: T): T => {
  try { return (typeof v === "string" ? JSON.parse(v) : v) as T ?? fallback; } catch { return fallback; }
};
const currentAt = (rows: any[], now: string) =>
  rows.filter((x) => String(x.effective_from) <= now).sort((a, b) => String(b.effective_from).localeCompare(String(a.effective_from)))[0] || null;
const recordAudit = async (c: any, action: string, entityId: string | null, summary: string, details?: unknown) => {
  const p = c.get("businessPrincipal");
  await c.env.DB.prepare("INSERT INTO audit_logs(id,tenant_id,actor_staff_id,actor_name,action,entity_type,entity_id,summary,details) VALUES(?,?,?,?,?,?,?,?,?)")
    .bind(crypto.randomUUID(), p.tenantId, p.staffId, p.role, action, "tax_class", entityId, summary, details ? JSON.stringify(details) : null).run();
};

r.use("/taxes", requireBusinessAuth);r.use("/taxes/*", requireBusinessAuth);

async function overview(c: any) {
  const tenant = c.get("businessPrincipal").tenantId;
  const settings = await c.env.DB.prepare("SELECT gst_registration,gstin,prices_include_tax,default_tax_class_id FROM business_settings WHERE tenant_id=?").bind(tenant).first();
  if (!settings) return null;
  const classes = await c.env.DB.prepare("SELECT * FROM tax_classes WHERE tenant_id=? ORDER BY is_active DESC,name COLLATE NOCASE").bind(tenant).all();
  const rates = await c.env.DB.prepare("SELECT tr.* FROM tax_class_rates tr JOIN tax_classes tc ON tc.id=tr.tax_class_id WHERE tc.tenant_id=? ORDER BY tr.effective_from DESC").bind(tenant).all();
  const counts = await c.env.DB.prepare("SELECT tax_class_id,COUNT(*) AS n FROM products WHERE tenant_id=? AND is_active=1 GROUP BY tax_class_id").bind(tenant).all();
  const countMap = new Map(counts.results.map((x: any) => [x.tax_class_id ?? null, Number(x.n)]));
  const now = new Date().toISOString();
  const byClass = new Map<string, any[]>();
  for (const row of rates.results) { const list = byClass.get(row.tax_class_id) || []; list.push(row); byClass.set(row.tax_class_id, list); }
  const items = classes.results.map((row: any) => {
    const versions = byClass.get(row.id) || [], current = currentAt(versions, now);
    return {
      id: row.id, name: row.name, code: row.code, hsn_sac: row.hsn_sac, preset_key: row.preset_key,
      follow_preset: !!row.follow_preset, is_active: !!row.is_active, is_default: row.id === settings.default_tax_class_id,
      products: countMap.get(row.id) || 0, current_rate: current ? Number(current.total_rate) : null,
      current_components: current ? parse(current.components, []) : [],
      rates: versions.map((v: any) => ({ id: v.id, effective_from: v.effective_from, total_rate: Number(v.total_rate),
        components: parse(v.components, []), note: v.note, source: v.source, upcoming: String(v.effective_from) > now,
        current: current?.id === v.id })),
    };
  });
  const reg = settings.gst_registration || "unregistered";
  const charges = reg === "regular" && typeof settings.gstin === "string" && /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(settings.gstin);
  const totalWithout = countMap.get(null) || 0;
  return {
    registration: reg,
    registration_types: { regular: "Regular", composition: "Composition", unregistered: "Unregistered" },
    charges_gst: charges, gstin: settings.gstin || null,
    gst_note: charges ? null : reg === "regular" ? "No GST is charged: add a valid GSTIN in Business settings to bill as a GST-registered business" : "No GST is charged on your bills (Bill of Supply)",
    prices_include_tax: !!settings.prices_include_tax, default_tax_class_id: settings.default_tax_class_id || null,
    products_without_class: totalWithout, classes: items,
  };
}

r.get("/taxes", requireBusinessPermission("menu.view"), async (c) => { const data = await overview(c); return data ? c.json(data) : fail(c, 503, "SETTINGS_UNAVAILABLE", "Business settings are not configured"); });
r.get("/taxes/presets", requireBusinessPermission("menu.view"), async (c) => {
  const rows = await c.env.DB.prepare("SELECT key,name,hsn_sac,description FROM tax_presets WHERE is_active=1 ORDER BY sort_order,name").all();
  const rates = await c.env.DB.prepare("SELECT * FROM tax_preset_rates ORDER BY effective_from DESC").all();
  const now = new Date().toISOString();
  return c.json(rows.results.map((p: any) => {
    const current = currentAt(rates.results.filter((x: any) => x.preset_key === p.key), now);
    return { ...p, current_rate: current ? Number(current.total_rate) : null };
  }));
});

r.post("/taxes", requireBusinessPermission("settings.manage"), async (c) => {
  const p = c.get("businessPrincipal"), b = object(await c.req.json().catch(() => null));
  if (!b || typeof b.name !== "string" || b.name.trim().length < 2 || b.name.trim().length > 80)
    return fail(c, 422, "VALIDATION_ERROR", "Tax class name must be 2-80 characters");
  const rate = b.rate === undefined || b.rate === null ? null : number(b.rate);
  const presetKey = typeof b.preset_key === "string" && b.preset_key.trim() ? b.preset_key.trim() : null;
  const hsn = b.hsn_sac === undefined || b.hsn_sac === null || b.hsn_sac === "" ? null : String(b.hsn_sac);
  if (hsn && !/^\d{4,8}$/.test(hsn)) return fail(c, 422, "INVALID_HSN", "HSN/SAC must contain 4-8 digits");
  if ((!presetKey && (rate === null || !Number.isFinite(rate) || rate < 0 || rate > 100)) || (presetKey && rate !== null))
    return fail(c, 422, "VALIDATION_ERROR", "Choose a preset or enter a rate from 0 to 100");
  let versions: any[] = [];
  if (presetKey) {
    const preset = await c.env.DB.prepare("SELECT key FROM tax_presets WHERE key=? AND is_active=1").bind(presetKey).first();
    if (!preset) return fail(c, 404, "PRESET_NOT_FOUND", "Tax preset not found");
    const found = await c.env.DB.prepare("SELECT * FROM tax_preset_rates WHERE preset_key=? ORDER BY effective_from").bind(presetKey).all();
    versions = found.results;
    if (!versions.length) return fail(c, 404, "PRESET_RATE_NOT_FOUND", "Tax preset has no published rates");
  } else {
    versions = [{ effective_from: "2017-07-01T00:00:00.000Z", total_rate: rate, components: JSON.stringify(split(rate!)), note: "Set by business" }];
  }
  const base = (typeof b.code === "string" && /^[A-Za-z0-9_]{2,30}$/.test(b.code) ? b.code : presetKey || `GST_${String(rate).replace(/\./g, "_")}`).toUpperCase();
  let code = base;
  if (await c.env.DB.prepare("SELECT id FROM tax_classes WHERE tenant_id=? AND code=?").bind(p.tenantId, code).first())
    code = `${base.slice(0, 24)}_${crypto.randomUUID().slice(0,4).toUpperCase()}`;
  const id = crypto.randomUUID();
  const statements = [
    c.env.DB.prepare("INSERT INTO tax_classes(id,tenant_id,name,code,hsn_sac,preset_key,follow_preset,is_active) VALUES(?,?,?,?,?,?,?,1)")
      .bind(id, p.tenantId, b.name.trim(), code, hsn, presetKey, presetKey && b.follow_preset !== false ? 1 : 0),
    ...versions.map((v: any) => c.env.DB.prepare("INSERT INTO tax_class_rates(id,tax_class_id,effective_from,components,total_rate,note,source) VALUES(?,?,?,?,?,?,?)")
      .bind(crypto.randomUUID(), id, v.effective_from, typeof v.components === "string" ? v.components : JSON.stringify(v.components), Number(v.total_rate), v.note || null, presetKey ? "preset" : "manual")),
  ];
  await c.env.DB.batch(statements);
  await recordAudit(c, "tax.class_update", id, `Created ${b.name.trim()}`);
  const data = await overview(c); return data ? c.json(data, 201) : fail(c, 503, "SETTINGS_UNAVAILABLE", "Business settings are not configured");
});

r.put("/taxes/:id", requireBusinessPermission("settings.manage"), async (c) => {
  const p = c.get("businessPrincipal"), id = c.req.param("id"), b = object(await c.req.json().catch(() => null));
  if (!UUID.test(id) || !b) return fail(c, 422, "VALIDATION_ERROR", "Invalid tax class or body");
  const row = await c.env.DB.prepare("SELECT * FROM tax_classes WHERE id=? AND tenant_id=?").bind(id, p.tenantId).first();
  if (!row) return fail(c, 404, "NOT_FOUND", "Tax class not found");
  const name = b.name === undefined ? row.name : b.name;
  const hsn = b.hsn_sac === undefined ? row.hsn_sac : b.hsn_sac || null;
  const follow = b.follow_preset === undefined ? row.follow_preset : b.follow_preset ? 1 : 0;
  const active = b.is_active === undefined ? row.is_active : b.is_active ? 1 : 0;
  if (typeof name !== "string" || name.trim().length < 2 || name.trim().length > 80 || (hsn && !/^\d{4,8}$/.test(String(hsn))) ||
      (b.follow_preset !== undefined && typeof b.follow_preset !== "boolean") || (b.is_active !== undefined && typeof b.is_active !== "boolean"))
    return fail(c, 422, "VALIDATION_ERROR", "Invalid tax class fields");
  if (!active) {
    const settings = await c.env.DB.prepare("SELECT default_tax_class_id FROM business_settings WHERE tenant_id=?").bind(p.tenantId).first();
    if (settings?.default_tax_class_id === id) return fail(c, 409, "DEFAULT_TAX_CLASS", "Choose another default tax class before deactivating this class");
  }
  await c.env.DB.prepare("UPDATE tax_classes SET name=?,hsn_sac=?,follow_preset=?,is_active=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?")
    .bind(name.trim(), hsn, follow, active, id, p.tenantId).run();
  await recordAudit(c, "tax.class_update", id, name.trim());
  const data = await overview(c); return data ? c.json(data) : fail(c, 503, "SETTINGS_UNAVAILABLE", "Business settings are not configured");
});

r.post("/taxes/:id/rates", requireBusinessPermission("settings.manage"), async (c) => {
  const p = c.get("businessPrincipal"), id = c.req.param("id"), b = object(await c.req.json().catch(() => null));
  if (!UUID.test(id) || !b) return fail(c, 422, "VALIDATION_ERROR", "Invalid tax class or body");
  const rate = number(b.rate), effective = dateValue(b.effective_from);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100 || !effective || (b.note !== undefined && b.note !== null && (typeof b.note !== "string" || b.note.length > 300)) ||
      (b.igst_only !== undefined && typeof b.igst_only !== "boolean"))
    return fail(c, 422, "VALIDATION_ERROR", "Invalid rate, effective date, note or IGST option");
  const row = await c.env.DB.prepare("SELECT id,name FROM tax_classes WHERE id=? AND tenant_id=?").bind(id, p.tenantId).first();
  if (!row) return fail(c, 404, "NOT_FOUND", "Tax class not found");
  const now = new Date(), effectiveMs = Date.parse(effective);
  if (effectiveMs < now.getTime() - 5 * 60_000) return fail(c, 409, "RATE_IN_PAST", "A rate change cannot start in the past");
  const rates = await c.env.DB.prepare("SELECT id,effective_from FROM tax_class_rates WHERE tax_class_id=?").bind(id).all();
  if (rates.results.some((x: any) => x.effective_from === effective)) return fail(c, 409, "RATE_EXISTS", "A rate change is already scheduled at that time");
  const latest = currentAt(rates.results, now.toISOString());
  if (latest && effective <= latest.effective_from) return fail(c, 409, "RATE_ORDER", "A new rate must start after the rate currently in effect");
  const components = b.igst_only ? [{ name: "IGST", rate }] : split(rate);
  await c.env.DB.prepare("INSERT INTO tax_class_rates(id,tax_class_id,effective_from,components,total_rate,note,source) VALUES(?,?,?,?,?,?,?)")
    .bind(crypto.randomUUID(), id, effective, JSON.stringify(components), rate, b.note ?? null, "manual").run();
  await c.env.DB.prepare("UPDATE tax_classes SET follow_preset=0,updated_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?").bind(id, p.tenantId).run();
  await recordAudit(c, "tax.rate_schedule", id, `${row.name}: ${rate}% from ${effective}`, { note: b.note ?? null });
  return c.json(await overview(c));
});

r.delete("/taxes/:id/rates/:rateId", requireBusinessPermission("settings.manage"), async (c) => {
  const p = c.get("businessPrincipal"), id = c.req.param("id"), rateId = c.req.param("rateId");
  if (!UUID.test(id) || !UUID.test(rateId)) return fail(c, 422, "VALIDATION_ERROR", "Invalid tax class or rate id");
  const row = await c.env.DB.prepare("SELECT tr.id,tr.effective_from,tr.total_rate,tc.name FROM tax_class_rates tr JOIN tax_classes tc ON tc.id=tr.tax_class_id WHERE tr.id=? AND tr.tax_class_id=? AND tc.tenant_id=?")
    .bind(rateId, id, p.tenantId).first();
  if (!row) return fail(c, 404, "NOT_FOUND", "Rate not found");
  if (Date.parse(String(row.effective_from)) <= Date.now()) return fail(c, 409, "RATE_ALREADY_EFFECTIVE", "Only upcoming rate changes can be cancelled");
  await c.env.DB.prepare("DELETE FROM tax_class_rates WHERE id=? AND tax_class_id=?").bind(rateId, id).run();
  await recordAudit(c, "tax.rate_schedule", id, `${String(row.name)}: cancelled scheduled ${String(row.total_rate)}%`);
  return c.json(await overview(c));
});

r.post("/taxes/assign", requireBusinessPermission("settings.manage"), async (c) => {
  const p = c.get("businessPrincipal"), b = object(await c.req.json().catch(() => null));
  if (!b || (b.tax_class_id !== null && (typeof b.tax_class_id !== "string" || !UUID.test(b.tax_class_id))) ||
      !Array.isArray(b.product_ids ?? []) || !Array.isArray(b.category_ids ?? []) ||
      (b.all_products !== undefined && typeof b.all_products !== "boolean"))
    return fail(c, 422, "VALIDATION_ERROR", "Invalid tax assignment");
  const productIds = (b.product_ids ?? []) as unknown[], categoryIds = (b.category_ids ?? []) as unknown[];
  if (productIds.length > 5000 || categoryIds.length > 500 || [...productIds, ...categoryIds].some((x) => typeof x !== "string" || !UUID.test(x)))
    return fail(c, 422, "VALIDATION_ERROR", "Too many or invalid product/category ids");
  if (!productIds.length && !categoryIds.length && b.all_products !== true)
    return fail(c, 422, "EMPTY_ASSIGNMENT", "Choose items, categories or all items");
  if (b.tax_class_id) {
    const target = await c.env.DB.prepare("SELECT id FROM tax_classes WHERE id=? AND tenant_id=? AND is_active=1").bind(b.tax_class_id, p.tenantId).first();
    if (!target) return fail(c, 404, "TAX_CLASS_NOT_FOUND", "Tax class not found or inactive");
  }
  const clauses: string[] = ["tenant_id=?"]; const args: unknown[] = [p.tenantId];
  if (b.all_products !== true) {
    const targets: string[] = [];
    if (productIds.length) { targets.push(`id IN (${productIds.map(() => "?").join(",")})`); args.push(...productIds); }
    if (categoryIds.length) { targets.push(`category_id IN (${categoryIds.map(() => "?").join(",")})`); args.push(...categoryIds); }
    clauses.push(`(${targets.join(" OR ")})`);
  }
  const result = await c.env.DB.prepare(`UPDATE products SET tax_class_id=?,tax_rate=NULL,updated_at=CURRENT_TIMESTAMP WHERE ${clauses.join(" AND ")}`)
    .bind(b.tax_class_id, ...args).run();
  await recordAudit(c, "tax.class_update", typeof b.tax_class_id === "string" ? b.tax_class_id : null, `Assigned tax class to ${result.meta.changes ?? 0} products`);
  return c.json({ updated: result.meta.changes ?? 0 });
});

export default r;
