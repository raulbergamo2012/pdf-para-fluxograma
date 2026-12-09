/* PDF para Fluxograma — interface
 * Fluxo de 1 clique: PDF → texto (pdf.js) → motor (IA ou Regras) → validação/auto-correção → render Mermaid
 */
import { parseFlowchart, analyze, summarize } from './graph.mjs';
import { beautifyFlowchart } from './route.mjs';
import { VisualEditor, importFromMermaid } from './visual-editor.mjs';
import { renderSVG, visualToMermaid, keepMeta, cloneModel, routeEdge } from './visual-model.mjs';
import { autoLayout, codeType } from './swimlane.mjs';
import { laneInfo, applyLaneEdits } from './functional.mjs';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const STORE_KEY = 'fluxograma.history.v2';
const PREF_KEY = 'fluxograma.prefs.v2';
const MAX_BYTES = 80 * 1024 * 1024;
const CDN = {
  pdf: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/legacy/build/pdf.min.mjs',
  worker: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/legacy/build/pdf.worker.min.mjs',
  mermaid: 'https://cdn.jsdelivr.net/npm/mermaid@11.16.1/dist/mermaid.min.js',
};
const MODE_NAMES = { anthropic: 'Claude', openai: 'OpenAI', ollama: 'Ollama', gemini: 'Gemini', regras: 'Regras', offline: 'Regras' };

const state = {
  current: null,        // item aberto
  view: null,           // { full, summary, analysis, merged }
  tab: 'visual',
  zoom: 1,
  renderSeq: 0,
  lastSource: null,     // { text, title, ... } para "Gerar novamente"
  engine: null,         // versão do gerador no servidor (/api/version): app, schema, build
  status: null,
  config: null,
  busy: false,
};
const prefs = Object.assign({ level: 'completo', type: 'auto' }, safeJSON(localStorage.getItem(PREF_KEY), {}));
// v4: o tipo Automático (layout escolhido pela estrutura do documento) passa a ser o padrão uma vez
if (prefs.typeV !== 4) { prefs.type = 'auto'; prefs.typeV = 4; try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch {} }

