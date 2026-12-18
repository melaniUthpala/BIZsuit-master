const base = (process.env.STAGING_API_URL || "").replace(/\/$/, "");
if (!base.endsWith("/api/v1")) throw new Error("STAGING_API_URL must end with /api/v1");

let accessToken = "";
const accounts = [];

async function call(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  if (options.body && !(options.body instanceof FormData)) headers.set("Content-Type", "application/json");
  const response = await fetch(`${base}${path}`, { ...options, headers });
  const contentType = response.headers.get("content-type") || "";
  const body = contentType.includes("application/json") ? await response.json() : new Uint8Array(await response.arrayBuffer());
  if (!response.ok) throw new Error(`${options.method || "GET"} ${path} returned ${response.status}: ${typeof body === "object" && !(body instanceof Uint8Array) ? JSON.stringify(body) : "binary response"}`);
  return { response, body };
}

async function registerAccount(label) {
  const suffix = `${process.env.GITHUB_RUN_ID || Date.now()}-${crypto.randomUUID().slice(0, 8)}-${label}`;
  const email = `staging-${suffix}@example.com`;
  const phone = `+9477${String(crypto.getRandomValues(new Uint32Array(1))[0] % 10000000).padStart(7, "0")}`;
  const password = `Stage-${crypto.randomUUID().slice(0, 16)}-9!`;
  const registration = await call("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      vendor_name: `BIZsuit staging smoke ${suffix}`,
      owner_name: "Staging Smoke Test",
      email,
      phone,
      password,
      business_type: "retail",
    }),
  });
  const token = registration.body?.access_token || "";
  if (!token) throw new Error("Registration did not return an access token");
  const account = { accessToken: token, password, email, phone };
  accounts.push(account);
  accessToken = token;
  return account;
}

