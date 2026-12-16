type OrderEmailEvent = "accepted" | "rejected";

type OrderEmailInput = {
  DB: D1Database;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  tenantId: string;
  orderId: string;
  event: OrderEmailEvent;
  reason?: string;
};

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char] || char));

/**
 * Best-effort customer notification. Email failures never roll back an order
 * decision; every attempted delivery is recorded in the tenant email log.
 */
export async function sendOrderEmail(input: OrderEmailInput): Promise<void> {
  const { DB, tenantId, orderId, event } = input;
  try {
    const details = await DB.prepare(`
      SELECT o.code,o.total_amount,o.customer_name,o.customer_id,
        c.email AS customer_email,b.business_name,b.email_enabled,
        b.email_sender_name,b.email_reply_to
      FROM orders o
      LEFT JOIN customers c ON c.id=o.customer_id AND c.tenant_id=o.tenant_id
      INNER JOIN business_settings b ON b.tenant_id=o.tenant_id
      WHERE o.id=? AND o.tenant_id=? LIMIT 1
    `).bind(orderId, tenantId).first<{
      code: string | null; total_amount: number; customer_name: string | null;
      customer_id: string | null; customer_email: string | null;
      business_name: string; email_enabled: number; email_sender_name: string | null;
      email_reply_to: string | null;
    }>();
    if (!details || !details.email_enabled || !details.customer_email) return;

    const to = details.customer_email.trim();
    if (!to || !input.RESEND_API_KEY || !input.EMAIL_FROM) return;

    const accepted = event === "accepted";
    const templateKey = accepted ? "online_order_accepted" : "online_order_rejected";
    const orderLabel = details.code || orderId;
    const subject = accepted
      ? `Your order ${orderLabel} has been accepted`
      : `Update on your order ${orderLabel}`;
    const heading = accepted ? "Your order is accepted" : "Your order was not accepted";
    const message = accepted
      ? `Your order has been accepted by ${details.business_name} and is being prepared.`
      : `Your order could not be accepted by ${details.business_name}.${input.reason ? ` Reason: ${input.reason}` : ""}`;
    const logId = crypto.randomUUID();
    await DB.prepare(`INSERT INTO email_logs
      (id,tenant_id,to_email,template_key,subject,status,customer_id,order_id,context)
      VALUES (?,?,?,?,?,'queued',?,?,?)`)
      .bind(logId, tenantId, to, templateKey, subject, details.customer_id, orderId,
        JSON.stringify({ order_code: orderLabel, event })).run();

    const senderName = details.email_sender_name || details.business_name;
    const from = input.EMAIL_FROM.includes("<")
      ? input.EMAIL_FROM
      : `${senderName} <${input.EMAIL_FROM}>`;
    const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#202124">
      <h2>${escapeHtml(heading)}</h2><p>Hello ${escapeHtml(details.customer_name || "Customer")},</p>
      <p>${escapeHtml(message)}</p><p>Order: <strong>${escapeHtml(orderLabel)}</strong></p>
      <p>Total: ${escapeHtml(String(details.total_amount))}</p>
      <p>— ${escapeHtml(details.business_name)}</p></body></html>`;
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${input.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from, to: [to], subject, html,
        ...(details.email_reply_to ? { reply_to: details.email_reply_to } : {}),
      }),
    });
    if (!response.ok) {
      const error = (await response.text()).slice(0, 1000);
      await DB.prepare("UPDATE email_logs SET status='failed',error=? WHERE id=? AND tenant_id=?")
        .bind(error, logId, tenantId).run();
      return;
    }
    await DB.prepare("UPDATE email_logs SET status='sent',sent_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=?")
      .bind(logId, tenantId).run();
  } catch {
    // Notification infrastructure is deliberately non-blocking for order actions.
  }
}
