'use strict';
/**
 * Cliente da Gemini API (Google) — usado SOMENTE pelo servidor local.
 *
 * A chave vem da variável de ambiente GEMINI_API_KEY (ou do arquivo .env da pasta do app, que o git ignora).
 * Ela nunca é enviada à página, ao localStorage, ao GitHub ou ao código-fonte.
 *
 *   GEMINI_API_KEY   chave da API (obrigatória)
 *   GEMINI_MODEL     modelo (padrão: gemini-3.8-flash; se não existir, tenta gemini-flash-latest)
 *   GEMINI_TIMEOUT_MS tempo máximo de espera por resposta (padrão: 240000 = 4 minutos)
 *   GEMINI_THINKING  nível de raciocínio do modelo (padrão: low — respostas bem mais rápidas; "off" não envia o campo)
 *   GEMINI_BASE_URL  endereço da API (padrão: https://generativelanguage.googleapis.com/v1beta) — os testes usam um
 *                    servidor simulado local
 *
 * JSON: por padrão o esquema vai nas instruções e a resposta é conferida no servidor (ver generateJSON).
 * GEMINI_STRUCTURED=on ativa a saída estruturada da API (responseFormat + schema; alternativa responseJsonSchema).
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_MODEL = 'gemini-3.8-flash';
const FALLBACK_MODEL = 'gemini-flash-latest';
// modelos reserva, na ordem, quando o principal está sobrecarregado (503) ou não existe para a chave (404)
const DEFAULT_FALLBACKS = ['gemini-3.6-flash', 'gemini-3.5-flash-lite', FALLBACK_MODEL];

const MESSAGES = {
  no_key: 'Gemini ainda não configurado. Configure sua chave para conversar e modificar o fluxograma.',
  bad_key: 'A chave do Gemini foi recusada pelo Google (inválida, expirada ou sem permissão). Confira a chave em Configurações.',
  quota: 'O Gemini recusou o pedido por limite de uso (cota). Aguarde um pouco e tente de novo.',
  unavailable: 'O Gemini está indisponível no momento (sem conexão ou serviço fora do ar). Nada foi alterado; tente de novo em instantes.',
  overloaded: 'Os servidores do Gemini estão sobrecarregados agora (alta demanda no Google). O app tentou de novo e com outros modelos Gemini; nada foi alterado. Tente de novo em alguns minutos.',
  timeout: 'O Gemini demorou demais para responder e o pedido foi interrompido. Nada foi alterado; tente de novo (documentos grandes levam mais tempo).',
  model: 'O modelo do Gemini configurado não foi encontrado. Ajuste GEMINI_MODEL ou deixe em branco para usar o padrão.',
  schema: 'O Gemini respondeu fora do formato combinado, mesmo depois de uma nova tentativa. Nada foi alterado; reformule o pedido.',
  blocked: 'O Gemini não respondeu a este pedido (resposta bloqueada ou vazia). Reformule o pedido.',
};

class GeminiError extends Error {
  constructor(code, detail = '') {
    super(MESSAGES[code] || detail || code);
    this.code = code;
    this.detail = detail;
  }
}

// ------------------------------------------------------------------ configuração (.env + variáveis de ambiente)
function loadDotEnv(dir) {
  const file = path.join(dir, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    const v = m[2].replace(/^(['"])(.*)\1$/, '$2');
    if (!process.env[m[1]] && v) process.env[m[1]] = v;
  }
}
/** grava/atualiza uma variável no .env (só no servidor) e aplica ao processo */
function saveDotEnv(dir, name, value) {
  const file = path.join(dir, '.env');
  let lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : ['# Configuração local (o git ignora este arquivo). Não compartilhe.'];
  lines = lines.filter((l) => !new RegExp(`^\\s*${name}\\s*=`).test(l));
  if (value) lines.push(`${name}=${value}`);
  fs.writeFileSync(file, lines.filter((l, i, a) => l || i < a.length - 1).join('\n') + '\n');
  if (value) process.env[name] = value; else delete process.env[name];
}
const config = () => ({
  key: String(process.env.GEMINI_API_KEY || '').trim(),
  model: String(process.env.GEMINI_MODEL || '').trim() || DEFAULT_MODEL,
  base: String(process.env.GEMINI_BASE_URL || '').trim().replace(/\/+$/, '') || 'https://generativelanguage.googleapis.com/v1beta',
  timeoutMs: Math.max(1, +process.env.GEMINI_TIMEOUT_MS || 240000),
  thinking: String(process.env.GEMINI_THINKING || 'low').trim().toLowerCase(),
});
/** modelo principal + reservas (GEMINI_FALLBACK_MODELS=lista separada por vírgula, ou "off") */
function modelChain(cfg = config()) {
  const env = String(process.env.GEMINI_FALLBACK_MODELS || '').trim();
  const extra = /^off$/i.test(env) ? [] : env ? env.split(',').map((x) => x.trim()).filter(Boolean) : DEFAULT_FALLBACKS;
  return [...new Set([cfg.model, ...extra])];
}
/** tenta cada modelo: sobrecarga/indisponível → novas tentativas com espera crescente → próximo modelo; 404 → próximo */
async function withModels(fn) {
  const delay = +process.env.GEMINI_RETRY_MS || 2500;
  let last;
  for (const model of modelChain()) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try { return await fn(model); } catch (e) {
        last = e;
        if (e.code === 'model') break;                                            // não existe para esta chave
        if (e.code === 'overloaded' || (e.code === 'unavailable' && /HTTP 5\d\d/.test(e.detail || ''))) {
          if (attempt < 2) { await new Promise((r) => setTimeout(r, delay * (attempt === 0 ? 1 : 3))); continue; }
          break;                                                                   // continua sobrecarregado: próximo modelo
        }
        throw e;                                                                   // chave, cota, tempo, formato: não adianta trocar
      }
    }
  }
  throw last;
}
const maskKey = (k) => (k ? `••••${k.slice(-4)}` : '');

