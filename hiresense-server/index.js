const express = require("express");
const cors = require("cors");
const multer = require("multer");
const fs = require("fs");
const pdfParse = require("pdf-parse");
const { GoogleGenAI } = require("@google/genai");
const crypto = require("crypto");
const config = require("./config");

const app = express();
app.use(cors({ origin: config.allowedOrigins }));
app.use(express.json());

const ai = new GoogleGenAI({}); // Automatically picks GEMINI_API_KEY from .env
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadMb * 1024 * 1024 },
});

const PDF_MAGIC = Buffer.from("%PDF-");
const NOT_A_PDF_MESSAGE =
  "The uploaded file is not a readable PDF. Please upload your resume as a PDF.";

const isPdf = (buffer) =>
  buffer.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC);

// Multer reports upload problems through its callback; without this wrapper
// they reach Express's default handler and become a 500 with a stack trace.
const uploadResume = (req, res, next) => {
  upload.single("resume")(req, res, (err) => {
    if (!err) return next();
    if (!(err instanceof multer.MulterError)) return next(err);
    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({
        error: `Resume file is too large. The maximum size is ${config.maxUploadMb} MB.`,
      });
    }
    return res.status(400).json({
      error: 'Invalid upload. Send a single PDF in the "resume" field.',
    });
  });
};

// ⚡ Bolt: LRU Cache to store recent AI responses and avoid redundant Gemini calls
const cache = new Map();
const MAX_CACHE_SIZE = 100;

// Test hook: the cache is process-wide, so the suite clears it between tests
// and identical uploads in different test cases do not leak into each other.
app.clearAnalyzeCache = () => cache.clear();

app.post("/api/analyze", uploadResume, async (req, res) => {
  try {
    const { jobTitle, jobDesc } = req.body;

    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ error: "Resume file missing or not uploaded." });
    }

    // ⚡ Bolt: Generate a hash of the inputs to use as a cache key
    const hash = crypto.createHash("sha256");
    hash.update(req.file.buffer);
    hash.update(jobTitle || "");
    hash.update(jobDesc || "");
    const cacheKey = hash.digest("hex");

    // ⚡ Bolt: Check cache before processing
    if (cache.has(cacheKey)) {
      console.log("⚡ Bolt: Cache hit! Returning cached feedback.");
      const cachedFeedback = cache.get(cacheKey);

      // Update LRU by deleting and re-inserting
      cache.delete(cacheKey);
      cache.set(cacheKey, cachedFeedback);

      return res.json({ feedback: cachedFeedback });
    }

    console.log("Uploaded resume:", req.file.originalname);

    // The extension and mimetype are client-supplied, so only the content is trusted.
    if (!isPdf(req.file.buffer)) {
      return res.status(400).json({ error: NOT_A_PDF_MESSAGE });
    }

    // ⚡ Bolt: Use memory buffer instead of disk I/O to avoid latency from writing/reading files
    // pdf-parse reads a Buffer through its underlying ArrayBuffer and ignores
    // the byte offset, so a small upload that Node placed in its shared buffer
    // pool is misread. A plain Uint8Array copy has its own ArrayBuffer.
    let parsed;
    try {
      parsed = await pdfParse(new Uint8Array(req.file.buffer));
    } catch (parseError) {
      console.error("PDF parse error:", parseError.message);
      return res.status(400).json({ error: NOT_A_PDF_MESSAGE });
    }
    const resumeText = parsed.text;

    const prompt = `
You're an expert tech recruiter. Give the following:

1. A 3-bullet executive summary of the resume match
2. A detailed, bullet-pointed resume feedback
3. Suggestions to better match this:

Job Title: "${jobTitle}"
Job Description: ${jobDesc || "N/A"}
Resume Content:
${resumeText}

Return results in Markdown format.
`;


    const response = await ai.models.generateContent({
      model: config.geminiModel,
      contents: [
        {
          role: "user",
          parts: [{ text: prompt }],
        },
      ],
    });

    const feedback = response.text;

    // ⚡ Bolt: Store the result in cache, maintaining max size
    if (cache.size >= MAX_CACHE_SIZE) {
      const firstKey = cache.keys().next().value;
      cache.delete(firstKey);
    }
    cache.set(cacheKey, feedback);

    res.json({ feedback });
  } catch (error) {
    console.error("🔥 Gemini Error:", error.message);
    res.status(500).json({ error: "AI processing failed." });
  }
});

app.get("/api/test", async (req, res) => {
  try {
    const response = await ai.models.generateContent({
      model: config.geminiModel,
      contents: [{ role: "user", parts: [{ text: "Say hi!" }] }],
    });

    res.send(response.text);
  } catch (e) {
    console.error("🔥 Gemini Test Error:", e.message);
    res.status(500).send("Test failed: " + e.message);
  }
});

// Health check endpoint - is independent of API key and @google/genai
app.get("/api/health", async (req, res) => {
  res.status(200).json({ status: "ok" });
});

function validateEnv() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey.trim() === "") {
    console.error("Fatal: Gemini API Key is missing or empty. Set GEMINI_API_KEY in hiresense-server/.env before starting the server.");
    process.exit(1);
  }
}

if (require.main === module) {
  validateEnv();
  const PORT = process.env.PORT || 5000;
  app.listen(PORT, () => {
    console.log(`✅ Server running on ${PORT}`);
  });
}

module.exports = { app, validateEnv };
