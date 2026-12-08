/* PDF para Fluxograma — interface
 * Fluxo de 1 clique: PDF → texto (pdf.js) → motor (IA ou Regras) → validação/auto-correção → render Mermaid
 */
import { parseFlowchart, analyze, summarize } from './graph.mjs';
import { beautifyFlowchart } from './route.mjs';
import { VisualEditor, importFromMermaid } from './visual-editor.mjs';
import { renderSVG, visualToMermaid, cloneModel, routeEdge } from './visual-model.mjs';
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
  if (itemType(item) === 'raias') code = '%% tipo: raias\n' + code;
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
  toast('✓ Edições salvas! O “Baixar” (PNG, SVG, HTML) agora sai exatamente como você desenhou.', 5000);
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
  $('#btnEdit').onclick = () => { if (state.aiPreview) aiCancel(true); startEdit(); };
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


// ================================================================ Gemini — Assistente do Fluxograma (revisor e copiloto)
/*
 * Fluxo principal:  Analisar → notas e problemas → o usuário escolhe o que corrigir → prévia validada → Aplicar
 *                   → nova análise (nota anterior × nova) → novos pedidos pelo chat → Refazer só quando necessário.
 * Três formas de editar, cada uma com seu nome: ✨ Gemini (IA, pelo servidor local; chave só no servidor),
 * ⚡ Comandos rápidos locais (offline, SEM inteligência artificial) e o Editor manual (sem mudanças).
 * Nada é aplicado sem "Aplicar"; a versão Original nunca é sobrescrita.
 */
const AI_MODES = { visual: 'Visual', texto: 'Texto', 'lógica': 'Lógica' };
const SEV = { critico: { name: 'Problemas críticos', one: 'Crítico', cls: 'crit' }, melhoria: { name: 'Melhorias recomendadas', one: 'Melhoria', cls: 'imp' }, adaptacao: { name: 'Adaptações (não comprovadas pelo PDF)', one: 'Adaptação', cls: 'adp' } };
const CAT_NAMES = { fidelidade: 'Fidelidade ao documento', logica: 'Lógica do processo', decisoes: 'Decisões e caminhos', visual: 'Organização visual', textos: 'Clareza dos textos', regrasTipo: 'Regras do tipo selecionado' };
const CLASS_CLS = { 'Aprovado': 'ok', 'Bom, com ajustes': 'good', 'Requer revisão': 'warn', 'Problemas críticos': 'bad' };
const REDO_CONFIRM = 'O fluxograma será reconstruído com base no documento. A versão atual será preservada. Deseja continuar?';
const aiState = { mode: 'gemini', overlay: '', selected: '', busy: '', quick: null, gem: null, error: null, open: new Set(), pdfOpen: new Set(), more: new Set(), choose: false, showIgnored: false, sel: new Set() };
const GEMINI_QUICK = [
  { label: 'Corrigir somente os problemas críticos', text: 'Corrija somente os problemas críticos da última análise.' },
  { label: 'Corrigir decisões', text: 'Revise as decisões: losango só onde o documento traz uma condição real com caminhos diferentes, e saídas coerentes.' },
  { label: 'Organizar conexões', text: 'Organize melhor as conexões, sem mudar a lógica.' },
  { label: 'Reduzir textos', text: 'Reduza os textos das caixas, sem perder o sentido.' },
  { label: 'Deixar o fluxo mais resumido', text: 'Deixe o fluxo mais resumido, sem perder atividades obrigatórias do documento.' },
  { label: 'Remover duplicações', text: 'Remova duplicações desnecessárias, unindo caminhos repetidos.' },
  { label: 'Corrigir símbolos', text: 'Corrija os símbolos conforme as regras deste tipo de fluxograma.' },
  { label: 'Trocar o nome das fases', text: 'Os nomes das fases não ficaram bons. Melhore com base no documento.' },
  { label: 'Separar os responsáveis', text: 'Organize os responsáveis nas raias corretas, conforme o documento.', types: ['raias'] },
  { label: 'Comparar novamente com o PDF', text: 'Compare novamente o fluxograma com o PDF e diga o que ficou de fora ou não aparece no documento.' },
  { label: 'Melhorar o visual', text: 'Deixe o resultado mais profissional no visual, sem mudar a lógica.' },
];
const hashCode = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };

function aiData(item = state.current) {
  if (!item.assistant) item.assistant = { chat: [], localChat: [], undo: [], redo: [] };
  const a = item.assistant;
  a.localChat = a.localChat || []; a.reports = a.reports || [];
  if (!item.versions?.length) {
    item.originalCode = item.originalCode || item.code;
    item.versions = [{ n: 1, label: 'Original', code: item.originalCode, at: item.createdAt || Date.now(), type: itemType(item), provider: item.provider, model: item.model || '', change: 'Gerado a partir do documento', adaptations: [] }];
  }
  return a;
}
const currentVersion = (item = state.current) => {
  const v = (item.versions || []).slice().reverse().find((x) => x.code === item.code);
  return v ? v.label : (item.versions?.length ? 'Versão editada no código' : 'Original');
};
const versionOf = (item = state.current) => (item.versions || []).slice().reverse().find((x) => x.code === item.code);
const lastReport = () => { const a = aiData(); return a.reports[a.reports.length - 1] || null; };
const reportIsCurrent = (r) => r && r.codeHash === hashCode(state.current.code);
const shortType = (it) => typeFull(it).replace(/^Fluxograma\s+/i, '').replace(/\s*\(.*\)\s*$/, '');
function persistAI(extra = {}) {
  const it = state.current;
  updateItem(it.id, { assistant: it.assistant, versions: it.versions, originalCode: it.originalCode, code: it.code, adaptations: it.adaptations || [], issues: it.issues, functional: it.functional, visual: it.visual || null, ...extra });
}
const chatOf = (mode = aiState.mode) => (mode === 'local' ? aiData().localChat : aiData().chat);

// ---------------------------------------------------------------- abrir / fechar
async function openAssistant(mode = 'gemini') {
  if (!state.current) return;
  aiData();
  aiState.mode = mode; aiState.overlay = ''; aiState.error = null;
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
  if (state.aiPreview) aiCancel(true);
  p.hidden = true; document.body.classList.remove('ai-open');
  aiSelect('');
  if (state.current) requestAnimationFrame(fit);
}
async function refreshGemini(check = false) {
  try { aiState.gem = await api('/api/gemini/status' + (check ? '?check=1' : '')); }
  catch { aiState.gem = { configured: false, ok: false, message: 'Servidor local desconectado.' }; }
  renderAssistant();
  return aiState.gem;
}

