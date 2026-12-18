const base = (process.env.STAGING_API_URL || "").replace(/\/$/, "");
if (!base.endsWith("/api/v1")) throw new Error("STAGING_API_URL must end with /api/v1");

let accessToken = "";
let password = "";
let registered = false;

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

try {
  const suffix = `${process.env.GITHUB_RUN_ID || Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const email = `staging-${suffix}@example.com`;
  const phone = `+9477${String(Date.now()).slice(-7)}`;
  password = `Stage-${crypto.randomUUID().slice(0, 16)}-9!`;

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
  accessToken = registration.body?.access_token || "";
  if (!accessToken) throw new Error("Registration did not return an access token");
  registered = true;
  console.log("PASS: staging owner registration and token issuance");

  const me = await call("/auth/me");
  if (me.body?.email !== email) throw new Error("Authenticated profile did not match the registered staging owner");
  console.log("PASS: authenticated /auth/me");

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/7WQAAAAASUVORK5CYII=", "base64");
  const form = new FormData();
  form.append("file", new Blob([png], { type: "image/png" }), "staging-smoke.png");
  const uploaded = await call("/media/upload", { method: "POST", body: form });
  const mediaId = uploaded.body?.id;
  if (!mediaId || uploaded.body?.content_type !== "image/png") throw new Error("R2 upload returned an invalid media record");
  console.log("PASS: authenticated R2 image upload");

  const downloaded = await call(`/media/${encodeURIComponent(mediaId)}`);
  if (!(downloaded.body instanceof Uint8Array) || Buffer.compare(Buffer.from(downloaded.body), png) !== 0) {
    throw new Error("R2 download did not match the uploaded image bytes");
  }
  console.log("PASS: tenant-scoped R2 image download");

  await call(`/media/${encodeURIComponent(mediaId)}`, { method: "DELETE" });
  const missing = await fetch(`${base}/media/${encodeURIComponent(mediaId)}`, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (missing.status !== 404) throw new Error(`Deleted R2 object should return 404, got ${missing.status}`);
  console.log("PASS: R2 image deletion and not-found response");
} finally {
  if (registered && accessToken) {
    const cleanup = await fetch(`${base}/auth/delete-account`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ password, confirm: "DELETE" }),
    });
    if (!cleanup.ok) {
      console.error(`WARNING: staging smoke tenant cleanup returned ${cleanup.status}; remove the staging smoke tenant manually if needed.`);
    } else {
      console.log("PASS: staging smoke tenant cleanup");
    }
  }
}
