#!/usr/bin/env node
'use strict';

/**
 * Gerador Inteligente de Fluxogramas a partir de PDFs
 * Servidor local — sem dependências externas (apenas Node.js 18+).
 *
 *   node server.js        → abre http://localhost:3210 no navegador
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

/*
 * MOTOR RECARREGÁVEL: as regras (lib/*.js) e o prompt são recarregados do disco sempre que mudam — antes, o Node
 * guardava na memória o código de quando a janela foi aberta, e um PDF gerado depois de atualizar os arquivos saía
 * IGUAL ao anterior (a tela era nova, o motor era o antigo). Cada resposta informa a versão, o esquema, a impressão
 * digital do motor e o prompt usados.
 */
let detectStatus, probeOllama, generateWithAI, repairWithAI, chatWithAI, assistant, gemini, review, sanitizeMermaid, stripMeta, removedSummary,
  heuristicMermaid, TYPES, mergeAlternativeSteps, fixLanes, chooseType, finalize, summary, buildSystemPrompt, V;
let ENGINE = { stamp: '', build: '', loadedAt: 0, reloads: -1 };
// GEMINI_API_KEY (e outras) podem vir do arquivo .env da pasta do app — o git ignora esse arquivo
require('./lib/gemini').loadDotEnv(__dirname);

function refreshEngine() {
  const LIB = path.join(__dirname, 'lib');
  const stamp = require('./lib/version').libStamp();
  if (stamp === ENGINE.stamp) return ENGINE;
  for (const k of Object.keys(require.cache)) if (k.startsWith(LIB + path.sep)) delete require.cache[k];
  ({ detectStatus, probeOllama, generateWithAI, repairWithAI, chatWithAI } = require('./lib/ai'));
  assistant = require('./lib/assistant');
  gemini = require('./lib/gemini');
  review = require('./lib/review');
  ({ sanitizeMermaid } = require('./lib/sanitize'));
  ({ stripMeta, removedSummary } = require('./lib/docclean'));
  ({ heuristicMermaid, TYPES } = require('./lib/heuristic'));
  ({ mergeAlternativeSteps } = require('./lib/coherence'));
  ({ fixLanes } = require('./lib/lanes'));
  ({ chooseType, finalize, summary } = require('./lib/pipeline'));
  ({ buildSystemPrompt } = require('./lib/prompt'));
  V = require('./lib/version');
  ENGINE = { stamp, build: V.engineBuild(), loadedAt: Date.now(), reloads: ENGINE.reloads + 1 };
  if (ENGINE.reloads > 0) console.log(`  ↻ Motor recarregado do disco (lib/ mudou): versão ${V.appVersion()} · esquema ${V.SCHEMA_VERSION} · motor ${ENGINE.build}`);
  return ENGINE;
}
refreshEngine();
/** o que identifica o gerador usado num resultado (vai na resposta da API e no console) */
function engineInfo(extra = {}) {
  refreshEngine();
  const b = V.buildInfo();
  return { app: V.appVersion(), schema: V.SCHEMA_VERSION, build: ENGINE.build, serverVersion: VERSION, serverStale: V.appVersion() !== VERSION, dir: APP_DIR, branch: b.branch, commit: b.commit, testTag: b.testTag, ...extra };
}

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const VENDOR = path.join(PUBLIC, 'vendor');
const CONFIG_FILE = path.join(ROOT, 'config.json');
const PORT = Number(process.env.PORT) || 3210;
// versão do app: aparece em ⚙️ Configurações e nesta janela; serve para não abrir uma versão antiga por engano
const VERSION = require('./package.json').version;
const BUILD = require('./package.json').build || '';
const APP_DIR = __dirname;
const STARTED_AT = Date.now();
const HOST = '127.0.0.1'; // só aceita conexões desta máquina

// ---------------------------------------------------------------- config
const DEFAULT_CONFIG = {
  provider: 'auto',            // auto | ollama | anthropic | openai | regras
  anthropicKey: '',
  anthropicModel: 'claude-sonnet-5-5',
  openaiKey: '',
  openaiBaseUrl: 'https://api.openai.com/v1',
  openaiModel: 'gpt-4o-mini',
  ollamaUrl: 'http://localhost:11434',
  ollamaModel: 'llama3.1',
  direction: 'TD',
  visualStyle: 'classico',     // classico (cinza) | azul (corporativo) | moderno (colorido)
  maxChars: 0,
  urlAuthToken: '',            // token opcional p/ importar URLs do Confluence
};

