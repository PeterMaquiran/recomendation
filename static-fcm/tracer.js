import { resourceFromAttributes } from '@opentelemetry/resources';
import { ConsoleSpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { WebTracerProvider } from '@opentelemetry/sdk-trace-web';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { ZipkinExporter } from '@opentelemetry/exporter-zipkin';
import { context, trace, SpanStatusCode } from '@opentelemetry/api';

function randomHex(bytes) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

function nowNsString() {
  return (BigInt(Date.now()) * 1_000_000n).toString();
}

function sanitizeSpanAttributes(obj = {}) {
  const clean = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    if (
      typeof v === 'string' ||
      typeof v === 'number' ||
      typeof v === 'boolean'
    ) {
      clean[k] = v;
    } else {
      clean[k] = JSON.stringify(v);
    }
  }
  return clean;
}

class LokiLogSender {
  constructor(pushUrl, baseLabels = {}) {
    this.pushUrl = pushUrl;
    this.baseLabels = baseLabels;
    this.queue = [];
    this.timer = null;

    if (typeof window !== 'undefined' && this.pushUrl) {
      window.addEventListener('pagehide', () => {
        this.flush();
      });
    }
  }

  enqueue(level, line, labels = {}) {
    if (!this.pushUrl) return;
    this.queue.push({
      ts: nowNsString(),
      line,
      labels: { ...this.baseLabels, level, ...labels },
    });

    if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), 250);
    }
  }

  async flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.pushUrl || this.queue.length === 0) return;

    const batch = this.queue.splice(0, this.queue.length);
    const streamMap = new Map();

    for (const item of batch) {
      const key = JSON.stringify(item.labels);
      if (!streamMap.has(key)) {
        streamMap.set(key, { stream: item.labels, values: [] });
      }
      streamMap.get(key).values.push([item.ts, item.line]);
    }

    const payload = { streams: Array.from(streamMap.values()) };

    try {
      const res = await fetch(this.pushUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: true,
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        console.warn(`[LOKI] Push failed (${res.status}): ${errBody}`);
      }
    } catch (err) {
      console.warn('[LOKI] Push error (check CORS/endpoint):', err);
    }
  }
}

class SpanLogger {
  constructor(span, enableConsole = true, lokiSender = null) {
    this.span = span;
    this.enableConsole = enableConsole;
    this.lokiSender = lokiSender;
  }

  log(level, message, data = {}) {
    const spanCtx = this.span?.spanContext();
    const traceId = spanCtx?.traceId;
    const spanId = spanCtx?.spanId;

    const logObject = {
      timestamp: new Date().toISOString(),
      level,
      message,
      ...(traceId ? { trace_id: traceId } : {}),
      ...(spanId ? { span_id: spanId } : {}),
      ...(data ?? {}),
    };

    const jsonLine = JSON.stringify(logObject);
    const corrText = traceId ? ` trace_id=${traceId}` : '';

    if (this.enableConsole) {
      console[level](`[${level.toUpperCase()}] ${message}${corrText}`, logObject);
    }

    if (this.span) {
      const attrs = sanitizeSpanAttributes(logObject);
      this.span.addEvent(`log.${level}`, attrs);

      if (level === 'error') {
        this.span.setStatus({
          code: SpanStatusCode.ERROR,
          message,
        });
        this.span.setAttribute('error', true);
        this.span.setAttribute('error.message', message);
        if (data?.statusCode !== undefined) {
          this.span.setAttribute('http.status_code', data.statusCode);
        }
        this.span.recordException({
          name: data?.name ?? 'Error',
          message,
          ...(data?.code !== undefined ? { code: data.code } : {}),
          ...(data?.stack ? { stack: data.stack } : {}),
        });
      }
    }

    if (this.lokiSender) {
      this.lokiSender.enqueue(level, jsonLine);
    }
  }

  debug(message, data) {
    this.log('debug', message, data);
  }

