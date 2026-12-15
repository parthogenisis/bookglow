// POST /api/explain  { passage, candidates: [..], known: {lemma: [{id, meaning}]} }
// -> { entries: [{word, lemma, pos, meaning, difficulty, picturable, image_query, reuse_id}] }
//
// Uses GEMINI_API_KEY (free tier) if set, otherwise any OpenAI-compatible API via
// OPENAI_API_KEY + OPENAI_BASE_URL (e.g. Groq's free tier). Set APP_PASSWORD to stop
// strangers from using your key.

const SYSTEM =
  "You build a reading glossary for a book. For each word you are given, explain the meaning it has " +
  "IN THIS PASSAGE (not every dictionary sense), in plain, simple English. Reply with JSON only.";

function userPrompt(passage, candidates, known) {
  return `PASSAGE:
<<<
${passage}
>>>

CANDIDATE WORDS: ${JSON.stringify([...new Set(candidates)].sort())}

ALREADY IN THE GLOSSARY (if a word is used here with one of these meanings, set "reuse_id" to that id):
${known && Object.keys(known).length ? JSON.stringify(known) : "(none)"}

Keep only words a typical adult reader might not know, or common words used in an unusual or old-fashioned sense here.
You may add up to 5 other hard words or short phrases from the passage that are missing from the list.

Return exactly this JSON shape:
{"entries": [{
  "word": "the word as it appears in the passage",
  "lemma": "dictionary form, lowercase",
  "pos": "noun | verb | adjective | adverb | phrase",
  "meaning": "max 20 words, the sense used in this passage",
  "difficulty": 1-5 (5 = very rare),
  "picturable": true if a photo or drawing would help imagine it (objects, places, animals, plants, clothing, buildings), else false,
  "image_query": "2-4 word image search query if picturable, else empty",
  "reuse_id": "id from the list above, or null"
}]}`;
}

function parseJSON(text) {
  text = text.trim().replace(/^```[a-zA-Z]*\n?|```$/g, "").trim();
  try {
    return JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("Model did not return JSON");
    return JSON.parse(m[0]);
  }
}

class UpstreamError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const GEMINI_DEFAULT = "gemini-3.5-flash-lite";
const GEMINI_BASE = () => process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta";
let geminiModel = null; // chosen model, kept while this function instance stays warm

// Google retires model names over time. If ours is gone, ask Google which models this key can use
// and pick the newest "flash" model (fast and on the free tier).
async function pickGeminiModel(exclude) {
  const r = await fetch(`${GEMINI_BASE()}/models?pageSize=1000`, { headers: { "x-goog-api-key": process.env.GEMINI_API_KEY } });
  if (!r.ok) return null;
  const names = ((await r.json()).models || [])
    .filter(m => (m.supportedGenerationMethods || []).includes("generateContent"))
    .map(m => m.name.replace(/^models\//, ""))
    .filter(n => /flash/.test(n) && !/(image|tts|audio|live|preview|exp|thinking|embedding)/.test(n) && n !== exclude);
  const version = n => parseFloat((n.match(/gemini-(\d+(?:\.\d+)?)/) || [0, 0])[1]);
  names.sort((a, b) => version(b) - version(a) || Number(/lite/.test(b)) - Number(/lite/.test(a)) || a.length - b.length);
  return names[0] || null;
}

async function geminiRequest(model, system, user) {
  return fetch(`${GEMINI_BASE()}/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: { temperature: 0.2, responseMimeType: "application/json" },
    }),
  });
}

async function callGemini(system, user) {
  geminiModel ??= process.env.GEMINI_MODEL || GEMINI_DEFAULT;
  let r = await geminiRequest(geminiModel, system, user);
  if (r.status === 404) {
    const replacement = await pickGeminiModel(geminiModel);
    if (replacement) {
      console.warn(`Gemini model ${geminiModel} unavailable, switching to ${replacement}`);
      geminiModel = replacement;
      r = await geminiRequest(geminiModel, system, user);
    }
  }
  if (!r.ok) throw new UpstreamError(r.status, `Gemini ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const data = await r.json();
  return data.candidates?.[0]?.content?.parts?.map(p => p.text).join("") ?? "";
}

async function callOpenAI(system, user) {
  const base = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  const r = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || "gpt-4o-mini",
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
    }),
  });
  if (!r.ok) throw new UpstreamError(r.status, `LLM ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const data = await r.json();
  return data.choices?.[0]?.message?.content ?? "";
}

export function backendName() {
  if (process.env.GEMINI_API_KEY) return { backend: "gemini", model: geminiModel || process.env.GEMINI_MODEL || GEMINI_DEFAULT };
  if (process.env.OPENAI_API_KEY) return { backend: "openai", model: process.env.OPENAI_MODEL || "gpt-4o-mini" };
  return { backend: null, model: null };
}

export default async function handler(req, res) {
  const { backend, model } = backendName();
  if (req.method === "GET") {
    return res.status(200).json({ backend, model, password: !!process.env.APP_PASSWORD });
  }
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  if (process.env.APP_PASSWORD && req.headers["x-app-password"] !== process.env.APP_PASSWORD) {
    return res.status(401).json({ error: "Wrong or missing app password" });
  }
  if (!backend) {
    return res.status(500).json({ error: "No model configured. Add GEMINI_API_KEY in Vercel → Settings → Environment Variables, then redeploy." });
  }

  const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  const passage = String(body.passage || "").slice(0, 20000);
  const candidates = Array.isArray(body.candidates) ? body.candidates.slice(0, 400).map(String) : [];
  if (!passage || !candidates.length) return res.status(400).json({ error: "passage and candidates are required" });

  const call = backend === "gemini" ? callGemini : callOpenAI;
  const prompt = userPrompt(passage, candidates, body.known || {});
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const data = parseJSON(await call(SYSTEM, prompt));
      const entries = (Array.isArray(data) ? data : data.entries || [])
        .filter(e => e && typeof e === "object" && e.word && e.meaning);
      return res.status(200).json({ entries, ...backendName() });
    } catch (e) {
      lastErr = e;
      if (e instanceof UpstreamError && e.status !== 500 && e.status !== 503) break; // 429/4xx: let the browser decide
    }
  }
  const status = lastErr instanceof UpstreamError && lastErr.status === 429 ? 429 : 502;
  return res.status(status).json({ error: String(lastErr?.message || lastErr) });
}