function loadConfig() {
  let cfg = { ...DEFAULT_CONFIG };
  try { cfg = { ...cfg, ...JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) }; } catch { /* primeiro uso */ }
  // variáveis de ambiente têm prioridade
  if (process.env.ANTHROPIC_API_KEY) cfg.anthropicKey = process.env.ANTHROPIC_API_KEY;
  if (process.env.OPENAI_API_KEY) cfg.openaiKey = process.env.OPENAI_API_KEY;
  // Gemini (Google) pela API compatível com OpenAI: chave só no servidor, por variável de ambiente
  if (process.env.GEMINI_API_KEY && !cfg.openaiKey) {
    cfg.openaiKey = process.env.GEMINI_API_KEY;
    cfg.openaiBaseUrl = cfg.openaiBaseUrl && !/api\.openai\.com/.test(cfg.openaiBaseUrl) ? cfg.openaiBaseUrl : 'https://generativelanguage.googleapis.com/v1beta/openai';
    cfg.openaiModel = cfg.openaiModel && /gemini/i.test(cfg.openaiModel) ? cfg.openaiModel : 'gemini-2.5-flash';
  }
  return cfg;
}

function saveConfig(patch) {
  const current = loadConfig();
  const next = { ...current };
  for (const k of Object.keys(DEFAULT_CONFIG)) {
    if (!(k in patch)) continue;
    // campos secretos vazios/mascarados não sobrescrevem o valor salvo
    if (/Key$|Token$/.test(k) && (patch[k] === undefined || /^•+/.test(patch[k]))) continue;
    next[k] = patch[k];
  }
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2));
  return next;
}

function mask(v) { return v ? '••••••••' + String(v).slice(-4) : ''; }

function publicConfig(cfg) {
  return {
    ...cfg,
    anthropicKey: mask(cfg.anthropicKey),
    openaiKey: mask(cfg.openaiKey),
    urlAuthToken: mask(cfg.urlAuthToken),
  };
}

// ---------------------------------------------------------------- bibliotecas locais
const VENDOR_FILES = [
  {
    name: 'mermaid.min.js',
    urls: [
      'https://cdn.jsdelivr.net/npm/mermaid@11.16.1/dist/mermaid.min.js',
      'https://unpkg.com/mermaid@11.16.1/dist/mermaid.min.js',
    ],
  },
  {
    name: 'pdf.min.mjs',
    urls: [
      'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/legacy/build/pdf.min.mjs',
      'https://unpkg.com/pdfjs-dist@6.2.108/legacy/build/pdf.min.mjs',
    ],
  },
  {
    name: 'pdf.worker.min.mjs',
    urls: [
      'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/legacy/build/pdf.worker.min.mjs',
      'https://unpkg.com/pdfjs-dist@6.2.108/legacy/build/pdf.worker.min.mjs',
    ],
  },
];

async function ensureVendor() {
  fs.mkdirSync(VENDOR, { recursive: true });
  for (const f of VENDOR_FILES) {
    const dest = path.join(VENDOR, f.name);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 1000) continue;
    let ok = false;
    for (const url of f.urls) {
      try {
        process.stdout.write(`  ↓ Baixando ${f.name} (só na primeira vez)... `);
        const res = await fetch(url);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
        console.log('ok');
        ok = true;
        break;
      } catch (e) {
        console.log('falhou (' + e.message + ')');
      }
    }
    if (!ok) console.log(`  ! ${f.name} não baixado — o navegador usará a versão online (CDN).`);
  }
}

// ---------------------------------------------------------------- utilidades HTTP
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req, limit = 80 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Conteúdo muito grande.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(new Error('JSON inválido.')); }
    });
    req.on('error', reject);
  });
}

/**
 * Invalidação do cache do navegador: index.html e todos os módulos JS saem com "?v=<assinatura>" nas importações.
 * A assinatura muda sempre que um arquivo de public/ muda (nome + tamanho + data), então o navegador nunca mistura
 * um app.js novo com um módulo antigo guardado. Tudo também sai com "cache-control: no-store".
 */