// ---------------------------------------------------------------- desenho do painel
function renderAssistant() {
  const it = state.current; if (!it || $('#aiPanel').hidden) return;
  aiData(it);
  const local = aiState.mode === 'local', g = aiState.gem;
  $('#aiTitle').textContent = local ? '⚡ Comandos rápidos locais' : 'Gemini — Assistente do Fluxograma';
  $('#aiType').textContent = local ? 'sem inteligência artificial · ' + shortType(it) : shortType(it);
  $('#aiType').title = typeFull(it);
  $('#aiVerBtn').textContent = currentVersion(it) + ' ▾';
  $('#aiActions').hidden = local;
  $('#aiSwitch').textContent = local ? '✨ Abrir o Gemini' : '';
  $('#aiSwitch').hidden = !local;
  const needKey = !local && g && !g.configured;
  $('#gemSetup').hidden = !(aiState.overlay === 'key' || (!local && !aiState.overlay && needKey));
  $('#aiInfo').hidden = aiState.overlay !== 'info';
  $('#aiVersionList').hidden = aiState.overlay !== 'versions';
  $('#aiMsgs').hidden = !!aiState.overlay || needKey;
  $('#aiFootMain').hidden = needKey && !aiState.overlay;
  $$('#aiActions button').forEach((b) => { b.disabled = !!aiState.busy || needKey; });
  if (aiState.overlay === 'info') renderInfo();
  if (aiState.overlay === 'versions') renderVersions();
  if (!aiState.overlay && !needKey) renderFeed();
  // sugestões de ajustes (menu)
  const t = itemType(it);
  const quick = local ? ((aiState.quick && aiState.quick[t]) || []) : GEMINI_QUICK.filter((q) => !q.types || q.types.includes(t));
  $('#aiSugMenu').innerHTML = quick.map((q) => `<button type="button" data-q="${esc(q.text)}">${esc(q.label)}</button>`).join('');
  $$('#aiSugMenu button').forEach((b) => (b.onclick = () => { $('#aiSugMenu').hidden = true; aiSend(b.dataset.q); }));
  $('#aiSugBtn').textContent = local ? 'Comandos rápidos ▾' : 'Sugestões de ajustes ▾';
  $('#aiInput').placeholder = local ? 'Ex.: "Conferir dados" não é uma decisão' : 'Peça um ajuste… (ex.: essa atividade não deveria ser uma decisão)';
  $('#aiSend').disabled = !!aiState.busy;
  // prévia: Comparar / Cancelar / Aplicar no rodapé
  const pv = state.aiPreview;
  $('#aiPvBar').hidden = !pv;
  $('#aiPanel').classList.toggle('has-pv', !!pv);
  if (pv) {
    const ok = !pv.res.validation || pv.res.validation.ok;
    $('#aiPvApply2').disabled = !ok;
    $('#aiPvApply2').textContent = pv.restore ? `Restaurar ${pv.restore}` : (pv.res.adaptations || []).length ? 'Aplicar como adaptação' : 'Aplicar';
    $('#aiPvCompare2').textContent = pv.showing ? 'Comparar: ver antes' : 'Comparar: ver depois';
  }
  $('#aiSelected').hidden = !aiState.selected;
  if (aiState.selected) { $('#aiSelected').innerHTML = `Falando só de: <b>${esc(nodeLabel(aiState.selected))}</b> <button type="button" class="link" id="aiUnselect">×</button>`; $('#aiUnselect').onclick = () => aiSelect(''); }
}
const nodeLabel = (id) => (new RegExp(`(?:^|\\s)${id}\\s*[\\[({/]+"?([^"\\])}/]+)`, 'm').exec(state.current.code) || [])[1] || id;

