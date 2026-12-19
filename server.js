const http = require("node:http");
const PORT = process.env.PORT || 10000;
const ORIGIN = process.env.APP_ORIGIN || "https://sovet-treh.onrender.com";
const LIMIT_PER_DAY = Number(process.env.DAILY_LIMIT_PER_IP || 12);
const hits = new Map();
const SYSTEM = "Ты участник аналитического совета из трёх независимых ИИ. Отвечай по-русски. Не выдумывай факты, цифры, исследования, ссылки и мнения. Если источник не можешь назвать и проверить, не приписывай ему конкретный вывод. Чётко разделяй данные из вопроса, предположения и выводы. Указывай неизвестное, альтернативные объяснения и риски. Будь конкретен.";

function requireText(text, provider, details = "") {
  const value = typeof text === "string" ? text.trim() : "";
  if (!value) throw new Error(provider + " вернул пустой ответ" + (details ? " (" + details + ")" : ""));
  return value;
}
function send(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Access-Control-Allow-Origin": ORIGIN, "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Vary": "Origin" });
  res.end(JSON.stringify(data));
}
async function providerJson(response, provider) {
  let data;
  try { data = await response.json(); } catch { data = {}; }
  if (!response.ok) {
    const e = data?.error || {};
    const code = String(e.code || e.type || e.status || "unknown").replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 80);
    const message = String(e.message || "").replace(/(?:sk|AIza|gsk)_?[A-Za-z0-9_-]{12,}/g, "[redacted]").replace(/\s+/g, " ").slice(0, 180);
    const error = new Error(provider + " API HTTP " + response.status + " [" + code + "]" + (message ? ": " + message : ""));
    error.status = response.status;
    error.code = code;
    throw error;
  }
  return data;
}
async function gemini(user) {
  if (!process.env.GEMINI_API_KEY) throw new Error("Gemini key is not configured");
  const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(process.env.GEMINI_API_KEY), { method: "POST", signal: AbortSignal.timeout(60000), headers: { "Content-Type": "application/json" }, body: JSON.stringify({ systemInstruction: { parts: [{ text: SYSTEM }] }, contents: [{ role: "user", parts: [{ text: user }] }], generationConfig: { maxOutputTokens: 1200 } }) });
  const d = await providerJson(r, "Gemini");
  return requireText(d.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("\n"), "Gemini", d.promptFeedback?.blockReason || d.candidates?.[0]?.finishReason || "no text");
}
async function groq(user) {
  if (!process.env.GROQ_API_KEY) throw new Error("Groq key is not configured");
  const primary = process.env.GROQ_MODEL || "openai/gpt-oss-120b";
  const models = [...new Set([primary, "openai/gpt-oss-20b"])];
  let lastError;
  for (const model of models) {
    try {
      const r = await fetch("https://api.groq.com/openai/v1/chat/completions", { method: "POST", signal: AbortSignal.timeout(60000), headers: { Authorization: "Bearer " + process.env.GROQ_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ model, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: user }], max_tokens: 1200, temperature: 0.4 }) });
      const d = await providerJson(r, "Groq");
      return requireText(d.choices?.[0]?.message?.content, "Groq", d.choices?.[0]?.finish_reason || "no text");
    } catch (error) {
      lastError = error;
      // Retry transient provider overload once before switching to the smaller production model.
      if (error?.status === 429 || (error?.status >= 500 && error?.status <= 599) || error?.name === "TimeoutError" || error?.name === "AbortError") {
        await new Promise(resolve => setTimeout(resolve, 1200));
        try {
          const retry = await fetch("https://api.groq.com/openai/v1/chat/completions", { method: "POST", signal: AbortSignal.timeout(60000), headers: { Authorization: "Bearer " + process.env.GROQ_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ model, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: user }], max_tokens: 1200, temperature: 0.4 }) });
          const data = await providerJson(retry, "Groq");
          return requireText(data.choices?.[0]?.message?.content, "Groq", data.choices?.[0]?.finish_reason || "no text");
        } catch (retryError) { lastError = retryError; }
      }
    }
  }
  throw lastError || new Error("Groq API unavailable");
}
async function openrouter(user) {
  if (!process.env.OPENROUTER_API_KEY) throw new Error("OpenRouter key is not configured");
  const r = await fetch("https://openrouter.ai/api/v1/chat/completions", { method: "POST", signal: AbortSignal.timeout(60000), headers: { Authorization: "Bearer " + process.env.OPENROUTER_API_KEY, "Content-Type": "application/json", "HTTP-Referer": ORIGIN, "X-Title": "Sovet Trekh" }, body: JSON.stringify({ model: process.env.OPENROUTER_MODEL || "openrouter/free", messages: [{ role: "system", content: SYSTEM }, { role: "user", content: user }], max_tokens: 1200, temperature: 0.4 }) });
  const d = await providerJson(r, "OpenRouter");
  const choice = d.choices?.[0];
  const message = choice?.message || {};
  const content = typeof message.content === "string" ? message.content : (Array.isArray(message.content) ? message.content.map(part => part.text || "").join("\n") : "");
  return requireText(content || message.reasoning, "OpenRouter", [choice?.finish_reason, d.model].filter(Boolean).join(", ") || "no text");
}
const providers = [
  { name: "Gemini", call: gemini },
  { name: "Groq · GPT-OSS 120B", call: groq },
  { name: "OpenRouter · бесплатная модель", call: openrouter }
];
function safeFailure(error) {
  if (error?.name === "TimeoutError" || error?.name === "AbortError") return "Ошибка: превышено время ожидания API.";
  const message = String(error?.message || "неизвестная ошибка").replace(/(?:sk|AIza|gsk)_?[A-Za-z0-9_-]{12,}/g, "[redacted]").slice(0, 240);
  return "Ошибка подключения: " + message;
}
async function council(question, mode) {
  const firstPrompt = "РАУНД 1 — НЕЗАВИСИМАЯ ПОЗИЦИЯ. Пока не спорь с другими моделями: ты их ответов ещё не видел.\n" +
    "Ответь строго по структуре: 1) собственная позиция и краткий вывод; 2) какие факты прямо даны в вопросе; 3) какие допущения нужны для вывода; 4) сильнейший аргумент против твоей позиции; 5) какие данные способны изменить твою позицию.\n" +
    "Не придумывай статистику или исследования. Если данных недостаточно, прямо скажи это.\n\nВОПРОС:\n" + question;
  const rs = await Promise.allSettled(providers.map(p => p.call(firstPrompt)));
  const opinions = rs.map((r, i) => ({ name: providers[i].name, text: r.status === "fulfilled" ? r.value : safeFailure(r.reason) }));
  if (rs.every(r => r.status === "rejected")) throw new Error("Все три API недоступны. " + rs.map((r, i) => providers[i].name + ": " + safeFailure(r.reason)).join(" | "));
  let critiques = [];
  if (mode === "deep") {
    const pack = opinions.map(o => "### " + o.name + "\n" + o.text).join("\n\n");
    const critiquePrompt = "РАУНД 2 — ВЗАИМНАЯ ПРОВЕРКА. Ниже реальные ответы всех участников. Критикуй именно написанное, не приписывай коллегам отсутствующие тезисы. Для каждого из двух других участников ОБЯЗАТЕЛЬНО приведи короткую дословную цитату из его ответа (в кавычках), затем объясни слабость именно этого тезиса, укажи, что нужно доказать или каких данных не хватает, и приведи контраргумент. Не критикуй тезисы, которых нет в исходном тексте. Если не находишь слабости, прямо признай это. Не соглашайся автоматически. Не выдумывай источники и статистику. Если не находишь ошибки — признай силу аргумента.\n\nВОПРОС:\n" + question + "\n\nОТВЕТЫ УЧАСТНИКОВ:\n" + pack;
    const cr = await Promise.allSettled(providers.map(p => p.call(critiquePrompt)));
    critiques = cr.map((r, i) => ({ name: providers[i].name + " — взаимная критика", text: r.status === "fulfilled" ? r.value : safeFailure(r.reason) }));
    const critiquePack = critiques.map(o => "### " + o.name + "\n" + o.text).join("\n\n");
    const revisionPrompt = "РАУНД 3 — ПЕРЕСМОТР ПОЗИЦИИ. Прочитай исходную позицию каждого участника и всю взаимную критику. Для каждого участника дай: 1) что он убедительно защитил; 2) какой конкретный довод коллеги заставляет уточнить или изменить позицию; 3) итоговую позицию после критики. Если менять мнение не нужно, объясни почему. Не изображай изменение позиции ради формальности. Отметь неподтверждённые факты и непроверяемые ссылки.\n\nВОПРОС:\n" + question + "\n\nПЕРВЫЙ РАУНД:\n" + pack + "\n\nВЗАИМНАЯ КРИТИКА:\n" + critiquePack;
    const revisions = await Promise.allSettled(providers.map(p => p.call(revisionPrompt)));
    critiques.push(...revisions.map((r, i) => ({ name: providers[i].name + " — пересмотр позиции", text: r.status === "fulfilled" ? r.value : safeFailure(r.reason) })));
  }
  const prompt = "Ты независимый арбитр. Не голосуй большинством. Сопоставь только реально приведённые аргументы. Выдай: 1) совпадения; 2) ключевые разногласия; 3) сильнейшие и слабейшие аргументы с объяснением; 4) неподтверждённые факты/источники; 5) неизвестные данные; 6) собственный условный вердикт и что могло бы его изменить; 7) практические следующие шаги. Не добавляй статистику или факты, которых нет в материалах. Проверь корректность определений, формул, арифметики и причинно-следственных выводов; если расчёт невозможен из-за отсутствия данных, назови недостающие величины и не подменяй их догадками. Не объявляй предположение фактом. Если участник неверно пересказал коллегу, укажи это. Не создавай искусственный консенсус: допустимы разные итоговые позиции. Если данных недостаточно для однозначного вывода — прямо скажи.\n\nВОПРОС:\n" + question + "\n\nНЕЗАВИСИМЫЕ ОТВЕТЫ:\n" + opinions.map(o => "### " + o.name + "\n" + o.text).join("\n\n") + "\n\nКРИТИКА И ПЕРЕСМОТР:\n" + critiques.map(o => "### " + o.name + "\n" + o.text).join("\n\n");
  let verdict = "Автоматический синтез недоступен. Сравни ответы и критику выше.";
  for (const p of [groq, gemini, openrouter]) {
    try { verdict = await p(prompt); break; } catch {}
  }
  return { opinions, critiques, verdict, mode, partialFailures: rs.map((r, i) => r.status === "rejected" ? providers[i].name : null).filter(Boolean) };
}
http.createServer(async (req, res) => {
  const origin = req.headers.origin || "";
  if (req.method === "OPTIONS") {
    if (origin !== ORIGIN) { res.writeHead(403); return res.end(); }
    res.writeHead(204, { "Access-Control-Allow-Origin": ORIGIN, "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" });
    return res.end();
  }
  if (origin && origin !== ORIGIN) return send(res, 403, { error: "Origin not allowed" });
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true, configured: { gemini: !!process.env.GEMINI_API_KEY, groq: !!process.env.GROQ_API_KEY, openrouter: !!process.env.OPENROUTER_API_KEY } });
  if (req.method !== "POST" || url.pathname !== "/api/council") return send(res, 404, { error: "Not found" });
  const ip = (req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim(), day = new Date().toISOString().slice(0, 10), key = day + ":" + ip, count = hits.get(key) || 0;
  if (count >= LIMIT_PER_DAY) return send(res, 429, { error: "Достигнут дневной лимит запросов с этого устройства. Попробуй завтра." });
  let raw = "";
  for await (const chunk of req) { raw += chunk; if (raw.length > 20000) return send(res, 413, { error: "Запрос слишком большой." }); }
  try {
    const body = JSON.parse(raw || "{}"), q = String(body.question || "").trim(), mode = body.mode === "deep" ? "deep" : "quick";
    if (q.length < 8 || q.length > 6000) return send(res, 400, { error: "Вопрос должен содержать от 8 до 6000 символов." });
    hits.set(key, count + 1);
    return send(res, 200, await council(q, mode));
  } catch (e) { return send(res, 502, { error: e.message || "Ошибка сервера." }); }
}).listen(PORT, "0.0.0.0", () => console.log("Sovet Trekh API listening on " + PORT));