function publicStamp() {
  const h = require('crypto').createHash('sha256');
  for (const f of fs.readdirSync(PUBLIC).filter((x) => /\.(m?js|css|html)$/.test(x)).sort()) { const st = fs.statSync(path.join(PUBLIC, f)); h.update(`${f}:${st.size}:${st.mtimeMs}`); }
  return h.digest('hex').slice(0, 10);
}
function serveStatic(req, res) {
  let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) return send(res, 403, { error: 'Proibido' });
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, { error: 'Não encontrado' });
    const ext = path.extname(file);
    if ((ext === '.html' || ext === '.js' || ext === '.mjs') && !file.startsWith(VENDOR)) {
      const v = `${engineInfo().app}-${publicStamp()}`;
      let t = data.toString('utf8');
      if (ext === '.html') t = t.replace(/(src|href)="((?!https?:|vendor\/)[\w./-]+\.(?:m?js|css))"/g, `$1="$2?v=${v}"`)
        .replace('</head>', `<meta name="app-version" content="${engineInfo().app}"><meta name="asset-version" content="${v}"></head>`);
      else t = t.replace(/(from\s+|import\s*\(\s*)(['"])(\.\.?\/[\w./-]+\.m?js)\2/g, `$1$2$3?v=${v}$2`);
      return send(res, 200, t, MIME[ext]);
    }
    send(res, 200, data, MIME[ext] || 'application/octet-stream');
  });
}

function htmlToText(html) {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
  const main = (html.match(/<(main|article)[^>]*>([\s\S]*?)<\/\1>/i) || [])[2]
    || (html.match(/id=["']main-content["'][^>]*>([\s\S]*)/i) || [])[1]
    || html;
  const text = main
    .replace(/<(script|style|noscript|svg|nav|header|footer)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr)\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
  return { title: title.replace(/\s+/g, ' ').trim(), text };
}

// ---------------------------------------------------------------- API
async function apiGenerate(body) {
  const started = Date.now();
  const cfg = loadConfig();
  // metadados, números de página, avisos legais, referências: fora antes de qualquer interpretação (IA ou Regras)
  const cleaned = stripMeta(String(body.text || ''));
  const text = cleaned.text.trim();
  const cleanNote = removedSummary(cleaned.removed);
  const title = String(body.title || 'Fluxograma').slice(0, 160);
  const direction = body.direction || cfg.direction || 'TD';
  // processo · raias · decisao · auto (o gerador escolhe o layout pela estrutura do documento)
  const auto = body.type === 'auto' || !body.type;
  const pick = auto ? chooseType(text, title) : { type: TYPES.includes(body.type) ? body.type : 'decisao', natural: false, reason: '' };
  const type = pick.type;
  if (text.length < 20) throw new Error('Não foi possível extrair texto suficiente do documento. Se o PDF for escaneado (imagem), exporte-o novamente com texto selecionável.');

  const status = body.provider === 'regras' ? { provider: 'regras', model: '' }
    : body.provider === 'gemini' ? { provider: 'gemini', model: gemini.config().model }   // "Refazer fluxograma" pelo Gemini
    : await detectStatus(cfg);
  // camadas 3 e 4: todo código (Regras ou IA) passa pelo modelo estruturado e pela validação antes de ir à tela
  const genId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const done = (r) => {
    const fin = finalize(r.code, { text, type, interpreted: !!(r.notes && r.notes.length), sources: r.sources, content: r.content, observations: r.observations, removed: cleaned.removed, notes: r.notes });
    const issues = [...(cleanNote ? [{ level: 'interpretação', message: cleanNote }] : []), ...(r.notes || []).map((m) => ({ level: 'interpretação', message: m })), ...fin.issues];
    const aiType = pick.natural && type === 'decisao' ? 'ramificado' : type;
    const engine = engineInfo({
      generator: r.provider === 'regras' ? 'regras (lib/heuristic.js → lib/pipeline.js finalize → lib/prerender.js)' : `IA ${r.provider}${r.model ? ' · ' + r.model : ''} (lib/ai.js → lib/pipeline.js finalize → lib/prerender.js)`,
      prompt: r.provider === 'regras' ? 'nenhum (modo Regras)' : V.promptId(aiType, buildSystemPrompt(direction, aiType)),
      type, genId, generatedAt: new Date().toISOString(),
    });
    console.log(`  ▸ Gerado [${genId}] tipo=${type} · gerador=${r.provider}${r.model ? '/' + r.model : ''} · prompt=${engine.prompt} · versão ${engine.app} · branch ${engine.branch} · commit ${engine.commit} · esquema ${engine.schema} · motor ${engine.build} · pasta ${APP_DIR}${engine.serverStale ? ' · ATENÇÃO: janela do servidor é da versão ' + VERSION + ' (feche e abra o INICIAR.bat)' : ''}`);
    return { ...r, code: fin.code, type, auto, autoReason: pick.reason, issues, structure: summary(fin.model), functional: fin.functional || null, engine, notes: undefined, sources: undefined, content: undefined, observations: undefined, durationMs: Date.now() - started };
  };
  const viaRegras = (warning) => {
    const report = {};
    const code = heuristicMermaid(text, title, direction, type, { natural: pick.natural, report });
    return done({ code: auto ? code.replace(/^(%% tipo: \w+)/, `$1\n%% modo: automático`) : code, provider: 'regras', model: '', warning, notes: report.warnings, goal: report.goal, sources: report.sources, content: report.content, observations: report.observations });
  };

  if (status.provider === 'regras') {
    return viaRegras('');
  }
  const runCfg = { ...cfg, ollamaModel: status.provider === 'ollama' ? status.model : cfg.ollamaModel };
  try {
    const aiType = pick.natural && type === 'decisao' ? 'ramificado' : type;
    const { raw, truncated } = await generateWithAI(status.provider, runCfg, text, title, direction, aiType);
    let code = sanitizeMermaid(raw, direction);
    // etapas que a IA marcou (agrupamento secundário do Funcional) — o saneamento remove comentários antes do "flowchart"
    const aiStages = [...String(raw).matchAll(/^\s*%%\s*etapa:.*::.*$/gm)].map((m) => m[0].trim());
    if (type === 'raias' && aiStages.length >= 2) code = aiStages.join('\n') + '\n' + code;
    if (!/-->|---|-\.->|==>/.test(code)) throw new Error('a IA não retornou um fluxograma válido');
    let laneNote = '';
    if (type === 'raias') {
      // distribuição real por raias: compara com as raias do documento (modo Regras) e corrige amontoados/ordem
      const ref = heuristicMermaid(text, title, direction, 'raias').replace(/^\s*%%.*\n/gm, '');
      const fx = fixLanes(code, ref, direction);
      if (fx.fixed) { code = fx.code; laneNote = /reordenadas/.test(fx.reason) ? '' : `Raias corrigidas automaticamente (${fx.reason}).`; }
      // etapas do documento (agrupamento secundário): reaproveita as faixas do modo Regras quando os blocos têm os
      // mesmos textos — as raias continuam sendo os responsáveis
      const refFull = heuristicMermaid(text, title, direction, 'raias');
      const stageLines = [...refFull.matchAll(/^%%\s*etapa:\s*(.+?)\s*::\s*(.*)$/gm)];
      if (stageLines.length >= 2 && !/^\s*%%\s*etapa:/m.test(code)) {
        const labelOf = (src, id) => (src.match(new RegExp('\\b' + id + '\\s*[\\[({]+"?([^"\\]\\)}]+)')) || [])[1] || '';
        const norm = (x) => String(x).toLowerCase().replace(/<br\/?>.*$/, '').replace(/[^a-zà-ú0-9 ]/g, '').trim();
        const aiIds = [...code.matchAll(/^\s*([A-Za-z_][\w]*)\s*[\[({]+"?([^"\])}]+)/gm)].map((m) => [m[1], norm(m[2])]);
        const out = stageLines.map((m) => {
          const labels = new Set(m[2].trim().split(/\s+/).map((id) => norm(labelOf(refFull, id))).filter(Boolean));
          const ids = aiIds.filter(([, l]) => labels.has(l)).map(([id]) => id);
          return ids.length ? `%% etapa: ${m[1]} :: ${ids.join(' ')}` : '';
        }).filter(Boolean);
        if (out.length >= 2) code = out.join('\n') + '\n' + code;
      }
      if (!/^\s*subgraph\b/m.test(code)) throw new Error('a IA não separou as raias');
    }
    if (type === 'processo') code = mergeAlternativeSteps(flattenSubgraphs(code));   // Processo linear: fluxo contínuo; alternativas em sequência viram um passo
    code = `%% tipo: ${type}\n` + code.replace(/^\s*%%\s*tipo:.*\n/im, '');
    return done({ code, provider: status.provider, model: status.model, warning: [truncated ? 'Documento muito longo: apenas o início foi enviado à IA.' : '', laneNote].filter(Boolean).join(' ') });
  } catch (err) {
    console.error('  ! Falha na IA:', err.message);
    if (body.strictProvider) throw err;   // pedido explícito ao Gemini: não troca de gerador em silêncio
    return viaRegras(`A IA falhou (${err.message}). Foi usado o modo Regras.`);
  }
}

/**
 * Assistente de Fluxograma: recebe o código atual + pedido e devolve uma PRÉVIA (nada é aplicado aqui).
 * O provedor de IA é escolhido no servidor e a chave fica só na configuração do servidor (config.json / variável de
 * ambiente) — o navegador nunca recebe chaves. Sem IA (ou com "Regras"), o interpretador local responde.
 */
async function apiAssistant(body) {
  const cfg = loadConfig();
  const wantAI = body.useAI !== false && cfg.provider !== 'regras' && cfg.provider !== 'offline';
  const status = wantAI ? await detectStatus(cfg) : { provider: 'regras' };
  const ai = status.provider === 'regras' ? null : {
    provider: status.provider, model: status.model, local: !!status.local, label: status.label, chat: chatWithAI,
    cfg: { ...cfg, ollamaModel: status.provider === 'ollama' ? status.model : cfg.ollamaModel },
  };
  const out = await assistant.handle({
    code: String(body.code || ''), type: body.type, request: String(body.request || '').slice(0, 2000), mode: body.mode,
    text: String(body.text || '').slice(0, 400000), content: Array.isArray(body.content) ? body.content : undefined,
    selected: body.selected ? String(body.selected) : '', history: Array.isArray(body.history) ? body.history.slice(-6) : [],
  }, ai);
  if (ai && !ai.local) out.externalNotice = `Trechos do documento e a estrutura do fluxograma foram enviados a um serviço externo (${ai.label}).`;
  console.log(`  ▸ Assistente tipo=${out.type} · modo=${out.effectiveMode || out.mode} · via=${out.provider} · operações=${(out.applied || []).length}${out.validation && !out.validation.ok ? ' · validação recusou' : ''}`);
  return out;
}

const fromMermaidLib = (code) => require('./lib/model').fromMermaid(code);

/** conversa com o Gemini sobre o fluxograma aberto: devolve uma PRÉVIA (nada é aplicado no servidor) */
async function apiGeminiEdit(body) {
  const t0 = Date.now();
  const out = await assistant.geminiEdit({
    code: String(body.code || ''), type: body.type, request: String(body.request || '').slice(0, 4000),
    text: String(body.text || '').slice(0, 400000), title: String(body.title || '').slice(0, 200),
    selected: body.selected ? String(body.selected) : '', history: Array.isArray(body.history) ? body.history.slice(-20) : [],
    versions: Array.isArray(body.versions) ? body.versions.slice(-20) : [], adaptations: Array.isArray(body.adaptations) ? body.adaptations.slice(-30) : [],
    versionLabel: String(body.versionLabel || ''), content: Array.isArray(body.content) ? body.content : undefined,
    report: body.report && typeof body.report === 'object' ? body.report : null,
  }, gemini);
  console.log(`  ▸ Gemini tipo=${out.type} · modelo=${out.model || gemini.config().model} · ${out.error ? 'ERRO ' + out.error : out.action ? 'ação ' + out.action : out.incompatibleRequest ? 'incompatível' : out.info ? 'resposta' : 'operações=' + (out.applied || []).length + (out.validation && !out.validation.ok ? ' · validação recusou' : '')} · ${Date.now() - t0} ms`);
  return out;
}

/** Revisor: análise com notas e problemas (nada é alterado) */
async function apiGeminiAnalyze(body) {
  const t0 = Date.now();
  const r = await review.analyze({
    code: String(body.code || ''), type: body.type, text: String(body.text || '').slice(0, 400000), title: String(body.title || '').slice(0, 200),
    previous: body.previous && typeof body.previous === 'object' ? body.previous : null, changes: +body.changes || 0, versionLabel: String(body.versionLabel || ''),
    ignoredKeys: Array.isArray(body.ignoredKeys) ? body.ignoredKeys.map(String).slice(0, 200) : [],
  }, gemini);
  console.log(`  ▸ Gemini análise tipo=${r.type} · ${r.error ? 'ERRO ' + r.error : `nota ${r.scores.geral} (${r.classification}) · ${r.counts.critico} crítico(s), ${r.counts.melhoria} melhoria(s), ${r.counts.adaptacao} adaptação(ões)`} · ${Date.now() - t0} ms`);
  return r;
}
/** Revisor: prévia da correção dos problemas escolhidos (nada é aplicado no servidor) */
async function apiGeminiFix(body) {
  const r = await review.fixProblems({
    code: String(body.code || ''), type: body.type, text: String(body.text || '').slice(0, 400000), title: String(body.title || '').slice(0, 200),
    problems: Array.isArray(body.problems) ? body.problems.slice(0, 60) : [], history: Array.isArray(body.history) ? body.history.slice(-20) : [],
    versions: Array.isArray(body.versions) ? body.versions.slice(-20) : [], versionLabel: String(body.versionLabel || ''),
  }, gemini);
  console.log(`  ▸ Gemini correção tipo=${r.type} · ${(r.fixed || []).length} problema(s) · via ${r.via || '-'}${r.error ? ' · ERRO ' + r.error : ''}${r.validation && !r.validation.ok ? ' · validação recusou' : ''}`);
  return r;
}

/** grava a chave do Gemini no .env da pasta do app (nunca a devolve para a página) */
async function apiGeminiKey(body) {
  const key = String(body.key || '').trim();
  if (key && !/^[\w.-]{20,200}$/.test(key)) throw new Error('Essa chave não parece uma chave da Gemini API.');
  gemini.saveDotEnv(APP_DIR, 'GEMINI_API_KEY', key);
  if (body.model !== undefined) gemini.saveDotEnv(APP_DIR, 'GEMINI_MODEL', String(body.model || '').trim());
  return gemini.status(!!key && body.check !== false);
}

async function apiRepair(body) {
  const cfg = loadConfig();
  const direction = body.direction || cfg.direction || 'TD';
  const status = await detectStatus(cfg);
  if (status.provider === 'regras') throw new Error('Sem IA configurada para corrigir.');
  const runCfg = { ...cfg, ollamaModel: status.provider === 'ollama' ? status.model : cfg.ollamaModel };
  const type = TYPES.includes(body.type) ? body.type : 'decisao';
  const raw = await repairWithAI(status.provider, runCfg, String(body.code || ''), String(body.error || ''), direction, type);
  let fixed = sanitizeMermaid(raw, direction).replace(/^\s*%%\s*tipo:.*\n/im, '');
  if (type === 'processo') fixed = mergeAlternativeSteps(flattenSubgraphs(fixed));
  return { code: `%% tipo: ${type}\n` + fixed };
}

async function apiFetchUrl(body) {
  const cfg = loadConfig();
  let url;
  try { url = new URL(String(body.url || '').trim()); } catch { throw new Error('URL inválida.'); }
  if (!/^https?:$/.test(url.protocol)) throw new Error('Use um link http(s).');
  const headers = { 'user-agent': 'Mozilla/5.0 FluxogramaPDF/2.0', accept: 'application/pdf,text/html;q=0.9,*/*;q=0.8' };
  if (cfg.urlAuthToken) headers.authorization = `Bearer ${cfg.urlAuthToken}`;
  const res = await fetch(url, { headers, redirect: 'follow' });
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) throw new Error('Acesso negado ao link (requer login). Baixe o PDF e use o upload, ou informe um token em Configurações.');
    throw new Error(`Não foi possível baixar o link (HTTP ${res.status}).`);
  }
  const type = res.headers.get('content-type') || '';
  const buf = Buffer.from(await res.arrayBuffer());
  const name = decodeURIComponent(url.pathname.split('/').pop() || url.hostname).replace(/\.pdf$/i, '');
  if (type.includes('pdf') || buf.slice(0, 5).toString() === '%PDF-') {
    return { kind: 'pdf', base64: buf.toString('base64'), title: name };
  }
  const { title, text } = htmlToText(buf.toString('utf8'));
  if (/log ?in|entrar|sign ?in/i.test(title) && text.length < 3000) throw new Error('O link abriu uma tela de login. Exporte a página em PDF e use o upload.');
  return { kind: 'text', text, title: title || name };
}