// ------------------------------------------------------------------ HTTP
async function call(url, { method = 'POST', body, key, timeoutMs = 90000 }) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, { method, signal: ctl.signal, headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: body ? JSON.stringify(body) : undefined });
  } catch (e) {
    if (e.name === 'AbortError') throw new GeminiError('timeout', `sem resposta em ${Math.round(timeoutMs / 1000)} s`);
    throw new GeminiError('unavailable', e.message);
  } finally { clearTimeout(timer); }
  const raw = await res.text();
  let json = null;
  try { json = JSON.parse(raw); } catch { /* corpo não-JSON */ }
  if (res.ok) return json || {};
  const msg = json?.error?.message || raw.slice(0, 300);
  const status = json?.error?.status || '';
  const reason = JSON.stringify(json?.error?.details || '');
  if (res.status === 401 || res.status === 403 || /API_KEY_INVALID|API key not valid|PERMISSION_DENIED|UNAUTHENTICATED/i.test(reason + status + msg)) throw new GeminiError('bad_key', msg);
  if (res.status === 429 || status === 'RESOURCE_EXHAUSTED') throw new GeminiError('quota', msg);
  if (res.status === 404) throw new GeminiError('model', msg);
  if (res.status === 503 || status === 'UNAVAILABLE' || /high demand|overloaded/i.test(msg)) throw new GeminiError('overloaded', `HTTP ${res.status}: ${msg}`);
  if (res.status >= 500) throw new GeminiError('unavailable', `HTTP ${res.status}: ${msg}`);
  const err = new GeminiError('request', `Gemini HTTP ${res.status}: ${msg}`);
  err.status = res.status; err.apiMessage = msg;
  throw err;
}

/**
 * Pede uma resposta JSON que siga o esquema.
 * @param contents  [{ role: 'user'|'model', parts:[{text}] }]
 * @returns { data, model, raw }
 */
/**
 * Resposta em JSON.
 * Padrão ("texto"): o esquema vai nas instruções e a resposta vem como texto — o mesmo caminho da geração
 * ("Refazer"), que responde rápido. O formato é conferido no servidor (checkSchema/checkReview), com nova tentativa.
 * GEMINI_STRUCTURED=on: usa a saída estruturada da API (responseFormat + schema). Em testes reais com o esquema do
 * revisor esse modo ficou sem responder por minutos; por isso não é o padrão.
 */
