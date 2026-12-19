const $ = selector => document.querySelector(selector);
const API_BASE = "https://sovet-treh-api.onrender.com";
let mode = "quick", busy = false;
const question = $("#question"), statusBox = $("#status"), results = $("#results");
question.addEventListener("input", () => $("#charCount").textContent = question.value.length + " / 6000");
document.querySelectorAll(".mode").forEach(button => button.addEventListener("click", () => {
  mode = button.dataset.mode;
  document.querySelectorAll(".mode").forEach(item => item.classList.toggle("active", item === button));
}));
function showStatus(message, error = false) {
  statusBox.hidden = false;
  statusBox.textContent = message;
  statusBox.classList.toggle("error", error);
}
function escapeHTML(value = "") {
  return String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}
function renderText(value = "") {
  return escapeHTML(value).replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");
}
function saveHistory(item) {
  try {
    const all = JSON.parse(localStorage.getItem("sovet-history") || "[]");
    all.unshift(item);
    localStorage.setItem("sovet-history", JSON.stringify(all.slice(0, 30)));
  } catch { showStatus("Ответ получен, но сохранить историю на устройстве не удалось.", true); }
}
function renderHistory() {
  let all = [];
  try { all = JSON.parse(localStorage.getItem("sovet-history") || "[]"); } catch {}
  $("#historyItems").innerHTML = all.length ? all.map((item, index) =>
    '<div class="history-entry" data-i="' + index + '">' + escapeHTML(item.question.slice(0, 100)) +
    '<small>' + new Date(item.date).toLocaleString() + " · " + (item.mode === "deep" ? "Глубокий" : "Быстрый") + "</small></div>"
  ).join("") : '<p class="hint">Пока нет сохранённых дискуссий.</p>';
  $("#historyItems").querySelectorAll(".history-entry").forEach(element => element.addEventListener("click", () => {
    const item = all[Number(element.dataset.i)];
    question.value = item.question;
    $("#charCount").textContent = item.question.length + " / 6000";
    renderResult(item.data);
    closeHistory();
  }));
}
function renderResult(data) {
  results.hidden = false;
  $("#opinions").innerHTML = (data.opinions || []).map(opinion =>
    '<article class="opinion panel"><div class="tag">НЕЗАВИСИМОЕ МНЕНИЕ</div><h3>' + escapeHTML(opinion.name) +
    '</h3><p>' + renderText(opinion.text) + "</p></article>"
  ).join("");
  const critiqueBlock = $("#critiqueBlock");
  critiqueBlock.hidden = !(data.critiques && data.critiques.length);
  $("#critiques").innerHTML = (data.critiques || []).map(critique =>
    '<article class="critique panel"><div class="tag">' + escapeHTML(critique.name) + "</div><p>" + renderText(critique.text) + "</p></article>"
  ).join("");
  $("#verdict").innerHTML = "<h2>Общий вывод</h2><p>" + renderText(data.verdict || "Вывод не получен.") + "</p>";
  if (data.partialFailures?.length) {
    showStatus("Не ответили: " + data.partialFailures.join(", ") + ". Остальные ответы сохранены.", true);
  }
}
$("#startBtn").addEventListener("click", async () => {
  if (busy) return;
  const text = question.value.trim();
  if (text.length < 8) { showStatus("Добавь более подробный вопрос — хотя бы 8 символов.", true); return; }
  busy = true;
  $("#startBtn").disabled = true;
  results.hidden = true;
  showStatus(mode === "deep" ? "Три модели готовят ответы и взаимную критику…" : "Три модели готовят независимые ответы…");
  try {
    const response = await fetch(API_BASE + "/api/council", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: text, mode })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Не удалось получить ответ от сервера.");
    renderResult(data);
    saveHistory({ question: text, mode, date: new Date().toISOString(), data });
    if (!data.partialFailures?.length) showStatus("Дискуссия завершена. Проверь аргументы и источники перед важным решением.");
  } catch (error) {
    showStatus(error.message + " Если сервер только проснулся, повтори попытку через минуту.", true);
  } finally {
    busy = false;
    $("#startBtn").disabled = false;
  }
});
function openHistory() { $("#historyDrawer").hidden = false; $("#backdrop").hidden = false; renderHistory(); }
function closeHistory() { $("#historyDrawer").hidden = true; $("#backdrop").hidden = true; }
$("#historyToggle").addEventListener("click", openHistory);
$("#closeHistory").addEventListener("click", closeHistory);
$("#backdrop").addEventListener("click", closeHistory);
$("#clearHistory").addEventListener("click", () => { localStorage.removeItem("sovet-history"); renderHistory(); });
if ("serviceWorker" in navigator) window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).then(registration => registration.update()).catch(() => {}));