const ROUTES = {
  'GET /api/config': async () => publicConfig(loadConfig()),
  'GET /api/status': async () => detectStatus(loadConfig()),
  'GET /api/version': async () => ({ app: 'fluxograma-pdf', version: VERSION, build: BUILD, dir: APP_DIR, engine: engineInfo() }),
  // diagnóstico completo: de onde o app está sendo servido e com quais arquivos (compare as impressões digitais com o GitHub)
  'GET /api/diagnostico': async () => ({
    app: 'fluxograma-pdf', ...engineInfo(), build: BUILD, engineBuild: ENGINE.build, buildInfo: V.buildInfo(),
    pid: process.pid, node: process.versions.node, port: server.address()?.port, startedAt: new Date(STARTED_AT).toISOString(),
    engineLoadedAt: new Date(ENGINE.loadedAt).toISOString(), engineReloads: ENGINE.reloads, assetVersion: `${V.appVersion()}-${publicStamp()}`,
    files: Object.fromEntries(['package.json', 'server.js', 'lib/heuristic.js', 'lib/pipeline.js', 'lib/prerender.js', 'lib/prompt.js', 'lib/version.js', 'public/app.js', 'public/index.html', 'public/swimlane.mjs'].map((f) => [f, V.fileHash(f)])),
    resultCache: 'nenhum (cada envio é processado do zero)',
  }),
  // uma versão nova pede para esta (antiga) sair da porta; o servidor só aceita conexões deste computador (127.0.0.1)
  'POST /api/shutdown': async () => { setTimeout(() => { console.log('\n  Uma versão mais nova do app foi aberta. Encerrando esta.'); process.exit(0); }, 150); return { ok: true }; },
  'POST /api/config': async (body) => publicConfig(saveConfig(body)),
  // estado do Ollama (para o indicador discreto nas configurações); aceita uma URL para testar antes de salvar
  'POST /api/ollama': async (body) => probeOllama({ ...loadConfig(), ...(body?.url ? { ollamaUrl: String(body.url) } : {}) }),
  'POST /api/generate': apiGenerate,
  'POST /api/repair': apiRepair,
  'POST /api/assistant': apiAssistant,
  'GET /api/assistant/quick': async () => ({ processo: assistant.quickFor('processo'), decisao: assistant.quickFor('decisao'), raias: assistant.quickFor('raias') }),
  // Gemini — Assistente do Fluxograma (a chave fica só no servidor: variável de ambiente ou .env)
  'GET /api/gemini/status': async (_b, req) => gemini.status(new URL(req.url, 'http://x').searchParams.get('check') === '1'),
  'POST /api/gemini/edit-flow': apiGeminiEdit,
  'POST /api/gemini/key': apiGeminiKey,
  'POST /api/gemini/analyze': apiGeminiAnalyze,
  'POST /api/gemini/fix': apiGeminiFix,
  'POST /api/flow/diff': async (b) => ({ diff: assistant.diff(fromMermaidLib(String(b.from || '')), fromMermaidLib(String(b.to || ''))) }),
  'POST /api/fetch-url': apiFetchUrl,
  'GET /api/vendor': async () => Object.fromEntries(VENDOR_FILES.map((f) => [f.name, fs.existsSync(path.join(VENDOR, f.name))])),
};

