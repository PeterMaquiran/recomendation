import "./tracing.js";
import express from "express";
import { trace, context, SpanStatusCode } from "@opentelemetry/api";
import { initializeApp, applicationDefault, cert } from "firebase-admin/app";
import { getMessaging } from "firebase-admin/messaging";


// Initialize Firebase Admin using GOOGLE_APPLICATION_CREDENTIALS or inline JSON env
if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  initializeApp({ credential: cert(serviceAccount) });
} else {
  initializeApp({ credential: applicationDefault() });
}

const app = express();
app.use(express.json());

const tracer = trace.getTracer("notif-broadcast-api");

function getTraceHeaders(activeCtx = context.active()) {
  const span = trace.getSpan(activeCtx);
  if (span) {
    const { traceId, spanId, traceFlags } = span.spanContext();
    return {
      traceId,
      traceparent: `00-${traceId}-${spanId}-0${traceFlags || 1}`,
    };
  }
  return {};
}

app.get("/health", (_req, res) => {
  res.json({ status: "ok", ...getTraceHeaders() });
});

app.post("/notifications/broadcast", async (req, res) => {
  const { tokens, title, body, data = {} } = req.body || {};

  if (!Array.isArray(tokens) || tokens.length === 0) {
    return res.status(400).json({ error: "tokens must be a non-empty array" });
  }
  if (!title || !body) {
    return res.status(400).json({ error: "title and body are required" });
  }

  return tracer.startActiveSpan("fcm.broadcast", async (span) => {
    try {
      span.setAttribute("messaging.system", "fcm");
      span.setAttribute("messaging.recipient_count", tokens.length);
      span.setAttribute("notification.title", title);

      const response = await getMessaging().sendEachForMulticast({
        tokens,
        notification: { title, body },
        data: Object.fromEntries(
          Object.entries(data).map(([k, v]) => [String(k), String(v)])
        ),
      });

      span.setAttribute("messaging.success_count", response.successCount);
      span.setAttribute("messaging.failure_count", response.failureCount);
      span.setStatus({ code: SpanStatusCode.OK });

      const traceInfo = getTraceHeaders();
      res.set("traceparent", traceInfo.traceparent);

      return res.json({
        successCount: response.successCount,
        failureCount: response.failureCount,
        traceId: traceInfo.traceId,
        results: response.responses.map((r, idx) => ({
          token: tokens[idx].slice(0, 12) + "...",
          success: r.success,
          messageId: r.messageId || null,
          error: r.error ? r.error.message : null,
        })),
      });
    } catch (err) {
      span.recordException(err);
      span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
      return res.status(500).json({
        error: "Failed to broadcast notification",
        details: err.message,
        ...getTraceHeaders(),
      });
    } finally {
      span.end();
    }
  });
});

const port = Number(process.env.PORT || 3001);
app.listen(port, () => {
  console.log(`Notification API listening on port ${port}`);
});