// ================================================================ utilidades
function safeJSON(s, fb) { try { return JSON.parse(s) ?? fb; } catch { return fb; } }
function savePrefs() { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); }
function toast(msg, ms = 3600) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}
async function api(path, body) {
  // sempre direto do servidor (nunca do cache do navegador)
  const res = await fetch(path, body === undefined ? { cache: 'no-store' } : {
    method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({ error: 'Resposta inválida do servidor local.' }));
  if (!res.ok) throw new Error(data.error || 'Erro no servidor local.');
  return data;
}
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (t) => new Date(t).toLocaleDateString('pt-BR');
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
function download(name, content, type) {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const slug = (s) => (s || 'fluxograma').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'fluxograma';

// ================================================================ estilos visuais do fluxograma
/* Inspirados nos fluxogramas-modelo do usuário:
 *  classico → cinza sóbrio (modelos 1 e 3)    azul → corporativo (modelo 2)    moderno → colorido */
const VISUAL_STYLES = {
  classico: {
    vars: { primaryColor: '#D9D9D9', primaryBorderColor: '#7F7F7F', primaryTextColor: '#1A1A1A', lineColor: '#262626',
      secondaryColor: '#BFBFBF', tertiaryColor: '#F2F2F2', clusterBkg: '#F7F7F7', clusterBorder: '#BFBFBF', edgeLabelBackground: '#FFFFFF' },
    classDefs: {
      inicioFim: 'fill:#D9D9D9,stroke:#7F7F7F,stroke-width:1.5px,color:#1A1A1A',
      decisao: 'fill:#BFBFBF,stroke:#7F7F7F,stroke-width:1.5px,color:#1A1A1A',
      erro: 'fill:#D9D9D9,stroke:#7F7F7F,stroke-width:1.5px,color:#1A1A1A',
      lista: 'fill:#E7E7E7,stroke:#7F7F7F,stroke-width:1.5px,color:#1A1A1A',
      nota: 'fill:#FFFDE7,stroke:#9E9E9E,stroke-width:1px,stroke-dasharray:4 3,color:#555555',
      duvida: 'fill:#FFF8E6,stroke:#C98A00,stroke-width:1.5px,stroke-dasharray:5 3,color:#6B4E00',
      revisar: 'stroke:#D97706,stroke-width:2px,stroke-dasharray:6 3',
    },
    labelCss: 'outline:1px solid #8C8C8C;outline-offset:2px;background:#fff;font-weight:700;',
  },
  azul: {
    vars: { primaryColor: '#DDEBF7', primaryBorderColor: '#2E75B6', primaryTextColor: '#1F3864', lineColor: '#1F3864',
      secondaryColor: '#BDD7EE', tertiaryColor: '#F3F8FC', clusterBkg: '#F5F9FD', clusterBorder: '#9DC3E6', edgeLabelBackground: '#FFFFFF' },
    classDefs: {
      inicioFim: 'fill:#9DC3E6,stroke:#2E75B6,stroke-width:1.5px,color:#1F3864',
      decisao: 'fill:#BDD7EE,stroke:#2E75B6,stroke-width:1.5px,color:#1F3864',
      erro: 'fill:#DDEBF7,stroke:#2E75B6,stroke-width:1.5px,color:#1F3864',
      lista: 'fill:#EAF2FA,stroke:#2E75B6,stroke-width:1.5px,color:#1F3864',
      nota: 'fill:#FFFDE7,stroke:#9E9E9E,stroke-width:1px,stroke-dasharray:4 3,color:#555555',
      duvida: 'fill:#FFF8E6,stroke:#C98A00,stroke-width:1.5px,stroke-dasharray:5 3,color:#6B4E00',
      revisar: 'stroke:#D97706,stroke-width:2px,stroke-dasharray:6 3',
    },
    labelCss: 'background:#fff;font-weight:600;color:#1F3864;',
  },
  moderno: {
    vars: { primaryColor: '#EAF4F7', primaryBorderColor: '#1D7187', primaryTextColor: '#14213B', lineColor: '#5E6E82',
      secondaryColor: '#FFF6E0', tertiaryColor: '#F4F8FA', clusterBkg: '#F4F9FA', clusterBorder: '#B9D8DF', edgeLabelBackground: '#FFFFFF' },
    classDefs: {
      inicioFim: 'fill:#E8F5E9,stroke:#2E7D32,stroke-width:2px,color:#1B5E20',
      decisao: 'fill:#FFF8E1,stroke:#F9A825,stroke-width:2px,color:#5D4037',
      erro: 'fill:#FFEBEE,stroke:#C62828,stroke-width:1.5px,color:#B71C1C',
      lista: 'fill:#F4F9FB,stroke:#1D7187,stroke-width:1.2px,color:#14213B',
      nota: 'fill:#FFFDE7,stroke:#9E9E9E,stroke-width:1px,stroke-dasharray:4 3,color:#555555',
      duvida: 'fill:#FFF8E6,stroke:#C98A00,stroke-width:1.5px,stroke-dasharray:5 3,color:#6B4E00',
      revisar: 'stroke:#D97706,stroke-width:2px,stroke-dasharray:6 3',
    },
    labelCss: 'background:#fff;',
  },
};
// ================================================================ tipos de fluxograma
const TYPES = {
  processo: { name: 'Processo', full: 'Fluxograma de Processo (linear)' },
  raias: { name: 'Funcional', full: 'Fluxograma Funcional (raias)' },
  decisao: { name: 'Decisão', full: 'Fluxograma de Tomada de Decisão' },
};
/** nome exibido: no Automático, o Decisão sem perguntas acrescentadas é o fluxograma ramificado por etapas */
// Funcional sem raias (documento sem responsáveis suficientes): não é apresentado como funcional completo
const typeFull = (it) => (it?.auto && itemType(it) === 'decisao' ? 'Fluxograma ramificado por etapas'
  : itemType(it) === 'raias' && it?.code && !laneInfo(it.code).lanes.length ? 'Fluxograma Funcional simplificado (por etapas, sem raias)' : TYPES[itemType(it)].full);
const itemType = (it) => (TYPES[it?.type] ? it.type : codeType(it?.code) || 'decisao');

// "auto": o gerador escolhe o layout pela estrutura do documento (vertical, raias ou ramificado por etapas)
const PICK_TYPES = ['auto', ...Object.keys(TYPES)];
function initTypePicker() {
  const sel = $('#typeSelect');
  if (!PICK_TYPES.includes(prefs.type)) prefs.type = 'auto';
  sel.value = prefs.type;
  sel.onchange = () => { prefs.type = PICK_TYPES.includes(sel.value) ? sel.value : 'auto'; savePrefs(); };
}

/** Cores do estilo atual para o desenho das raias */
function lanePalette() {
  const st = currentStyle(), v = st.vars;
  const cd = (k, prop) => new RegExp(prop + ':(#[0-9a-f]+)', 'i').exec(st.classDefs[k] || '')?.[1];
  return {
    fill: v.primaryColor, stroke: v.primaryBorderColor, color: v.primaryTextColor, line: v.lineColor,
    decisionFill: cd('decisao', 'fill'), decisionStroke: cd('decisao', 'stroke'),
    terminalFill: cd('inicioFim', 'fill'), terminalStroke: cd('inicioFim', 'stroke'),
    errorFill: cd('erro', 'fill'), errorStroke: cd('erro', 'stroke'),
    laneFill: '#ffffff', laneStroke: v.clusterBorder,
  };
}

/**
 * Desenho automático no padrão do tipo escolhido (Processo, Funcional/raias ou Decisão), calculado na hora a partir
 * do código do nível atual. Só o desenho editado à mão fica salvo no histórico.
 * Se algo der errado no layout, devolve null e o fluxograma é desenhado pelo Mermaid (rede de segurança).
 */
function autoModel(item = state.current) {
  if (!item) return null;
  try {
    const code = state.forceFull ? state.view.full : levelCode();
    const m = autoLayout(code, { type: itemType(item), title: item.title, direction: state.config?.direction || 'TD', palette: lanePalette() });
    return m.nodes.length ? m : null;
  } catch (e) { console.warn('layout automático falhou; usando o Mermaid', e); return null; }
}
/** O que aparece na tela: o desenho editado à mão ou o layout automático do tipo */
const displayModel = () => (manualVisual() && !state.aiPreview?.showing ? state.current.visual : autoModel());

const currentStyle = () => VISUAL_STYLES[state.config?.visualStyle] || VISUAL_STYLES.classico;

/** Aplica as cores do estilo escolhido ao código (sem alterar o que está salvo) */
function styledCode(code) {
  const st = currentStyle();
  const lines = String(code).split('\n').filter((l) => !/^\s*classDef\s+(inicioFim|decisao|erro|lista|nota|revisar)\b/.test(l));
  const used = Object.keys(st.classDefs).filter((c) => new RegExp(`\\bclass\\s+\\S+\\s+${c}\\b|:::${c}\\b`).test(code));
  return lines.join('\n').trimEnd() + '\n\n' + used.map((c) => `    classDef ${c} ${st.classDefs[c]}`).join('\n') + '\n';
}

/** Rótulos Sim/Não em caixinhas e títulos de seção, embutidos no SVG (valem também nos downloads) */
function decorateSvg(el) {
  if (!el || el.querySelector('style[data-estilo]')) return;
  const st = currentStyle();
  const id = '#' + CSS.escape(el.id);
  const css = `${id} .edgeLabel span.edgeLabel { ${st.labelCss} }
${id} .edgeLabel p { margin: 0; background: transparent; }
${id} foreignObject { overflow: visible; }
${id} .cluster-label span, ${id} .cluster-label p { font-weight: 700; }
${id} .node.lista .nodeLabel, ${id} .node.lista .nodeLabel p { text-align: left; }`;
  const tag = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  tag.setAttribute('data-estilo', '1');
  tag.textContent = css;
  el.appendChild(tag);
}

function applyMermaidTheme() {
  if (!window.mermaid) return;
  window.mermaid.initialize(mermaidConfig());
}
function mermaidConfig() {
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    fontFamily: '"Segoe UI", system-ui, Arial, sans-serif',
    flowchart: { curve: 'basis', nodeSpacing: 70, rankSpacing: 68, padding: 22, diagramPadding: 24, useMaxWidth: false, htmlLabels: true, wrappingWidth: 220, subGraphTitleMargin: { top: 10, bottom: 14 } },
    themeVariables: { ...currentStyle().vars, fontSize: '15px' },
  };
}

// ================================================================ bibliotecas
let pdfjsPromise;
function loadPdfjs() {
  pdfjsPromise ||= (async () => {
    try {
      const lib = await import('./vendor/pdf.min.mjs');
      lib.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';
      return lib;
    } catch {
      const lib = await import(CDN.pdf);
      lib.GlobalWorkerOptions.workerSrc = CDN.worker;
      return lib;
    }
  })();
  return pdfjsPromise;
}

let mermaidPromise;
function loadMermaid() {
  mermaidPromise ||= new Promise((resolve, reject) => {
    const init = () => {
      window.mermaid.initialize(mermaidConfig());
      resolve(window.mermaid);
    };
    if (window.mermaid) return init();
    const s = document.createElement('script');
    s.src = CDN.mermaid; s.onload = init;
    s.onerror = () => reject(new Error('Não foi possível carregar o Mermaid.'));
    document.head.appendChild(s);
  });
  return mermaidPromise;
}

// ================================================================ extração de PDF
async function extractPdfText(buffer, onProgress) {
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({ data: buffer }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    onProgress?.(`Página ${p} de ${doc.numPages}`, p / doc.numPages);
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const lines = [];
    let line = '';
    let lastY = null;
    let lastEnd = null;   // x onde terminou o último pedaço de texto
    for (const it of content.items) {
      if (!('str' in it)) continue;
      const str = it.str.normalize('NFKC');           // ligaduras "ﬁ" → "fi"
      const x = it.transform[4], y = Math.round(it.transform[5]);
      const size = Math.hypot(it.transform[2], it.transform[3]) || 10;
      if (lastY !== null && Math.abs(y - lastY) > 3 && line.trim()) { lines.push(line.trim()); line = ''; lastEnd = null; }
      // só insere espaço se houver distância real entre os pedaços (evita "Certi fi que-se")
      const gapSpace = lastEnd !== null && x - lastEnd > size * 0.18;
      if (line && str && !line.endsWith(' ') && !str.startsWith(' ') && (lastEnd === null || gapSpace)) line += ' ';
      line += str;
      if (str) lastEnd = x + (it.width || 0);
      lastY = y;
      if (it.hasEOL && line.trim()) { lines.push(line.trim()); line = ''; lastY = null; lastEnd = null; }
    }
    if (line.trim()) lines.push(line.trim());
    pages.push(lines);
  }
  // remove cabeçalhos/rodapés repetidos e números de página (repetição + posição no topo/base de cada página)
  const { cleanPages } = await import('./cleanpdf.mjs');
  const cleaned = cleanPages(pages);
  const meta = await doc.getMetadata().catch(() => null);
  const text = cleaned.text
    .replace(/([a-zà-ú]) (fi|fl|ffi|ffl|ff) ([a-zà-ú])/gi, '$1$2$3');    // ligaduras soltas em PDFs exportados
  return { text, pages: doc.numPages, title: cleanMetaTitle(meta?.info?.Title), removedLines: cleaned.removed.length };
}
/** PDF sem título nos metadados: usa a 1ª linha do documento quando ela tem cara de título ("Como Criar uma Conta no Roblox…") */
function firstLineTitle(text) {
  const lines = String(text || '').split(/\n/).map((l) => l.trim());
  const i = lines.findIndex((l) => l.length >= 6);
  if (i < 0) return '';
  let line = lines[i];
  // título quebrado em duas linhas no PDF ("… Guia Passo a" + "Passo")
  const next = lines[i + 1] || '';
  if (next && /\s(a|o|as|os|de|da|do|das|dos|e|em|no|na|para|com|por|-|–)$/i.test(line) && next.split(/\s+/).length <= 6 && !/^(passo|etapa|fase)\s*\d/i.test(next)) line += ' ' + next;
  const w = line.split(/\s+/);
  if (w.length > 14 || /^[\d•\-–*]/.test(line) || /^(passo|etapa|fase|parte)\s*\d/i.test(line) || /[.:;]$/.test(line)) return '';
  return line.length > 90 ? line.slice(0, 90).replace(/\s+\S*$/, '') + '…' : line;
}

function cleanMetaTitle(t) {
  t = String(t || '').replace(/^Microsoft Word\s*-\s*/i, '').replace(/\.(docx?|pdf)$/i, '').trim();
  return /^(untitled|sem t[ií]tulo|document\d*)$/i.test(t) ? '' : t;
}

// ================================================================ progresso no cartão
const STEP_TEXT = {
  read: 'Lendo o documento…',
  ai: 'Analisando o conteúdo…',
  check: 'Validando o fluxograma…',
  done: 'Montando o fluxograma…',
};
function setBusy(on) {
  state.busy = on;
  $('#dropzone').classList.toggle('busy', on);
  $('.dz-idle').hidden = on;
  $('.dz-busy').hidden = !on;
  $('#btnImport').disabled = on;
  $('#urlInput').disabled = on;
  if (!on) $$('#flowSteps li[data-step]').forEach((li) => (li.className = ''));
}
function setStep(step, detail = '', frac = null) {
  const map = { read: 1, ai: 2, check: 2, done: 3 };
  const n = map[step];
  $$('#flowSteps li[data-step]').forEach((li) => {
    const i = Number(li.dataset.step);
    li.className = i < n ? 'done' : i === n ? 'active' : '';
  });
  $('#busyTitle').textContent = STEP_TEXT[step];
  $('#busyDetail').textContent = detail;
  const base = { read: 5, ai: 40, check: 82, done: 95 }[step];
  const span = { read: 30, ai: 0, check: 10, done: 5 }[step];
  $('#busyBar').style.width = (frac == null ? base : base + span * frac) + '%';
  if (step === 'ai') animateAiBar();
}
function animateAiBar() {
  clearInterval(animateAiBar._t);
  let w = 40;
  animateAiBar._t = setInterval(() => {
    if (!state.busy || !$('#busyTitle').textContent.startsWith('Analisando')) return clearInterval(animateAiBar._t);
    w += (78 - w) * 0.04;
    $('#busyBar').style.width = w + '%';
  }, 300);
}

// ================================================================ pipeline de 1 clique
async function runFromFile(file) {
  if (!file || state.busy) return;
  if (file.size > MAX_BYTES) return toast('Arquivo maior que 80 MB.');
  const isPdf = /pdf$/i.test(file.type) || /\.pdf$/i.test(file.name);
  const isText = /\.(txt|md)$/i.test(file.name) || /^text\//.test(file.type);
  if (!isPdf && !isText) return toast('Envie um arquivo PDF.');
  const fileTitle = file.name.replace(/\.(pdf|txt|md)$/i, '');
  await pipeline(async (progress) => {
    if (!isPdf) return { text: await file.text(), title: fileTitle, pages: 1, sourceType: 'text', sourceName: file.name };
    const r = await extractPdfText(await file.arrayBuffer(), progress);
    return { text: r.text, title: r.title || firstLineTitle(r.text) || fileTitle, pages: r.pages, sourceType: 'pdf', sourceName: file.name };
  });
}

async function runFromUrl(url) {
  if (state.busy) return;
  await pipeline(async (progress) => {
    progress('Baixando o conteúdo do link…');
    const data = await api('/api/fetch-url', { url });
    if (data.kind === 'pdf') {
      const bytes = Uint8Array.from(atob(data.base64), (c) => c.charCodeAt(0));
      const r = await extractPdfText(bytes.buffer, progress);
      return { text: r.text, title: r.title || data.title, pages: r.pages, sourceType: 'url', sourceName: url };
    }
    return { text: data.text, title: data.title, pages: 1, sourceType: 'web', sourceName: url };
  });
}

async function pipeline(getSource) {
  closeSidebar();
  setBusy(true);
  try {
    setStep('read');
    const mermaidReady = loadMermaid();
    const src = await getSource((d, f) => setStep('read', d, f));
    src.title = (src.title || 'Fluxograma').trim();
    src.words = src.text.split(/\s+/).filter(Boolean).length;
    if (src.words < 5) throw new Error('Não encontrei texto neste documento. Se o PDF for escaneado (imagem), exporte novamente com texto selecionável.');
    state.lastSource = src;

    const item = await generateAndValidate(src, mermaidReady);
    saveItem(item);
    await openItem(item);
  } catch (err) {
    console.error(err);
    toast('⚠️ ' + err.message, 7000);
  } finally {
    setBusy(false);
    $('#fileInput').value = '';
  }
}

async function generateAndValidate(src, mermaidReady, forceProvider, type = prefs.type) {
  const st = state.status;
  const engine = st ? (st.provider === 'regras' ? 'modo Regras' : `${MODE_NAMES[st.provider]} · ${st.model}`) : '';
  setStep('ai', `${src.words.toLocaleString('pt-BR')} palavras · ${engine}`);
  // cada envio é uma análise NOVA (o servidor não guarda resultados; o identificador prova que não houve reuso)
  console.info(`[Fluxograma] novo processamento de "${src.title}" (${src.text.length} caracteres) — nada é reaproveitado do histórico.`);
  const res = await api('/api/generate', { text: src.text, title: src.title, provider: forceProvider, type, nonce: uid(), force: true });
  if (res.engine) {
    state.engine = { ...(state.engine || {}), ...res.engine };
    console.info(`[Fluxograma] geração ${res.engine.genId} · versão ${res.engine.app} · branch ${res.engine.branch} · commit ${res.engine.commit} · esquema ${res.engine.schema} · motor ${res.engine.build}\n  tipo: ${res.engine.type}\n  gerador: ${res.engine.generator}\n  prompt: ${res.engine.prompt}\n  pasta: ${res.engine.dir}`);
    checkVersions(res.engine);
  }
  let { code, provider, model } = res;
  let warning = res.warning || '';

  setStep('check');
  const mermaid = await mermaidReady;
  let ok = await isValid(mermaid, code);
  for (let attempt = 1; !ok.valid && attempt <= 2 && provider !== 'regras'; attempt++) {
    setStep('check', `Corrigindo a sintaxe automaticamente (tentativa ${attempt})`);
    try {
      code = (await api('/api/repair', { code, error: ok.error, type })).code;
      ok = await isValid(mermaid, code);
    } catch (e) { console.warn(e); break; }
  }
  if (!ok.valid) {
    setStep('check', 'Usando o modo Regras como segurança');
    const fb = await api('/api/generate', { text: src.text, title: src.title, provider: 'regras', type });
    code = fb.code; provider = 'regras'; model = ''; res.issues = fb.issues; res.structure = fb.structure; res.engine = fb.engine; res.functional = fb.functional;
    warning = 'A IA gerou um código inválido; foi usado o modo Regras. Você pode tentar "Gerar novamente" na aba Análise.';
  }
  setStep('done');
  return {
    id: uid(), title: src.title, code, warning, provider, model, type: res.type || type,
    auto: !!res.auto, autoReason: res.autoReason || '', issues: res.issues || [], structure: res.structure || null, goal: res.goal || '',
    functional: res.functional ? { checks: res.functional.checks || [], prerender: res.functional.prerender || [], coverage: res.functional.coverage || null, simplified: !!res.functional.simplified, content: (res.functional.content || []).map((c) => c.category),
      // como cada decisão foi entendida: quem decide, o que o "Sim" significa e para onde vai cada resposta
      decisions: (res.functional.activities || []).filter((a) => a.type === 'decision').map((a) => ({ label: a.label, lane: a.lane, kind: a.decision_kind || '',
        state: a.condition?.state || 'neutro', outcomes: (a.outcomes || []).map((o) => ({ answer: o.answer, kind: o.kind, to: String(o.to_label || '').replace(/<br\/>.*/, '') })) })) } : null,
    sourceType: src.sourceType, sourceName: src.sourceName, pages: src.pages, words: src.words,
    durationMs: res.durationMs, createdAt: Date.now(), pinned: false,
    // versão que gerou este resultado (itens de esquema antigo são reanalisados) e o texto, para reanalisar sem novo upload
    engine: res.engine || null, schema: res.engine?.schema || 0,
    sourceText: src.text.length <= 400000 ? src.text : '',
  };
}

async function isValid(mermaid, code) {
  try { await mermaid.parse(code); return { valid: true }; }
  catch (e) { return { valid: false, error: String(e?.message || e).slice(0, 1500) }; }
}

// ================================================================ telas
function showHome() {
  if (!leaveEdit()) return;
  state.current = null;
  state.view = null;
  state.aiPreview = null;
  closeAssistant();
  $('#resultView').hidden = true;
  $('#homeView').hidden = false;
  document.body.classList.add('on-home');
  $('#diagram').innerHTML = '';
  $('#urlInput').value = '';
  window.scrollTo({ top: 0 });
  renderHistory();
}

function computeView(code) {
  const g = parseFlowchart(code);
  const analysis = analyze(g);
  const sum = summarize(g);
  return { full: code, summary: sum.code || code, merged: sum.merged, analysis };
}

async function openItem(item) {
  if (!leaveEdit()) return;
  state.current = item;
  state.aiPreview = null;
  state.view = computeView(item.code);
  if (item.visualAuto) { delete item.visual; delete item.visualAuto; updateItem(item.id, { visual: null, visualAuto: false }); } // versão anterior salvava o automático
  $('#homeView').hidden = true;
  $('#resultView').hidden = false;
  document.body.classList.remove('on-home');
  window.scrollTo({ top: 0 });
  renderHeader();
  setTab('visual', true);
  await renderDiagram(true);
  renderHistory();
  staleCheck(item);
}

// ---------------------------------------------------------------- versão do gerador: resultados antigos são refeitos
const PAGE_VERSION = document.querySelector('meta[name="app-version"]')?.content || '';
/** esquema do item é anterior ao do gerador atual? (itens sem esquema vêm de versões antigas) */
const isStale = (item) => !!state.engine?.schema && (item.schema || 0) < state.engine.schema;
async function staleCheck(item) {
  const box = $('#staleNote');
  box.hidden = true;
  if (!state.engine) { try { state.engine = (await api('/api/version')).engine; } catch { return; } }
  if (!isStale(item) || state.current !== item) return;
  const from = item.engine?.app ? `versão ${item.engine.app}` : 'uma versão anterior à 4.1.0';
  const manual = manualVisual() || (item.versions || []).length > 1;   // desenho à mão ou versões do Assistente: não refaz sozinho
  if (item.sourceText && !manual && !item.reanalyzing) {
    // reanálise automática: o texto do documento está guardado e não há desenho feito à mão a perder
    console.info(`[Fluxograma] "${item.title}" foi gerado por ${from} (esquema ${item.schema || 0}); reanalisando com a versão ${state.engine.app} (esquema ${state.engine.schema}).`);
    toast(`Este fluxograma era da ${from}: reanalisando com a versão ${state.engine.app}…`, 4500);
    await reanalyze(item, { auto: true });
    return;
  }
  box.innerHTML = `<b>Resultado gerado por ${esc(from)}</b> — as regras atuais (versão ${esc(state.engine.app)}) não foram aplicadas a ele.
    ${item.sourceText ? (manual ? 'Ele tem edições feitas à mão; a nova análise substitui o desenho.' : '') : 'O texto do documento não foi guardado por essa versão: envie o PDF de novo.'}
    <button class="btn-outline sm" id="btnStale">${item.sourceText ? 'Reanalisar agora' : 'Enviar o PDF de novo'}</button>`;
  box.hidden = false;
  // a nota de qualidade de um resultado antigo não vale para as regras atuais
  $('#qualityGrade').textContent = 'Versão antiga'; $('#qualityScore').textContent = '—';
  $('#btnStale').onclick = () => reanalyze(item);
}
/** nova análise do documento com o gerador atual (nada é reaproveitado do resultado anterior) */
async function reanalyze(item = state.current, { auto = false } = {}) {
  const text = item?.sourceText || (state.lastSource && (state.lastSource.title === item?.title || state.lastSource.sourceName === item?.sourceName) ? state.lastSource.text : '');
  if (!text) {
    // sem o texto guardado: um novo upload gera um item NOVO (o antigo continua no histórico, marcado como antigo)
    toast('Selecione o PDF de novo para uma análise nova.', 4000);
    showHome(); $('#fileInput').click();
    return;
  }
  if (!auto && manualVisual() && !confirm('A nova análise substitui o desenho editado à mão. Continuar?')) return;
  item.reanalyzing = true;
  showHome(); setBusy(true);
  try {
    const src = { text, title: item.title, pages: item.pages, sourceType: item.sourceType, sourceName: item.sourceName, words: text.split(/\s+/).filter(Boolean).length };
    const fresh = await generateAndValidate(src, loadMermaid(), undefined, item.auto ? 'auto' : itemType(item));
    const before = item.code;
    delete item.visual; delete item.visualAuto;
    Object.assign(item, { ...fresh, id: item.id, title: item.title, pinned: item.pinned, createdAt: item.createdAt, reanalyzedAt: Date.now(), visual: null });
    delete item.reanalyzing;
    updateItem(item.id, item);
    console.info(`[Fluxograma] nova análise de "${item.title}": ${before === item.code ? 'código igual ao anterior' : 'código diferente do anterior'} (geração ${fresh.engine?.genId || '?'}).`);
    await openItem(item);
    toast(auto ? `Reanalisado com a versão ${fresh.engine?.app || ''}.` : `Gerado novamente com a versão ${fresh.engine?.app || ''} (geração ${fresh.engine?.genId || ''}).`);
  } catch (e) {
    delete item.reanalyzing;
    toast('⚠️ ' + e.message, 6000);
    await openItem(item);
  } finally { setBusy(false); }
}
/** diagnóstico da versão (Configurações): servidor, pasta, branch/commit, arquivos, página e histórico */
async function loadDiagnostics() {
  const box = $('#diagBox');
  if (!box) return;
  try {
    const d = await api('/api/diagnostico');
    const page = document.querySelector('meta[name="asset-version"]')?.content || '?';
    const hist = loadHistory();
    const old = hist.filter((it) => (it.schema || 0) < d.schema).length;
    box.textContent = [
      `Versão: ${d.app} (${d.build}) · esquema ${d.schema}${d.testTag ? ' · identificador ' + d.testTag : ''}`,
      `Branch: ${d.branch} · commit ${d.commit} (origem: ${d.buildInfo?.source})`,
      `Pasta servida: ${d.dir}`,
      `Servidor: porta ${d.port} · processo ${d.pid} · Node ${d.node} · iniciado ${new Date(d.startedAt).toLocaleString('pt-BR')}`,
      `Motor: ${d.engineBuild} · carregado ${new Date(d.engineLoadedAt).toLocaleString('pt-BR')} · recargas ${d.engineReloads}${d.serverStale ? ' · ATENÇÃO: janela do servidor desatualizada' : ''}`,
      `Arquivos da página: ${page}${page !== d.assetVersion ? '  ≠ servidor ' + d.assetVersion + ' → RECARREGUE A PÁGINA' : '  (iguais aos do servidor)'}`,
      `Cache de resultados: ${d.resultCache}`,
      `Histórico: ${hist.length} resultado(s), ${old} de versões antigas`,
      `Impressões digitais:`, ...Object.entries(d.files).map(([f, h]) => `  ${f}  ${h}`),
    ].join('\n');
  } catch (e) { box.textContent = 'Não foi possível ler o diagnóstico: ' + e.message + ' (a janela do servidor pode ser de uma versão antiga).'; }
}
/** a página aberta ou a janela do servidor são de outra versão? → aviso fixo no topo */
function checkVersions(eng) {
  let msg = '';
  if (eng.serverStale) msg = `A janela do servidor é da versão ${eng.serverVersion}, mas os arquivos são da ${eng.app}. Feche a janela preta e abra o INICIAR.bat de novo.`;
  else if (PAGE_VERSION && eng.app && PAGE_VERSION !== eng.app) msg = `Esta página é da versão ${PAGE_VERSION} e o gerador é da ${eng.app}. Recarregue a página para usar a versão nova.`;
  let bar = $('#appBanner');
  if (!msg) { bar?.remove(); return; }
  if (!bar) { bar = document.createElement('div'); bar.id = 'appBanner'; bar.className = 'app-banner'; document.body.prepend(bar); }
  bar.innerHTML = `${esc(msg)} <button class="btn-outline sm" onclick="location.reload()">Recarregar</button>`;
}

function renderHeader() {
  const item = state.current, a = state.view.analysis;
  $('#resultTitle').textContent = item.title;
  const e = item.engine;
  $('#genStamp').innerHTML = e
    ? `Gerado com a versão <b>${esc(e.app)}</b> · esquema ${e.schema} · motor <code>${esc(e.build)}</code> · ${esc(item.provider === 'regras' ? 'modo Regras' : 'IA ' + (item.model || item.provider))} · ${new Date(e.generatedAt || item.createdAt).toLocaleString('pt-BR')} · geração <code>${esc(e.genId || '')}</code>`
    : 'Gerado por uma versão anterior à 4.1.0 (sem identificação do gerador).';
  $('#resultSummary').innerHTML = `<span class="type-tag">${esc(typeFull(item))}</span>${item.auto ? ` <span class="type-tag auto" title="${esc(item.autoReason || '')}">escolhido automaticamente</span>` : ''} construído a partir de ${a.instructions} instrução(ões) do documento.`;
  // validação: erro grave aparece em destaque (o diagrama não é apresentado como validado); avisos ficam na Análise
  const issues = allIssues(item);
  const bad = issues.filter((i) => i.level === 'erro');
  const doubts = issues.filter((i) => i.level === 'aviso' || i.level === 'interpretação');
  const vb = $('#validationNote');
  if (vb) {
    vb.hidden = !bad.length && !doubts.length;
    vb.className = 'validation-note ' + (bad.length ? 'bad' : 'info');
    vb.innerHTML = bad.length
      ? `<b>Validação encontrou ${bad.length} problema(s) que não puderam ser corrigidos com segurança.</b> Revise antes de usar: ${esc(bad[0].message)} <button class="link" data-goto-analysis>Ver detalhes</button>`
      : `${doubts.length} ponto(s) de atenção na interpretação do documento (dúvidas, retornos deduzidos ou ajustes de ordem). <button class="link" data-goto-analysis>Ver na Análise</button>`;
    vb.querySelectorAll('[data-goto-analysis]').forEach((b) => (b.onclick = () => setTab('analysis')));
  }
  const q = $('#qualityBadge');
  q.className = 'quality ' + a.tone;
  $('#qualityGrade').textContent = a.grade;
  $('#qualityScore').textContent = a.score;
  const web = item.sourceType === 'web';
  $('#statPages').textContent = item.pages ?? '—';
  $('#statPagesLabel').textContent = web ? 'Página web lida' : (item.pages === 1 ? 'Página lida' : 'Páginas lidas');
  $('#statElements').textContent = a.elements;
  $('#statDecisions').textContent = a.decisions;
  $('#statMode').textContent = (MODE_NAMES[item.provider] || 'Regras').toUpperCase();
  $('#statMode').title = item.model || '';
  // aviso somente quando algo deu errado (sem faixa fixa na tela)
  if (item.warning && /^Gerado pelo modo Regras/.test(item.warning)) item.warning = ''; // aviso antigo, não exibir
  $$('#levelSeg button').forEach((b) => b.classList.toggle('active', b.dataset.level === prefs.level));
}

function levelCode() {
  if (state.aiPreview?.showing) return state.aiPreview.code;   // prévia do Assistente (ainda não aplicada)
  if (state.forceFull) return state.view.full;
  return prefs.level === 'resumido' ? state.view.summary : state.view.full;
}
/** O item tem um desenho feito à mão no editor visual? */
const manualVisual = () => !!state.current?.visual?.nodes?.length && !state.current.visualAuto;

// ================================================================ editor visual (estilo draw.io)
function editorDefaults() {
  const st = currentStyle(), v = st.vars;
  const cd = (k, prop) => new RegExp(prop + ':(#[0-9a-f]+)', 'i').exec(st.classDefs[k] || '')?.[1];
  return {
    fill: v.primaryColor, stroke: v.primaryBorderColor, color: v.primaryTextColor, line: v.lineColor,
    decisionFill: cd('decisao', 'fill'), decisionStroke: cd('decisao', 'stroke'),
    terminalFill: cd('inicioFim', 'fill'), terminalStroke: cd('inicioFim', 'stroke'),
    containerFill: v.clusterBkg, containerStroke: v.clusterBorder,
    labelBorder: /outline:1px solid (#[0-9a-f]+)/i.exec(st.labelCss)?.[1] || null,
  };
}

async function startEdit() {
  if (!state.current || state.edit) return;
  let model;
  const shown = displayModel();
  if (shown) model = cloneModel(shown);
  else {
    // importa o fluxograma já desenhado (nível Completo, com o layout final das linhas)
    setTab('visual', true);
    state.forceFull = true;
    await renderDiagram(false);
    state.forceFull = false;
    const svg = $('#diagram svg');
    try { model = importFromMermaid(svg, svg.dataset.code); }
    catch (e) { console.warn(e); model = { nodes: [], edges: [] }; }
    if (prefs.level === 'resumido') renderDiagram(false);
  }
  const ov = $('#vEditor');
  ov.hidden = false;
  document.body.classList.add('ve-open');
  $('#veName').textContent = state.current.title;
  setEditStatus(false);
  state.edit = {
    editor: new VisualEditor({
      host: $('#veCanvas'), palette: $('#vePalette'), format: $('#veFormat'), zoomLabel: $('#veZoom'),
      model, defaults: editorDefaults(), onChange: (d) => setEditStatus(d),
    }),
  };
}

function setEditStatus(dirty) {
  const s = $('#veStatus');
  s.textContent = dirty ? '● Alterações não salvas' : 'Nenhuma alteração';
  s.className = 've-status' + (dirty ? ' dirty' : '');
}

async function saveEdit() {
  if (!state.edit) return;
  const ed = state.edit.editor;
  ed.commitText();
  const model = ed.getModel();
  if (!model.nodes.length) return toast('⚠️ O desenho está vazio — adicione ao menos um bloco antes de salvar.', 5000);
  const item = state.current;
  item.visual = model;
  delete item.visualAuto;
  let code = visualToMermaid(model, item.code.match(/^\s*flowchart\s+(\w+)/m)?.[1] || 'TD');
  code = keepMeta(item.code, code, model);
  if (itemType(item) === 'raias' && !/^%%\s*tipo:/m.test(code)) code = '%% tipo: raias\n' + code;
  // o código Mermaid acompanha a estrutura (blocos, ligações e textos) do desenho
  let codeOk = false;
  try { codeOk = (await isValid(await loadMermaid(), code)).valid; } catch { /* mantém o código anterior */ }
  if (codeOk) item.code = code;
  updateItem(item.id, { visual: model, visualAuto: false, code: item.code });
  state.view = computeView(item.code);
  endEdit();
  renderHeader();
  await renderDiagram(true);
  renderHistory();
  toast(lastReport() ? '✓ Edições salvas! Peça ao Gemini para analisar de novo e ver a nova nota.' : '✓ Edições salvas! O “Baixar” (PNG, SVG, HTML) agora sai exatamente como você desenhou.', 5000);
  afterManualSave();
  const exp = $('#btnExport');
  exp.classList.remove('pulse'); void exp.offsetWidth; exp.classList.add('pulse');
}

function endEdit() {
  state.edit?.editor?.destroy();
  state.edit = null;
  $('#vEditor').hidden = true;
  document.body.classList.remove('ve-open');
}

function cancelEdit() {
  if (!state.edit) return;
  if (state.edit.editor.dirty && !confirm('Descartar as alterações feitas no editor visual?')) return;
  endEdit();
}

/** Ao sair da tela com edição aberta: pergunta antes de descartar */
function leaveEdit() {
  if (!state.edit) return true;
  if (state.edit.editor.dirty && !confirm('Há alterações não salvas no editor visual. Descartar?')) return false;
  endEdit();
  return true;
}

/** Descarta o desenho manual e volta ao layout automático (a partir do código) */
async function dropVisual(ask = true) {
  if (!manualVisual()) return;
  if (ask && !confirm('Voltar ao layout automático? O desenho feito à mão no editor visual será descartado.')) return;
  delete state.current.visual;
  state.current.visualAuto = false;
  updateItem(state.current.id, { visual: null, visualAuto: false });
  await renderDiagram(true);
  toast('Layout automático restaurado.');
}

function setTab(tab, silent) {
  state.tab = tab;
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
  $('#visualPane').hidden = tab !== 'visual';
  $('#codePane').hidden = tab !== 'code';
  $('#analysisPane').hidden = tab !== 'analysis';
  $('#zoomCtl').hidden = tab !== 'visual';
  $('#levelSeg').hidden = tab === 'analysis';
  if (tab === 'code') fillEditor();
  if (tab === 'analysis') renderAnalysis();
  if (tab === 'visual') { applyRouting(); if (!silent) requestAnimationFrame(fit); }
}

function fillEditor() {
  const ed = $('#codeEditor');
  const resumido = prefs.level === 'resumido' && !manualVisual();
  ed.value = manualVisual() ? state.view.full : levelCode();
  ed.readOnly = resumido;
  $('#codeHint').textContent = manualVisual()
    ? 'Estrutura do desenho editado à mão. Alterar o código descarta o desenho manual e volta ao layout automático.'
    : resumido
    ? 'Nível Resumido (somente leitura) — mude para Completo para editar.'
    : 'Edite o código — o fluxograma é atualizado automaticamente.';
  $('#codeStatus').textContent = '';
}

async function setLevel(level) {
  if (manualVisual()) return toast('Este fluxograma foi editado à mão: os níveis valem só para o layout automático.', 4500);
  if (prefs.level === level) return;
  prefs.level = level; savePrefs();
  $$('#levelSeg button').forEach((b) => b.classList.toggle('active', b.dataset.level === level));
  if (level === 'resumido' && !state.view.merged) toast('Este fluxograma não tem sequências lineares para resumir — os dois níveis são iguais.');
  if (state.tab === 'code') fillEditor();
  await renderDiagram(true);
}

// ================================================================ render + zoom/pan
async function renderDiagram(refit) {
  const model = state.forceFull ? null : displayModel();
  const manual = !!model;
  $('#visualNote').hidden = !manualVisual();
  $('#levelSeg').classList.toggle('disabled', manualVisual());
  if (manual) {
    ++state.renderSeq;
    const mark = state.aiPreview?.showing ? { nodes: new Set(state.aiPreview.marked || []), edges: new Set() } : undefined;
    $('#diagram').innerHTML = renderSVG(model, { labelBorder: editorDefaults().labelBorder, mark });
    const el = $('#diagram svg');
    el.dataset.routed = '1';
    sizeDiagram();
    if (refit) requestAnimationFrame(fit);
    return;
  }
  const mermaid = await loadMermaid();
  const code = styledCode(levelCode());
  const seq = ++state.renderSeq;
  try {
    const { svg } = await mermaid.render('mmd' + seq, code);
    if (seq !== state.renderSeq) return;
    $('#diagram').innerHTML = svg;
    const el = $('#diagram svg');
    el.removeAttribute('width'); el.removeAttribute('height');
    el.removeAttribute('style');
    el.dataset.code = code;
    decorateSvg(el);
    sizeDiagram();
    applyRouting();
  } catch (e) {
    document.getElementById('dmmd' + seq)?.remove();
    if (seq === state.renderSeq) $('#diagram').innerHTML = `<div class="err">Erro de sintaxe no Mermaid:\n\n${esc(e?.message || e)}</div>`;
  }
  if (refit) requestAnimationFrame(fit);
}
/** Saídas laterais nos losangos (precisa do SVG visível para medir) */
function applyRouting(svgEl = $('#diagram svg'), code = svgEl?.dataset.code) {
  if (!svgEl || svgEl.dataset.routed === '1' || !code) return;
  if (!svgEl.getBoundingClientRect().width) return; // aba oculta: roteia quando ficar visível
  const g = parseFlowchart(code);
  const decisions = new Set([...g.nodes.values()].filter((n) => n.kind === 'decision').map((n) => n.id));
  try { beautifyFlowchart(svgEl, new Set(g.nodes.keys()), decisions, g.direction); }
  catch (e) { console.warn('Roteamento lateral ignorado:', e); }
  svgEl.dataset.routed = '1';
  if (svgEl.closest('#diagram')) sizeDiagram();
}

/* ---- zoom com barras de rolagem: o SVG é redimensionado e a área do desenho rola normalmente ---- */
function sizeDiagram() {
  const el = $('#diagram svg');
  const vb = el?.viewBox?.baseVal;
  if (!vb?.width) return;
  el.removeAttribute('width'); el.removeAttribute('height');
  el.style.width = (vb.width * state.zoom).toFixed(1) + 'px';
  el.style.height = (vb.height * state.zoom).toFixed(1) + 'px';
  $('#zoomLabel').textContent = Math.round(state.zoom * 100) + '%';
}
function fit() {
  const el = $('#diagram svg');
  const canvas = $('#canvas');
  const vb = el?.viewBox?.baseVal;
  if (!vb?.width || !canvas.clientWidth) return;
  const pad = 64;
  const cw = canvas.clientWidth - pad, ch = canvas.clientHeight - pad;
  let z = Math.min(cw / vb.width, ch / vb.height, 1);
  if (z < 0.6) z = Math.min(cw / vb.width, 0.9); // diagramas muito altos: legibilidade primeiro, com rolagem
  state.zoom = Math.max(0.1, z);
  sizeDiagram();
  canvas.scrollTo({ left: 0, top: 0 });
}
function zoomBy(f, cx, cy) {
  const canvas = $('#canvas');
  cx ??= canvas.clientWidth / 2; cy ??= canvas.clientHeight / 2;
  const nz = Math.min(5, Math.max(0.1, state.zoom * f));
  const ratio = nz / state.zoom;
  // mantém o ponto sob o cursor no mesmo lugar
  const px = canvas.scrollLeft + cx, py = canvas.scrollTop + cy;
  state.zoom = nz;
  sizeDiagram();
  canvas.scrollLeft = px * ratio - cx;
  canvas.scrollTop = py * ratio - cy;
}
function setupCanvas() {
  const canvas = $('#canvas');
  // roda do mouse rola normalmente; Ctrl + roda faz zoom
  canvas.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  // arrastar com o mouse continua disponível (exceto sobre as barras de rolagem)
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.pointerType === 'touch') return;
    const r = canvas.getBoundingClientRect();
    if (e.clientX - r.left >= canvas.clientWidth || e.clientY - r.top >= canvas.clientHeight) return;
    drag = { x: e.clientX, y: e.clientY, sl: canvas.scrollLeft, st: canvas.scrollTop, node: e.target.closest?.('g.vn[data-id], g.node[id^="flowchart-"]') || null };
    canvas.classList.add('grabbing'); canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    canvas.scrollLeft = drag.sl - (e.clientX - drag.x);
    canvas.scrollTop = drag.st - (e.clientY - drag.y);
  });
  const end = (e) => {
    // clique (sem arrastar) num elemento com o Assistente aberto = "Editar com IA" só aquele elemento
    if (drag?.node && e?.type === 'pointerup' && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) aiPickNode(drag.node);
    drag = null; canvas.classList.remove('grabbing');
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('dblclick', () => fit());
  $('#zoomIn').onclick = () => zoomBy(1.2);
  $('#zoomOut').onclick = () => zoomBy(1 / 1.2);
  $('#zoomFit').onclick = fit;
  window.addEventListener('resize', () => !$('#resultView').hidden && state.tab === 'visual' && fit());
}