try {
  const ownerA = await registerAccount("a");
  const me = await call("/auth/me");
  if (me.body?.email !== ownerA.email) throw new Error("Authenticated profile did not match the registered staging owner");
  console.log("PASS: staging owner registration, login token and authenticated profile");

  const category = await call("/catalog/categories", {
    method: "POST",
    body: JSON.stringify({ name: `Smoke ${crypto.randomUUID().slice(0, 8)}` }),
  });
  if (!category.body?.id) throw new Error("Catalog category creation failed");
  const product = await call("/catalog/products", {
    method: "POST",
    body: JSON.stringify({
      name: "Staging smoke item",
      base_price: 100,
      category_id: category.body.id,
      unit: "pcs",
      is_active: true,
      print_to_kitchen: true,
      track_stock: false,
    }),
  });
  if (!product.body?.id) throw new Error("Catalog product creation failed");
  console.log("PASS: category and product creation");

  const table = await call("/tables", {
    method: "POST",
    body: JSON.stringify({ table_number: `SMOKE-${crypto.randomUUID().slice(0, 6)}`, section: "Smoke", capacity: 2 }),
  });
  const tableId = table.body?.item?.id;
  if (!tableId) throw new Error("Table creation did not return a table id");

  const order = await call("/orders", {
    method: "POST",
    body: JSON.stringify({
      order_type: "DINE_IN",
      table_id: tableId,
      customer_name: "Staging Smoke Customer",
      customer_phone: ownerA.phone,
      items: [{ product_id: product.body.id, quantity: 1 }],
    }),
  });
  const orderId = order.body?.id;
  if (!orderId || Number(order.body.total_amount) !== 100) throw new Error("Frontend-compatible order creation returned an unexpected order");
  console.log("PASS: dine-in order creation and customer association");

  const occupied = await call("/tables");
  if (!Array.isArray(occupied.body?.items) || occupied.body.items.find((x) => x.id === tableId)?.status !== "occupied") {
    throw new Error("A table with an active dine-in order was not marked occupied");
  }
  const kitchen = await call("/kitchen/tickets?status=active");
  const ticket = kitchen.body?.items?.find((x) => x.order_id === orderId);
  if (!ticket?.id || !Array.isArray(ticket.items) || !ticket.items.some((x) => x.name === "Staging smoke item")) {
    throw new Error("Kitchen did not receive the kitchen-enabled dine-in order");
  }
  for (const status of ["preparing", "ready", "served"]) {
    const updated = await call(`/kitchen/tickets/${encodeURIComponent(ticket.id)}/status`, {
      method: "PUT", body: JSON.stringify({ status }),
    });
    if (updated.body?.status !== status) throw new Error(`Kitchen ticket did not transition to ${status}`);
  }
  console.log("PASS: table occupancy and Kitchen KOT status lifecycle");

  const added = await call(`/orders/${encodeURIComponent(orderId)}/items`, {
    method: "POST",
    body: JSON.stringify({ items: [{ product_id: product.body.id, quantity: 1 }], send_to_kitchen: false }),
  });
  if (!Array.isArray(added.body?.items) || added.body.items.length !== 2 || Number(added.body.total_amount) !== 200) {
    throw new Error("Adding an order item did not update the order");
  }
  const addedItem = added.body.items[added.body.items.length - 1];
  const removed = await call(`/orders/${encodeURIComponent(orderId)}/items/${encodeURIComponent(addedItem.id)}`, { method: "DELETE" });
  if (Number(removed.body?.total_amount) !== 100) throw new Error("Removing an order item did not recalculate the bill");
  console.log("PASS: order item add/remove and bill recalculation");

  const paid = await call(`/orders/${encodeURIComponent(orderId)}/pay`, {
    method: "POST",
    body: JSON.stringify({ payments: [{ method: "CASH", amount: 100 }] }),
  });
  // The compatibility payment route returns the settled order payload
  // (status/payment_status) rather than the list/detail balance_due projection.
  if (paid.body?.status !== "completed" || paid.body?.payment_status !== "paid") {
    throw new Error(`Order payment did not settle the bill: ${JSON.stringify(paid.body)}`);
  }
  const list = await call("/orders?limit=10&offset=0");
  if (!Array.isArray(list.body?.items) || !list.body.items.some((item) => item.id === orderId) || !Number.isFinite(Number(list.body.total))) {
    throw new Error("Order list response did not match the frontend contract");
  }
  const detail = await call(`/orders/${encodeURIComponent(orderId)}`);
  if (!Array.isArray(detail.body?.items) || Number(detail.body.paid_amount) !== 100) {
    throw new Error("Order detail response did not match the frontend contract");
  }
  console.log("PASS: cash payment, order settlement, order list and detail");

  const freeTable = await call("/tables");
  if (freeTable.body?.items?.find((x) => x.id === tableId)?.status !== "free") {
    throw new Error("A paid dine-in order did not release its table");
  }

  const offlineId = crypto.randomUUID();
  const offlinePayload = {
    id: offlineId,
    order_type: "TAKEAWAY",
    channel: "POS",
    items: [{ product_id: product.body.id, quantity: 1 }],
    payments: [],
    send_to_kitchen: true,
    created_at: new Date().toISOString(),
  };
  const firstSync = await call("/sync/push", { method: "POST", body: JSON.stringify({ orders: [offlinePayload] }) });
  const firstResult = firstSync.body?.results?.[0];
  if (firstResult?.id !== offlineId || firstResult?.status !== "ok" || firstResult?.created !== true) {
    throw new Error(`Offline order did not sync: ${JSON.stringify(firstResult)}`);
  }
  const secondSync = await call("/sync/push", { method: "POST", body: JSON.stringify({ orders: [offlinePayload] }) });
  const secondResult = secondSync.body?.results?.[0];
  if (secondResult?.id !== offlineId || secondResult?.status !== "ok" || secondResult?.created !== false) {
    throw new Error("Retrying an offline order created a duplicate instead of returning the existing order");
  }
  const offlineKitchen = await call("/kitchen/tickets?status=active");
  if (!offlineKitchen.body?.items?.some((x) => x.order_id === offlineId)) {
    throw new Error("A successfully synchronized offline kitchen order did not appear in Kitchen");
  }
  console.log("PASS: offline bill synchronization, idempotent retry and offline KOT delivery");

  const invalidOfflineDelivery = await call("/sync/push", {
    method: "POST",
    body: JSON.stringify({ orders: [{
      id: crypto.randomUUID(),
      order_type: "DELIVERY",
      channel: "POS",
      items: [{ product_id: product.body.id, quantity: 1 }],
      payments: [],
      send_to_kitchen: true,
    }] }),
  });
  const invalidOfflineResult = invalidOfflineDelivery.body?.results?.[0];
  if (invalidOfflineResult?.status !== "error" || invalidOfflineResult?.code !== 400 ||
      !String(invalidOfflineResult?.error || "").includes("customer name and phone")) {
    throw new Error("Offline sync accepted a delivery order without required customer details");
  }
  console.log("PASS: offline delivery validation");

  const invalidDelivery = await fetch(`${base}/orders`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ order_type: "DELIVERY", items: [{ product_id: product.body.id, quantity: 1 }] }),
  });
  const invalidDeliveryBody = await invalidDelivery.json().catch(() => ({}));
  if (invalidDelivery.status !== 400 || !String(invalidDeliveryBody?.error?.message || "").includes("customer name and phone")) {
    throw new Error("Delivery without customer name/phone was not rejected with the expected validation");
  }
  const validDelivery = await call("/orders", {
    method: "POST",
    body: JSON.stringify({
      order_type: "DELIVERY",
      customer_name: "Staging Delivery Customer",
      customer_phone: ownerA.phone,
      delivery_address: "Staging address, Colombo, Sri Lanka",
      items: [{ product_id: product.body.id, quantity: 1 }],
    }),
  });
  if (!validDelivery.body?.id || Number(validDelivery.body.total_amount) !== 100) {
    throw new Error("Valid delivery order was not created with the expected total");
  }
  console.log("PASS: delivery customer validation and valid delivery creation");

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/7WQAAAAASUVORK5CYII=", "base64");
  const form = new FormData();
  form.append("file", new Blob([png], { type: "image/png" }), "staging-smoke.png");
  const uploaded = await call("/media/upload", { method: "POST", body: form });
  const mediaId = uploaded.body?.id;
  if (!mediaId || uploaded.body?.content_type !== "image/png") throw new Error("KV media upload returned an invalid media record");
  const downloaded = await call(`/media/${encodeURIComponent(mediaId)}`);
  if (!(downloaded.body instanceof Uint8Array) || Buffer.compare(Buffer.from(downloaded.body), png) !== 0) {
    throw new Error("KV media download did not match the uploaded image bytes");
  }
  console.log("PASS: authenticated KV-backed image upload and download");

  const ownerB = await registerAccount("b");
  const crossTenantRead = await fetch(`${base}/media/${encodeURIComponent(mediaId)}`, {
    headers: { Authorization: `Bearer ${ownerB.accessToken}` },
  });
  if (crossTenantRead.status !== 404) throw new Error(`Another tenant should not read this KV media object; got ${crossTenantRead.status}`);
  const crossTenantDelete = await fetch(`${base}/media/${encodeURIComponent(mediaId)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${ownerB.accessToken}` },
  });
  if (crossTenantDelete.status !== 404) throw new Error(`Another tenant should not delete this KV media object; got ${crossTenantDelete.status}`);
  accessToken = ownerA.accessToken;
  await call(`/media/${encodeURIComponent(mediaId)}`, { method: "DELETE" });

  // Cloudflare KV is eventually consistent across edge locations. A successful
  // delete can briefly be followed by a stale read, so poll for propagation
  // rather than treating the first post-delete read as a strongly consistent check.
  let missingStatus = 0;
  const propagationDeadline = Date.now() + 60_000;
  while (Date.now() < propagationDeadline) {
    const missing = await fetch(`${base}/media/${encodeURIComponent(mediaId)}`, {
      headers: { Authorization: `Bearer ${ownerA.accessToken}` },
    });
    missingStatus = missing.status;
    if (missingStatus === 404) break;
    if (missingStatus !== 200) {
      const detail = await missing.text().catch(() => "");
      throw new Error(`Deleted KV media lookup returned unexpected status ${missingStatus}: ${detail.slice(0, 300)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  if (missingStatus !== 404) {
    throw new Error(`Deleted KV media object was still visible after the 60-second propagation window (last status ${missingStatus})`);
  }
  console.log("PASS: KV media tenant isolation and delete lifecycle (after KV propagation)");
} finally {
  for (const account of accounts) {
    const cleanup = await fetch(`${base}/auth/delete-account`, {
      method: "POST",
      headers: { Authorization: `Bearer ${account.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ password: account.password, confirm: "DELETE" }),
    });
    if (!cleanup.ok) {
      const detail = await cleanup.text().catch(() => "");
      console.error(`WARNING: staging smoke tenant cleanup returned ${cleanup.status} for ${account.email}: ${detail.slice(0, 500)}`);
    } else {
      console.log(`PASS: staging smoke tenant cleanup (${account.email})`);
    }
  }
}
