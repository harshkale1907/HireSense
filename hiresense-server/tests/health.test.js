const request = require("supertest");
const path = require("path");
const { spawnSync } = require("child_process");

const mockGenerateContent = jest.fn();

jest.mock("@google/genai", () => ({
  GoogleGenAI: jest.fn(() => ({
    models: { generateContent: mockGenerateContent },
  })),
}));

const { app } = require("../index");

describe("GET /api/health and startup env validation", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    mockGenerateContent.mockClear();
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  test("GET /api/health returns 200 without calling Gemini when key is set", async () => { 
    process.env.GEMINI_API_KEY = "test-key";
    const res = await request(app).get("/api/health");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
    expect(mockGenerateContent).not.toHaveBeenCalled();
  });

  test("GET /api/health returns 200 when Gemini API key is missing", async () => {
    delete process.env.GEMINI_API_KEY;
    jest.resetModules();

    const { app: freshApp } = require("../index");
    const res = await request(freshApp).get("/api/health");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
    expect(mockGenerateContent).not.toHaveBeenCalled();
  });

  test("Server exits non-zero with clear error when Gemini API key is missing", async () => {
    const serverPath = path.resolve(__dirname, "../index.js");
    const result = spawnSync("node", [serverPath], {
      env: {...process.env, GEMINI_API_KEY: "" },
      encoding: "utf-8",
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("GEMINI_API_KEY");
    expect(result.stderr).toContain(".env");
  })
})