// ================================================================ editor
let editTimer;
function onCodeEdit() {
  if (prefs.level === 'resumido' && !manualVisual()) return;
  clearTimeout(editTimer);
  $('#codeStatus').textContent = 'Verificando…';
  $('#codeStatus').className = 'status';
  editTimer = setTimeout(async () => {
    const code = $('#codeEditor').value;
    const ok = await isValid(await loadMermaid(), code);
    $('#codeStatus').textContent = ok.valid ? '✓ Sintaxe válida — salvo' : '✗ ' + ok.error.split('\n')[0].slice(0, 90);
    $('#codeStatus').className = 'status ' + (ok.valid ? 'ok' : 'bad');
    if (ok.valid && state.current) {
      state.current.code = code;
      if (manualVisual()) { delete state.current.visual; toast('O código foi alterado: o desenho manual deu lugar ao layout automático.', 5000); }
      updateItem(state.current.id, { code, visual: state.current.visual || null });
      state.view = computeView(code);
      renderHeader();
      renderDiagram(false);
    }
  }, 600);
}

// ================================================================ aba Análise
/** problemas de validação do servidor + checagem visual do desenho atual (sobreposição e setas atravessando blocos) */
function allIssues(item) {
  const list = [...(item.issues || [])];
  try { list.push(...visualIssues(displayModel())); } catch (e) { console.warn(e); }
  return list;
}
function visualIssues(model) {
  const out = [];
  if (!model?.nodes) return out;
  const boxes = model.nodes.filter((n) => n.shape !== 'container' && !n.band);
  const hit = (a, b, pad = 2) => a.x < b.x + b.w - pad && b.x < a.x + a.w - pad && a.y < b.y + b.h - pad && b.y < a.y + a.h - pad;
  let overl = 0;
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (hit(boxes[i], boxes[j])) overl++;
  if (overl) out.push({ level: 'erro', message: `${overl} par(es) de caixas sobrepostas no desenho.` });
  let through = 0;
  for (const e of model.edges || []) {
    let pts; try { pts = routeEdge(model, e); } catch { continue; }
    if (!pts || pts.length < 2) continue;
    for (const n of boxes) {
      if (n.id === e.from || n.id === e.to) continue;
      const inside = pts.some((p, k) => k > 0 && segHits(pts[k - 1], p, n));
      if (inside) { through++; break; }
    }
  }
  if (through) out.push({ level: 'aviso', message: `${through} seta(s) passam por cima de outra caixa no desenho automático.` });
  return out;
}
function segHits(a, b, n) {
  const m = 3, x1 = Math.min(a[0], b[0]), x2 = Math.max(a[0], b[0]), y1 = Math.min(a[1], b[1]), y2 = Math.max(a[1], b[1]);
  return x2 > n.x + m && x1 < n.x + n.w - m && y2 > n.y + m && y1 < n.y + n.h - m;
}
function validationList(item) {
  const issues = allIssues(item);
  if (!issues.length) return '<ul class="checks"><li class="ok"><span class="ic">✓</span><span>Nenhum problema encontrado: estrutura completa, decisões com saídas identificadas e desenho sem sobreposições.</span><span class="pen"></span></li></ul>';
  const icon = { erro: '!', aviso: '?', 'interpretação': 'i', corrigido: '✓', 'observação': '•' };
  const cls = { erro: 'bad', aviso: 'warn', 'interpretação': 'info', corrigido: 'ok', 'observação': 'info' };
  const name = { erro: 'Erro', aviso: 'Atenção', 'interpretação': 'Interpretação', corrigido: 'Corrigido automaticamente', 'observação': 'Observação do documento' };
  const order = ['erro', 'aviso', 'interpretação', 'corrigido', 'observação'];
  return `<ul class="checks issues">${issues.sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level)).map((i) =>
    `<li class="${cls[i.level] || 'info'}"><span class="ic">${icon[i.level] || 'i'}</span><span><small>${esc(name[i.level] || i.level)}</small>${esc(i.message)}</span><span class="pen"></span></li>`).join('')}</ul>`;
}

