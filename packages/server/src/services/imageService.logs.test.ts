import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/** The real image service with fetch mocked: marker text in a transport error or response body stays out of the logs and the thrown error. */
const MARK = "MARK_7f3a9c_provider_text";
const sink = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("pino", async () => {
  const real = await vi.importActual<typeof import("pino")>("pino");
  const dest = { write: (s: string) => void sink.lines.push(s) };
  return { default: (opts: object) => real.pino(opts, dest) };
});
vi.mock("./settingsService.js", () => ({ getAllSettings: vi.fn(async () => ({ image_generation_model: "test/model" })) }));

const { generateImage } = await import("./imageService.js");

/** Boolean result only, so a failing assertion never prints the captured line. */
const matches = (line: string | undefined, want: Record<string, unknown>) => {
  const rec = JSON.parse(line ?? "{}") as Record<string, unknown>;
  return Object.entries(want).every(([k, v]) => rec[k] === v);
};

describe("imageService failure logs", () => {
  beforeEach(() => {
    sink.lines.length = 0;
    vi.stubEnv("OPENROUTER_API_KEY", "test-key-not-real");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("transport failure logs the operation and category only", async () => {
    const err = new Error(`connect failed ${MARK}`);
    err.stack = `Error: ${MARK}\n    at ${MARK}`;
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(err));

    const thrown = await generateImage("a dish").catch((e: Error) => e);

    expect((thrown as Error).message === "Image generation failed").toBe(true);
    expect(sink.lines.join("").includes(MARK)).toBe(false);
    expect(matches(sink.lines[0], { operation: "image_generate", failure: "unknown", stage: "transport", model: "test/model" })).toBe(true);
  });

  it("an error status logs the status and drops the response body", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(`{"error":"${MARK}"}`, { status: 401 })));

    const thrown = await generateImage("a dish").catch((e: Error) => e);

    expect((thrown as Error).message === "Image generation failed (401)").toBe(true);
    expect(sink.lines.join("").includes(MARK)).toBe(false);
    expect(matches(sink.lines[0], { operation: "image_generate", stage: "http_status", status: 401 })).toBe(true);
  });

  it("an error status cancels the unread body once and logs nothing from it", async () => {
    const cancel = vi.fn(async () => undefined);
    const stream = new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(MARK)), cancel });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream, { status: 502 })));

    const thrown = await generateImage("a dish").catch((e: Error) => e);

    expect(cancel.mock.calls.length === 1).toBe(true);
    expect((thrown as Error).message === "Image generation failed (502)").toBe(true);
    expect(sink.lines.join("").includes(MARK)).toBe(false);
  });

  it("a cancel rejection keeps the primary error and logs nothing from the rejection", async () => {
    const cancel = vi.fn(async () => {
      throw new Error(`cancel failed ${MARK}`);
    });
    const stream = new ReadableStream({ cancel });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream, { status: 503 })));

    const thrown = await generateImage("a dish").catch((e: Error) => e);

    expect(cancel.mock.calls.length === 1).toBe(true);
    expect((thrown as Error).message === "Image generation failed (503)").toBe(true);
    expect(sink.lines.join("").includes(MARK)).toBe(false);
  });
});
