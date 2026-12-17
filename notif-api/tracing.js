import { NodeSDK } from "@opentelemetry/sdk-node";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { ZipkinExporter } from "@opentelemetry/exporter-zipkin";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";


const sdk = new NodeSDK({
  resource: resourceFromAttributes({
    [ATTR_SERVICE_NAME]: process.env.OTEL_SERVICE_NAME || "notif-broadcast-api",
  }),
  traceExporter: new ZipkinExporter({
    url: process.env.ZIPKIN_URL || "http://zipkin:9411/api/v2/spans",
  }),
  instrumentations: [getNodeAutoInstrumentations()],
});

sdk.start();