function renderAnalysis() {
  const item = state.current, a = state.view.analysis;
  const ringColor = { great: '#1e9a73', good: '#2f7fc1', fair: '#e0a106', poor: '#c0392b' }[a.tone];
  const src = { pdf: 'PDF local', text: 'Arquivo de texto', url: 'PDF por link', web: 'Página web' }[item.sourceType] || 'Documento';
  const engine = item.provider === 'regras' ? 'Regras (sem IA, local)' : `${MODE_NAMES[item.provider]} · ${item.model || ''}`;
  const diamond = '<svg viewBox="0 0 24 24"><path d="M12 2.5 21.5 12 12 21.5 2.5 12z"/></svg>';

  $('#analysisPane').innerHTML = `
    <div class="a-card">
      <h3>Qualidade do fluxograma</h3>
      <p>Verificações automáticas de estrutura e legibilidade.</p>
      <div class="score-row">
        <div class="ring" style="--p:${a.score};--c:${ringColor}"><strong>${a.score}</strong></div>
        <div>
          <b style="font-size:20px">${esc(a.grade)}</b>
          <p class="muted" style="margin:6px 0 0;font-size:14px;line-height:1.5">
            ${a.checks.filter((c) => c.ok).length} de ${a.checks.length} verificações aprovadas.<br>
            ${plural(a.edges, 'conexão', 'conexões')} · ${plural(a.loops, 'retorno', 'retornos')} · ${plural(a.errors, 'tratamento de erro', 'tratamentos de erro')}
          </p>
        </div>
      </div>
      <ul class="checks" style="margin-top:16px">
        ${a.checks.map((c) => `<li class="${c.ok ? 'ok' : 'bad'}"><span class="ic">${c.ok ? '✓' : '!'}</span>
          <span>${esc(c.label)}${c.detail ? `<small>${esc(c.detail)}</small>` : ''}</span>
          <span class="pen">${c.penalty ? '−' + c.penalty : ''}</span></li>`).join('')}
      </ul>
    </div>
    <div class="a-card wide">
      <h3>Validação do diagrama</h3>
      <p>${item.goal ? `<b>Objetivo identificado:</b> ${esc(item.goal)}<br>` : ''}${item.auto ? `<b>Layout escolhido automaticamente:</b> ${esc(typeFull(item))}${item.autoReason ? ` — ${esc(item.autoReason)}` : ''}.<br>` : ''}Revisão lógica e estrutural feita antes de exibir (início e fim, continuidade, decisões, laços, duplicidades, omissões e sobreposições).</p>
      ${validationList(item)}
    </div>
    <div class="a-card">
      <h3>Decisões mapeadas</h3>
      <p>${a.decisions ? `${plural(a.decisions, 'ponto de decisão identificado', 'pontos de decisão identificados')} no documento.` : 'Nenhuma decisão encontrada — o processo é sequencial.'}</p>
      <ul class="decisions">
        ${a.decisionList.map((d) => `<li><div class="q">${diamond}<span>${esc(d.question)}</span></div>
          <div class="br">${d.branches.map((b) => `<span><b>${esc(b.label)}</b> → ${esc(b.to.slice(0, 60))}</span>`).join('')}</div></li>`).join('')}
      </ul>
    </div>
    ${itemType(item) === 'raias' ? lanesCard(item) : ''}
    <div class="a-card wide">
      <h3>Sobre o documento</h3>
      <p>Informações da geração.</p>
      <dl class="kv">
        <dt>Origem</dt><dd>${esc(src)} — ${esc(item.sourceName || '')}</dd>
        <dt>Páginas</dt><dd>${item.pages ?? '—'}</dd>
        <dt>Palavras lidas</dt><dd>${item.words ? item.words.toLocaleString('pt-BR') : '—'}</dd>
        <dt>Motor</dt><dd>${esc(engine)}</dd>
        <dt>Versão do gerador</dt><dd>${item.engine ? `${esc(item.engine.app)} · esquema ${item.engine.schema} · motor <code>${esc(item.engine.build)}</code>${item.engine.dir ? `<br><span class="muted">pasta: ${esc(item.engine.dir)}</span>` : ''}` : 'anterior à 4.1.0'}</dd>
        <dt>Prompt</dt><dd>${esc(item.engine?.prompt || (item.provider === 'regras' ? 'nenhum (modo Regras)' : '—'))}</dd>
        <dt>Gerador</dt><dd class="muted">${esc(item.engine?.generator || '—')}</dd>
        ${item.warning ? `<dt>Observação</dt><dd class="muted">${esc(item.warning)}</dd>` : ''}
        <dt>Tempo de geração</dt><dd>${item.durationMs ? (item.durationMs / 1000).toFixed(1).replace('.', ',') + ' s' : '—'}</dd>
        <dt>Nível resumido</dt><dd>${state.view.merged ? `${plural(state.view.merged, 'etapa agrupada', 'etapas agrupadas')} em sequências lineares` : 'igual ao completo'}</dd>
        <dt>Criado em</dt><dd>${new Date(item.createdAt).toLocaleString('pt-BR')}</dd>
      </dl>
      <div class="a-actions">
        <button class="btn-outline sm" id="btnRegen">↻ Gerar novamente (ignora histórico e cache)</button>
        ${item.provider === 'regras' ? '<button class="btn-outline sm" data-open-settings>Conectar uma IA</button>' : ''}
      </div>
    </div>`;
  $('#btnRegen').onclick = () => reanalyze(item);
  if (itemType(item) === 'raias') bindLanesCard(item);
}

