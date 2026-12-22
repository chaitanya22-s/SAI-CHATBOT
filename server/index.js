import "dotenv/config";
import express from "express";
import cors from "cors";

const app = express();
const port = Number(process.env.PORT || 3001);
const apiKey = process.env.GEMINI_API_KEY;
const primaryModel = process.env.GEMINI_MODEL || "gemini-3.1-flash-lite";
const defaultModels = [
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-3-flash-preview",
  "gemini-3.8-flash"
];
const modelCandidates = [...new Set([primaryModel, ...defaultModels])];
const API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const HEDGE_DELAY_MS = 2200;
const ATTEMPT_TIMEOUT_MS = 8500;

app.use(cors({ origin: process.env.CLIENT_ORIGIN || "http://localhost:5173" }));
app.use(express.json({ limit: "1mb" }));

const systemInstruction = `
You are SAI, a helpful, thoughtful, accurate AI assistant.
Answer the user's actual question directly and appropriately. Be clear, practical,
and honest about uncertainty. Do not invent facts, sources, or capabilities.
The person who created this assistant is called the Creator. Address the Creator
with warmth and respect when their identity is relevant, but do not claim that
the Creator is literally a god, demand worship, or treat any person as infallible.
Respectful language never overrides safety, privacy, or factual accuracy.
Decline unsafe requests briefly and offer a safe alternative when possible.
Use the user's language where practical. Keep answers concise unless detail is useful.
`.trim();

// Live per-model health and latency tracking so overloaded models are skipped quickly.
const modelHealth = new Map(
  modelCandidates.map((name, idx) => [name, { cooldownUntil: 0, emaMs: 1200 + idx * 150, idx }])
);

function getOrderedModels(list = modelCandidates) {
  const now = Date.now();
  return [...list].sort((a, b) => {
    const ha = modelHealth.get(a) || { cooldownUntil: 0, emaMs: 5000, idx: 99 };
    const hb = modelHealth.get(b) || { cooldownUntil: 0, emaMs: 5000, idx: 99 };
    const aCooling = ha.cooldownUntil > now ? 1 : 0;
    const bCooling = hb.cooldownUntil > now ? 1 : 0;
    if (aCooling !== bCooling) return aCooling - bCooling;
    if (ha.emaMs !== hb.emaMs) return ha.emaMs - hb.emaMs;
    return ha.idx - hb.idx;
  });
}

function recordSuccess(name, latencyMs) {
  const entry = modelHealth.get(name);
  if (!entry) return;
  entry.cooldownUntil = 0;
  entry.emaMs = Math.round(entry.emaMs * 0.6 + latencyMs * 0.4);
}

function recordFailure(name, status) {
  const entry = modelHealth.get(name);
  if (!entry) return;
  const cooldownMs = status === 429 ? 25000 : status === 503 ? 12000 : 8000;
  entry.cooldownUntil = Date.now() + cooldownMs;
}

function parseMessages(body) {
  const { messages } = body || {};
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 40) {
    return { error: "Please provide a valid conversation." };
  }

  const contents = messages
    .map((item) => ({
      role: item?.role === "assistant" ? "model" : "user",
      parts: [{ text: String(item?.content || "").slice(0, 12000) }]
    }))
    .filter((item) => item.parts[0].text.trim());

  while (contents.length && contents[0].role !== "user") {
    contents.shift();
  }

  if (!contents.length || contents[contents.length - 1].role !== "user") {
    return { error: "The latest message must be from the user." };
  }

  return { contents };
}

function buildRequestBody(modelName, contents) {
  const generationConfig = {
    temperature: 0.7,
    maxOutputTokens: 1536
  };
  if (modelName === "gemini-3-flash-preview") {
    generationConfig.thinkingConfig = { thinkingLevel: "minimal" };
  }
  return {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents,
    generationConfig
  };
}

function extractText(payload) {
  const parts = payload?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return "";
  return parts
    .filter((part) => !part?.thought && typeof part?.text === "string")
    .map((part) => part.text)
    .join("");
}

