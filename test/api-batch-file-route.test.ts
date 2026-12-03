import { beforeEach, describe, expect, it, vi } from "vitest";

const { getSingleFile } = vi.hoisted(() => ({ getSingleFile: vi.fn() }));

vi.mock("@/lib/api-file-download", () => ({ getApiFile: getSingleFile }));
vi.mock("@/lib/api-telemetry", () => ({
  withApiTelemetry: <T extends (...args: never[]) => unknown>(
    _path: string,
    _method: string,
    handler: T,
  ): T => handler,
}));

import { POST } from "../src/app/api/v1/files/batch/route";

beforeEach(() => {
  getSingleFile.mockReset();
});

function request(body: unknown) {
  return new Request("https://example.test/api/v1/files/batch", {
    method: "POST",
    headers: {
      authorization: "Bearer nbv2_test",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/v1/files/batch", () => {
  it("rejects malformed or duplicate file requests", async () => {
    const empty = await POST(request({ files: [] }));
    const duplicate = await POST(request({
      files: [
        { owner: "owner", repo: "repo", path: "chapter.md" },
        { owner: "OWNER", repo: "REPO", path: "chapter.md" },
      ],
    }));

    expect(empty.status).toBe(400);
    expect(duplicate.status).toBe(400);
    expect(getSingleFile).not.toHaveBeenCalled();
  });

  it("bounds request bytes and the serialized response size", async () => {
    const oversizedRequest = await POST(request({
      files: [{ owner: "owner", repo: "repo", path: "chapter.md" }],
      padding: "x".repeat(33 * 1024),
    }));
    expect(oversizedRequest.status).toBe(413);
    expect(getSingleFile).not.toHaveBeenCalled();

    getSingleFile.mockImplementation(() => new Response('"'.repeat(1024 * 1024), {
      headers: { "X-File-SHA": "a".repeat(40) },
    }));
    const oversizedResponse = await POST(request({
      files: Array.from({ length: 4 }, (_, index) => ({
        owner: "owner",
        repo: "repo",
        path: `chapter-${index}.md`,
      })),
    }));
    expect(oversizedResponse.status).toBe(413);
    expect(getSingleFile).toHaveBeenCalledTimes(4);
  });

  it("returns bounded file contents while retaining per-file SHA metadata", async () => {
    getSingleFile.mockResolvedValue(new Response("# Chapter", {
      headers: { "X-File-SHA": "a".repeat(40) },
    }));
    const response = await POST(request({
      files: [{ owner: "owner", repo: "repo", path: "chapter.md" }],
    }));
    const result = await response.json();

    expect(response.status).toBe(200);
    expect(result.totalBytes).toBe(Buffer.byteLength("# Chapter"));
    expect(result.files).toEqual([{
      owner: "owner",
      repo: "repo",
      path: "chapter.md",
      sha: "a".repeat(40),
      content: "# Chapter",
    }]);
    expect(getSingleFile).toHaveBeenCalledOnce();
  });

  it("propagates per-file authorization or rate-limit failures", async () => {
    getSingleFile.mockResolvedValue(new Response(JSON.stringify({ error: "API key limit exceeded" }), {
      status: 429,
      headers: { "Retry-After": "15" },
    }));
    const response = await POST(request({
      files: [{ owner: "owner", repo: "repo", path: "chapter.md" }],
    }));

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("15");
  });
});
