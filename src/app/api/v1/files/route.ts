import { getApiFile } from "@/lib/api-file-download";
import { withApiTelemetry } from "@/lib/api-telemetry";

export const dynamic = "force-dynamic";

export const GET = withApiTelemetry("/api/v1/files", "GET", getApiFile);
