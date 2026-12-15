-- BIZsuit Cloudflare D1 foundation schema.
-- SQLite/D1-compatible. Tenant-owned rows carry tenant_id and are only accessed
-- through authenticated Worker helpers; child rows are resolved through tenant-owned parents.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS plans (
  key TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT,
  price_monthly NUMERIC NOT NULL DEFAULT 0, features TEXT NOT NULL DEFAULT '[]',
  limits TEXT NOT NULL DEFAULT '{}', is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0, billing_options TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS global_vendors (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, plan_type TEXT NOT NULL,
  business_type TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS global_users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, phone TEXT UNIQUE,
  full_name TEXT, profile_photo TEXT, password_hash TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1, platform_role TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS tenant_configs (
  vendor_id TEXT PRIMARY KEY REFERENCES global_vendors(id),
  db_url TEXT, status TEXT NOT NULL DEFAULT 'active', status_reason TEXT,
  plan_key TEXT REFERENCES plans(key), feature_overrides TEXT, limit_overrides TEXT,
  admin_notes TEXT, paid_until TEXT, session_version INTEGER NOT NULL DEFAULT 1, lapsed_at TEXT
);
CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY, vendor_id TEXT NOT NULL REFERENCES global_vendors(id),
  snap_entitlements TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS locations (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  name TEXT NOT NULL, address TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  username TEXT NOT NULL, full_name TEXT, role TEXT NOT NULL,
  location_id TEXT REFERENCES locations(id), password_hash TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_users_tenant_username ON users(tenant_id, username);
CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES global_users(id),
  tenant_id TEXT REFERENCES global_vendors(id), staff_id TEXT,
  kind TEXT NOT NULL DEFAULT 'business', device TEXT, ip TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, last_seen_at TEXT,
  revoked_at TEXT, revoked_reason TEXT
);
CREATE INDEX IF NOT EXISTS ix_user_sessions_user ON user_sessions(user_id);
CREATE INDEX IF NOT EXISTS ix_user_sessions_tenant ON user_sessions(tenant_id);

CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  key TEXT NOT NULL, name TEXT NOT NULL, description TEXT,
  permissions TEXT NOT NULL DEFAULT '[]', is_system INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(tenant_id, key)
);
CREATE TABLE IF NOT EXISTS business_settings (
  tenant_id TEXT PRIMARY KEY REFERENCES global_vendors(id),
  business_name TEXT NOT NULL, business_type TEXT NOT NULL DEFAULT 'restaurant',
  address TEXT, phone TEXT, email TEXT, gstin TEXT, fssai TEXT, upi_id TEXT,
  currency_symbol TEXT NOT NULL DEFAULT 'Rs.', prices_include_tax INTEGER NOT NULL DEFAULT 0,
  default_tax_rate NUMERIC NOT NULL DEFAULT 5, gst_registration TEXT NOT NULL DEFAULT 'regular',
  default_tax_class_id TEXT REFERENCES tax_classes(id), invoice_prefix TEXT NOT NULL DEFAULT 'INV', receipt_footer TEXT,
  loyalty_enabled INTEGER NOT NULL DEFAULT 1, loyalty_points_per_100 INTEGER NOT NULL DEFAULT 1,
  loyalty_point_value NUMERIC NOT NULL DEFAULT 1, store_enabled INTEGER NOT NULL DEFAULT 0,
  qr_ordering_enabled INTEGER NOT NULL DEFAULT 0, qr_payment_mode TEXT NOT NULL DEFAULT 'both',
  ops_thresholds TEXT, low_stock_default INTEGER NOT NULL DEFAULT 10,
  disabled_modules TEXT, email_enabled INTEGER NOT NULL DEFAULT 1,
  email_sender_name TEXT, email_reply_to TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS tenant_counters (
  tenant_id TEXT NOT NULL REFERENCES global_vendors(id), name TEXT NOT NULL,
  value INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(tenant_id, name)
);
CREATE TABLE IF NOT EXISTS brands (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  name TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS sales_channels (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  code TEXT NOT NULL, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
  commission_pct NUMERIC NOT NULL DEFAULT 0, price_adjust_pct NUMERIC NOT NULL DEFAULT 0,
  external_store_id TEXT, webhook_secret TEXT, auto_accept INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(tenant_id, code)
);
CREATE TABLE IF NOT EXISTS product_categories (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  name TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  category_id TEXT REFERENCES product_categories(id), brand_id TEXT REFERENCES brands(id),
  name TEXT NOT NULL, description TEXT, base_price NUMERIC NOT NULL, cost_price NUMERIC,
  tax_rate NUMERIC, tax_class_id TEXT REFERENCES tax_classes(id), barcode TEXT, sku TEXT,
  unit TEXT NOT NULL DEFAULT 'pcs', is_veg INTEGER, print_to_kitchen INTEGER NOT NULL DEFAULT 0,
  track_stock INTEGER NOT NULL DEFAULT 0, low_stock_threshold INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0, channel_prices TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_products_tenant ON products(tenant_id);
CREATE INDEX IF NOT EXISTS ix_products_barcode ON products(tenant_id, barcode);
CREATE UNIQUE INDEX IF NOT EXISTS uq_products_tenant_active_barcode ON products(tenant_id, barcode) WHERE barcode IS NOT NULL AND is_active = 1;
CREATE TABLE IF NOT EXISTS product_variants (
  id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(id),
  variant_name TEXT NOT NULL, price_modifier NUMERIC NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  name TEXT NOT NULL, phone TEXT NOT NULL, email TEXT, notes TEXT,
  marketing_opt_in INTEGER NOT NULL DEFAULT 0, points INTEGER NOT NULL DEFAULT 0,
  total_spent NUMERIC(12,2) NOT NULL DEFAULT 0, visits INTEGER NOT NULL DEFAULT 0,
  last_visit_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_customers_tenant_phone ON customers(tenant_id, phone);
CREATE TABLE IF NOT EXISTS tables (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  location_id TEXT NOT NULL REFERENCES locations(id), table_number TEXT NOT NULL,
  section TEXT, capacity INTEGER NOT NULL DEFAULT 4, status TEXT NOT NULL DEFAULT 'free',
  current_order_id TEXT, assigned_staff_id TEXT REFERENCES users(id),
  is_active INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  location_id TEXT NOT NULL REFERENCES locations(id), table_id TEXT REFERENCES tables(id),
  customer_id TEXT REFERENCES customers(id), brand_id TEXT REFERENCES brands(id),
  code TEXT, invoice_no TEXT, token_no INTEGER, type TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'POS', external_order_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending', payment_status TEXT NOT NULL DEFAULT 'unpaid',
  customer_name TEXT, customer_phone TEXT, delivery_address TEXT, notes TEXT,
  subtotal NUMERIC(10,2) NOT NULL DEFAULT 0, discount_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(10,2) NOT NULL DEFAULT 0, round_off NUMERIC(10,2) NOT NULL DEFAULT 0,
  total_amount NUMERIC(10,2) NOT NULL, commission_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  loyalty_points_earned INTEGER NOT NULL DEFAULT 0, loyalty_points_redeemed INTEGER NOT NULL DEFAULT 0,
  stock_deducted INTEGER NOT NULL DEFAULT 0, cancel_reason TEXT, created_by TEXT,
  waiter_id TEXT REFERENCES users(id), settled_by TEXT REFERENCES users(id),
  offer_id TEXT REFERENCES offers(id), offer_name TEXT,
  offer_discount NUMERIC(10,2) NOT NULL DEFAULT 0,
  bill_type TEXT NOT NULL DEFAULT 'tax_invoice', supply_type TEXT NOT NULL DEFAULT 'intra',
  bill_label TEXT, archived_at TEXT, archived_reason TEXT, payment_claim TEXT, guests INTEGER,
  created_at TEXT NOT NULL, completed_at TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(tenant_id, code)
);
CREATE INDEX IF NOT EXISTS ix_orders_tenant_created ON orders(tenant_id, created_at);
CREATE TABLE IF NOT EXISTS kots (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  order_id TEXT NOT NULL REFERENCES orders(id), kot_no INTEGER,
  status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  variant_id TEXT REFERENCES product_variants(id), kot_id TEXT REFERENCES kots(id),
  name TEXT, variant_name TEXT, quantity INTEGER NOT NULL DEFAULT 1,
  unit_price NUMERIC(10,2) NOT NULL, tax_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(10,2) NOT NULL DEFAULT 0, tax_components TEXT, hsn_sac TEXT,
  subtotal NUMERIC(10,2) NOT NULL, notes TEXT, kitchen_status TEXT, status_at TEXT,
  void_reason TEXT, voided_by TEXT, comp_reason TEXT, comp_value NUMERIC(10,2),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id),
  method TEXT NOT NULL, amount NUMERIC(10,2) NOT NULL, reference TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS inventory_logs (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  product_id TEXT NOT NULL REFERENCES products(id), location_id TEXT NOT NULL REFERENCES locations(id),
  quantity_change INTEGER NOT NULL, reason TEXT NOT NULL, note TEXT, unit_cost NUMERIC,
  order_id TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS attendance_records (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  staff_id TEXT NOT NULL REFERENCES users(id), work_date TEXT NOT NULL,
  clock_in TEXT NOT NULL, clock_out TEXT, status TEXT NOT NULL DEFAULT 'present',
  note TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_attendance_tenant_staff_date ON attendance_records(tenant_id, staff_id, work_date);
CREATE UNIQUE INDEX IF NOT EXISTS uq_attendance_one_open_shift_per_staff ON attendance_records(tenant_id, staff_id) WHERE clock_out IS NULL;
CREATE TABLE IF NOT EXISTS leave_requests (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  staff_id TEXT NOT NULL REFERENCES users(id), start_date TEXT NOT NULL, end_date TEXT NOT NULL,
  leave_type TEXT NOT NULL DEFAULT 'annual', reason TEXT, status TEXT NOT NULL DEFAULT 'pending',
  reviewer_staff_id TEXT, review_note TEXT, reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS payroll_entries (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  staff_id TEXT NOT NULL REFERENCES users(id), period_start TEXT NOT NULL, period_end TEXT NOT NULL,
  base_salary NUMERIC NOT NULL, overtime_hours NUMERIC NOT NULL DEFAULT 0,
  overtime_rate NUMERIC NOT NULL DEFAULT 0, bonus NUMERIC NOT NULL DEFAULT 0,
  deductions NUMERIC NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'LKR',
  note TEXT, status TEXT NOT NULL DEFAULT 'draft', paid_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(tenant_id, staff_id, period_start, period_end)
);

-- Tax configuration and append-only menu/audit history.
CREATE TABLE IF NOT EXISTS tax_presets (
  key TEXT PRIMARY KEY, name TEXT NOT NULL, hsn_sac TEXT, description TEXT,
  is_active INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS tax_preset_rates (
  id TEXT PRIMARY KEY, preset_key TEXT NOT NULL REFERENCES tax_presets(key),
  effective_from TEXT NOT NULL, components TEXT NOT NULL, total_rate NUMERIC NOT NULL,
  note TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(preset_key, effective_from)
);
CREATE TABLE IF NOT EXISTS tax_classes (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  name TEXT NOT NULL, code TEXT NOT NULL, hsn_sac TEXT, preset_key TEXT,
  follow_preset INTEGER NOT NULL DEFAULT 1, is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(tenant_id, code)
);
CREATE TABLE IF NOT EXISTS tax_class_rates (
  id TEXT PRIMARY KEY, tax_class_id TEXT NOT NULL REFERENCES tax_classes(id),
  effective_from TEXT NOT NULL, components TEXT NOT NULL, total_rate NUMERIC NOT NULL,
  note TEXT, source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(tax_class_id, effective_from)
);
CREATE TABLE IF NOT EXISTS product_versions (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  product_id TEXT NOT NULL REFERENCES products(id), version INTEGER NOT NULL,
  snapshot TEXT NOT NULL, change TEXT NOT NULL,
  changed_by_staff_id TEXT, changed_by_name TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(product_id, version)
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  actor_staff_id TEXT, actor_name TEXT, action TEXT NOT NULL,
  entity_type TEXT, entity_id TEXT, summary TEXT, details TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_audit_logs_tenant_created ON audit_logs(tenant_id, created_at);
CREATE TABLE IF NOT EXISTS offers (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  name TEXT NOT NULL, description TEXT, code TEXT, kind TEXT NOT NULL DEFAULT 'bill',
  benefit_type TEXT NOT NULL, benefit_value NUMERIC NOT NULL DEFAULT 0,
  max_discount NUMERIC, free_product_id TEXT REFERENCES products(id),
  free_quantity INTEGER NOT NULL DEFAULT 1, min_order_amount NUMERIC NOT NULL DEFAULT 0,
  product_ids TEXT, category_ids TEXT, min_visits INTEGER, visits_window_days INTEGER,
  channels TEXT, order_types TEXT, days_of_week TEXT, start_time TEXT, end_time TEXT,
  starts_at TEXT, ends_at TEXT, auto_apply INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1, priority INTEGER NOT NULL DEFAULT 0,
  max_uses_total INTEGER, max_uses_per_customer INTEGER,
  uses_count INTEGER NOT NULL DEFAULT 0, notify_email INTEGER NOT NULL DEFAULT 0,
  created_by TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(tenant_id, code)
);
CREATE TABLE IF NOT EXISTS offer_redemptions (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  offer_id TEXT NOT NULL REFERENCES offers(id), order_id TEXT NOT NULL REFERENCES orders(id),
  customer_id TEXT REFERENCES customers(id), discount_amount NUMERIC NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(order_id)
);
CREATE TABLE IF NOT EXISTS email_templates (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  key TEXT NOT NULL, subject TEXT NOT NULL, heading TEXT NOT NULL, body TEXT NOT NULL,
  button_text TEXT, button_url TEXT, accent_color TEXT,
  enabled INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(tenant_id, key)
);
CREATE TABLE IF NOT EXISTS email_logs (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  to_email TEXT NOT NULL, template_key TEXT NOT NULL, subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued', error TEXT, customer_id TEXT,
  order_id TEXT, offer_id TEXT, context TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, sent_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_email_logs_tenant_created ON email_logs(tenant_id, created_at);
CREATE TABLE IF NOT EXISTS platform_audit_logs (
  id TEXT PRIMARY KEY, actor_user_id TEXT, actor_email TEXT, action TEXT NOT NULL,
  target_tenant_id TEXT, details TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS subscription_offers (
  id TEXT PRIMARY KEY, code TEXT UNIQUE, name TEXT NOT NULL, description TEXT,
  discount_type TEXT NOT NULL DEFAULT 'percent', discount_value NUMERIC NOT NULL DEFAULT 0,
  extra_days INTEGER NOT NULL DEFAULT 0, plan_keys TEXT, min_months INTEGER NOT NULL DEFAULT 1,
  starts_at TEXT, ends_at TEXT, max_redemptions INTEGER, redemptions INTEGER NOT NULL DEFAULT 0,
  new_businesses_only INTEGER NOT NULL DEFAULT 0, show_to_owners INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS subscription_requests (
  id TEXT PRIMARY KEY, vendor_id TEXT NOT NULL REFERENCES global_vendors(id),
  plan_key TEXT NOT NULL REFERENCES plans(key), months INTEGER NOT NULL,
  offer_code TEXT, amount NUMERIC NOT NULL, method TEXT NOT NULL, reference TEXT,
  note TEXT, status TEXT NOT NULL DEFAULT 'pending', requested_by TEXT,
  reviewed_by TEXT, review_note TEXT, reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS platform_settings (
  key TEXT PRIMARY KEY, value TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS owner_requests (
  id TEXT PRIMARY KEY, vendor_id TEXT NOT NULL REFERENCES global_vendors(id),
  kind TEXT NOT NULL, order_ids TEXT, message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', requested_by TEXT, handled_by TEXT,
  action_taken TEXT, response TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  handled_at TEXT
);

-- Query indexes matching the source ORM's tenant-scoped access patterns.
CREATE INDEX IF NOT EXISTS ix_inventory_logs_tenant_product_created
  ON inventory_logs(tenant_id, product_id, created_at);
CREATE INDEX IF NOT EXISTS ix_leave_tenant_staff_dates
  ON leave_requests(tenant_id, staff_id, start_date, end_date);
CREATE INDEX IF NOT EXISTS ix_payroll_tenant_period
  ON payroll_entries(tenant_id, period_start, period_end);
CREATE INDEX IF NOT EXISTS ix_offer_redemptions_offer_customer
  ON offer_redemptions(tenant_id, offer_id, customer_id);
CREATE INDEX IF NOT EXISTS ix_products_tenant_active_sort
  ON products(tenant_id, is_active, sort_order);
CREATE INDEX IF NOT EXISTS ix_orders_tenant_created
  ON orders(tenant_id, created_at);

-- Additional indexes for the high-volume POS, catalog and staff lookup paths.
CREATE INDEX IF NOT EXISTS ix_users_tenant_active ON users(tenant_id, is_active);
CREATE INDEX IF NOT EXISTS ix_tables_tenant_location ON tables(tenant_id, location_id, is_active);
CREATE INDEX IF NOT EXISTS ix_products_tenant_category ON products(tenant_id, category_id, is_active);
CREATE INDEX IF NOT EXISTS ix_customers_tenant_name ON customers(tenant_id, name);
CREATE INDEX IF NOT EXISTS ix_orders_tenant_status_created ON orders(tenant_id, status, created_at);
CREATE INDEX IF NOT EXISTS ix_orders_tenant_location_created ON orders(tenant_id, location_id, created_at);
CREATE INDEX IF NOT EXISTS ix_order_items_order ON order_items(order_id, created_at);
CREATE INDEX IF NOT EXISTS ix_payments_order ON payments(order_id, created_at);
CREATE INDEX IF NOT EXISTS ix_kots_order_created ON kots(order_id, created_at);
CREATE INDEX IF NOT EXISTS ix_product_variants_product_active ON product_variants(product_id, is_active, sort_order);
CREATE INDEX IF NOT EXISTS ix_tax_class_rates_class_effective ON tax_class_rates(tax_class_id, effective_from);
CREATE INDEX IF NOT EXISTS ix_tax_preset_rates_preset_effective ON tax_preset_rates(preset_key, effective_from);
