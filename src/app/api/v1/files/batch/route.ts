import { NextResponse } from "next/server";
import { getApiFile } from "@/lib/api-file-download";
import { withApiTelemetry } from "@/lib/api-telemetry";
import { readBoundedRequestBody } from "@/lib/read-bounded-request-body";

export const dynamic = "force-dynamic";

const MAX_FILES = 20;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_REQUEST_BYTES = 32 * 1024;

interface RequestedFile {
  owner: string;
  repo: string;
  path: string;
}

function errorResponse(message: string, status: number, headers?: HeadersInit) {
  return NextResponse.json(
    { error: message },
    {
      status,
      headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", ...headers },
    },
  );
}

function parseFiles(value: unknown): RequestedFile[] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const files = (value as Record<string, unknown>).files;
  if (!Array.isArray(files) || files.length < 1 || files.length > MAX_FILES) return null;
  const parsed: RequestedFile[] = [];
  const unique = new Set<string>();
  for (const item of files) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const file = item as Record<string, unknown>;
    if (typeof file.owner !== "string" || typeof file.repo !== "string" || typeof file.path !== "string"
        || !/^[\w.-]{1,100}$/.test(file.owner) || !/^[\w.-]{1,100}$/.test(file.repo)
        || file.path.length < 1 || file.path.length > 1024) return null;
    const normalized = `${file.owner.toLowerCase()}/${file.repo.toLowerCase()}/${file.path}`;
    if (unique.has(normalized)) return null;
    unique.add(normalized);
    parsed.push({ owner: file.owner, repo: file.repo, path: file.path });
  }
  return parsed;
}

async function postBatch(request: Request) {
  const raw = await readBoundedRequestBody(request, MAX_REQUEST_BYTES);
  if (raw === null) return errorResponse("Request body is too large", 413);

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return errorResponse("Request body must be valid JSON", 400);
  }
  const files = parseFiles(payload);
  if (!files) return errorResponse(`Provide between 1 and ${MAX_FILES} unique Markdown file requests`, 400);

  const baseUrl = new URL(request.url);
  const results: Array<{ owner: string; repo: string; path: string; sha: string | null; content: string }> = [];
  let responseBytes = 0;
  for (const file of files) {
    const url = new URL("/api/v1/files", baseUrl);
    url.searchParams.set("owner", file.owner);
    url.searchParams.set("repo", file.repo);
    url.searchParams.set("path", file.path);
    const headers = new Headers();
    const authorization = request.headers.get("authorization");
    if (authorization) headers.set("authorization", authorization);
    const response = await getApiFile(new Request(url, { headers }));
    if (!response.ok) {
      const body = await response.text();
      return errorResponse(
        `Unable to retrieve ${file.owner}/${file.repo}/${file.path}: ${body.slice(0, 500)}`,
        response.status,
        response.headers.get("retry-after")
          ? { "Retry-After": response.headers.get("retry-after")! }
          : undefined,
      );
    }

    const content = await response.text();
    const contentBytes = Buffer.byteLength(content);
    const nextResponseBytes = responseBytes + contentBytes;
    const result = {
      ...file,
      sha: response.headers.get("X-File-SHA"),
      content,
    };
    if (Buffer.byteLength(JSON.stringify({
      files: [...results, result],
      totalBytes: nextResponseBytes,
    })) > MAX_RESPONSE_BYTES) {
      return errorResponse(`Batch response exceeds the ${MAX_RESPONSE_BYTES} byte limit`, 413);
    }
    responseBytes = nextResponseBytes;
    results.push(result);
  }

  return NextResponse.json(
    { files: results, totalBytes: responseBytes },
    { headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } },
  );
}

export const POST = withApiTelemetry("/api/v1/files/batch", "POST", postBatch);