function renderFeed() {
  const local = aiState.mode === 'local', msgs = $('#aiMsgs');
  const list = chatOf().filter((m) => m.kind !== 'error');   // erros antigos não se misturam com resultados novos
  const latest = lastReport();
  let html = '';
  if (!list.length && !local && !latest) {
    html = `<div class="ai-intro"><b>Comece pela análise.</b> O Gemini confere o fluxograma com o PDF e com as regras do tipo, dá notas e aponta o que corrigir. Nada muda sem a sua autorização.
      <button type="button" class="ai-big" id="aiIntroAnalyze">✨ Analisar com Gemini</button>
      <small>Também dá para pedir ajustes diretamente no campo abaixo.</small></div>`;
  } else if (!list.length && local) {
    html = `<div class="ai-empty">Alterações simples, offline e <b>sem inteligência artificial</b>. Use o menu “Comandos rápidos” ou escreva comandos diretos:<br><code>renomeie "X" para "Y"</code> · <code>remova "X"</code><br><code>"X" não é uma decisão</code> · <code>conecte "X" a "Y"</code><br><code>adicione "Y" depois de "X"</code></div>`;
  }
  for (const m of list) {
    if (m.kind === 'report') { const r = aiData().reports.find((x) => x.id === m.reportId); if (r) html += r === latest ? reportHtml(r) : reportMiniHtml(r); continue; }
    html += aiMsgHtml(m);
  }
  if (state.aiPreview && (state.aiPreview.mode || 'gemini') === aiState.mode) html += previewHtml(state.aiPreview);
  if (aiState.busy) html += `<div class="ai-msg bot typing"><div class="ai-bubble">${esc(aiState.busy)}</div></div>`;
  if (aiState.error && !local) html += errorHtml(aiState.error);
  msgs.innerHTML = html;
  bindFeed();
  msgs.scrollTop = state.aiPreview || aiState.busy || aiState.error || aiState.scrollEnd ? msgs.scrollHeight : msgs.scrollTop;
  aiState.scrollEnd = false;
}
function aiMsgHtml(m) {
  const when = m.at ? new Date(m.at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';
  return `<div class="ai-msg ${m.role}${m.kind ? ' ' + m.kind : ''}"><div class="ai-bubble">${esc(m.text).replace(/\n/g, '<br>')}</div>${when ? `<small>${esc(when)}</small>` : ''}</div>`;
}
function errorHtml(e) {
  return `<div class="ai-error"><b>${esc(e.short || 'Não foi possível conectar ao Gemini.')}</b>
    ${e.code === 'timeout' ? '<p class="ai-err-tip">Documentos grandes levam mais tempo. Tente de novo; se continuar, feche e abra o INICIAR.bat.</p>' : ''}
    ${e.code === 'overloaded' ? '<p class="ai-err-tip">É uma sobrecarga temporária nos servidores do Google (comum no nível gratuito). O app já tentou de novo e com outros modelos Gemini. Aguarde alguns minutos e tente de novo.</p>' : ''}
    <div class="ai-err-act"><button type="button" id="aiRetry">Tentar novamente</button>${e.code === 'no_key' || e.code === 'bad_key' ? '<button type="button" id="aiErrKey">Configurar chave</button>' : ''}</div>
    ${e.detail ? `<details><summary>Ver detalhes</summary><p>${esc(e.detail)}</p></details>` : ''}</div>`;
}
function reportMiniHtml(r) {
  return `<div class="ai-msg bot"><div class="ai-bubble mini">Análise anterior · ${esc(r.versionLabel || '')} · nota <b>${r.scores.geral}</b> · ${esc(r.classification)}</div></div>`;
}
function scoreBar(label, v) {
  const cls = v >= 85 ? 'ok' : v >= 70 ? 'good' : v >= 50 ? 'warn' : 'bad';
  return `<div class="sc-row"><span>${esc(label)}</span><div class="sc-bar"><i class="${cls}" style="width:${v}%"></i></div><b>${v}</b></div>`;
}
const SEV_TAG = { critico: 'Importante', melhoria: 'Melhoria', adaptacao: 'Confirmar' };
const SEV_ICON = { critico: 'ti-alert-circle', melhoria: 'ti-bulb', adaptacao: 'ti-help-circle' };
/** frase única do resultado: como está e o que falta */
function reportSentence(r, pending) {
  const c = r.comparison, n = pending.length;
  const trend = c && c.before !== null ? (c.delta > 0 ? `Melhorou desde a última análise (era ${c.before}).` : c.delta < 0 ? `Piorou desde a última análise (era ${c.before}).` : 'Mesma nota da última análise.') : '';
  const opt = n && !pending.some((p) => p.severity === 'critico') ? (n > 1 ? ' (nenhum importante)' : ' (não é importante)') : '';
  const rest = n ? `${trend ? 'Faltam' : 'Há'} ${n} ${n > 1 ? 'ajustes' : 'ajuste'}${trend ? '' : ' para fazer'}${opt}.` : 'Nenhum ajuste pendente.';
  return `${trend} ${rest}`.trim();
}
function reportHtml(r) {
  const current = reportIsCurrent(r);
  const vis = r.problems.filter((p) => !p.ignored), ign = r.problems.filter((p) => p.ignored);
  const main = vis.filter((p) => p.severity !== 'adaptacao');               // o botão principal não remove passos sem pedir
  const crit = vis.filter((p) => p.severity === 'critico'), safe = vis.filter((p) => p.safe), selected = vis.filter((p) => aiState.sel.has(p.id));
  const cls = CLASS_CLS[r.classification] || '', c = r.comparison;
  return `<div class="ai-report" data-report="${esc(r.id)}">
    <div class="rp-top"><b class="rp-big ${cls}">${r.scores.geral}</b><div><span class="rp-class ${cls}">${esc(r.classification)}</span><p class="rp-line">${esc(reportSentence(r, vis))}</p></div></div>
    ${r.recommendRedo ? `<div class="rp-redo"><b>Talvez seja melhor refazer.</b> ${esc(r.redoReason)} <button type="button" id="rpRedo">Refazer fluxograma</button></div>` : ''}
    ${!current ? '<p class="rp-stale">Esta análise é de outra versão. Clique em Analisar para ver o estado atual.</p>' : ''}
    ${vis.length ? `<div class="rp-list">${vis.map((p) => problemHtml(p, current)).join('')}</div>` : '<p class="muted">Nada a ajustar nesta análise.</p>'}
    ${current && main.length ? `<button type="button" class="rp-main" data-batch="main">Corrigir ${main.length > 1 ? `os ${main.length}` : 'este'} e ver a prévia</button>` : ''}
    ${current && !main.length && vis.length ? '<p class="muted rp-hint">Decida, em cada passo acima, se ele fica (Ignorar) ou sai (Corrigir).</p>' : ''}
    ${current && vis.length > 1 ? `<div class="rp-alt">${aiState.choose ? (selected.length ? `<button type="button" class="link" data-batch="sel">Corrigir os ${selected.length} marcados</button>` : '<span class="muted">Marque os que quer corrigir</span>') + '<button type="button" class="link" id="rpChoose">Cancelar escolha</button>' : `<button type="button" class="link" id="rpChoose">Escolher quais corrigir</button>${crit.length && crit.length < vis.length ? `<button type="button" class="link" data-batch="crit">Só os importantes (${crit.length})</button>` : ''}${safe.length && safe.length < vis.length ? `<button type="button" class="link" data-batch="safe">Só os ajustes seguros (${safe.length})</button>` : ''}`}</div>` : ''}
    ${ign.length ? `<button type="button" class="link rp-ign" id="rpIgn">${aiState.showIgnored ? 'Ocultar' : 'Mostrar'} ${ign.length} ignorado(s)</button>${aiState.showIgnored ? ign.map((p) => problemHtml(p, false)).join('') : ''}` : ''}
    <details class="rp-full"><summary>Ver análise completa</summary>
      <p>${esc(r.summary)}</p>
      ${r.counts.critico && r.scores.geral === 79 ? '<p class="muted">Enquanto houver ponto importante pendente, a nota geral fica no máximo em 79.</p>' : ''}
      ${Object.keys(CAT_NAMES).map((k) => scoreBar(CAT_NAMES[k], r.scores[k])).join('')}
      ${c && c.before !== null ? `<p class="muted">Comparado com a análise anterior: nota ${c.before} → ${c.after}; ${c.resolved.length} resolvido(s), ${c.remaining.length} restante(s), ${c.newProblems.length} novo(s); ${c.changes} alteração(ões).</p>${c.resolved.length ? `<p class="muted"><b>Resolvidos:</b> ${c.resolved.map(esc).join('; ')}</p>` : ''}${c.newProblems.length ? `<p class="muted"><b>Novos:</b> ${c.newProblems.map(esc).join('; ')}</p>` : ''}` : ''}
      <p class="muted">${esc(r.versionLabel || '')} · ${new Date(r.at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}${r.model ? ' · ' + esc(r.model) : ''}</p>
    </details>
  </div>`;
}
function problemHtml(p, fixable) {
  const more = aiState.more.has(p.id), open = aiState.open.has(p.id), pdf = aiState.pdfOpen.has(p.id);
  fixable = fixable && !p.ignored;
  const change = (p.change || []).length ? `<div class="rp-change">${p.change.map((l) => `<div>${esc(l)}</div>`).join('')}</div>` : p.suggestion ? `<div class="rp-change sug">${esc(p.suggestion)}</div>` : '';
  return `<div class="rp-prob ${SEV[p.severity].cls}${p.ignored ? ' ignored' : ''}" data-pid="${esc(p.id)}" data-el="${esc(p.element || '')}">
    <div class="rp-p-head">${aiState.choose && fixable ? `<input type="checkbox" data-psel="${esc(p.id)}"${aiState.sel.has(p.id) ? ' checked' : ''} aria-label="Marcar para corrigir">` : `<i class="ti ${SEV_ICON[p.severity]}" aria-hidden="true"></i>`}<b>${esc(p.title)}</b><span class="rp-tag">${SEV_TAG[p.severity]}</span></div>
    <p class="rp-p-why">${esc(p.description)}</p>
    ${change}
    <div class="rp-p-act">${fixable ? `<button type="button" data-pfix="${esc(p.id)}" class="pri">Corrigir</button>` : ''}${p.ignored ? `<button type="button" data-punign="${esc(p.id)}">Considerar de novo</button>` : ''}<button type="button" class="link" data-pmore="${esc(p.id)}">${more ? 'Menos opções ▴' : 'Mais opções ▾'}</button></div>
    ${more ? `<div class="rp-p-opts">${p.ignored ? '' : `<button type="button" data-pign="${esc(p.id)}">Ignorar</button>`}<button type="button" data-pexp="${esc(p.id)}">${open ? 'Fechar explicação' : 'Explicar'}</button>${p.element ? `<button type="button" data-ploc="${esc(p.id)}">Localizar no fluxo</button>` : ''}<button type="button" data-ppdf="${esc(p.id)}">Localizar no PDF</button></div>` : ''}
    ${more && open ? `<div class="rp-p-more"><p><b>Por quê:</b> ${esc(p.reason || '—')}</p><p><b>Sugestão:</b> ${esc(p.suggestion || '—')}</p><p class="muted">${SEV_TAG[p.severity]} · ${esc(CAT_NAMES[p.category] || p.category)} · ${esc(p.source || '')}</p></div>` : ''}
    ${more && pdf ? `<div class="rp-p-pdf">${p.pdfExcerpt ? `<b>No PDF:</b> “${esc(p.pdfExcerpt)}”` : 'Sem trecho correspondente no documento.'}</div>` : ''}
  </div>`;
}
function previewHtml(p) {
  const r = p.res, d = r.diff || { added: [], removed: [], changed: [], edgesAdded: [], edgesRemoved: [] };
  const li = (arr, cls, f) => arr.map((x) => `<li class="${cls}">${f(x)}</li>`).join('');
  const v = r.validation || { ok: true, problems: [] };
  const adapt = r.adaptations || [];
  const q = r.adaptationQuestion || 'Essa alteração não aparece no documento original. Deseja aplicá-la como adaptação manual?';
  const impacts = [r.effectiveMode === 'lógica' ? 'Altera a lógica do processo (atividades, decisões ou conexões).' : r.effectiveMode === 'texto' ? 'Muda só textos; a lógica continua igual.' : r.effectiveMode === 'visual' ? 'Muda só o visual; atividades e conexões continuam iguais.' : '', ...(r.warnings || []).filter((w) => w !== q && !/^Essa alteração (não aparece|não foi encontrada|remove conteúdo)/.test(w))].filter(Boolean);
  return `<div class="ai-preview${v.ok ? '' : ' invalid'}">
    <div class="ai-pv-head"><b>${p.restore ? 'Comparação de versões' : p.fixed?.length ? `Prévia da correção (${p.fixed.length} problema${p.fixed.length > 1 ? 's' : ''})` : 'Prévia da alteração'}</b><span class="ai-pv-mode">${p.showing ? 'mostrando: proposto' : 'mostrando: atual'}</span></div>
    <p>${esc(r.message || '').replace(/\n/g, '<br>')}</p>
    <ul class="ai-diff">${li(d.added, 'add', (x) => `+ ${esc(x.label)}${x.type === 'decision' ? ' (decisão)' : ''}`)}${li(d.removed, 'del', (x) => `− ${esc(x.label)}`)}${li(d.changed, 'mod', (x) => `~ ${esc(x.changes.join('; '))}`)}${li(d.edgesAdded, 'add', (x) => `+ conexão ${esc(x)}`)}${li(d.edgesRemoved, 'del', (x) => `− conexão ${esc(x)}`)}</ul>
    ${impacts.length ? `<div class="ai-impact"><b>Possíveis impactos:</b><ul>${impacts.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
    ${adapt.length ? `<div class="ai-adapt"><b>Adaptação manual</b> (${/remove conteúdo/.test(q) ? 'diferente do documento original' : 'não aparece no documento original'}):<ul>${adapt.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>${esc(q)}</div>` : ''}
    ${v.ok ? '' : `<div class="ai-invalid"><b>Proposta inválida — não pode ser aplicada:</b><ul>${v.problems.map((x) => `<li>${esc(x.label)}${x.detail ? ': ' + esc(x.detail) : ''}</li>`).join('')}</ul>Peça de outro jeito ou escolha outra correção.</div>`}
  </div>`;
}
function bindFeed() {
  const on = (sel, fn) => $$(sel).forEach((b) => (b.onclick = () => fn(b)));
  on('#aiIntroAnalyze', () => aiAnalyze());
  on('#aiRetry', () => { const e = aiState.error; aiState.error = null; e?.retry ? e.retry() : renderAssistant(); });
  on('#aiErrKey', () => { aiState.error = null; aiState.overlay = 'key'; renderAssistant(); });
  on('#rpRedo', () => aiRegenerate());
  on('#rpIgn', () => { aiState.showIgnored = !aiState.showIgnored; renderAssistant(); });
  const r = lastReport(), P = (id) => r?.problems.find((p) => p.id === id);
  on('[data-psel]', (b) => { b.checked ? aiState.sel.add(b.dataset.psel) : aiState.sel.delete(b.dataset.psel); renderAssistant(); });
  on('[data-pfix]', (b) => aiFix([P(b.dataset.pfix)]));
  on('[data-pign]', (b) => { P(b.dataset.pign).ignored = true; aiState.sel.delete(b.dataset.pign); persistAI(); renderAssistant(); });
  on('[data-punign]', (b) => { P(b.dataset.punign).ignored = false; persistAI(); renderAssistant(); });
  on('[data-pmore]', (b) => { const id = b.dataset.pmore; aiState.more.has(id) ? aiState.more.delete(id) : aiState.more.add(id); const p = P(id); if (p?.element) aiHighlight(p.element); renderAssistant(); });
  on('#rpChoose', () => { aiState.choose = !aiState.choose; if (!aiState.choose) aiState.sel.clear(); renderAssistant(); });
  // destacar no desenho o elemento do problema (passar o mouse ou tocar no cartão)
  $$('.rp-prob[data-el]').forEach((el) => { if (!el.dataset.el) return; el.onmouseenter = () => aiHighlight(el.dataset.el); el.onmouseleave = () => aiHighlight(''); });
  on('[data-pexp]', (b) => { aiState.open.has(b.dataset.pexp) ? aiState.open.delete(b.dataset.pexp) : aiState.open.add(b.dataset.pexp); renderAssistant(); });
  on('[data-ppdf]', (b) => { aiState.pdfOpen.has(b.dataset.ppdf) ? aiState.pdfOpen.delete(b.dataset.ppdf) : aiState.pdfOpen.add(b.dataset.ppdf); renderAssistant(); });
  on('[data-ploc]', (b) => { const p = P(b.dataset.ploc); aiSelect(p.element); $('#canvas')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); showCanvasOnPhone(); });
  on('[data-batch]', (b) => {
    const vis = r.problems.filter((p) => !p.ignored);
    const k = b.dataset.batch;
    const ps = k === 'main' ? vis.filter((p) => p.severity !== 'adaptacao') : k === 'crit' ? vis.filter((p) => p.severity === 'critico') : k === 'safe' ? vis.filter((p) => p.safe) : vis.filter((p) => aiState.sel.has(p.id));
    aiState.choose = false;
    aiFix(ps);
  });
}
function aiSay(role, text, extra = {}, mode = aiState.mode) {
  const list = chatOf(mode);
  list.push({ role, text, at: Date.now(), ...extra });
  if (list.length > 200) list.splice(0, list.length - 200);
  aiState.scrollEnd = true;
  persistAI();
}
/** só destaca o elemento no desenho (não muda o alvo da conversa) */
function aiHighlight(id) {
  $$('#diagram [data-ai-hl]').forEach((el) => el.removeAttribute('data-ai-hl'));
  if (id) $$(`#diagram g.vn[data-id="${CSS.escape(id)}"], #diagram g.node[id^="flowchart-${CSS.escape(id)}-"]`).forEach((el) => el.setAttribute('data-ai-hl', '1'));
}
function aiSelect(id) {
  aiState.selected = id || '';
  $$('#diagram [data-ai-sel]').forEach((el) => el.removeAttribute('data-ai-sel'));
  if (id) $$(`#diagram g.vn[data-id="${CSS.escape(id)}"], #diagram g.node[id^="flowchart-${CSS.escape(id)}-"]`).forEach((el) => el.setAttribute('data-ai-sel', '1'));
  if (!$('#aiPanel').hidden) renderAssistant();
}
const aiBusyMsg = (msg) => { aiState.busy = msg; renderAssistant(); };
function geminiError(res, retry) {
  aiState.error = { code: res.error, short: res.short || 'Não foi possível conectar ao Gemini.', detail: res.detail || res.message, retry };
  if (res.error === 'no_key' || res.error === 'bad_key') refreshGemini();
}
const geminiBase = (it) => ({ code: it.code, type: itemType(it), text: it.sourceText || '', title: it.title, versionLabel: currentVersion(it), versions: it.versions.map((v) => ({ label: v.label, at: v.at, change: v.change, adaptations: v.adaptations || [] })) });
/** relatório resumido que vai junto nos pedidos (o Gemini sabe o que foi apontado) */
const reportForContext = (r) => (r && reportIsCurrent(r) ? { scores: r.scores, classification: r.classification, problems: r.problems.map(({ id, severity, title, element, suggestion, operations, ignored }) => ({ id, severity, title, element, suggestion, operations, ignored })) } : null);

// ---------------------------------------------------------------- Analisar
async function aiAnalyze({ previous = null, changes = 0, auto = false } = {}) {
  const it = state.current; if (!it || aiState.busy) return;
  if (state.aiPreview && !auto) await aiCancel(true);
  aiState.error = null; aiState.overlay = ''; aiState.mode = 'gemini';
  if (!auto) aiSay('user', 'Analisar o fluxograma.', {}, 'gemini');
  aiBusyMsg(auto ? 'Analisando novamente o resultado corrigido… (pode levar 1 ou 2 minutos)' : 'O Gemini está analisando o fluxograma… (pode levar 1 ou 2 minutos)');
  const prev = previous || (reportIsCurrent(lastReport()) ? null : null);
  try {
    const ignoredKeys = aiData(it).reports.flatMap((r) => r.problems.filter((p) => p.ignored).map((p) => p.key));
    const r = await api('/api/gemini/analyze', { ...geminiBase(it), previous: prev ? { scores: prev.scores, classification: prev.classification, problems: prev.problems.map(({ key, title, element, elementLabel, severity, ignored }) => ({ key, title, element, elementLabel, severity, ignored })) } : null, changes, ignoredKeys: [...new Set(ignoredKeys)] });
    console.info(`[Gemini análise] tipo=${r.type} · ${r.error ? 'erro ' + r.error : `nota ${r.scores.geral} · ${r.classification}`}`, r);
    if (r.error) { geminiError(r, () => aiAnalyze({ previous, changes, auto })); return; }
    r.codeHash = hashCode(it.code); r.versionLabel = currentVersion(it);
    const a = aiData(it);
    a.reports.push(r); if (a.reports.length > 12) a.reports.splice(0, a.reports.length - 12);
    aiState.sel.clear(); aiState.open.clear(); aiState.pdfOpen.clear(); aiState.more.clear(); aiState.choose = false;
    const v = versionOf(it); if (v) v.score = r.scores.geral;
    aiSay('bot', '', { kind: 'report', reportId: r.id }, 'gemini');
  } catch (e) { geminiError({ error: 'unavailable', short: 'Não foi possível conectar ao Gemini.', detail: e.message }, () => aiAnalyze({ previous, changes, auto })); }
  finally { aiState.busy = ''; renderAssistant(); }
}

// ---------------------------------------------------------------- Corrigir (problemas escolhidos)
async function aiFix(problems) {
  const it = state.current;
  problems = (problems || []).filter(Boolean);
  if (!problems.length || aiState.busy) return;
  if (state.aiPreview) await aiCancel(true);
  aiState.error = null;
  aiSay('user', problems.length === 1 ? `Corrigir: ${problems[0].title}${problems[0].elementLabel ? ` (${problems[0].elementLabel})` : ''}` : `Corrigir ${problems.length} problemas.`, {}, 'gemini');
  aiBusyMsg('Preparando a correção e validando…');
  try {
    const res = await api('/api/gemini/fix', { ...geminiBase(it), problems, history: chatOf('gemini').filter((m) => m.kind !== 'report').slice(-12).map((m) => ({ role: m.role, text: m.text.slice(0, 800) })) });
    if (res.error) { geminiError(res, () => aiFix(problems)); return; }
    showProposal(res, problems.length === 1 ? problems[0].title : `Correção de ${problems.length} problemas`, problems);
  } catch (e) { geminiError({ error: 'unavailable', detail: e.message }, () => aiFix(problems)); }
  finally { aiState.busy = ''; renderAssistant(); }
}
async function showProposal(res, request, problems = []) {
  const mode = aiState.mode;
  if (res.action) { aiSay('bot', res.message, {}, mode); return aiClientAction(res.action, mode); }
  if (res.incompatibleRequest) return aiSay('bot', res.message, { kind: 'incompatible' }, mode);
  if (!res.previewCode || res.empty) return aiSay('bot', res.message + ((res.warnings || []).length ? '\n' + res.warnings.map((w) => '⚠️ ' + w).join('\n') : ''), {}, mode);
  aiSay('bot', res.message, { kind: 'proposal' }, mode);
  const d = res.diff || {};
  state.aiPreview = { mode, code: res.previewCode, res, request, showing: true, fixed: problems.map((p) => p.title), marked: [...(d.added || []), ...(d.changed || [])].map((x) => x.id) };
  resetPreviewBar();
  await renderDiagram(true);
  showCanvasOnPhone();
}

// ---------------------------------------------------------------- Pedir ajuste (chat livre) / comandos locais
async function aiSend(text) {
  const it = state.current;
  const mode = aiState.mode;
  const request = String(text ?? $('#aiInput').value).trim();
  if (!request || aiState.busy || !it) return;
  if (mode === 'gemini' && aiState.gem && !aiState.gem.configured) { renderAssistant(); return toast('Gemini ainda não configurado.'); }
  if (state.aiPreview) await aiCancel(true);
  aiState.error = null; aiState.overlay = '';
  $('#aiInput').value = '';
  const a = aiData(it);
  const history = (mode === 'gemini' ? a.chat : a.localChat).filter((m) => m.kind !== 'report' && m.kind !== 'error').slice(-20).map((m) => ({ role: m.role, text: m.text.slice(0, 1500) }));
  aiSay('user', request + (aiState.selected ? `  (sobre: ${nodeLabel(aiState.selected)})` : ''), {}, mode);
  aiBusyMsg(mode === 'gemini' ? 'O Gemini está analisando o pedido…' : 'Aplicando o comando local…');
  try {
    const res = mode === 'gemini'
      ? await api('/api/gemini/edit-flow', { ...geminiBase(it), request, selected: aiState.selected, history, adaptations: it.adaptations || [], report: reportForContext(lastReport()) })
      : await api('/api/assistant', { code: it.code, type: itemType(it), request, mode: 'auto', text: it.sourceText || '', selected: aiState.selected, history, useAI: false });
    console.info(`[${mode === 'gemini' ? 'Gemini' : 'Comandos locais'}] tipo=${res.type} · operações=${(res.applied || []).length}${res.error ? ' · erro ' + res.error : ''}`, res);
    if (res.error) { geminiError(res, () => aiSend(request)); return; }
    await showProposal(res, request);
  } catch (e) {
    if (mode === 'gemini') geminiError({ error: 'unavailable', detail: e.message }, () => aiSend(request));
    else aiSay('bot', '⚠️ ' + e.message, {}, mode);
  } finally { aiState.busy = ''; renderAssistant(); }
}
async function aiClientAction(action, mode = 'gemini') {
  if (action === 'undo') return aiUndo();
  if (action === 'redo') return aiRedo();
  if (action === 'restore') return aiRestore();
  if (action === 'clear') return aiClear();
  if (action === 'regenerate') return mode === 'local' ? aiRegenerateLocal() : aiRegenerate();
}

// ---------------------------------------------------------------- Refazer (secundário)
async function aiRegenerate() {
  const it = state.current;
  if (!it.sourceText) { aiSay('bot', 'O texto do documento não está guardado neste item: envie o PDF de novo para refazer.', {}, 'gemini'); return renderAssistant(); }
  if (!confirm(REDO_CONFIRM)) return renderAssistant();
  if (state.aiPreview) await aiCancel(true);
  aiState.error = null; aiState.mode = 'gemini';
  aiBusyMsg('O Gemini está refazendo o fluxograma a partir do documento…');
  try {
    const fresh = await api('/api/generate', { text: it.sourceText, title: it.title, type: itemType(it), provider: 'gemini', strictProvider: true, nonce: uid(), force: true });
    if (fresh.type !== itemType(it)) throw new Error('o resultado veio com outro tipo de fluxograma');
    const { diff } = await api('/api/flow/diff', { from: it.code, to: fresh.code });
    const errs = (fresh.issues || []).filter((x) => x.level === 'erro').map((x) => x.message);
    aiSay('bot', 'Fluxograma refeito a partir do documento. Confira a prévia e aplique se estiver melhor.', { kind: 'proposal' }, 'gemini');
    state.aiPreview = { mode: 'gemini', code: fresh.code, request: 'Refazer fluxograma', showing: true, marked: [], regenerated: fresh,
      res: { message: `Nova versão gerada pelo Gemini (${fresh.model || 'Gemini'}).`, diff, effectiveMode: 'lógica', validation: { ok: !errs.length, problems: errs.map((m) => ({ label: m })) }, adaptations: [], warnings: fresh.warning ? [fresh.warning] : [], provider: 'gemini', model: fresh.model || '' } };
    resetPreviewBar();
    await renderDiagram(true);
  } catch (e) { geminiError({ error: 'unavailable', short: 'Não foi possível refazer com o Gemini.', detail: e.message }, () => aiRegenerate()); }
  finally { aiState.busy = ''; renderAssistant(); }
}
async function aiRegenerateLocal() {
  const it = state.current;
  if (!confirm(REDO_CONFIRM)) return renderAssistant();
  const keep = { versions: aiData(it) && it.versions, originalCode: it.originalCode, assistant: it.assistant, adaptations: it.adaptations };
  closeAssistant();
  await reanalyze(it);
  Object.assign(it, keep);
  if (!it.versions.some((v) => v.code === it.code)) it.versions.push({ n: it.versions.length + 1, label: `Versão ${it.versions.length + 1}`, code: it.code, at: Date.now(), type: itemType(it), provider: it.provider, model: it.model || '', change: 'Fluxograma gerado novamente a partir do documento', adaptations: [] });
  persistAI();
}

// ---------------------------------------------------------------- prévia: comparar / cancelar / aplicar
function resetPreviewBar(label = 'Proposto (ainda não aplicado)') {
  $('#aiPreviewBar').hidden = false;
  $('#aiPreviewBar').querySelector('b').textContent = label;
  $('#aiPvToggle').textContent = 'Ver atual';
}
async function aiCompare() {
  const p = state.aiPreview; if (!p) return;
  p.showing = !p.showing;
  $('#aiPreviewBar').querySelector('b').textContent = p.showing ? (p.restore ? `Comparando: ${p.restore}` : 'Proposto (ainda não aplicado)') : `Atual: ${currentVersion()}`;
  $('#aiPvToggle').textContent = p.showing ? 'Ver atual' : 'Ver proposto';
  await renderDiagram(false);
  renderAssistant();
}
async function aiCancel(silent, note) {
  const p = state.aiPreview; if (!p) return;
  state.aiPreview = null;
  $('#aiPreviewBar').hidden = true;
  if (!silent || note) aiSay('bot', note || (p.restore ? 'Comparação fechada: nada foi alterado.' : 'Proposta cancelada: nada foi alterado.'), { kind: 'note' }, p.mode || 'gemini');
  if (!silent) renderAssistant();
  await renderDiagram(false);
}
async function aiApply() {
  const p = state.aiPreview, it = state.current; if (!p || !it) return;
  if (p.res.validation && !p.res.validation.ok) return toast('Esta proposta não passou na validação e não pode ser aplicada.');
  if (manualVisual() && !confirm('Este fluxograma tem um desenho feito à mão no editor visual. Aplicar a alteração volta ao layout automático (o desenho manual é descartado). Continuar?')) return;
  if (p.restore) { state.aiPreview = null; $('#aiPreviewBar').hidden = true; return aiRestoreVersion(p.versionIndex, true); }
  const a = aiData(it);
  const before = reportIsCurrent(lastReport()) ? lastReport() : null;
  a.undo.push(it.code); if (a.undo.length > 50) a.undo.shift();
  a.redo = [];
  const adapt = p.res.adaptations || [];
  const n = it.versions.length + 1, label = `Versão ${n}`;
  it.code = p.code;
  delete it.visual;
  it.versions.push({ n, label, code: p.code, at: Date.now(), type: itemType(it), provider: p.res.provider || (p.mode === 'local' ? 'local' : 'gemini'), model: p.res.model || '', mode: p.res.effectiveMode, change: p.request, fixedProblems: p.fixed || [], adaptations: adapt });
  if (adapt.length) {
    it.adaptations = [...(it.adaptations || []), ...adapt.map((x) => ({ version: label, text: x, at: Date.now() }))];
    it.issues = [...(it.issues || []), ...adapt.map((x) => ({ level: 'interpretação', message: `Adaptação manual (${label}): ${x}` }))];
  }
  if (p.regenerated) Object.assign(it, { issues: p.regenerated.issues, functional: p.regenerated.functional, structure: p.regenerated.structure });
  else if (p.res.criteria && it.functional) it.functional.prerender = p.res.criteria;
  const d = p.res.diff || {};
  const changes = (d.added?.length || 0) + (d.removed?.length || 0) + (d.changed?.length || 0) + (d.edgesAdded?.length || 0) + (d.edgesRemoved?.length || 0);
  state.aiPreview = null;
  $('#aiPreviewBar').hidden = true;
  if (aiState.selected && !new RegExp(`(^|\\s)${aiState.selected}[\\[({/]`, 'm').test(it.code)) aiState.selected = '';
  state.view = computeView(it.code);
  aiSay('bot', `✓ Aplicado como ${label}${p.fixed?.length ? ` (${p.fixed.length} problema(s) corrigido(s))` : ''}.${adapt.length ? ' Registrado como adaptação manual.' : ''}`, { kind: 'applied' }, p.mode || 'gemini');
  persistAI();
  renderHeader();
  await renderDiagram(true);
  if (state.tab === 'code') fillEditor();
  renderAssistant();
  // nova análise automática para confirmar que a correção melhorou o resultado
  if ((p.mode || 'gemini') === 'gemini' && aiState.gem?.configured) await aiAnalyze({ previous: before, changes, auto: true });
}
async function aiSetCode(code, note) {
  const it = state.current;
  it.code = code; delete it.visual;
  state.view = computeView(code);
  aiSay('bot', note, { kind: 'applied' }, aiState.mode === 'local' ? 'local' : 'gemini');
  persistAI();
  renderHeader();
  await renderDiagram(true);
  if (state.tab === 'code') fillEditor();
  renderAssistant();
}
async function aiUndo() {
  const it = state.current, a = aiData(it);
  if (state.aiPreview) await aiCancel(true);
  if (!a.undo.length) return toast('Não há alteração aplicada para desfazer.');
  a.redo.push(it.code);
  await aiSetCode(a.undo.pop(), '↶ Última alteração desfeita.');
}
async function aiRedo() {
  const it = state.current, a = aiData(it);
  if (state.aiPreview) await aiCancel(true);
  if (!a.redo.length) return toast('Não há alteração desfeita para refazer.');
  a.undo.push(it.code);
  await aiSetCode(a.redo.pop(), '↷ Alteração refeita.');
}
async function aiRestore() {
  const it = state.current;
  if (state.aiPreview) await aiCancel(true);
  if (it.code === it.originalCode) return toast('O fluxograma já está na versão original.');
  if (!confirm('Restaurar a versão original gerada a partir do documento? As versões editadas continuam na lista.')) return;
  await aiRestoreVersion(0, true);
}
/** restaura qualquer versão (a conversa continua a partir dela; nenhuma versão é apagada) */
async function aiRestoreVersion(i, confirmed) {
  const it = state.current, a = aiData(it), v = it.versions[i];
  if (!v) return;
  if (v.code === it.code) return toast('Esta já é a versão atual.');
  if (!confirmed && !confirm(`Restaurar "${v.label}"? A versão atual continua na lista.`)) return;
  if (state.aiPreview) await aiCancel(true);
  a.undo.push(it.code); a.redo = [];
  aiState.overlay = '';
  await aiSetCode(v.code, `⟲ ${v.label} restaurada. A conversa continua a partir dela.`);
}
function aiClear() {
  const list = chatOf();
  if (list.length && !confirm('Limpar a conversa? As versões e alterações aplicadas continuam salvas.')) return;
  list.length = 0; if (aiState.mode === 'gemini') aiData().reports = [];
  aiState.error = null; persistAI(); renderAssistant();
}

// ---------------------------------------------------------------- versões e informações
async function aiCompareVersion(i) {
  const it = state.current, v = it.versions[i];
  if (!v || v.code === it.code) return;
  if (state.aiPreview) await aiCancel(true);
  let diff;
  try { ({ diff } = await api('/api/flow/diff', { from: it.code, to: v.code })); } catch { diff = undefined; }
  aiState.overlay = '';
  state.aiPreview = { mode: aiState.mode, code: v.code, restore: v.label, versionIndex: i, request: `Restaurar ${v.label}`, showing: true, marked: [...(diff?.added || []), ...(diff?.changed || [])].map((x) => x.id),
    res: { message: `${v.label} · ${new Date(v.at).toLocaleString('pt-BR')} · ${v.change || ''}${v.score != null ? ` · nota ${v.score}` : ''}\nComparando com ${currentVersion(it)} (atual).`, diff, validation: { ok: true, problems: [] }, adaptations: [], warnings: v.adaptations?.length ? ['Esta versão contém adaptação manual: ' + v.adaptations.join('; ')] : [], provider: v.provider } };
  resetPreviewBar(`Comparando: ${v.label}`);
  await renderDiagram(true);
  renderAssistant();
}
function renderVersions() {
  const it = state.current, a = aiData(it), box = $('#aiVersionList');
  const acts = [a.undo.length && '<button type="button" id="vUndo">↶ Desfazer</button>', a.redo.length && '<button type="button" id="vRedo">↷ Refazer</button>', it.code !== it.originalCode && '<button type="button" id="vOrig">⟲ Restaurar original</button>'].filter(Boolean).join('');
  box.innerHTML = `<div class="ov-head"><b>Versões</b><button type="button" class="link" id="ovClose">Fechar</button></div>
    ${acts ? `<div class="ov-acts">${acts}</div>` : ''}
    <p class="muted">A Original nunca é sobrescrita. Compare, restaure qualquer versão e continue a conversa a partir dela.</p>` +
    it.versions.map((v, i) => ({ v, i })).reverse().map(({ v, i }) => `<div class="ai-vrow${v.code === it.code ? ' current' : ''}">
      <div class="ai-vmain"><b>${esc(v.label)}</b>${v.code === it.code ? ' <span class="ai-vcur">atual</span>' : ''}${v.adaptations?.length ? ' <span class="ai-vadapt">adaptação manual</span>' : ''}${v.score != null ? ` <span class="ai-vscore">nota ${v.score}</span>` : ''}
        <small>${new Date(v.at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}${v.model ? ' · ' + esc(v.model) : ''}</small>
        <small class="ai-vchange">${esc(v.change || '')}</small>
        ${v.fixedProblems?.length ? `<small class="ai-vfix">Corrigiu: ${esc(v.fixedProblems.join('; '))}</small>` : ''}</div>
      <div class="ai-vact">${v.code === it.code ? '' : `<button type="button" data-vcmp="${i}">Comparar</button><button type="button" data-vres="${i}">Restaurar</button>`}<button type="button" data-vren="${i}" title="Renomear">✎</button></div>
    </div>`).join('');
  $('#ovClose').onclick = () => { aiState.overlay = ''; renderAssistant(); };
  if ($('#vUndo')) $('#vUndo').onclick = aiUndo;
  if ($('#vRedo')) $('#vRedo').onclick = aiRedo;
  if ($('#vOrig')) $('#vOrig').onclick = aiRestore;
  $$('#aiVersionList [data-vcmp]').forEach((b) => (b.onclick = () => aiCompareVersion(+b.dataset.vcmp)));
  $$('#aiVersionList [data-vres]').forEach((b) => (b.onclick = () => aiRestoreVersion(+b.dataset.vres)));
  $$('#aiVersionList [data-vren]').forEach((b) => (b.onclick = () => {
    const v = it.versions[+b.dataset.vren];
    const name = prompt('Novo nome da versão:', v.label);
    if (name && name.trim()) { v.label = name.trim().slice(0, 60); persistAI(); renderAssistant(); }
  }));
}
function renderInfo() {
  const g = aiState.gem || {};
  $('#aiInfo').innerHTML = `<div class="ov-head"><b>Informações</b><button type="button" class="link" id="ovClose2">Fechar</button></div>
    <dl class="ai-dl"><dt>Gemini</dt><dd>${g.configured ? `${g.ok === false ? '⚠️ ' : ''}${esc(g.message || 'configurado')}` : 'não configurado'}</dd>
      <dt>Modelo</dt><dd>${esc(g.model || '—')}</dd><dt>Chave</dt><dd>${g.configured ? `${esc(g.key || '')} (guardada só no servidor local)` : '—'}</dd>
      <dt>Envio de dados</dt><dd>A cada análise ou pedido, o <b>texto do PDF</b> e a estrutura do fluxograma são enviados ao Gemini (Google).</dd>
      <dt>Sem IA</dt><dd>“⚡ Comandos rápidos locais” fazem alterações simples offline; o “Editor manual” edita direto no desenho.</dd></dl>
    <div class="ov-acts"><button type="button" id="infCheck">Testar conexão</button><button type="button" id="infKey">${g.configured ? 'Trocar chave' : 'Configurar chave'}</button><button type="button" id="infLocal">Abrir comandos locais</button><button type="button" id="infClear">Limpar conversa</button></div>`;
  $('#ovClose2').onclick = () => { aiState.overlay = ''; renderAssistant(); };
  $('#infCheck').onclick = async () => { const st = await refreshGemini(true); toast((st.ok ? '✓ ' : '⚠️ ') + st.message, 5000); };
  $('#infKey').onclick = () => { aiState.overlay = 'key'; renderAssistant(); };
  $('#infLocal').onclick = () => { aiState.overlay = ''; aiState.mode = 'local'; renderAssistant(); };
  $('#infClear').onclick = () => { aiState.overlay = ''; aiClear(); };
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
  $('#btnAI').onclick = () => (!$('#aiPanel').hidden && aiState.mode === 'gemini' ? closeAssistant() : openAssistant('gemini'));
  $('#btnLocal').onclick = () => (!$('#aiPanel').hidden && aiState.mode === 'local' ? closeAssistant() : openAssistant('local'));
  $('#aiClose').onclick = closeAssistant;
  $('#aiSwitch').onclick = () => { aiState.mode = 'gemini'; aiState.overlay = ''; renderAssistant(); };
  $('#aiInfoBtn').onclick = () => { aiState.overlay = aiState.overlay === 'info' ? '' : 'info'; renderAssistant(); };
  $('#aiVerBtn').onclick = () => { aiState.overlay = aiState.overlay === 'versions' ? '' : 'versions'; renderAssistant(); };
  $('#aiAnalyze').onclick = () => aiAnalyze();
  $('#aiAsk').onclick = () => { aiState.overlay = ''; renderAssistant(); $('#aiInput').focus(); $('#aiSugMenu').hidden = false; };
  $('#aiRedoAll').onclick = () => aiRegenerate();
  $('#aiSugBtn').onclick = () => { $('#aiSugMenu').hidden = !$('#aiSugMenu').hidden; };
  $('#aiForm').onsubmit = (e) => { e.preventDefault(); $('#aiSugMenu').hidden = true; aiSend(); };
  $('#aiInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#aiSugMenu').hidden = true; aiSend(); } });
  $('#aiPvToggle').onclick = aiCompare; $('#aiPvApply').onclick = aiApply; $('#aiPvCancel').onclick = () => aiCancel();
  $('#aiPvCompare2').onclick = aiCompare; $('#aiPvApply2').onclick = aiApply; $('#aiPvCancel2').onclick = () => aiCancel();
  $('#gemSetup').onsubmit = saveGeminiKey;
  $('#gemCheck').onclick = async () => { const st = await refreshGemini(true); toast((st.ok ? '✓ ' : '⚠️ ') + st.message, 5000); };
  $('#gemCancel').onclick = () => { aiState.overlay = ''; renderAssistant(); };
  api('/api/assistant/quick').then((q) => { aiState.quick = q; renderAssistant(); }).catch(() => {});
  // toque (celular): o arrastar do canvas não é usado, então o clique chega direto
  $('#diagram').addEventListener('click', (e) => { if (e.pointerType === 'touch' || e.detail === 0) aiPickNode(e.target.closest('g.vn[data-id], g.node[id^="flowchart-"]')); });
  document.addEventListener('click', (e) => { if (!e.target.closest('#aiSugWrap')) $('#aiSugMenu').hidden = true; });
}
/** com o painel aberto, clicar num elemento do fluxograma limita o pedido a ele */
function aiPickNode(g) {
  if (!g || $('#aiPanel')?.hidden) return;
  const id = g.dataset.id || (/^flowchart-(.+)-\d+$/.exec(g.id) || [])[1];
  if (id && !/^(INICIO|FIM)/.test(id)) aiSelect(aiState.selected === id ? '' : id);
}