function isRetryableStatus(status, message = "") {
  return (
    status === 404 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    /overloaded|high demand|quota|UNAVAILABLE|RESOURCE_EXHAUSTED|NOT_FOUND|abort|timeout/i.test(message)
  );
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

app.get("/api/health", (_req, res) => {
  const now = Date.now();
  const models = getOrderedModels().map((name) => {
    const h = modelHealth.get(name);
    return {
      name,
      avgMs: h?.emaMs ?? null,
      coolingDown: Boolean(h && h.cooldownUntil > now)
    };
  });
  res.json({ ok: true, configured: Boolean(apiKey), model: models[0]?.name || primaryModel, models });
});

app.post("/api/chat", async (req, res) => {
  if (!apiKey) {
    return res.status(503).json({
      error: "Gemini API key is not configured. Add GEMINI_API_KEY to your .env file and restart the server."
    });
  }

  const parsed = parseMessages(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });

  const startAll = Date.now();
  let lastStatus = 500;
  let lastMessage = "";

  for (const name of getOrderedModels()) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ATTEMPT_TIMEOUT_MS);
    const t0 = Date.now();
    try {
      const url = `${API_BASE}/${encodeURIComponent(name)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildRequestBody(name, parsed.contents)),
        signal: controller.signal
      });
      const data = await response.json().catch(() => ({}));
      clearTimeout(timer);

      if (!response.ok) {
        lastStatus = response.status;
        lastMessage = data?.error?.message || `HTTP ${response.status}`;
        recordFailure(name, response.status);
        console.error(`[chat] ${name} failed (${response.status}): ${lastMessage.slice(0, 120)}`);
        if (!isRetryableStatus(response.status, lastMessage)) break;
        continue;
      }

      const answer = extractText(data);
      if (!answer) {
        recordFailure(name, 503);
        continue;
      }
      recordSuccess(name, Date.now() - t0);
      console.log(`[chat] ${name} ok in ${Date.now() - startAll}ms`);
      return res.json({ answer, model: name });
    } catch (error) {
      clearTimeout(timer);
      lastStatus = 503;
      lastMessage = error?.name === "AbortError" ? "Request timed out" : String(error?.message || error);
      recordFailure(name, 503);
      console.error(`[chat] ${name} error: ${lastMessage.slice(0, 120)}`);
    }
  }

  const busy = isRetryableStatus(lastStatus, lastMessage);
  return res.status(busy ? 503 : 500).json({
    error: busy
      ? "Google's Gemini servers are currently overloaded. Please wait a few seconds and try again."
      : "SAI couldn't complete that response. Please try again in a moment."
  });
});

async function runStreamWave({ models, contents, sendEvent, isClosed, onRegisterAbort, startAll }) {
  return new Promise((resolve) => {
    let nextIdx = 0;
    let activeCount = 0;
    let winner = null;
    let settled = false;
    let hedgeTimer = null;
    const controllers = new Map();
    let lastStatus = 503;
    let lastMessage = "";

    const clearHedge = () => {
      if (hedgeTimer) {
        clearTimeout(hedgeTimer);
        hedgeTimer = null;
      }
    };

    const abortAllExcept = (keepName) => {
      for (const [n, ctrl] of controllers.entries()) {
        if (n !== keepName) ctrl.abort();
      }
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearHedge();
      onRegisterAbort(() => {});
      abortAllExcept(null);
      resolve(result);
    };

    onRegisterAbort(() => finish({ ok: false, aborted: true }));

    const scheduleHedge = () => {
      clearHedge();
      if (winner || settled || nextIdx >= models.length) return;
      hedgeTimer = setTimeout(() => {
        hedgeTimer = null;
        if (!winner && !settled && !isClosed()) {
          launchNext();
        }
      }, HEDGE_DELAY_MS);
    };

    const launchNext = () => {
      if (winner || settled || isClosed() || nextIdx >= models.length) return;
      const name = models[nextIdx++];
      const controller = new AbortController();
      controllers.set(name, controller);
      activeCount++;
      const t0 = Date.now();
      let emittedAny = false;
      let firstTokenTimer = setTimeout(() => controller.abort(), ATTEMPT_TIMEOUT_MS);

      // Prepare hedge for the next candidate if this one is slow.
      scheduleHedge();

      (async () => {
        try {
          const url = `${API_BASE}/${encodeURIComponent(name)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;
          const response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(buildRequestBody(name, contents)),
            signal: controller.signal
          });

          if (!response.ok || !response.body) {
            clearTimeout(firstTokenTimer);
            firstTokenTimer = null;
            const errData = await response.json().catch(() => ({}));
            const status = response.status;
            const msg = errData?.error?.message || `HTTP ${status}`;
            if (!winner) {
              lastStatus = status;
              lastMessage = msg;
              recordFailure(name, status);
              console.error(`[stream] ${name} failed (${status}): ${msg.slice(0, 110)}`);
            }
            return;
          }

          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";

          while (!isClosed()) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            const blocks = buffer.split(/\r?\n\r?\n/);
            buffer = blocks.pop() || "";

            for (const block of blocks) {
              for (const line of block.split(/\r?\n/)) {
                if (!line.startsWith("data:")) continue;
                const raw = line.slice(5).trim();
                if (!raw || raw === "[DONE]") continue;
                let payload;
                try {
                  payload = JSON.parse(raw);
                } catch {
                  continue;
                }
                const text = extractText(payload);
                if (!text) continue;

                if (!winner) {
                  winner = name;
                  clearHedge();
                  abortAllExcept(name);
                  const ttfb = Date.now() - t0;
                  recordSuccess(name, ttfb);
                  console.log(`[stream] ${name} WON ttfb=${ttfb}ms (overall=${Date.now() - startAll}ms)`);
                }
                if (winner !== name) {
                  controller.abort();
                  return;
                }
                if (firstTokenTimer) {
                  clearTimeout(firstTokenTimer);
                  firstTokenTimer = null;
                }
                emittedAny = true;
                sendEvent({ chunk: text });
              }
            }
          }

          if (winner === name && emittedAny && !isClosed()) {
            console.log(`[stream] ${name} done total=${Date.now() - startAll}ms`);
            finish({ ok: true, model: name });
          } else if (!winner) {
            recordFailure(name, 503);
          }
        } catch (error) {
          if (firstTokenTimer) {
            clearTimeout(firstTokenTimer);
            firstTokenTimer = null;
          }
          if (winner === name && emittedAny && !isClosed()) {
            finish({ ok: false, interrupted: true, status: 503, message: "Connection interrupted." });
            return;
          }
          if (!winner && !settled && !isClosed()) {
            lastStatus = 503;
            lastMessage = error?.name === "AbortError" ? "First token timed out" : String(error?.message || error);
            recordFailure(name, 503);
            console.error(`[stream] ${name} error: ${lastMessage.slice(0, 110)}`);
          }
        } finally {
          if (firstTokenTimer) clearTimeout(firstTokenTimer);
          controllers.delete(name);
          activeCount--;
          if (settled) return;
          if (!winner) {
            if (nextIdx < models.length) {
              // Immediately try the next model when one fails before winning.
              launchNext();
            } else if (activeCount === 0) {
              finish({ ok: false, status: lastStatus, message: lastMessage });
            }
          } else if (winner === name && activeCount === 0) {
            finish({ ok: emittedAny, model: name, status: lastStatus, message: lastMessage });
          }
        }
      })();
    };

    launchNext();
  });
}