  warn(message, data) {
    this.log('warn', message, data);
  }

  error(message, data) {
    this.log('error', message, data);
  }

  setSpan(span) {
    this.span = span;
  }
}

export class SimpleTracer {
  constructor(options) {
    this.options = options;
    const spanProcessors = [];

    if (options.console) {
      spanProcessors.push(new SimpleSpanProcessor(new ConsoleSpanExporter()));
    }

    if (options.otlpUrl) {
      spanProcessors.push(
        new SimpleSpanProcessor(new OTLPTraceExporter({ url: options.otlpUrl }))
      );
    }

    if (options.zipkinUrl) {
      const headers = {};
      if (options.zipkinAuth?.username) {
        const token = btoa(`${options.zipkinAuth.username}:${options.zipkinAuth.password ?? ''}`);
        headers['Authorization'] = `Basic ${token}`;
      }

      spanProcessors.push(
        new SimpleSpanProcessor(
          new ZipkinExporter({
            url: options.zipkinUrl,
            headers,
          })
        )
      );
    }

    const provider = new WebTracerProvider({
      resource: resourceFromAttributes({
        [ATTR_SERVICE_NAME]: options.serviceName,
      }),
      spanProcessors,
    });

    provider.register();
    this.tracer = provider.getTracer(options.serviceName);

    this.lokiSender = options.lokiPushUrl
      ? new LokiLogSender(options.lokiPushUrl, {
          service_name: options.serviceName,
          ...(options.lokiLabels ?? {}),
        })
      : null;
  }

  startSpan(name, options = {}, parentContext1) {
    return new SpanWrapper(
      name,
      {
        ...options,
        tracer: this.tracer,
        lokiSender: this.lokiSender,
        enableConsole: options.enableConsole ?? this.options.console ?? true,
      },
      parentContext1
    );
  }
}

export class SpanWrapper {
  static globalDefaultAttributes = {
    serviceName: 'default-service',
    environment: 'production',
    version: '1.0.0',
  };

  constructor(name, options = {}, parentContext1) {
    this.tracer = options.tracer;
    this.lokiSender = options.lokiSender ?? null;
    const enableConsole = options.enableConsole ?? true;

    if (options.spanId != null && options.traceId != null) {
      const spanContext = {
        traceId: options.traceId || randomHex(16),
        spanId: options.spanId || randomHex(8),
        traceFlags: 1,
      };
      const parentContext = trace.setSpan(context.active(), trace.wrapSpanContext(spanContext));
      this.span = this.tracer.startSpan(name, undefined, parentContext);
    } else {
      this.span = this.tracer.startSpan(name, undefined, parentContext1);
    }

    this.attributes = {
      ...SpanWrapper.globalDefaultAttributes,
      ...(options.attributes ?? {}),
    };

    Object.entries(this.attributes).forEach(([key, value]) => {
      this.span.setAttribute(key, value);
    });

    this.log = new SpanLogger(this.span, enableConsole, this.lokiSender);
  }

  beginChildSpan(name, options = {}) {
    const parentContext = trace.setSpan(context.active(), this.span);
    return new SpanWrapper(
      name,
      {
        ...options,
        tracer: this.tracer,
        lokiSender: this.lokiSender,
        enableConsole: options.enableConsole ?? this.log.enableConsole,
      },
      parentContext
    );
  }

  end() {
    this.span.end();
  }

  recordEvent(name, data) {
    this.span.addEvent(name, sanitizeSpanAttributes(data));
  }

  setAttribute(key, value) {
    this.span.setAttribute(key, value);
  }

  recordError(message, data) {
    this.log.error(message, data);
    this.span.recordException(sanitizeSpanAttributes({ message, ...(data ?? {}) }));
    this.span.setStatus({ code: 2, message });
  }

  getSpan() {
    return this.span;
  }

  static setGlobalDefaultAttributes(attrs) {
    SpanWrapper.globalDefaultAttributes = attrs;
  }
}