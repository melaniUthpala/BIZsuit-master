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
  default_tax_class_id TEXT, invoice_prefix TEXT NOT NULL DEFAULT 'INV', receipt_footer TEXT,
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
  tax_rate NUMERIC, tax_class_id TEXT, barcode TEXT, sku TEXT,
  unit TEXT NOT NULL DEFAULT 'pcs', is_veg INTEGER, print_to_kitchen INTEGER NOT NULL DEFAULT 0,
  track_stock INTEGER NOT NULL DEFAULT 0, low_stock_threshold INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0, channel_prices TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_products_tenant ON products(tenant_id);
CREATE INDEX IF NOT EXISTS ix_products_barcode ON products(tenant_id, barcode);
CREATE TABLE IF NOT EXISTS product_variants (
  id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(id),
  variant_name TEXT NOT NULL, price_modifier NUMERIC NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES global_vendors(id),
  name TEXT NOT NULL, phone TEXT NOT NULL, email TEXT, notes TEXT,
  marketing_opt_in INTEGER NOT NULL DEFAULT 0, loyalty_points INTEGER NOT NULL DEFAULT 0,
  total_spent NUMERIC NOT NULL DEFAULT 0, visits INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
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
  code TEXT NOT NULL, invoice_no TEXT, type TEXT NOT NULL, channel TEXT NOT NULL DEFAULT 'POS',
  status TEXT NOT NULL, table_id TEXT REFERENCES tables(id), customer_id TEXT REFERENCES customers(id),
  customer_name TEXT, customer_phone TEXT, subtotal NUMERIC NOT NULL DEFAULT 0,
  discount_amount NUMERIC NOT NULL DEFAULT 0, tax_amount NUMERIC NOT NULL DEFAULT 0,
  total_amount NUMERIC NOT NULL DEFAULT 0, amount_paid NUMERIC NOT NULL DEFAULT 0,
  change_amount NUMERIC NOT NULL DEFAULT 0, notes TEXT, created_by_staff_id TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(tenant_id, code)
);
CREATE INDEX IF NOT EXISTS ix_orders_tenant_created ON orders(tenant_id, created_at);
CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id),
  product_id TEXT, variant_id TEXT, product_name TEXT NOT NULL,
  variant_name TEXT, quantity NUMERIC NOT NULL, unit_price NUMERIC NOT NULL,
  discount_amount NUMERIC NOT NULL DEFAULT 0, tax_amount NUMERIC NOT NULL DEFAULT 0,
  line_total NUMERIC NOT NULL, notes TEXT, status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id),
  method TEXT NOT NULL, amount NUMERIC NOT NULL, reference TEXT,
  status TEXT NOT NULL DEFAULT 'paid', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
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