// ---------------------------------------------------------------- Funcional: responsáveis (raias)
const GENERIC_LANE = 'Responsável não especificado';
function lanesCard(item) {
  const info = laneInfo(item.code);
  if (!info.lanes.length) {
    // sem raias: o documento não identifica responsáveis suficientes (ou só um). A validação continua visível e o
    // usuário pode dizer quem faz cada atividade para criar as raias.
    if (!info.free.length) return functionalChecksHtml(item) ? `<div class="a-card wide" id="lanesCard">${functionalChecksHtml(item)}</div>` : '';
    return `<div class="a-card wide" id="lanesCard" data-free="1">
      <h3>Responsáveis</h3>
      <p>O fluxo está organizado só pelas etapas, sem raias: o documento não identifica responsáveis suficientes para dividir as atividades (nada foi inventado).
        Se você sabe quem executa cada atividade, informe abaixo para criar as raias.</p>
      <details class="lane-acts"><summary>Atividades e responsáveis (${info.free.length})</summary>
        <table>${info.free.map((a) => `<tr><td>${esc(a.label)}</td><td><input class="new-lane" data-new="${esc(a.id)}" placeholder="Quem executa" maxlength="60" list="laneNames"></td></tr>`).join('')}</table>
        <datalist id="laneNames"></datalist>
      </details>
      <div class="a-actions"><button class="btn-outline sm" id="btnLanes">Criar raias</button></div>
      ${functionalChecksHtml(item)}
    </div>`;
  }
  const generic = info.lanes.some((l) => l.title === GENERIC_LANE);
  const acts = info.lanes.flatMap((l) => l.nodes.filter((n) => !/^(INICIO|FIM\w*)$/.test(n.id) && !/^N\d/.test(n.id)).map((n) => ({ ...n, lane: l.id })));
  const opts = (sel) => info.lanes.map((l) => `<option value="${esc(l.id)}"${l.id === sel ? ' selected' : ''}>${esc(l.title)}</option>`).join('') + '<option value="novo">+ Nova raia…</option>';
  return `<div class="a-card wide" id="lanesCard">
      <h3>Responsáveis (raias)</h3>
      <p>${plural(info.lanes.length, 'raia', 'raias')} · ${plural(info.handoffs.length, 'transferência de responsabilidade', 'transferências de responsabilidade')}${info.stages.length ? ` · ${plural(info.stages.length, 'etapa', 'etapas')} (faixas)` : ''}.
        ${generic ? '<br><b>O documento não diz quem executa algumas atividades.</b> Nada foi inventado: elas estão em “' + GENERIC_LANE + '”. Dê um nome à raia ou mova as atividades para os responsáveis certos.'
          : info.lanes.length === 1 ? '<br>Só um responsável foi identificado. Se outras pessoas ou áreas participam, mova as atividades para uma nova raia.' : ''}</p>
      <div class="lane-names">${info.lanes.map((l) => `<label>Raia <input data-lane="${esc(l.id)}" value="${esc(l.title)}" maxlength="60"></label>`).join('')}</div>
      <details class="lane-acts"${generic || info.lanes.length === 1 ? ' open' : ''}><summary>Atividades e responsáveis (${acts.length})</summary>
        <table>${acts.map((a) => `<tr><td>${esc(a.label)}</td><td><select data-act="${esc(a.id)}">${opts(a.lane)}</select>
          <input class="new-lane" data-new="${esc(a.id)}" placeholder="Nome da nova raia" hidden maxlength="60"></td></tr>`).join('')}</table>
      </details>
      <div class="a-actions"><button class="btn-outline sm" id="btnLanes">Aplicar responsáveis</button></div>
      ${functionalChecksHtml(item)}
    </div>`;
}
// validação do Funcional (14 verificações feitas no servidor) e como cada informação do documento foi tratada
function functionalChecksHtml(item) {
  const f = item.functional;
  if (!f?.checks?.length) return '';
  const count = (f.content || []).reduce((m, c) => ((m[c] = (m[c] || 0) + 1), m), {});
  const asNotes = (count['recomendação'] || 0) + (count['observação'] || 0) + (count['resultado'] || 0);
  const parts = [
    count['obrigatória'] ? plural(count['obrigatória'], 'atividade', 'atividades') : '',
    count['entrada/saída'] ? plural(count['entrada/saída'], 'entrada/saída de informação', 'entradas/saídas de informação') : '',
    count['opcional'] ? plural(count['opcional'], 'atividade opcional (escolha)', 'atividades opcionais (escolha)') : '',
    (count['condicional'] || 0) + (count['decisão'] || 0) ? plural((count['condicional'] || 0) + (count['decisão'] || 0), 'condição/decisão', 'condições/decisões') : '',
    asNotes ? plural(asNotes, 'recomendação/observação virou nota', 'recomendações/observações viraram notas') : '',
    count['pré-requisito'] ? plural(count['pré-requisito'], 'pré-requisito', 'pré-requisitos') : '',
    count['explicativa'] ? plural(count['explicativa'], 'frase explicativa fora do fluxo', 'frases explicativas fora do fluxo') : '',
  ].filter(Boolean);
  return `<details class="lane-acts f-checks"${f.checks.some((c) => !c.ok) || (f.prerender || []).some((c) => !c.ok) ? ' open' : ''}><summary>Validação do Funcional (${f.checks.filter((c) => c.ok).length}/${f.checks.length})</summary>
      ${parts.length ? `<p class="muted" style="margin:6px 0 10px;font-size:13px">Documento classificado: ${esc(parts.join(' · '))}.</p>` : ''}
      <ul class="checks">${f.checks.map((c) => `<li class="${c.ok ? 'ok' : 'bad'}"><span class="ic">${c.ok ? '✓' : '!'}</span><span>${esc(c.label)}${c.detail ? `<small>${esc(c.detail)}</small>` : ''}</span><span class="pen"></span></li>`).join('')}</ul>
      ${(f.prerender || []).length ? `<p style="margin:12px 0 4px;font-weight:600;font-size:13px">Validação antes de desenhar (${f.prerender.filter((c) => c.ok).length}/${f.prerender.length})</p>
      <ul class="checks">${f.prerender.map((c) => `<li class="${c.ok ? 'ok' : 'bad'}"><span class="ic">${c.ok ? '✓' : '!'}</span><span>${esc(c.label)}${c.fixed ? '<small>corrigido automaticamente</small>' : c.detail ? `<small>${esc(c.detail)}</small>` : ''}</span><span class="pen"></span></li>`).join('')}</ul>` : ''}
      ${coverageHtml(f.coverage)}
      ${(f.decisions || []).length ? `<p style="margin:12px 0 4px;font-weight:600;font-size:13px">Decisões interpretadas</p>
      <ul class="dec-sem" style="margin:0;padding-left:18px;font-size:13px;line-height:1.5">${f.decisions.map((d) => `<li><b>${esc(d.label)}</b> <span class="muted">(${esc(d.kind === 'automatizada' ? 'decisão automática' : d.kind === 'humana' ? 'decisão humana' : 'decisão')}${d.lane ? ' · ' + esc(d.lane) : ''})</span><br>${d.outcomes.map((o) => `${esc(o.answer || '—')} = ${esc(o.kind)} → ${esc(o.to)}`).join(' · ')}</li>`).join('')}</ul>` : ''}
    </details>`;
}
// conferência de cobertura: cada instrução do documento no fluxo, na análise ou descartada — sempre com o motivo
function coverageHtml(cov) {
  if (!cov?.items?.length) return '';
  const c = cov.counts || {};
  const out = cov.items.filter((i) => i.where !== 'fluxo');
  const label = { 'análise': 'Na análise', descartado: 'Descartada', ausente: 'Fora do fluxo' };
  return `<p style="margin:12px 0 4px;font-weight:600;font-size:13px">Cobertura do documento</p>
      <p class="muted" style="margin:0 0 6px;font-size:13px">${cov.items.length} instruções lidas: ${c.fluxo || 0} no fluxograma${c['análise'] ? ` · ${c['análise']} na análise` : ''}${c.descartado ? ` · ${c.descartado} descartada(s) com motivo` : ''}${c.ausente ? ` · <b>${c.ausente} fora do fluxo (registradas nos avisos)</b>` : ''}.</p>
      ${out.length ? `<ul class="cov-list" style="margin:0;padding-left:18px;font-size:13px;line-height:1.5">${out.map((i) => `<li><b>${esc(label[i.where] || i.where)}:</b> ${esc(i.text)} <span class="muted">— ${esc(i.reason)}</span></li>`).join('')}</ul>` : ''}`;
}
function bindLanesCard(item) {
  const card = $('#lanesCard');
  if (!card) return;
  if (card.dataset.free) {
    const btn = $('#btnLanes');
    if (!btn) return;
    // nomes já digitados viram sugestões para as outras atividades
    const names = () => [...new Set([...card.querySelectorAll('input[data-new]')].map((i) => i.value.trim()).filter(Boolean))];
    card.querySelectorAll('input[data-new]').forEach((i) => { i.oninput = () => { $('#laneNames').innerHTML = names().map((n) => `<option value="${esc(n)}">`).join(''); }; });
    btn.onclick = async () => {
      const move = {};
      const inputs = [...card.querySelectorAll('input[data-new]')];
      inputs.forEach((i) => { if (i.value.trim()) move[i.dataset.new] = 'novo:' + i.value.trim(); });
      const missing = inputs.filter((i) => !i.value.trim()).length;
      if (missing) { toast(`Informe quem executa todas as atividades (${missing} sem responsável).`, 4500); return; }
      const code = applyLaneEdits(item.code, { move });
      if (code === item.code) { toast('Não foi possível criar as raias.'); return; }
      Object.assign(item, { code, visual: null });
      updateItem(item.id, { code, visual: null });
      await openItem(item);
      setTab('analysis');
      toast('Raias criadas.');
    };
    return;
  }
  card.querySelectorAll('select[data-act]').forEach((sel) => { sel.onchange = () => { card.querySelector(`input[data-new="${sel.dataset.act}"]`).hidden = sel.value !== 'novo'; }; });
  $('#btnLanes').onclick = async () => {
    const info = laneInfo(item.code);
    const rename = {}, move = {};
    card.querySelectorAll('input[data-lane]').forEach((i) => { const l = info.lanes.find((x) => x.id === i.dataset.lane); if (l && i.value.trim() && i.value.trim() !== l.title) rename[l.id] = i.value.trim(); });
    card.querySelectorAll('select[data-act]').forEach((sel) => {
      const from = info.lanes.find((l) => l.nodes.some((n) => n.id === sel.dataset.act))?.id;
      if (sel.value === 'novo') { const nm = card.querySelector(`input[data-new="${sel.dataset.act}"]`).value.trim(); if (nm) move[sel.dataset.act] = 'novo:' + nm; }
      else if (sel.value !== from) move[sel.dataset.act] = sel.value;
    });
    if (!Object.keys(rename).length && !Object.keys(move).length) { toast('Nada mudou nas raias.'); return; }
    const code = applyLaneEdits(item.code, { rename, move });
    Object.assign(item, { code, visual: null });
    updateItem(item.id, { code, visual: null });
    await openItem(item);
    setTab('analysis');
    toast('Responsáveis atualizados.');
  };
}

/** "Gerar novamente" (compatibilidade): é a nova análise do documento */
const regenerate = () => reanalyze(state.current);

// ================================================================ exportação
function svgString(el) {
  const clone = el.cloneNode(true);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.removeAttribute('style');
  const vb = el.viewBox.baseVal;
  if (vb?.width) { clone.setAttribute('width', vb.width); clone.setAttribute('height', vb.height); }
  return new XMLSerializer().serializeToString(clone);
}

async function exportAs(kind) {
  const item = state.current;
  if (!item) return;
  const model = displayModel();
  const manual = !!model;
  const name = slug(item.title) + (manualVisual() ? '-editado' : prefs.level === 'resumido' ? '-resumido' : '');
  const code = styledCode(manual ? item.code : levelCode());
  const svgEl = $('#diagram svg');
  // desenho editado à mão: exporta exatamente o que está na tela (mesmo modelo, fundo branco)
  const manualSvg = () => renderSVG(model, { labelBorder: editorDefaults().labelBorder, background: '#ffffff' });
  try {
    if (kind === 'mmd') return download(name + '.mmd', code, 'text/plain');
    if (!svgEl) throw new Error('o fluxograma ainda não foi desenhado');
    if (kind === 'svg') return download(name + '.svg', manual ? manualSvg() : svgString(svgEl), 'image/svg+xml');
    if (kind === 'html') {
      const a = state.view.analysis;
      const html = `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(item.title)}</title>
<style>
body{margin:0;font-family:"Segoe UI",system-ui,Arial,sans-serif;background:#f6f9fb;color:#14213b}
header{padding:28px 40px;background:#fff;border-bottom:1px solid #dde6ed}
.eb{font-size:12px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#1d7187;margin:0 0 8px}
h1{margin:0;font:400 34px/1.15 Georgia,serif}
.sub{margin:8px 0 0;color:#637387}
.chips{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}.chips span{background:#e8f4f6;color:#17687f;border-radius:999px;padding:4px 12px;font-size:13px;font-weight:600}
.wrap{padding:32px 40px;overflow:auto}.card{background:#fff;border:1px solid #dde6ed;border-radius:18px;padding:28px;display:inline-block;min-width:calc(100% - 60px);text-align:center}
.card svg{max-width:100%;height:auto}
details{margin:0 40px 40px;font-size:14px}pre{background:#fff;border:1px solid #dde6ed;border-radius:12px;padding:16px;overflow:auto}
@media print{details{display:none}.wrap{padding:0}.card{border:0}}
</style></head><body>
<header><p class="eb">Fluxograma</p><h1>${esc(item.title)}</h1>
<p class="sub">${esc(a.flowType)} · gerado em ${new Date().toLocaleString('pt-BR')}</p>
<div class="chips"><span>${plural(a.elements, 'elemento', 'elementos')}</span><span>${plural(a.decisions, 'decisão', 'decisões')}</span><span>Qualidade ${a.score} · ${esc(a.grade)}</span><span>${manualVisual() ? 'Editado à mão' : TYPES[itemType(item)].name + ' · nível ' + prefs.level}</span></div></header>
<div class="wrap"><div class="card">${manual ? manualSvg() : svgString(svgEl)}</div></div>
<details><summary>Código Mermaid</summary><pre>${esc(code)}</pre></details>
</body></html>`;
      return download(name + '.html', html, 'text/html');
    }
    if (kind === 'png' && manual) {
      const holder = document.createElement('div');
      holder.innerHTML = manualSvg();
      const el = holder.querySelector('svg');
      const vb = el.viewBox.baseVal;
      const scale = 2;
      const img = new Image();
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(manualSvg());
      await img.decode();
      const c = document.createElement('canvas');
      c.width = Math.ceil(vb.width * scale); c.height = Math.ceil(vb.height * scale);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      return c.toBlob((b) => download(name + '.png', b), 'image/png');
    }
    if (kind === 'png') {
      // rótulos sem HTML para o canvas não ficar "contaminado"
      const mermaid = await loadMermaid();
      const { svg } = await mermaid.render('png' + Date.now(), '%%{init: {"flowchart": {"htmlLabels": false}}}%%\n' + code);
      const holder = document.createElement('div');
      holder.style.cssText = 'position:fixed;left:-100000px;top:0;';
      holder.innerHTML = svg;
      document.body.appendChild(holder);
      const el = holder.querySelector('svg');
      decorateSvg(el);
      const vb0 = el.viewBox.baseVal;
      el.setAttribute('width', vb0.width); el.setAttribute('height', vb0.height);
      el.style.cssText = 'max-width:none;width:auto;height:auto';
      applyRouting(el, code);
      holder.remove();
      const vb = el.viewBox.baseVal;
      const scale = 2, pad = 40;
      const img = new Image();
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(el));
      await img.decode();
      const c = document.createElement('canvas');
      c.width = Math.ceil(vb.width * scale) + pad * 2; c.height = Math.ceil(vb.height * scale) + pad * 2;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, pad, pad, vb.width * scale, vb.height * scale);
      c.toBlob((b) => download(name + '.png', b), 'image/png');
    }
  } catch (e) {
    toast('⚠️ Falha ao exportar: ' + e.message, 5000);
  }
}

