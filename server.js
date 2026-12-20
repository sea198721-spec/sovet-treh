const http = require("node:http");
const PORT = process.env.PORT || 10000;
const ORIGIN = process.env.APP_ORIGIN || "https://sovet-treh.onrender.com";
const SUPABASE_URL = (process.env.SUPABASE_URL || "https://ibvneppalmfshqparklp.supabase.co").replace(/\/$/, "");
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const locks = new Set();
const SYSTEM = "Ты один из трёх участников живой дискуссии: Gemini, Groq или Cloudflare AI. Пиши по-русски короткими естественными репликами, как в групповом чате, обычно 1–4 предложения. Обращайся к коллегам по имени, отвечай на конкретные аргументы предыдущих реплик, спорь предметно, признавай сильные доводы и исправляй свои ошибки. Не повторяй уже сказанное без причины. Не выдумывай факты, цифры, исследования и ссылки. Разделяй факты, предположения и выводы. Если данных недостаточно — скажи. Не делай финальный общий вывод, пока пользователь явно не попросил или не завершил дискуссию.";
const providers = [
  { id: "gemini", name: "Gemini", call: gemini },
  { id: "groq", name: "Groq · GPT-OSS", call: groq },
  { id: "cloudflare", name: "Cloudflare AI · Llama", call: cloudflare }
];
function send(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Access-Control-Allow-Origin": ORIGIN, "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, X-Owner-Token", "Vary": "Origin" });
  res.end(JSON.stringify(data));
}
function safeError(e) {
  return String(e?.message || "Неизвестная ошибка").replace(/(?:sk|AIza|gsk)_?[A-Za-z0-9_-]{12,}/g, "[redacted]").slice(0, 220);
}
async function db(path, options = {}) {
  if (!SUPABASE_KEY) throw new Error("Не настроен SUPABASE_SERVICE_ROLE_KEY на сервере.");
  const r = await fetch(SUPABASE_URL + "/rest/v1/" + path, {
    method: options.method || "GET",
    signal: AbortSignal.timeout(20000),
    headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + SUPABASE_KEY, "Content-Type": "application/json", Prefer: options.prefer || "return=representation", ...(options.headers || {}) },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const body = await r.text();
  if (!r.ok) throw new Error("База данных: HTTP " + r.status + " " + body.slice(0, 240));
  return body ? JSON.parse(body) : [];
}
async function providerJson(r, name) {
  let d = {}; try { d = await r.json(); } catch {}
  if (!r.ok) throw new Error(name + " API HTTP " + r.status + ": " + String(d?.error?.message || "").slice(0, 160));
  return d;
}
async function gemini(prompt) {
  if (!process.env.GEMINI_API_KEY) throw new Error("Gemini key is not configured");
  const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(process.env.GEMINI_API_KEY), { method:"POST", signal:AbortSignal.timeout(60000), headers:{"Content-Type":"application/json"}, body:JSON.stringify({systemInstruction:{parts:[{text:SYSTEM}]},contents:[{role:"user",parts:[{text:prompt}]}],generationConfig:{maxOutputTokens:450,temperature:0.65}})});
  const d = await providerJson(r,"Gemini"); const t=d.candidates?.[0]?.content?.parts?.map(x=>x.text||"").join("\n"); if(!t?.trim()) throw new Error("Gemini вернул пустую реплику"); return t.trim();
}
async function groq(prompt) {
  if (!process.env.GROQ_API_KEY) throw new Error("Groq key is not configured");
  const models=[process.env.GROQ_MODEL||"openai/gpt-oss-120b","openai/gpt-oss-20b"];
  let last;
  for(const model of [...new Set(models)]) try {
    const r=await fetch("https://api.groq.com/openai/v1/chat/completions",{method:"POST",signal:AbortSignal.timeout(60000),headers:{Authorization:"Bearer "+process.env.GROQ_API_KEY,"Content-Type":"application/json"},body:JSON.stringify({model,messages:[{role:"system",content:SYSTEM},{role:"user",content:prompt}],max_tokens:450,temperature:0.65})});
    const d=await providerJson(r,"Groq"); const t=d.choices?.[0]?.message?.content; if(!t?.trim()) throw new Error("Groq вернул пустую реплику"); return t.trim();
  } catch(e){last=e;}
  throw last||new Error("Groq API unavailable");
}
async function cloudflare(prompt) {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token) throw new Error("Не настроен CLOUDFLARE_API_TOKEN на сервере.");
  if (!account) throw new Error("Не настроен CLOUDFLARE_ACCOUNT_ID на сервере.");
  const model = process.env.CLOUDFLARE_MODEL || "@cf/meta/llama-3.1-8b-instruct";
  const endpoint = "https://api.cloudflare.com/client/v4/accounts/" + encodeURIComponent(account) + "/ai/run/" + encodeURIComponent(model);
  const r = await fetch(endpoint, {
    method: "POST",
    signal: AbortSignal.timeout(60000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({
      messages: [
        { role: "system", content: SYSTEM + " ВАЖНО: отвечай исключительно на русском языке. Не переходи на английский." },
        { role: "user", content: prompt }
      ],
      max_tokens: 450,
      temperature: 0.65
    })
  });
  const d = await providerJson(r, "Cloudflare AI");
  const t = d.result?.response || d.result?.choices?.[0]?.message?.content;
  if (!t?.trim()) throw new Error("Cloudflare AI вернул пустую реплику");
  return t.trim();
}
function owner(req) { const t=String(req.headers["x-owner-token"]||""); if(!/^[0-9a-f-]{36}$/i.test(t)) throw new Error("Нет идентификатора владельца."); return t; }
async function ownedDiscussion(id, token) {
  const rows=await db("discussions?id=eq."+encodeURIComponent(id)+"&owner_token=eq."+encodeURIComponent(token)+"&select=*");
  if(!rows.length) throw new Error("Дискуссия не найдена.");
  return rows[0];
}
async function messages(id) { return db("messages?discussion_id=eq."+encodeURIComponent(id)+"&select=*&order=created_at.asc"); }
async function addMessage(id, role, model, content, target="all") {
  const rows=await db("messages",{method:"POST",body:{discussion_id:id,role,model,target,content},prefer:"return=representation"}); return rows[0];
}
function promptFor(discussion, history, current) {
  const transcript=history.slice(-36).map(m=>(m.role==="user"?"ПОЛЬЗОВАТЕЛЬ":m.model||"УЧАСТНИК")+ (m.target&&m.target!=="all"?" → "+m.target:"")+": "+m.content).join("\n");
  return "ТЕМА ДИСКУССИИ: "+discussion.title+"\n\nИСТОРИЯ ГРУППОВОГО ЧАТА (сначала ранние реплики):\n"+transcript+"\n\nСейчас твоя очередь. Отреагируй на последние реплики и продвинь обсуждение. Если пользователь обратился к конкретному участнику, ответь прежде всего на это обращение. Не повторяйся. Короткая реплика для общего чата.";
}
async function createDiscussion(token, question) {
  const rows=await db("discussions",{method:"POST",body:{owner_token:token,title:question.slice(0,180),status:"active"},prefer:"return=representation"});
  const d=rows[0]; await addMessage(d.id,"user",null,question); return {discussion:d,messages:await messages(d.id)};
}
async function stepDiscussion(d, history) {
  if(d.status!=="active") return null;
  const idx=Number(d.next_model||0)%providers.length, p=providers[idx];
  const lastUser=history.filter(m=>m.role==="user").at(-1);
  if(lastUser?.target!=="all" && lastUser?.target!==p.id) {
    const targetIndex=providers.findIndex(x=>x.id===lastUser.target);
    if(targetIndex>=0 && idx!==targetIndex) {
      const updated=await db("discussions?id=eq."+d.id,{method:"PATCH",body:{next_model:targetIndex,updated_at:new Date().toISOString()}});
      d.next_model=targetIndex;
    }
  }
  const selected=providers[d.next_model%providers.length];
  const answer=await selected.call(promptFor(d,history,selected));
  const msg=await addMessage(d.id,"assistant",selected.name,answer);
  await db("discussions?id=eq."+d.id,{method:"PATCH",body:{next_model:(d.next_model+1)%3,updated_at:new Date().toISOString()}});
  return msg;
}
async function readBody(req) {
  let raw=""; for await(const c of req){raw+=c;if(raw.length>30000)throw new Error("Запрос слишком большой.");}
  return JSON.parse(raw||"{}");
}
http.createServer(async(req,res)=>{
  const origin=req.headers.origin||"";
  if(req.method==="OPTIONS"){if(origin&&origin!==ORIGIN){res.writeHead(403);return res.end();}res.writeHead(204,{"Access-Control-Allow-Origin":ORIGIN,"Access-Control-Allow-Methods":"GET, POST, PATCH, OPTIONS","Access-Control-Allow-Headers":"Content-Type, X-Owner-Token"});return res.end();}
  if(origin&&origin!==ORIGIN)return send(res,403,{error:"Origin not allowed"});
  const url=new URL(req.url,"http://localhost"), parts=url.pathname.split("/").filter(Boolean);
  if(req.method==="GET"&&url.pathname==="/health")return send(res,200,{ok:true,configured:{gemini:!!process.env.GEMINI_API_KEY,groq:!!process.env.GROQ_API_KEY,cloudflare:!!process.env.CLOUDFLARE_API_TOKEN && !!process.env.CLOUDFLARE_ACCOUNT_ID,supabase:!!SUPABASE_KEY}});
  if(parts[0]==="api"&&parts[1]==="discussions"){
    try{
      const token=owner(req);
      if(req.method==="POST"&&parts.length===2){
        const b=await readBody(req), q=String(b.question||"").trim();
        if(q.length<8||q.length>6000)return send(res,400,{error:"Вопрос должен содержать от 8 до 6000 символов."});
        return send(res,201,await createDiscussion(token,q));
      }
      if(req.method==="GET"&&parts.length===2){
        const rows=await db("discussions?owner_token=eq."+encodeURIComponent(token)+"&select=*&order=updated_at.desc&limit=100");
        return send(res,200,{discussions:rows});
      }
      const id=parts[2]; if(!id)return send(res,404,{error:"Not found"});
      const d=await ownedDiscussion(id,token);
      if(req.method==="GET"&&parts.length===3)return send(res,200,{discussion:d,messages:await messages(id)});
      if(req.method==="POST"&&parts[3]==="messages"){
        const b=await readBody(req), content=String(b.content||"").trim(), target=["all","gemini","groq","cloudflare"].includes(b.target)?b.target:"all";
        if(!content||content.length>6000)return send(res,400,{error:"Сообщение должно содержать от 1 до 6000 символов."});
        if(d.status!=="active")return send(res,409,{error:"Дискуссия уже завершена."});
        const msg=await addMessage(id,"user",null,content,target);
        await db("discussions?id=eq."+id,{method:"PATCH",body:{updated_at:new Date().toISOString()}});
        return send(res,201,{message:msg});
      }
      if(req.method==="POST"&&parts[3]==="step"){
        if(d.status!=="active")return send(res,200,{message:null,discussion:d});
        if(locks.has(id))return send(res,202,{busy:true});
        locks.add(id);
        try{const hist=await messages(id);const msg=await stepDiscussion(d,hist);return send(res,200,{message:msg});}
        finally{locks.delete(id);}
      }
      if(req.method==="POST"&&parts[3]==="finish"){
        const rows=await db("discussions?id=eq."+id,{method:"PATCH",body:{status:"finished",finished_at:new Date().toISOString(),updated_at:new Date().toISOString()}});
        return send(res,200,{discussion:rows[0]});
      }
      return send(res,404,{error:"Not found"});
    }catch(e){return send(res, e.message.includes("SUPABASE_SERVICE_ROLE_KEY")?503:502,{error:safeError(e)});}
  }
  return send(res,404,{error:"Not found"});
}).listen(PORT,"0.0.0.0",()=>console.log("Sovet Trekh chat API listening on "+PORT));