const server = http.createServer(async (req, res) => {
  const route = `${req.method} ${new URL(req.url, 'http://x').pathname}`;
  const handler = ROUTES[route];
  if (!handler) {
    if (req.method === 'GET') return serveStatic(req, res);
    return send(res, 404, { error: 'Rota não encontrada' });
  }
  try {
    refreshEngine();   // regras/prompt alterados no disco entram já neste pedido
    const body = req.method === 'POST' ? await readBody(req) : {};
    send(res, 200, await handler(body, req));
  } catch (err) {
    send(res, 400, { error: err.message || String(err) });
  }
});

function openBrowser(url) {
  if (process.env.NO_BROWSER) return;
  const cmd = process.platform === 'win32' ? `start "" "${url}"`
    : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => {});
}

(async () => {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 18) {
    console.error(`Node.js 18 ou superior é necessário (você tem ${process.versions.node}). Baixe em https://nodejs.org`);
    process.exit(1);
  }
  const bi = V.buildInfo();
  console.log(`\n  ================================================================`);
  console.log(`   PDF para Fluxograma — versão ${VERSION}${BUILD ? ' (' + BUILD + ')' : ''} · esquema ${V.SCHEMA_VERSION}`);
  console.log(`   Branch ${bi.branch} · commit ${bi.commit} (${bi.source}) · motor ${ENGINE.build}${bi.testTag ? ' · identificador: ' + bi.testTag : ''}`);
  console.log(`   Pasta: ${APP_DIR}`);
  console.log(`  ================================================================\n`);
  await ensureVendor();
  const port = await choosePort(PORT);
  if (port === null) return;            // esta mesma versão já está aberta: só abriu o navegador
  server.on('error', (e) => { console.error(e); process.exit(1); });
  server.listen(port, HOST, () => {
    const url = `http://localhost:${port}`;
    const cfg = loadConfig();
    console.log(`\n  ✔ Pronto em ${url}`);
    detectStatus(cfg).then((st) => console.log(`  ✔ ${st.label}`)).catch(() => {});
    console.log('  Para encerrar, feche esta janela ou pressione Ctrl+C.\n');
    openBrowser(url);
  });
})();