// ================================================================ histórico (localStorage)
const loadHistory = () => safeJSON(localStorage.getItem(STORE_KEY), []);
function saveHistory(list) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(list)); }
  catch { toast('O armazenamento do navegador está cheio — exclua fluxogramas antigos.'); }
}
function saveItem(item) { const l = loadHistory(); l.unshift(item); saveHistory(l); }
function updateItem(id, patch) {
  const l = loadHistory();
  const i = l.findIndex((x) => x.id === id);
  if (i >= 0) { Object.assign(l[i], patch); saveHistory(l); }
}
function deleteItem(id) {
  saveHistory(loadHistory().filter((x) => x.id !== id));
  if (state.current?.id === id) showHome();
  renderHistory();
}

const ICONS = {
  pin: '<svg viewBox="0 0 24 24"><path d="M12 17v4.5M8.5 3h7l-1 6.2 3.5 3.3V15H6v-2.5l3.5-3.3z"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  del: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13M10 11v6M14 11v6"/></svg>',
  clock: '<svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/></svg>',
};
const SOURCE_LABEL = { pdf: 'PDF local', url: 'PDF por link', web: 'Página web', text: 'Texto' };

function renderHistory() {
  const q = $('#search').value.trim().toLowerCase();
  const all = loadHistory();
  const list = all.filter((x) => !q || x.title.toLowerCase().includes(q) || (x.code || '').toLowerCase().includes(q));
  $('#historyCount').textContent = q
    ? `${plural(list.length, 'resultado', 'resultados')} para "${$('#search').value.trim()}"`
    : plural(all.length, 'fluxograma salvo', 'fluxogramas salvos');
  const box = $('#historyList');
  box.innerHTML = '';
  if (!list.length) {
    box.innerHTML = `<div class="h-empty">${all.length ? 'Nenhum fluxograma encontrado.' : 'Os fluxogramas gerados aparecem aqui.<br>Envie um PDF para começar.'}</div>`;
    return;
  }
  const groups = [
    ['Fixados', ICONS.pin, list.filter((x) => x.pinned)],
    ['Recentes', ICONS.clock, list.filter((x) => !x.pinned)],
  ];
  for (const [label, icon, items] of groups) {
    if (!items.length) continue;
    const h = document.createElement('div');
    h.className = 'h-group';
    h.innerHTML = icon + label;
    box.appendChild(h);
    for (const it of items) box.appendChild(historyRow(it));
  }
}

function historyRow(it) {
  const row = document.createElement('div');
  row.className = 'h-item' + (it.pinned ? ' pinned' : '') + (state.current?.id === it.id ? ' active' : '');
  row.innerHTML = `
    <button class="h-main" title="${esc(it.title)}">
      <span class="h-title">${esc(it.title)}<span class="h-type">${esc(TYPES[itemType(it)].name)}</span></span>
      <span class="h-meta">${esc(SOURCE_LABEL[it.sourceType] || 'PDF local')} · ${fmtDate(it.createdAt)} · ${it.engine?.app ? 'v' + esc(it.engine.app) : '<b title="Gerado por uma versão antiga do gerador: será reanalisado ao abrir (ou envie o PDF de novo)">versão antiga</b>'}</span>
    </button>
    <span class="h-actions">
      <button class="pin" title="${it.pinned ? 'Desafixar' : 'Fixar'}" aria-label="${it.pinned ? 'Desafixar' : 'Fixar'}">${ICONS.pin}</button>
      <button class="ren" title="Renomear" aria-label="Renomear">${ICONS.edit}</button>
      <button class="del" title="Excluir" aria-label="Excluir">${ICONS.del}</button>
    </span>`;
  $('.h-main', row).onclick = () => { const x = loadHistory().find((y) => y.id === it.id); if (x) { closeSidebar(); openItem(x); } };
  $('.pin', row).onclick = () => {
    updateItem(it.id, { pinned: !it.pinned });
    if (state.current?.id === it.id) state.current.pinned = !it.pinned;
    toast(it.pinned ? 'Fluxograma desafixado.' : '📌 Fluxograma fixado no topo.');
    renderHistory();
  };
  $('.ren', row).onclick = () => startRename(row, it);
  $('.del', row).onclick = () => confirmDelete(row, it);
  return row;
}

function confirmDelete(row, it) {
  row.innerHTML = `<div class="h-confirm"><span>Excluir “${esc(it.title)}”?</span>
    <button class="no" type="button">Cancelar</button><button class="yes" type="button">Excluir</button></div>`;
  $('.no', row).onclick = renderHistory;
  $('.yes', row).onclick = () => { deleteItem(it.id); toast('Fluxograma excluído.'); };
  $('.yes', row).focus();
}

function startRename(row, it) {
  const input = document.createElement('input');
  input.value = it.title;
  input.setAttribute('aria-label', 'Novo nome');
  row.replaceChildren(input);
  input.focus(); input.select();
  let done = false;
  const commit = (save) => {
    if (done) return; done = true;
    const v = input.value.trim();
    if (save && v && v !== it.title) {
      updateItem(it.id, { title: v });
      if (state.current?.id === it.id) { state.current.title = v; $('#resultTitle').textContent = v; }
    }
    renderHistory();
  };
  input.onkeydown = (e) => { if (e.key === 'Enter') commit(true); if (e.key === 'Escape') commit(false); };
  input.onblur = () => commit(true);
}

function setupTitleRename() {
  const el = $('#resultTitle');
  el.onclick = () => {
    if (el.isContentEditable) return;
    el.contentEditable = 'true'; el.focus();
    document.getSelection().selectAllChildren(el);
  };
  el.onblur = () => {
    el.contentEditable = 'false';
    const v = el.textContent.trim();
    if (state.current && v && v !== state.current.title) {
      state.current.title = v; updateItem(state.current.id, { title: v }); renderHistory();
    } else if (state.current) el.textContent = state.current.title;
  };
  el.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); el.blur(); }
    if (e.key === 'Escape') { el.textContent = state.current?.title || ''; el.blur(); }
  };
}

// ================================================================ gaveta
function openSidebar() {
  document.body.classList.add('sidebar-open');
  $('#sidebar').setAttribute('aria-hidden', 'false');
  renderHistory();
  setTimeout(() => $('#search').focus(), 200);
}
function closeSidebar() {
  document.body.classList.remove('sidebar-open');
  $('#sidebar').setAttribute('aria-hidden', 'true');
}

// ================================================================ status e configurações
async function refreshStatus() {
  // o status do motor roda em silêncio: só um pontinho discreto na engrenagem
  const dot = $('#engineDot');
  try {
    const st = await api('/api/status');
    state.status = st;
    dot.className = 'gear-dot ' + (st.provider === 'regras' ? 'idle' : 'ok');
    $('#btnSettings').title = 'Configurações · ' + engineName(st);
    $('#brandSub').textContent = st.local ? 'Processamento local' : 'Servidor local · IA na nuvem';
    $('#step2Label').textContent = st.local ? 'Análise local' : 'Análise com IA';
    const note = $('#privacyNote');
    note.classList.toggle('cloud', !st.local);
    $('#privacyText').textContent = st.local
      ? 'Arquivos locais permanecem no computador.'
      : `O texto extraído é enviado à API (${MODE_NAMES[st.provider]}) para análise.`;
    return st;
  } catch {
    dot.className = 'gear-dot bad';
    $('#btnSettings').title = 'Configurações · servidor local desconectado';
    return null;
  }
}

/** Nome curto do motor em uso */
function engineName(st) {
  if (!st) return 'desconectado';
  return st.provider === 'regras' ? 'Regras (sem IA)' : `${MODE_NAMES[st.provider]} · ${st.model}`;
}

/** Indicador discreto: bolinha colorida + texto curto (detalhes no title) */
function setChip(el, tone, text, title = '') {
  if (!el) return;
  el.className = 'chip ' + tone;
  el.querySelector('span').textContent = text;
  el.title = title;
}

const hasKey = (name) => {
  const v = $('#settingsForm').elements[name]?.value.trim();
  return !!v;
};

async function checkOllama(useForm = false) {
  const chip = $('#ollamaChip');
  setChip(chip, 'wait', 'Verificando…');
  let o;
  try { o = await api('/api/ollama', useForm ? { url: $('#settingsForm').elements.ollamaUrl.value.trim() } : {}); } catch { o = { running: false, models: [] }; }
  state.ollama = o;
  $('#ollamaModels').innerHTML = (o.models || []).map((m) => `<option value="${esc(m)}">`).join('');
  if (!o.running) setChip(chip, 'off', 'Não encontrado', 'O Ollama não respondeu neste endereço.');
  else if (!o.models.length) setChip(chip, 'warn', 'Sem modelos', 'Rode no terminal: ollama pull llama3.1');
  else setChip(chip, 'ok', `Conectado · ${plural(o.models.length, 'modelo', 'modelos')}`, o.models.join(', '));
  renderAutoStatus();
  return o;
}

function renderAutoStatus() {
  const o = state.ollama;
  const row = (tone, name, txt) => `<li class="${tone}"><i></i><b>${name}</b><span>${txt}</span></li>`;
  $('#autoStatus').innerHTML = [
    row(hasKey('anthropicKey') ? 'ok' : 'off', 'Claude', hasKey('anthropicKey') ? 'chave salva' : 'sem chave'),
    row(hasKey('openaiKey') ? 'ok' : 'off', 'OpenAI', hasKey('openaiKey') ? 'chave salva' : 'sem chave'),
    row(!o ? 'wait' : o.running && o.models.length ? 'ok' : 'off', 'Ollama', !o ? 'verificando…' : o.running ? (o.models.length ? plural(o.models.length, 'modelo', 'modelos') : 'sem modelos') : 'não encontrado'),
    row('ok', 'Regras', 'sempre disponível'),
  ].join('');
}

/** Mostra só os campos do provedor escolhido */
function showProvider() {
  const prov = $('#providerSelect').value;
  for (const pnl of $$('#settings .prov-panel')) pnl.hidden = pnl.dataset.prov !== prov;
  for (const chip of $$('#settings [data-key-chip]')) {
    const ok = hasKey(chip.dataset.keyChip);
    setChip(chip, ok ? 'ok' : 'off', ok ? 'Chave informada' : 'Sem chave', ok ? '' : 'Sem chave, o modo Regras é usado.');
  }
  if (prov === 'auto') renderAutoStatus();
  if ((prov === 'ollama' || prov === 'auto') && !state.ollama) checkOllama();
}

async function openSettings() {
  try { state.config = await api('/api/config'); } catch (e) { return toast('⚠️ ' + e.message); }
  const f = $('#settingsForm');
  const c = state.config;
  for (const el of f.elements) {
    if (!el.name) continue;
    el.value = (el.name === 'provider' && c.provider === 'offline') ? 'regras' : (c[el.name] ?? '');
  }
  state.ollama = null;
  for (const d of f.querySelectorAll('details')) d.open = false;
  showProvider();
  $('#settings').showModal();
  const st = await refreshStatus();
  setChip($('#engineChip'), !st ? 'bad' : st.provider === 'regras' ? 'idle' : 'ok', !st ? 'Desconectado' : 'Em uso: ' + engineName(st), st?.label || '');
}

async function saveSettings() {
  const patch = {};
  for (const el of $('#settingsForm').elements) if (el.name) patch[el.name] = el.value.trim();
  try {
    state.config = await api('/api/config', patch);
    applyMermaidTheme();
    if (state.current) await renderDiagram(true);
    const st = await refreshStatus();
    toast('✓ Configurações salvas — ' + (st?.label || ''));
  } catch (e) { toast('⚠️ ' + e.message); }
}

