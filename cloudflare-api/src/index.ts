import { Hono } from "hono";
import { cors } from "hono/cors";
import catalogRoutes from "./routes/catalog";
import inventoryRoutes from "./routes/inventory";
import orderCompatRoutes from "./routes/orders-compat";
import orderRoutes from "./routes/orders";
import customerRoutes from "./routes/customers";
import staffOpsRoutes from "./routes/staff-ops";
import reportCompatRoutes from "./routes/reports-compat";
import reportRoutes from "./routes/reports";
import passwordResetRoutes from "./routes/password-reset";
import authLifecycleRoutes from "./routes/auth-lifecycle";
import tableRoutes from "./routes/tables";
import kitchenRoutes from "./routes/kitchen";
import offerCompatRoutes from "./routes/offers-compat";
import offerRoutes from "./routes/offers";
import publicRoutes from "./routes/public";
import syncRoutes from "./routes/sync";
import adminParityRoutes from "./routes/admin-parity";
import emailParityRoutes from "./routes/email-parity";
import taxRoutes from "./routes/taxes";
import channelOwnerParityRoutes from "./routes/channel-owner-parity";
import platformParityRoutes from "./routes/platform-parity";
import aiMenuRoutes from "./routes/ai-menu";
import mediaRoutes from "./routes/media";
import ownerWatchRoutes from "./routes/owner-watch";
import integrationsRoutes from "./routes/integrations";
import subscriptionRoutes from "./routes/subscription";
import { runSubscriptionCheck } from "./lib/subscription-jobs";

type Bindings = {
  DB: D1Database;
  CACHE: KVNamespace;
  APP_NAME: string;
  APP_ENV: string;
  ALLOWED_ORIGINS?: string;
  JWT_SECRET: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  AI?: { run(model: string, input: Record<string, unknown>): Promise<unknown> };
};

type Variables = {
  traceId: string;
};

const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();

app.use(
  "*",
  cors({
    origin: (origin, c) => {
      if (!origin) return "";
      const configured = (c.env.ALLOWED_ORIGINS || "")
        .split(",")
        .map((value: string) => value.trim())
        .filter(Boolean);
      const developmentOrigins =
        c.env.APP_ENV === "development"
          ? ["http://localhost:8081", "http://localhost:19006", "http://localhost:5173"]
          : [];
      return [...configured, ...developmentOrigins].includes(origin) ? origin : "";
    },
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Authorization", "Content-Type", "X-Trace-ID", "X-BIZsuit-Signature"],
    exposeHeaders: ["X-Trace-ID", "X-Total-Count", "X-Counts"],
    maxAge: 86400,
  }),
);

app.use("*", async (c, next) => {
  const supplied = c.req.header("X-Trace-ID");
  const traceId =
    supplied && /^[a-zA-Z0-9._:-]{1,64}$/.test(supplied)
      ? supplied
      : crypto.randomUUID();
  c.set("traceId", traceId);
  await next();
  c.header("X-Trace-ID", traceId);
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
});

// Public authentication and password-reset endpoints must precede protected route modules.
app.route("/api/v1/auth", passwordResetRoutes);
app.route("/api/v1/auth", authLifecycleRoutes);
app.route("/api/v1", publicRoutes);
app.route("/api/v1", catalogRoutes);
app.route("/api/v1", inventoryRoutes);
// Register the FastAPI-compatible order endpoints before the lower-level Worker routes.
app.route("/api/v1", orderCompatRoutes);
app.route("/api/v1", orderRoutes);
app.route("/api/v1", customerRoutes);
app.route("/api/v1", staffOpsRoutes);
app.route("/api/v1", tableRoutes);
app.route("/api/v1", kitchenRoutes);
app.route("/api/v1", offerCompatRoutes);
app.route("/api/v1", offerRoutes);
app.route("/api/v1", syncRoutes);
app.route("/api/v1", reportCompatRoutes);
app.route("/api/v1", reportRoutes);
// Mount UUID-based KV media routes before the legacy wildcard /media/*
// compatibility routes so private KV objects are not shadowed by the old R2 handler.
app.route("/api/v1", mediaRoutes);
app.route("/api/v1", adminParityRoutes);
app.route("/api/v1", emailParityRoutes);
app.route("/api/v1", taxRoutes);
app.route("/api/v1", channelOwnerParityRoutes);
app.route("/api/v1", platformParityRoutes);
app.route("/api/v1", aiMenuRoutes);
app.route("/api/v1", ownerWatchRoutes);
app.route("/api/v1", integrationsRoutes);
app.route("/api/v1", subscriptionRoutes);

app.get("/", (c) =>
  c.json({
    service: c.env.APP_NAME || "BIZsuit",
    runtime: "cloudflare-workers",
    environment: c.env.APP_ENV || "development",
    message: "BIZsuit Cloudflare API",
  }),
);

app.get("/health", async (c) => {
  try {
    await c.env.DB.prepare("SELECT 1 AS ok").first();
    return c.json({
      status: "ok",
      service: "bizsuit",
      database: "ok",
      runtime: "cloudflare-workers",
    });
  } catch {
    return c.json(
      {
        status: "degraded",
        service: "bizsuit",
        database: "error",
        runtime: "cloudflare-workers",
      },
      503,
    );
  }
});

app.notFound((c) =>
  c.json(
    {
      success: false,
      error: {
        code: "NOT_FOUND",
        message: "API route not found",
        trace_id: c.get("traceId"),
      },
    },
    404,
  ),
);

app.onError((error, c) => {
  console.error("BIZsuit API error", {
    traceId: c.get("traceId"),
    message: error.message,
  });
  return c.json(
    {
      success: false,
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "Something went wrong. Please try again.",
        trace_id: c.get("traceId"),
      },
    },
    500,
  );
});

const worker = Object.assign(app, {
  scheduled(_controller: ScheduledController, env: Bindings, context: ExecutionContext) {
    context.waitUntil(runSubscriptionCheck(env.DB, "scheduled").then(() => undefined));
  },
});

export default worker;