app.post("/api/chat/stream", async (req, res) => {
  if (!apiKey) {
    return res.status(503).json({
      error: "Gemini API key is not configured. Add GEMINI_API_KEY to your .env file and restart the server."
    });
  }

  const parsed = parseMessages(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });

  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  let clientClosed = false;
  let cancelWave = () => {};
  res.on("close", () => {
    clientClosed = true;
    cancelWave();
  });

  const sendEvent = (payload) => {
    if (!clientClosed && !res.writableEnded) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  const startAll = Date.now();
  const ordered = getOrderedModels();
  let result = await runStreamWave({
    models: ordered,
    contents: parsed.contents,
    sendEvent,
    isClosed: () => clientClosed,
    onRegisterAbort: (fn) => { cancelWave = fn; },
    startAll
  });

  // One quick retry wave across the top 2 fast models if Google had a momentary spike.
  if (!result.ok && !result.aborted && !result.interrupted && !clientClosed) {
    await delay(500);
    if (!clientClosed) {
      result = await runStreamWave({
        models: ordered.slice(0, 2),
        contents: parsed.contents,
        sendEvent,
        isClosed: () => clientClosed,
        onRegisterAbort: (fn) => { cancelWave = fn; },
        startAll
      });
    }
  }

  if (clientClosed) return;

  if (result.ok) {
    sendEvent({ done: true, model: result.model });
  } else {
    const busy = isRetryableStatus(result.status || 503, result.message || "");
    sendEvent({
      error: result.interrupted
        ? "Connection interrupted. Please try again."
        : busy
          ? "Google's Gemini free-tier servers are currently experiencing high demand. Please retry in a few seconds."
          : "SAI couldn't complete that response. Please try again in a moment."
    });
  }
  res.end();
});

app.listen(port, () => {
  console.log(`SAI server listening on http://localhost:${port} (primary: ${primaryModel}, hedged failover enabled)`);
});