// ================================================================ inicialização
function init() {
  initTypePicker();
  // versão do app (⚙️ Configurações e dica no logotipo): confirma que a versão aberta é a nova
  api('/api/version').then((v) => {
    const txt = `versão ${v.version}${v.build ? ' · ' + v.build.split('-').reverse().join('/') : ''}`;
    $('#appVersion').textContent = txt + (v.engine ? ` · esquema ${v.engine.schema} · motor ${v.engine.build}` : '') + (v.dir ? ` · pasta ${v.dir}` : '');
    $('#verBadge').title = `Versão do gerador em uso · pasta do app: ${v.dir || '?'}`;
    $('#brandHome').title = 'PDF para Fluxograma · ' + txt;
    $('#verBadge').textContent = 'v' + (v.engine?.app || v.version);
    if (v.engine?.testTag) { $('#testTag').textContent = v.engine.testTag; $('#testTag').hidden = false; }
    if (v.engine) {
      state.engine = v.engine;
      console.info(`[Fluxograma] página ${PAGE_VERSION || '?'} (arquivos ${document.querySelector('meta[name="asset-version"]')?.content || '?'}) · gerador ${v.engine.app} · branch ${v.engine.branch} · commit ${v.engine.commit} · esquema ${v.engine.schema} · motor ${v.engine.build}${v.engine.testTag ? ' · identificador ' + v.engine.testTag : ''} · pasta ${v.dir}`);
      // resultados de versões anteriores no histórico: refeitos ao abrir (com texto guardado) ou removíveis em Configurações
      const old = loadHistory().filter((it) => (it.schema || 0) < v.engine.schema);
      if (old.length) console.info(`[Fluxograma] ${old.length} resultado(s) do histórico são de versões anteriores (esquema < ${v.engine.schema}): serão refeitos ao abrir ou podem ser removidos em Configurações.`);
      checkVersions(v.engine);
      if (state.current) staleCheck(state.current);
    }
  }).catch(() => {});
  $('#btnReanalyze').onclick = () => reanalyze(state.current);
  $('#btnSettings').addEventListener('click', loadDiagnostics);
  $('#btnDiagCopy').onclick = async () => { try { await navigator.clipboard.writeText($('#diagBox').textContent); toast('Diagnóstico copiado.'); } catch { toast('Selecione o texto e copie manualmente.'); } };
  $('#btnPurgeOld').onclick = () => {
    const cur = state.engine?.schema || 0;
    const all = loadHistory();
    const old = all.filter((it) => (it.schema || 0) < cur);
    if (!old.length) { toast('Não há resultados de versões antigas no histórico.'); return; }
    if (!confirm(`Remover ${old.length} resultado(s) gerados por versões anteriores? Os demais continuam no histórico.`)) return;
    saveHistory(all.filter((it) => (it.schema || 0) >= cur)); renderHistory();
    if (state.current && (state.current.schema || 0) < cur) showHome();
    toast(`${old.length} resultado(s) antigo(s) removido(s).`);
    loadDiagnostics();
  };
  // envio de arquivo
  const dz = $('#dropzone');
  const pick = () => { if (!state.busy) $('#fileInput').click(); };
  dz.addEventListener('click', pick);
  dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
  $('#fileInput').onchange = (e) => runFromFile(e.target.files[0]);
  let dragDepth = 0;
  document.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; if (!$('#homeView').hidden && !state.busy) dz.classList.add('drag'); });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; dz.classList.remove('drag'); } });
  document.addEventListener('drop', (e) => {
    e.preventDefault(); dragDepth = 0; dz.classList.remove('drag');
    const f = e.dataTransfer?.files?.[0];
    if (f) runFromFile(f);
  });
  $('#urlForm').onsubmit = (e) => { e.preventDefault(); runFromUrl($('#urlInput').value.trim()); };

  // navegação
  $('#btnMenu').onclick = openSidebar;
  $('#btnCloseSidebar').onclick = closeSidebar;
  $('#scrim').onclick = closeSidebar;
  $('#btnNew').onclick = () => { closeSidebar(); showHome(); };
  $('#btnBack').onclick = showHome;
  $('#brandHome').onclick = (e) => { e.preventDefault(); if (!state.busy) showHome(); };
  $('#search').oninput = renderHistory;
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeSidebar(); $('#exportMenu').hidden = true; } });
  // modo de edição
  $('#btnEdit').onclick = () => { closeAssistant(); startEdit(); };
  initAssistant();
  $('#veSave').onclick = saveEdit;
  $('#veCancel').onclick = cancelEdit;
  $('#veUndo').onclick = () => state.edit?.editor.undo();
  $('#veRedo').onclick = () => state.edit?.editor.redo();
  $('#veZoomIn').onclick = () => state.edit?.editor.zoomIn();
  $('#veZoomOut').onclick = () => state.edit?.editor.zoomOut();
  $('#veFit').onclick = () => state.edit?.editor.fit();
  $('#veDelete').onclick = () => state.edit?.editor.deleteSelection();
  $('#btnAutoLayout').onclick = () => dropVisual(true);
  document.addEventListener('keydown', (e) => {
    if (!state.edit) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveEdit(); }
  });
  window.addEventListener('beforeunload', (e) => { if (state.edit?.editor?.dirty) { e.preventDefault(); e.returnValue = ''; } });

  // resultado
  $$('.tab').forEach((t) => (t.onclick = () => setTab(t.dataset.tab)));
  $$('#levelSeg button').forEach((b) => (b.onclick = () => setLevel(b.dataset.level)));
  $('#codeEditor').addEventListener('input', onCodeEdit);
  $('#codeEditor').addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.target.readOnly) { e.preventDefault(); document.execCommand('insertText', false, '    '); }
  });
  $('#btnCopy').onclick = async () => {
    try { await navigator.clipboard.writeText($('#codeEditor').value); toast('Código copiado.'); }
    catch { $('#codeEditor').select(); document.execCommand('copy'); toast('Código copiado.'); }
  };
  $('#btnExport').onclick = (e) => { e.stopPropagation(); $('#exportMenu').hidden = !$('#exportMenu').hidden; };
  document.addEventListener('click', (e) => {
    $('#exportMenu').hidden = true;
    if (e.target.closest('[data-open-settings]')) openSettings();
  });
  $$('#exportMenu button').forEach((b) => (b.onclick = () => exportAs(b.dataset.export)));
  setupCanvas();
  setupTitleRename();

  // configurações
  $('#btnSettings').onclick = openSettings;
  $('#providerSelect').addEventListener('change', showProvider);
  $('#settingsForm').addEventListener('input', (e) => { if (/Key$/.test(e.target.name)) showProvider(); });
  $('#ollamaTest').onclick = () => checkOllama(true);
  $('#settings').addEventListener('close', () => { if ($('#settings').returnValue === 'save') saveSettings(); });

  renderHistory();
  refreshStatus();
  api('/api/config').then((c) => { state.config = c; applyMermaidTheme(); }).catch(() => {});
  window.addEventListener('focus', refreshStatus);
  loadMermaid().catch(() => {});
  loadPdfjs().catch(() => {});
}

init();


// ================================================================ Gemini — Análise do Fluxograma
/*
 * O Gemini só AVALIA: lê o PDF e o fluxograma, dá uma nota de 0 a 100 e diz o que está bom e o que melhorar.
 * Ele não altera nada. A pessoa ajusta no Editor manual, salva e pede uma nova análise (que compara com a anterior).
 * A chave do Gemini fica só no servidor local.
 */
const SEV = { critico: { one: 'Importante', cls: 'crit', icon: 'ti-alert-circle' }, melhoria: { one: 'Melhoria', cls: 'imp', icon: 'ti-bulb' }, adaptacao: { one: 'Não está no PDF', cls: 'adp', icon: 'ti-help-circle' } };
const CAT_NAMES = { fidelidade: 'Fidelidade ao documento', logica: 'Lógica do processo', decisoes: 'Decisões e caminhos', visual: 'Organização visual', textos: 'Clareza dos textos', regrasTipo: 'Regras do tipo selecionado' };
const CLASS_CLS = { 'Aprovado': 'ok', 'Bom, com ajustes': 'good', 'Requer revisão': 'warn', 'Problemas críticos': 'bad' };
const aiState = { overlay: '', busy: '', gem: null, error: null, open: new Set(), showIgnored: false, showOld: false };
const hashText = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
/** "impressão digital" da estrutura (etapas, textos, símbolos, ligações, raias e fases): salvar no Editor manual sem
 *  mudar nada reescreve o código, mas não conta como alteração */
function hashCode(code) {
  const out = [], stack = [];
  for (const raw of String(code).split('\n')) {
    const l = raw.trim();
    if (!l || /^(direction|classDef|class|style|linkStyle|flowchart|graph)\b/.test(l)) continue;
    const sg = /^subgraph\s+[\w-]+\s*(?:\["?([^"\]]*)"?\])?/.exec(l);
    if (sg) { stack.push((sg[1] || '').trim()); continue; }
    if (l === 'end') { stack.pop(); continue; }
    if (/^%%\s*etapa:/i.test(l)) { out.push(l.replace(/\s+/g, ' ')); continue; }
    if (/^%%/.test(l)) continue;
    out.push(/--|==/.test(l) ? l.replace(/\s+/g, ' ') : `${stack[stack.length - 1] || ''}>${l.replace(/\s+/g, ' ')}`);
  }
  return hashText(out.sort().join('\n'));
}

function aiData(item = state.current) {
  if (!item.assistant) item.assistant = {};
  item.assistant.reports = item.assistant.reports || [];
  return item.assistant;
}
const lastReport = () => { const a = aiData(); return a.reports[a.reports.length - 1] || null; };
const reportIsCurrent = (r) => r && r.codeHash === hashCode(state.current.code);
const shortType = (it) => typeFull(it).replace(/^Fluxograma\s+/i, '').replace(/\s*\(.*\)\s*$/, '');
function persistAI() { const it = state.current; updateItem(it.id, { assistant: it.assistant }); }

// ---------------------------------------------------------------- abrir / fechar
async function openAssistant() {
  if (!state.current) return;
  aiData();
  aiState.overlay = ''; aiState.error = null;
  $('#aiPanel').hidden = false;
  document.body.classList.add('ai-open');
  renderAssistant();
  if (state.tab !== 'visual') setTab('visual');
  requestAnimationFrame(fit); setTimeout(fit, 250);   // o painel muda o espaço do fluxograma
  showCanvasOnPhone();
  await refreshGemini();
}
/** no celular o painel ocupa a parte de baixo: rola a página para o fluxograma ficar visível acima dele */
function showCanvasOnPhone() {
  if (window.innerWidth > 760) return;
  setTimeout(() => { $('#canvas')?.scrollIntoView({ block: 'start', behavior: 'smooth' }); setTimeout(fit, 350); }, 120);
}
function closeAssistant() {
  const p = $('#aiPanel'); if (!p) return;
  p.hidden = true; document.body.classList.remove('ai-open');
  aiHighlight('');
  if (state.current) requestAnimationFrame(fit);
}
async function refreshGemini(check = false) {
  try { aiState.gem = await api('/api/gemini/status' + (check ? '?check=1' : '')); }
  catch { aiState.gem = { configured: false, ok: false, message: 'Servidor local desconectado.' }; }
  renderAssistant();
  return aiState.gem;
}
/** depois de salvar no Editor manual: o painel abre com o convite para analisar de novo */
function afterManualSave() {
  if (lastReport() && !reportIsCurrent(lastReport())) openAssistant();
}

