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

    expect((thrown as Error).message).toBe("Image generation failed");
    expect(sink.lines.join("").includes(MARK)).toBe(false);
    expect(JSON.parse(sink.lines[0])).toMatchObject({ operation: "image_generate", failure: "unknown", stage: "transport", model: "test/model" });
  });

  it("an error status logs the status and drops the response body", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(`{"error":"${MARK}"}`, { status: 401 })));

    const thrown = await generateImage("a dish").catch((e: Error) => e);

    expect((thrown as Error).message).toBe("Image generation failed (401)");
    expect(sink.lines.join("").includes(MARK)).toBe(false);
    expect(JSON.parse(sink.lines[0])).toMatchObject({ operation: "image_generate", stage: "http_status", status: 401 });
  });
});