/** A porta está livre? */
function portFree(port) {
  return new Promise((resolve) => {
    const t = http.createServer();
    t.once('error', () => resolve(false));
    t.once('listening', () => t.close(() => resolve(true)));
    t.listen(port, HOST);
  });
}

/**
 * Escolhe a porta sem nunca cair numa versão antiga do app:
 *  - porta livre → usa;
 *  - ocupada pela MESMA versão desta pasta → só abre o navegador nela;
 *  - ocupada por outra versão → pede para ela encerrar e assume a porta;
 *  - se a antiga não encerrar (versões antigas não sabem) → usa a próxima porta livre (3211, 3212…).
 */
async function choosePort(port) {
  if (await portFree(port)) return port;
  const base = `http://127.0.0.1:${port}`;
  let other = null;
  try { other = await (await fetch(base + '/api/version', { signal: AbortSignal.timeout(1500) })).json(); } catch { /* versão antiga ou outro programa */ }
  if (other?.app !== 'fluxograma-pdf') other = null;
  if (other?.app === 'fluxograma-pdf' && other.version === VERSION && other.build === BUILD && other.dir === APP_DIR) {
    console.log(`  Esta versão já está aberta em http://localhost:${port} — abrindo o navegador.`);
    openBrowser(`http://localhost:${port}`);
    setTimeout(() => process.exit(0), 1500);
    return null;
  }
  console.log(`  A porta ${port} está com ${other ? 'outra versão do app (' + other.version + ')' : 'uma versão antiga do app (ou outro programa)'}. Liberando…`);
  try { await fetch(base + '/api/shutdown', { method: 'POST', signal: AbortSignal.timeout(1500) }); } catch { /* sem suporte */ }
  for (let i = 0; i < 10; i++) { if (await portFree(port)) return port; await new Promise((r) => setTimeout(r, 250)); }
  for (let p = port + 1; p < port + 20; p++) {
    if (await portFree(p)) {
      console.log(`\n  ##################################################################`);
      console.log(`   ⚠ ATENÇÃO: a porta ${port} continua com OUTRO programa/versão antiga do app.`);
      console.log(`     Esta versão (${VERSION}) abre em http://localhost:${p}`);
      console.log(`     NÃO use abas ou favoritos de http://localhost:${port}: eles mostram a versão antiga.`);
      console.log(`     Feche as outras janelas pretas (ou reinicie o computador) e abra o INICIAR.bat de novo.`);
      console.log(`  ##################################################################\n`);
      return p;
    }
  }
  console.error('  Nenhuma porta livre encontrada. Feche outras janelas do app e tente de novo.');
  process.exit(1);
}

/** Processo (linear): remove subgraphs/seções do código da IA, mantendo nós e setas num fluxo único */
function flattenSubgraphs(code) {
  return String(code).split('\n').filter((l) => !/^\s*(subgraph\b|end\s*$|direction\s+\w+\s*$)/.test(l)).join('\n');
}