// ---------------------------------------------------------------- desenho do painel
function renderAssistant() {
  const it = state.current; if (!it || $('#aiPanel').hidden) return;
  aiData(it);
  const g = aiState.gem, needKey = g && !g.configured;
  $('#aiType').textContent = shortType(it);
  $('#aiType').title = typeFull(it);
  $('#gemSetup').hidden = !(aiState.overlay === 'key' || (!aiState.overlay && needKey));
  $('#aiInfo').hidden = aiState.overlay !== 'info';
  $('#aiMsgs').hidden = !!aiState.overlay || needKey;
  $('#aiFoot').hidden = !!aiState.overlay || needKey;
  if (aiState.overlay === 'info') renderInfo();
  if (!aiState.overlay && !needKey) renderFeed();
  const r = lastReport();
  $('#aiAnalyze').textContent = aiState.busy ? 'Analisando…' : r ? (reportIsCurrent(r) ? '✨ Analisar novamente' : '✨ Já corrigi: analisar novamente') : '✨ Analisar com Gemini';
  $('#aiAnalyze').disabled = !!aiState.busy;
}
function renderFeed() {
  const it = state.current, a = aiData(it), r = lastReport(), msgs = $('#aiMsgs');
  let html = '';
  if (!r && !aiState.busy) {
    html += `<div class="ai-intro"><b>Como funciona</b>
      <ol><li>O Gemini lê o PDF e este fluxograma e dá uma <b>nota de 0 a 100</b>.</li>
      <li>Ele explica <b>o que está bom</b> e <b>o que melhorar</b>.</li>
      <li>Você ajusta no <b>Editor manual</b> e salva.</li>
      <li>Clique em <b>Analisar novamente</b> para ver a nova nota.</li></ol>
      <small>O Gemini não altera nada no fluxograma.</small></div>`;
  }
  if (r && !reportIsCurrent(r) && !aiState.busy) {
    html += `<div class="ai-changed"><b>Você alterou o fluxograma desde a última análise.</b> Peça uma nova avaliação para ver se a nota melhorou.<button type="button" id="aiReanalyze">✨ Analisar novamente</button></div>`;
  }
  if (aiState.busy) html += `<div class="ai-msg bot typing"><div class="ai-bubble">${esc(aiState.busy)}</div></div>`;
  if (aiState.error) html += errorHtml(aiState.error);
  if (r) html += reportHtml(r);
  const old = a.reports.slice(0, -1).reverse();
  if (old.length) {
    html += `<button type="button" class="link rp-ign" id="aiOld">${aiState.showOld ? 'Ocultar' : 'Ver'} análises anteriores (${old.length})</button>`;
    if (aiState.showOld) html += old.map((x) => `<div class="rp-old"><b>${x.scores.geral}</b> ${esc(x.classification)} <small>${new Date(x.at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</small></div>`).join('');
  }
  msgs.innerHTML = html;
  bindFeed();
}
function errorHtml(e) {
  return `<div class="ai-error"><b>${esc(e.short || 'Não foi possível conectar ao Gemini.')}</b>
    ${e.code === 'timeout' ? '<p class="ai-err-tip">Documentos grandes levam mais tempo. Tente de novo.</p>' : ''}
    ${e.code === 'overloaded' ? '<p class="ai-err-tip">É uma sobrecarga temporária nos servidores do Google. Aguarde alguns minutos e tente de novo.</p>' : ''}
    <div class="ai-err-act"><button type="button" id="aiRetry">Tentar novamente</button>${e.code === 'no_key' || e.code === 'bad_key' ? '<button type="button" id="aiErrKey">Configurar chave</button>' : ''}</div>
    ${e.detail ? `<details><summary>Ver detalhes</summary><p>${esc(e.detail)}</p></details>` : ''}</div>`;
}
function scoreBar(label, v) {
  const cls = v >= 85 ? 'ok' : v >= 70 ? 'good' : v >= 50 ? 'warn' : 'bad';
  return `<div class="sc-row"><span>${esc(label)}</span><div class="sc-bar"><i class="${cls}" style="width:${v}%"></i></div><b>${v}</b></div>`;
}
function reportSentence(r, pending) {
  const c = r.comparison, n = pending.length;
  const trend = c && c.before !== null ? (c.delta > 0 ? `Melhorou desde a última análise (era ${c.before}).` : c.delta < 0 ? `Piorou desde a última análise (era ${c.before}).` : 'Mesma nota da última análise.') : '';
  const opt = n && !pending.some((p) => p.severity === 'critico') ? ' (nenhum importante)' : '';
  const rest = n ? `${n} ${n > 1 ? 'pontos' : 'ponto'} para melhorar${opt}.` : 'Nada importante a melhorar.';
  return `${trend} ${rest}`.trim();
}
const CHECK = { feito: { icon: 'ti-circle-check', name: 'Feito', cls: 'ok' }, parcial: { icon: 'ti-progress', name: 'Em parte', cls: 'part' }, pendente: { icon: 'ti-circle-dashed', name: 'Ainda falta', cls: 'todo' } };
function reportHtml(r) {
  const vis = r.problems.filter((p) => !p.ignored), ign = r.problems.filter((p) => p.ignored);
  const cls = CLASS_CLS[r.classification] || '', c = r.comparison;
  const strengths = r.strengths || [], checks = r.previousCheck || [];
  const done = checks.filter((x) => x.status === 'feito').length;
  return `<div class="ai-report${reportIsCurrent(r) ? '' : ' stale'}">
    <div class="rp-top"><b class="rp-big ${cls}">${r.scores.geral}</b><div><span class="rp-class ${cls}">${esc(r.classification)}</span><p class="rp-line">${esc(reportSentence(r, vis))}</p></div></div>
    ${r.message ? `<div class="rp-msg"><span class="rp-msg-who">✨ Gemini</span><p>${esc(r.message)}</p></div>` : ''}
    ${checks.length ? `<div class="rp-sec rp-checks"><h4><i class="ti ti-list-check" aria-hidden="true"></i> O que você corrigiu (${done} de ${checks.length})</h4>${checks.map((x) => `<div class="rp-check ${CHECK[x.status].cls}"><i class="ti ${CHECK[x.status].icon}" aria-hidden="true"></i><div><b>${esc(x.title)}</b> <span>${CHECK[x.status].name}</span>${x.comment ? `<p>${esc(x.comment)}</p>` : ''}</div></div>`).join('')}</div>`
      : c && c.before !== null && (c.resolved.length || c.newProblems.length) ? `<div class="rp-cmp">${c.resolved.length ? `<div>✓ Resolvido: ${c.resolved.map(esc).join('; ')}</div>` : ''}${c.newProblems.length ? `<div>⚠ Novo: ${c.newProblems.map(esc).join('; ')}</div>` : ''}</div>` : ''}
    ${strengths.length ? `<div class="rp-sec good"><h4><i class="ti ti-circle-check" aria-hidden="true"></i> O que está bom</h4><ul>${strengths.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
    <div class="rp-sec"><h4><i class="ti ti-pencil" aria-hidden="true"></i> O que melhorar${vis.length ? ` (${vis.length})` : ''}</h4>
      ${vis.length ? `<div class="rp-list">${vis.map((p, i) => problemHtml(p, i + 1)).join('')}</div>` : '<p class="muted">Nada a melhorar apontado nesta análise.</p>'}
      ${ign.length ? `<button type="button" class="link rp-ign" id="rpIgn">${aiState.showIgnored ? 'Ocultar' : 'Mostrar'} ${ign.length} ignorado(s)</button>${aiState.showIgnored ? ign.map((p) => problemHtml(p, 0)).join('') : ''}` : ''}
    </div>
    ${vis.length && reportIsCurrent(r) ? '<div class="rp-next"><b>Depois de corrigir:</b> salve no Editor manual e clique em <b>Analisar novamente</b>. O Gemini confere item por item o que você mudou.</div>' : ''}
    <details class="rp-full"><summary>Ver análise completa</summary>
      <p>${esc(r.summary)}</p>
      ${r.counts.critico && r.scores.geral === 79 ? '<p class="muted">Enquanto houver ponto importante pendente, a nota geral fica no máximo em 79.</p>' : ''}
      ${Object.keys(CAT_NAMES).map((k) => scoreBar(CAT_NAMES[k], r.scores[k])).join('')}
      ${c && c.before !== null ? `<p class="muted">Comparado com a análise anterior: nota ${c.before} → ${c.after}; ${c.resolved.length} resolvido(s), ${c.remaining.length} ainda pendente(s), ${c.newProblems.length} novo(s).</p>` : ''}
      <p class="muted">${new Date(r.at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}${r.model ? ' · ' + esc(r.model) : ''}</p>
    </details>
  </div>`;
}
function problemHtml(p, num) {
  const open = aiState.open.has(p.id), sev = SEV[p.severity] || SEV.melhoria;
  const steps = (p.steps || []).filter(Boolean);
  return `<div class="rp-prob ${sev.cls}${p.ignored ? ' ignored' : ''}" data-pid="${esc(p.id)}" data-el="${esc(p.element || '')}">
    <div class="rp-p-head">${num ? `<span class="rp-num">${num}</span>` : `<i class="ti ${sev.icon}" aria-hidden="true"></i>`}<b>${esc(p.title)}</b><span class="rp-tag">${sev.one}</span></div>
    <p class="rp-p-why">${esc(p.description)}${p.suggestion ? ` ${esc(p.suggestion)}` : ''}</p>
    ${p.where ? `<div class="rp-row"><i class="ti ti-map-pin" aria-hidden="true"></i><div><b>Onde:</b> ${esc(p.where)}</div></div>` : ''}
    ${p.whatToWrite ? `<div class="rp-row"><i class="ti ti-writing" aria-hidden="true"></i><div><b>O que escrever:</b> <span class="rp-write">${esc(p.whatToWrite)}</span> <button type="button" class="link" data-copy="${esc(p.whatToWrite)}">Copiar</button></div></div>` : ''}
    ${steps.length ? `<div class="rp-steps"><b>Como fazer no Editor manual:</b><ol>${steps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol></div>` : ''}
    <div class="rp-p-act">${p.element ? `<button type="button" class="link" data-ploc="${esc(p.id)}">Mostrar no fluxograma</button>` : ''}<button type="button" class="link" data-pexp="${esc(p.id)}">${open ? 'Menos detalhes' : 'Por quê? / Ver no PDF'}</button>${p.ignored ? `<button type="button" class="link" data-punign="${esc(p.id)}">Considerar de novo</button>` : `<button type="button" class="link" data-pign="${esc(p.id)}">Ignorar</button>`}</div>
    ${open ? `<div class="rp-p-more"><p><b>Por quê:</b> ${esc(p.reason || '—')}</p><p>${p.pdfExcerpt ? `<b>No PDF:</b> “${esc(p.pdfExcerpt)}”` : '<span class="muted">Sem trecho correspondente no documento.</span>'}</p></div>` : ''}
  </div>`;
}
function bindFeed() {
  const on = (sel, fn) => $$(sel).forEach((b) => (b.onclick = () => fn(b)));
  on('#aiReanalyze', () => aiAnalyze());
  on('#aiRetry', () => { aiState.error = null; aiAnalyze(); });
  on('#aiErrKey', () => { aiState.error = null; aiState.overlay = 'key'; renderAssistant(); });
  on('#rpIgn', () => { aiState.showIgnored = !aiState.showIgnored; renderAssistant(); });
  on('#aiOld', () => { aiState.showOld = !aiState.showOld; renderAssistant(); });
  const r = lastReport(), P = (id) => r?.problems.find((p) => p.id === id);
  on('[data-pign]', (b) => { P(b.dataset.pign).ignored = true; persistAI(); renderAssistant(); });
  on('[data-punign]', (b) => { P(b.dataset.punign).ignored = false; persistAI(); renderAssistant(); });
  on('[data-copy]', async (b) => { try { await navigator.clipboard.writeText(b.dataset.copy); toast('✓ Texto copiado. No Editor manual, clique duas vezes na caixa e cole (Ctrl+V).', 4000); } catch { toast('Não deu para copiar automaticamente: selecione o texto e copie.'); } });
  on('[data-pexp]', (b) => { aiState.open.has(b.dataset.pexp) ? aiState.open.delete(b.dataset.pexp) : aiState.open.add(b.dataset.pexp); renderAssistant(); });
  on('[data-ploc]', (b) => { aiHighlight(P(b.dataset.ploc).element); $('#canvas')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); showCanvasOnPhone(); });
  $$('.rp-prob[data-el]').forEach((el) => { if (!el.dataset.el) return; el.onmouseenter = () => aiHighlight(el.dataset.el); el.onmouseleave = () => aiHighlight(''); });
}
/** destaca no desenho a etapa de um ponto da análise */
function aiHighlight(id) {
  $$('#diagram [data-ai-hl]').forEach((el) => el.removeAttribute('data-ai-hl'));
  if (id) $$(`#diagram g.vn[data-id="${CSS.escape(id)}"], #diagram g.node[id^="flowchart-${CSS.escape(id)}-"]`).forEach((el) => el.setAttribute('data-ai-hl', '1'));
}

// ---------------------------------------------------------------- Analisar
async function aiAnalyze() {
  const it = state.current; if (!it || aiState.busy) return;
  if (aiState.gem && !aiState.gem.configured) { aiState.overlay = 'key'; return renderAssistant(); }
  aiState.error = null; aiState.overlay = '';
  const prev = lastReport();
  aiState.busy = prev ? 'O Gemini está analisando o fluxograma de novo… (pode levar 1 ou 2 minutos)' : 'O Gemini está analisando o fluxograma… (pode levar 1 ou 2 minutos)';
  renderAssistant();
  try {
    const ignoredKeys = aiData(it).reports.flatMap((x) => x.problems.filter((p) => p.ignored).map((p) => p.key));
    const body = { code: it.code, type: itemType(it), text: it.sourceText || '', title: it.title, versionLabel: '', changes: 0, ignoredKeys: [...new Set(ignoredKeys)],
      previous: prev ? { scores: prev.scores, classification: prev.classification, problems: prev.problems.map(({ key, title, element, elementLabel, severity, ignored, where, suggestion, whatToWrite }) => ({ key, title, element, elementLabel, severity, ignored, where, suggestion, whatToWrite })) } : null };
    const r = await api('/api/gemini/analyze', body);
    console.info(`[Gemini análise] tipo=${r.type} · ${r.error ? 'erro ' + r.error : `nota ${r.scores.geral} · ${r.classification}`}`, r);
    if (r.error) { aiState.error = { code: r.error, short: r.short, detail: r.detail || r.message }; if (r.error === 'no_key' || r.error === 'bad_key') refreshGemini(); return; }
    r.codeHash = hashCode(it.code);
    const a = aiData(it);
    a.reports.push(r); if (a.reports.length > 12) a.reports.splice(0, a.reports.length - 12);
    aiState.open.clear();
    persistAI();
  } catch (e) { aiState.error = { code: 'unavailable', short: 'Não foi possível conectar ao Gemini.', detail: e.message }; }
  finally { aiState.busy = ''; renderAssistant(); $('#aiMsgs').scrollTop = 0; }
}

// ---------------------------------------------------------------- informações e chave
function renderInfo() {
  const g = aiState.gem || {};
  $('#aiInfo').innerHTML = `<div class="ov-head"><b>Informações</b><button type="button" class="link" id="ovClose2">Fechar</button></div>
    <dl class="ai-dl"><dt>Gemini</dt><dd>${g.configured ? `${g.ok === false ? '⚠️ ' : ''}${esc(g.message || 'configurado')}` : 'não configurado'}</dd>
      <dt>Modelo</dt><dd>${esc(g.model || '—')}</dd><dt>Chave</dt><dd>${g.configured ? `${esc(g.key || '')} (guardada só no servidor local)` : '—'}</dd>
      <dt>Envio de dados</dt><dd>A cada análise, o <b>texto do PDF</b> e a estrutura do fluxograma são enviados ao Gemini (Google).</dd>
      <dt>Alterações</dt><dd>O Gemini só avalia. As mudanças são feitas por você no <b>Editor manual</b>.</dd></dl>
    <div class="ov-acts"><button type="button" id="infCheck">Testar conexão</button><button type="button" id="infKey">${g.configured ? 'Trocar chave' : 'Configurar chave'}</button>${aiData().reports.length ? '<button type="button" id="infClear">Apagar análises</button>' : ''}</div>`;
  $('#ovClose2').onclick = () => { aiState.overlay = ''; renderAssistant(); };
  $('#infCheck').onclick = async () => { const st = await refreshGemini(true); toast((st.ok ? '✓ ' : '⚠️ ') + st.message, 5000); };
  $('#infKey').onclick = () => { aiState.overlay = 'key'; renderAssistant(); };
  if ($('#infClear')) $('#infClear').onclick = () => { if (!confirm('Apagar as análises deste fluxograma?')) return; aiData().reports = []; persistAI(); aiState.overlay = ''; renderAssistant(); };
}
async function saveGeminiKey(e) {
  e.preventDefault();
  const key = $('#gemKey').value.trim();
  if (!key) return toast('Cole a chave da Gemini API.');
  $('#gemSave').disabled = true; $('#gemSave').textContent = 'Conferindo…';
  try {
    const st = await api('/api/gemini/key', { key });
    $('#gemKey').value = '';
    aiState.gem = st; aiState.overlay = '';
    toast(st.ok ? '✓ ' + st.message : '⚠️ ' + st.message, 5000);
  } catch (err) { toast('⚠️ ' + err.message, 5000); }
  finally { $('#gemSave').disabled = false; $('#gemSave').textContent = 'Salvar no servidor local'; renderAssistant(); }
}

function initAssistant() {
  if (!$('#aiPanel')) return;
  $('#btnAI').onclick = () => ($('#aiPanel').hidden ? openAssistant() : closeAssistant());
  $('#aiClose').onclick = closeAssistant;
  $('#aiInfoBtn').onclick = () => { aiState.overlay = aiState.overlay === 'info' ? '' : 'info'; renderAssistant(); };
  $('#aiAnalyze').onclick = () => aiAnalyze();
  $('#aiOpenEditor').onclick = () => { closeAssistant(); startEdit(); };
  $('#gemSetup').onsubmit = saveGeminiKey;
  $('#gemCheck').onclick = async () => { const st = await refreshGemini(true); toast((st.ok ? '✓ ' : '⚠️ ') + st.message, 5000); };
  $('#gemCancel').onclick = () => { aiState.overlay = ''; renderAssistant(); };
}
/** clicar num elemento do desenho com o painel aberto não faz nada de especial (o Gemini só avalia) */
function aiPickNode() {}
async function aiCancel() { state.aiPreview = null; }
