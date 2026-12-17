-- Prevent duplicate external aggregator orders per tenant and channel.
-- Existing duplicates must be reconciled before applying this migration.
CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_tenant_channel_external
  ON orders(tenant_id, channel, external_order_id)
  WHERE external_order_id IS NOT NULL;