async function generateJSON({ system, contents, schema, temperature = 0.2, maxOutputTokens }) {
  const cfg = config();
  if (!cfg.key) throw new GeminiError('no_key');
  const structured = /^(on|1|true|sim)$/i.test(String(process.env.GEMINI_STRUCTURED || ''));
  const sys = structured ? system : `${system}

FORMATO DA RESPOSTA: responda SOMENTE com um objeto JSON válido — sem texto antes ou depois, sem \`\`\` — que siga
exatamente este JSON Schema (campos "required" são obrigatórios; use só os valores de "enum"):
${JSON.stringify(schema)}`;
  const fmt = structured ? { responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema } } } : {};
  const legacy = { responseMimeType: 'application/json', responseJsonSchema: schema };
  let thinking = cfg.thinking && cfg.thinking !== 'off' ? { thinkingConfig: { thinkingLevel: cfg.thinking } } : {};
  const body = (gen) => ({ systemInstruction: { parts: [{ text: sys }] }, contents, generationConfig: { temperature, maxOutputTokens: maxOutputTokens || (structured ? 8192 : 16384), ...thinking, ...gen } });
  const run = async (model, gen) => {
    for (;;) {
      try { return await call(`${cfg.base}/models/${encodeURIComponent(model)}:generateContent`, { body: body(gen), key: cfg.key, timeoutMs: cfg.timeoutMs }); } catch (e) {
        // campo de raciocínio não aceito por este modelo: repete sem ele
        if (e.code === 'request' && e.status === 400 && thinking.thinkingConfig && /thinking/i.test(e.apiMessage || '')) { thinking = {}; continue; }
        throw e;
      }
    }
  };
  const runFormat = async (model) => {
    try { return await run(model, fmt); } catch (e) {
      if (structured && e.code === 'request' && e.status === 400 && /responseFormat|Unknown name|Invalid JSON payload/i.test(e.apiMessage || '')) return run(model, legacy);
      throw e;
    }
  };
  let model = cfg.model;
  const json = await withModels((m) => { model = m; return runFormat(m); });
  const cand = json?.candidates?.[0];
  const text = (cand?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('').trim();
  if (!text) throw new GeminiError('blocked', cand?.finishReason || json?.promptFeedback?.blockReason || 'vazia');
  let data;
  try { data = parseJSONText(text); } catch { const e = new GeminiError('schema', cand?.finishReason === 'MAX_TOKENS' ? 'resposta cortada (limite de tamanho)' : 'JSON inválido'); e.raw = text; throw e; }
  return { data, model, raw: text };
}
/** JSON dentro de um texto (tolera ```json … ``` e texto em volta) */
function parseJSONText(text) {
  const t = String(text).replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
  try { return JSON.parse(t); } catch { /* procura o objeto */ }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('sem JSON');
  return JSON.parse(t.slice(a, b + 1));
}

/** texto livre (usado para refazer o fluxograma inteiro pelo pipeline normal de geração) */
async function generateText(system, user, { maxOutputTokens = 16384 } = {}) {
  const cfg = config();
  if (!cfg.key) throw new GeminiError('no_key');
  const thinking = cfg.thinking && cfg.thinking !== 'off' ? { thinkingConfig: { thinkingLevel: cfg.thinking } } : {};
  const go = (model, th = thinking) => call(`${cfg.base}/models/${encodeURIComponent(model)}:generateContent`, { key: cfg.key, timeoutMs: Math.max(cfg.timeoutMs, 180000), body: { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig: { temperature: 0.2, maxOutputTokens, ...th } } })
    .catch((e) => (e.code === 'request' && e.status === 400 && th.thinkingConfig && /thinking/i.test(e.apiMessage || '') ? go(model, {}) : Promise.reject(e)));
  const json = await withModels((m) => go(m));
  const text = (json?.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
  if (!text.trim()) throw new GeminiError('blocked');
  return text;
}

/** situação da integração; check=true confirma a chave consultando o modelo no Google */
async function status(check = false) {
  const cfg = config();
  const base = { configured: !!cfg.key, model: cfg.model, key: maskKey(cfg.key), source: process.env.GEMINI_API_KEY ? 'GEMINI_API_KEY' : '' };
  if (!cfg.key) return { ...base, ok: false, code: 'no_key', message: MESSAGES.no_key };
  if (!check) return { ...base, ok: true, checked: false, message: `Gemini configurado (${cfg.model}).` };
  try {
    await call(`${cfg.base}/models/${encodeURIComponent(cfg.model)}`, { method: 'GET', key: cfg.key, timeoutMs: 15000 });
    return { ...base, ok: true, checked: true, message: `Gemini conectado (${cfg.model}).` };
  } catch (e) {
    if (e.code === 'model' && !process.env.GEMINI_MODEL) return { ...base, ok: true, checked: true, model: FALLBACK_MODEL, message: `Gemini conectado (${FALLBACK_MODEL}).` };
    return { ...base, ok: false, checked: true, code: e.code, message: e.message };
  }
}

module.exports = { modelChain, DEFAULT_FALLBACKS, parseJSONText, generateJSON, generateText, status, config, loadDotEnv, saveDotEnv, maskKey, GeminiError, MESSAGES, DEFAULT_MODEL };
