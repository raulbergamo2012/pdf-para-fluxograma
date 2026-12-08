'use strict';
/**
 * REVISOR DO FLUXOGRAMA (Gemini como revisor e copiloto)
 *
 *   analisar ──▶ notas (0–100) + problemas por gravidade (crítico / melhoria / adaptação)
 *            ──▶ o usuário escolhe o que corrigir ──▶ prévia validada ──▶ aplicar ──▶ analisar de novo (nota antes × depois)
 *
 * Duas fontes de problemas, sempre juntas:
 *   1. VERIFICAÇÕES AUTOMÁTICAS (locais, determinísticas): validadores do projeto (estrutura, critérios do tipo),
 *      cobertura do PDF, textos longos, decisões sem saída, elementos sem apoio no documento.
 *   2. GEMINI: revisão do fluxograma contra o PDF e as regras do tipo (saída estruturada, esquema conferido aqui).
 * As NOTAS são calculadas aqui a partir da lista final de problemas (e da avaliação do Gemini), não confiadas cegamente.
 * Toda correção sugerida passa por um ensaio (cópia + validadores) antes de poder ser aplicada.
 * Nada aqui conhece um documento específico.
 */
const { fromMermaid } = require('./model');
const { evaluate } = require('./prerender');
const { compactAction, compactQuestion } = require('./labels');
const { coverage, overlapScore, tokens } = require('./coverage');
const A = require('./assistant');

// ------------------------------------------------------------------------------------------------- categorias e notas
const CATEGORIES = {
  fidelidade: 'Fidelidade ao documento',
  logica: 'Lógica do processo',
  decisoes: 'Decisões e caminhos',
  visual: 'Organização visual',
  textos: 'Clareza dos textos',
  regrasTipo: 'Regras do tipo selecionado',
};
const WEIGHTS = { fidelidade: 0.25, logica: 0.2, decisoes: 0.15, visual: 0.1, textos: 0.1, regrasTipo: 0.2 };
const PENALTY = { critico: 25, melhoria: 6, adaptacao: 10 };
const SEVERITY_NAME = { critico: 'Problema crítico', melhoria: 'Melhoria recomendada', adaptacao: 'Adaptação' };
const CLASSES = ['Aprovado', 'Bom, com ajustes', 'Requer revisão', 'Problemas críticos'];

/** classificação pela nota geral e pela presença de problemas críticos ("perfeito" nunca é usado) */
function classify(geral, critical) {
  if (critical > 0) return geral >= 70 ? 'Requer revisão' : 'Problemas críticos';
  if (geral >= 85) return 'Aprovado';
  if (geral >= 70) return 'Bom, com ajustes';
  if (geral >= 50) return 'Requer revisão';
  return 'Problemas críticos';
}

/**
 * Notas por categoria: 100 menos as penalidades dos problemas daquela categoria (ignorados não contam);
 * com a avaliação do Gemini, 60% problemas + 40% Gemini. Categoria com problema crítico fica no máximo em 69.
 * Nota geral = média ponderada das categorias.
 */
function computeScores(problems, geminiScores = null) {
  const scores = {};
  for (const cat of Object.keys(CATEGORIES)) {
    const ps = problems.filter((p) => p.category === cat && !p.ignored);
    let s = Math.max(0, 100 - ps.reduce((t, p) => t + (PENALTY[p.severity] || 0), 0));
    const g = geminiScores && Number.isFinite(+geminiScores[cat]) ? Math.max(0, Math.min(100, Math.round(+geminiScores[cat]))) : null;
    if (g !== null) s = Math.round(0.6 * s + 0.4 * g);
    if (ps.some((p) => p.severity === 'critico')) s = Math.min(s, 69);
    scores[cat] = s;
  }
  scores.geral = Math.round(Object.entries(WEIGHTS).reduce((t, [c, w]) => t + w * scores[c], 0));
  if (problems.some((p) => p.severity === 'critico' && !p.ignored)) scores.geral = Math.min(scores.geral, 79);   // crítico pendente: nunca nota alta
  return scores;
}

// ------------------------------------------------------------------------------------------------- verificações automáticas
// critério do pré-desenho → categoria e gravidade (só os critérios que valem para o tipo entram)
const CRIT = {
  1: ['logica', 'critico'], 2: ['logica', 'critico'], 3: ['logica', 'critico'], 4: ['logica', 'critico'], 5: ['decisoes', 'critico'],
  6: ['logica', 'critico'], 8: ['decisoes', 'melhoria'], 9: ['regrasTipo', 'melhoria'], 10: ['regrasTipo', 'melhoria'],
  11: ['regrasTipo', 'critico'], 12: ['regrasTipo', 'critico'], 13: ['visual', 'melhoria'], 14: ['visual', 'melhoria'],
  15: ['fidelidade', 'critico'], 16: ['fidelidade', 'melhoria'], 17: ['decisoes', 'critico'], 18: ['decisoes', 'critico'],
  20: ['regrasTipo', 'critico'], 21: ['decisoes', 'melhoria'], 22: ['regrasTipo', 'melhoria'], 23: ['fidelidade', 'melhoria'],
};
const GENERAL = [1, 2, 3, 4, 5, 6, 8, 13, 14, 15, 16];
const FUNCTIONAL = [9, 10, 11, 12, 17, 18, 20, 21, 22, 23];
/** Funcional "simplificado": tipo raias sem nenhuma raia com elementos (o documento não identifica responsáveis) */
const isSimplified = (model, type) => type === 'raias' && !model.groups.some((g) => !g.parent && [...model.nodes.values()].some((n) => n.group === g.id));
const LANE_TALK = /\b(raias?|swimlanes?|respons[aá]ve(?:l|is)\s+(?:n[aã]o\s+)?(?:atribu|defin|identific|separ)|sem\s+respons[aá]ve)/i;
const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const words = (l) => String(l || '').replace(/\?$/, '').split(/\s+/).filter(Boolean).length;

/** trecho do documento mais ligado a um texto (para "Localizar no PDF") */
function bestExcerpt(text, about) {
  if (!text || !about) return '';
  const sents = String(text).split(/\n+|(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length > 6);
  const need = Math.min(2, tokens(about).length);
  const best = sents.map((s, i) => ({ s, i, sc: overlapScore(about, s) })).filter((x) => x.sc.hit >= Math.max(1, need)).sort((a, b) => b.sc.hit - a.sc.hit || b.sc.ratio - a.sc.ratio)[0];
  return best ? best.s.slice(0, 300) : '';
}
/** o trecho citado pelo Gemini existe mesmo no documento? */
function excerptInDoc(text, ex) {
  if (!ex) return false;
  const T = norm(text), E = norm(ex);
  if (E.length >= 8 && T.includes(E)) return true;
  const tk = tokens(ex);
  return tk.length >= 3 && overlapScore(ex, text).hit >= Math.ceil(tk.length * 0.8);
}

function localFindings(model, { type, text = '' }) {
  const out = [];
  const nodes = [...model.nodes.values()];
  const add = (p) => out.push({ source: 'verificação automática', operations: [], ...p });
  const lbl = (id) => model.nodes.get(id)?.label || '';
  // estrutura (início/fim, isolados, caminhos sem fim, conexões inválidas)
  for (const s of A.structuralProblems(model)) {
    const ids = [...String(s.detail).matchAll(/"([^"]+)"/g)].map((m) => nodes.find((n) => n.label === m[1])).filter(Boolean);
    if (ids.length) for (const n of ids) add({ severity: 'critico', category: 'logica', element: n.id, title: s.label, description: `"${n.label}": ${s.id === 'S4' ? 'não é alcançado a partir do Início' : s.id === 'S5' ? 'não tem caminho até o Fim' : s.detail}`, reason: 'Todo elemento precisa estar ligado ao fluxo e todo caminho precisa terminar no Fim.', suggestion: s.id === 'S4' ? 'Ligar o elemento ao passo anterior correto.' : 'Ligar o elemento ao próximo passo ou ao Fim.' });
    else add({ severity: 'critico', category: 'logica', element: '', title: s.label, description: s.detail, reason: 'Estrutura inválida do fluxograma.', suggestion: 'Corrigir a estrutura (início, fim e conexões).' });
  }
  // decisões sem duas saídas
  for (const n of nodes.filter((x) => x.type === 'decision')) {
    const outs = model.edges.filter((e) => e.from === n.id);
    if (outs.length < 2) add({ severity: 'critico', category: 'decisoes', element: n.id, title: 'Pergunta sem dois caminhos', description: `"${n.label}" é uma pergunta, mas só tem ${outs.length === 1 ? 'um caminho' : 'nenhum caminho'}.`, reason: 'Uma pergunta precisa de dois caminhos (Sim e Não). Com um só, não há escolha: é uma atividade.', pdfExcerpt: bestExcerpt(text, n.label), suggestion: 'No Editor manual, troque o losango por um retângulo (atividade) ou ligue o caminho que falta, se o documento trouxer.', operations: [{ op: 'set_type', id: n.id, shape: 'process' }] });
    else if (outs.some((e) => !e.label)) add({ severity: 'melhoria', category: 'decisoes', element: n.id, title: 'Caminhos sem Sim/Não', description: `Saídas de "${n.label}" sem identificação (Sim/Não).`, reason: 'Sem rótulo, não dá para saber qual caminho corresponde a qual resposta.', suggestion: 'No Editor manual, escreva Sim e Não nas ligações que saem da pergunta.' });
  }
  // textos longos (com correção segura de texto)
  for (const n of nodes) {
    if (['start', 'end', 'note'].includes(n.type) || words(n.label) <= 5) continue;
    const short = n.type === 'decision' ? compactQuestion(n.label) : compactAction(n.label);
    const op = short && short !== n.label && words(short) <= 5 ? [{ op: 'update_node', id: n.id, label: short }] : [];
    add({ severity: 'melhoria', category: 'textos', element: n.id, title: 'Texto longo demais', description: `"${n.label}" tem ${words(n.label)} palavras.`, reason: 'Caixas com até 5 palavras são mais fáceis de ler.', suggestion: op.length ? `No Editor manual, troque o texto por "${short}".` : 'No Editor manual, encurte o texto mantendo o verbo e o objeto principal.', operations: op });
  }
  // etapas do PDF que não aparecem no fluxo
  if (text) {
    try {
      // só o que não tem NENHUMA palavra em comum com o fluxo (sinônimos como "verifica" → "Conferir dados" ficam para o Gemini)
      const labels = nodes.filter((n) => !['start', 'end'].includes(n.type)).map((n) => n.label);
      const missing = coverage(model, { text }).missing.filter((m) => !labels.some((l) => overlapScore(l, m.text).hit >= 1));
      for (const m of missing.slice(0, 12)) add({ severity: 'critico', category: 'fidelidade', element: '', title: 'Falta um passo do PDF', description: `O PDF diz "${m.text}", mas isso não aparece no fluxograma.`, reason: 'Todo passo do documento deve estar no fluxograma.', pdfExcerpt: m.text, suggestion: 'No Editor manual, inclua esse passo no ponto certo do fluxo e ligue-o às etapas vizinhas.' });
    } catch { /* texto sem instruções reconhecíveis */ }
    // elementos sem nenhum apoio no documento → adaptação
    for (const n of nodes) {
      if (!['process', 'io', 'decision'].includes(n.type) || n.classes?.has?.('resultado')) continue;
      const tk = tokens(n.label);
      if (tk.length && overlapScore(n.label, text).hit === 0) add({ severity: 'adaptacao', category: 'fidelidade', element: n.id, title: 'Passo que não está no PDF', description: `"${n.label}" não aparece no documento.`, reason: 'O fluxograma deve seguir o documento; o que não está nele precisa da sua confirmação.', suggestion: 'Se não fizer parte do processo, retire essa etapa no Editor manual; se fizer, pode ignorar este ponto.', operations: [{ op: 'remove_node', id: n.id }] });
    }
  }
  // critérios do pré-desenho que valem para o tipo
  // no Funcional simplificado não há raias de propósito: os critérios de raias/responsáveis não se aplicam
  const ids = new Set(type === 'raias' ? [...GENERAL, ...FUNCTIONAL].filter((i) => !(isSimplified(model, type) && [11, 12, 20, 22].includes(i))) : GENERAL);
  const hasStruct = out.some((p) => p.category === 'logica');
  for (const c of evaluate(model, { text })) {
    if (c.ok || !ids.has(c.id) || !CRIT[c.id]) continue;
    if (hasStruct && [1, 2, 3, 4, 6].includes(c.id)) continue;   // já detalhado acima, elemento por elemento
    if (c.id === 5 && out.some((p) => p.title === 'Pergunta sem dois caminhos' || p.title === 'Caminhos sem Sim/Não')) continue;
    const [category, severity] = CRIT[c.id];
    const el = nodes.find((n) => n.label.length > 3 && String(c.detail).includes(n.label));
    add({ severity, category, element: el ? el.id : '', title: c.label, description: c.detail || c.label, reason: `Regra ${type === 'raias' ? 'do Fluxograma Funcional' : 'geral'} do projeto (critério ${c.id}).`, pdfExcerpt: el ? bestExcerpt(text, el.label) : '', suggestion: 'Ajustar conforme a regra.' });
  }
  return out.map((p) => ({ ...p, elementLabel: p.element ? lbl(p.element) : '' }));
}

// ------------------------------------------------------------------------------------------------- Gemini
const OP_ITEM = A.GEMINI_SCHEMA.properties.operations.items;
const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'Resumo da análise em 1–3 frases, em português do Brasil. Nunca diga que está "perfeito".' },
    scores: {
      type: 'object',
      properties: Object.fromEntries(Object.keys(CATEGORIES).map((k) => [k, { type: 'integer', minimum: 0, maximum: 100, description: CATEGORIES[k] }])),
      required: Object.keys(CATEGORIES),
    },
    problems: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['critico', 'melhoria', 'adaptacao'], description: 'critico = quebra ou altera a lógica; melhoria = clareza/apresentação; adaptacao = conteúdo não comprovado pelo PDF' },
          category: { type: 'string', enum: Object.keys(CATEGORIES) },
          element: { type: 'string', description: 'id do elemento afetado (da estrutura JSON) ou vazio' },
          title: { type: 'string', description: 'título curto; para um problema já listado na análise anterior, use o MESMO título' },
          description: { type: 'string' },
          reason: { type: 'string', description: 'por que é um problema' },
          pdfExcerpt: { type: 'string', description: 'trecho COPIADO do documento que comprova o problema, ou vazio' },
          suggestion: { type: 'string', description: 'como melhorar: instrução prática para a pessoa fazer no Editor manual (ex.: Troque o texto "A" por "B"; ligue "X" a "Y")' },
        },
        required: ['severity', 'category', 'title', 'description', 'reason', 'suggestion'],
      },
    },
    strengths: { type: 'array', items: { type: 'string' }, description: '2 a 5 pontos fortes do fluxograma, cada um em uma frase curta (o que está bom)' },
    recommendRedo: { type: 'boolean', description: 'true só se a lógica estiver muito errada ou o tipo for inadequado e correções parciais não bastarem' },
    redoReason: { type: 'string' },
  },
  required: ['summary', 'scores', 'strengths', 'problems'],
};

function checkReview(d) {
  const e = [];
  if (!d || typeof d !== 'object' || Array.isArray(d)) return ['a resposta não é um objeto JSON'];
  if (typeof d.summary !== 'string') e.push('summary ausente');
  if (!d.scores || typeof d.scores !== 'object') e.push('scores ausente');
  else for (const k of Object.keys(CATEGORIES)) if (!Number.isFinite(+d.scores[k]) || +d.scores[k] < 0 || +d.scores[k] > 100) e.push(`scores.${k} inválido`);
  if (!Array.isArray(d.problems)) e.push('problems deve ser uma lista');
  if (d.strengths !== undefined && !Array.isArray(d.strengths)) e.push('strengths deve ser uma lista');
  for (const [i, p] of (Array.isArray(d.problems) ? d.problems : []).entries()) {
    if (!p || typeof p !== 'object') { e.push(`problems[${i}] não é objeto`); continue; }
    if (!['critico', 'melhoria', 'adaptacao'].includes(p.severity)) e.push(`problems[${i}].severity inválido`);
    if (!CATEGORIES[p.category]) e.push(`problems[${i}].category inválido`);
    if (typeof p.title !== 'string' || !p.title.trim()) e.push(`problems[${i}].title ausente`);
  }
  return e;
}

function reviewSystem(type, simplified = false) {
  return `Você é o Gemini — Assistente do Fluxograma, atuando como REVISOR. Avalie o fluxograma ATUAL
(estrutura JSON) contra o documento (texto do PDF) e as regras do tipo. Você NÃO altera o fluxograma: dá uma nota,
diz o que está bom e o que melhorar. A pessoa faz as mudanças sozinha no Editor manual e depois pede nova avaliação.

Tipo atual: ${simplified ? 'Fluxograma Funcional SIMPLIFICADO (por etapas, sem raias)' : A.typeName(type)}. Use os critérios deste tipo. ${type !== 'raias' ? 'Este tipo NÃO usa raias: nunca exija raias nem responsáveis separados.' : simplified ? 'Este fluxograma está SEM raias de propósito (o documento não identifica responsáveis suficientes): NÃO aponte falta de raias, de responsáveis ou de passagens entre responsáveis.' : ''}
${A.TYPE_RULES[type] || A.TYPE_RULES.decisao}
${A.COMMON_RULES}

Analise: fidelidade ao PDF, cobertura das etapas, ordem das atividades, decisões, caminhos Sim/Não, retornos,
reconvergências, conexões, elementos isolados, linhas sem destino, símbolos, tamanho dos textos, legibilidade, fases,
responsáveis (só se o tipo usar raias) e as regras do tipo.

Gravidade:
- critico: altera ou quebra a lógica (decisão inventada, atividade obrigatória ignorada, caminho sem fim, conexão
  inválida, atividade isolada, responsável incorreto, etapa do PDF removida);
- melhoria: clareza ou apresentação (texto longo, título genérico, símbolo inadequado, cruzamento de linhas,
  espaçamento ruim, atividade duplicada);
- adaptacao: algo no fluxograma que não está comprovado pelo PDF.

O que está bom (strengths): de 2 a 5 frases curtas e concretas sobre acertos reais (ex.: "Segue a ordem do documento").
O que melhorar (problems): para cada um, elemento afetado (id), descrição, motivo, trecho do PDF COPIADO literalmente
(ou vazio) e a sugestão como INSTRUÇÃO PRÁTICA para o Editor manual (trocar um texto, ligar/desligar etapas, mudar o
símbolo, incluir ou retirar uma etapa). Não sugira inventar atividades, responsáveis, decisões ou retornos que não
estão no documento. "verificacoesAutomaticas" traz o que os validadores do app já encontraram: confirme, complemente,
não repita com outras palavras. Se houver "analiseAnterior", use os mesmos títulos para os mesmos problemas e reconheça
o que a pessoa já corrigiu (nos pontos fortes).
LINGUAGEM (o usuário não é técnico): título com até 6 palavras, direto (ex.: "Digitar o nome é obrigatório");
descrição em UMA frase curta; motivo em UMA frase. NUNCA escreva ids internos (P3, D4, E6…), nomes de campos, "nó",
"JSON" nem o código do tipo ("raias", "decisao"): cite as etapas pelo texto entre aspas.
Notas de 0 a 100 por categoria. Nunca use "perfeito". Responda em português do Brasil, só no JSON do esquema.`;
}

/** troca ids internos (P3, D4…) e códigos de tipo por palavras que o usuário entende */
function humanize(text, model) {
  let t = String(text || '');
  const lbl = (id) => model.nodes.get(id)?.label;
  t = t.replace(/\b([Oo]s?|[Aa]s?|[Nn]os?|[Nn]as?|[Dd]os?|[Dd]as?)?\s*(n[óo]s?|elementos?|caixas?)\s+([A-Z]{1,6}\d*)\b/g, (m, art, _w, id) => (lbl(id) ? `${art ? (/^[Oo]s?$/.test(art) ? 'a etapa' : /^[Nn]/.test(art) ? 'na etapa' : /^[Dd]/.test(art) ? 'da etapa' : 'a etapa') + ' ' : 'etapa '}"${lbl(id)}"` : m));
  t = t.replace(/\s*\(([A-Z]{1,6}\d+|INICIO|FIM)\)/g, (m, id) => (lbl(id) ? '' : m));
  t = t.replace(/(["'“])([A-Z]{1,6}\d+)(["'”])/g, (m, a, id) => (lbl(id) ? `"${lbl(id)}"` : m));
  t = t.replace(/\b([A-Z]{1,3}\d{1,3})\b/g, (m, id) => (lbl(id) ? `"${lbl(id)}"` : m));
  t = t.replace(/tipo\s+(?:do fluxograma\s+)?(?:est[áa]\s+)?definido como\s+['"]?(raias|processo|decisao)['"]?\s*(\([^)]*\))?/gi, (m, k) => `tipo ${k === 'raias' ? 'Funcional' : k === 'processo' ? 'de Processo' : 'de Decisão'}`);
  t = t.replace(/\b(intent|operations|JSON|schema|update_node|set_type|add_edge|remove_node)\b/g, '').replace(/\s{2,}/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** "antes → depois" de uma correção, em até 3 linhas curtas (vem do ensaio da correção) */
function changeLines(diff, max = 3) {
  if (!diff) return [];
  const out = [];
  for (const c of diff.changed || []) for (const x of c.changes) {
    const m = /^texto: "(.*)" → "(.*)"$/.exec(x);
    if (m) out.push(`“${m[1]}” → “${m[2]}”`);
    else if (/^símbolo: decision → /.test(x)) out.push(`“${c.label}” deixa de ser pergunta`);
    else if (/^símbolo: .* → decision/.test(x)) out.push(`“${c.label}” vira pergunta (Sim/Não)`);
    else if (/^responsável: /.test(x)) out.push(`“${c.label}”: ${x.replace(/^responsável: /, 'responsável ')}`);
  }
  for (const a of diff.added || []) out.push(`+ “${a.label}”`);
  for (const r of diff.removed || []) out.push(`− “${r.label}”`);
  for (const e of diff.edgesAdded || []) if (out.length < max + 2) out.push(`+ ligação ${e.replace(/ → /, ' → ')}`);
  if (diff.phasesChanged && !out.length) out.push('Nomes das fases ajustados');
  return [...new Set(out)].slice(0, max);
}

/** une os problemas do Gemini aos automáticos (sem duplicar o mesmo elemento/categoria) */
function mergeProblems(local, fromGemini) {
  const out = [...local];
  for (const g of fromGemini) {
    const twin = out.find((p) => (g.element && p.element === g.element && p.category === g.category) || norm(p.title) === norm(g.title) && (p.element || '') === (g.element || ''));
    if (twin) {
      // o automático garante a gravidade e a correção; o Gemini acrescenta explicação
      if (g.description && g.description.length > twin.description.length) twin.description = g.description;
      if (g.reason) twin.reason = g.reason;
      if (g.suggestion) twin.suggestion = g.suggestion;
      if (!twin.pdfExcerpt && g.pdfExcerpt) twin.pdfExcerpt = g.pdfExcerpt;
      if (!twin.operations.length && g.operations.length) twin.operations = g.operations;
      twin.source = 'verificação automática + Gemini';
    } else out.push(g);
  }
  return out;
}

// identidade de um problema entre análises: o id do elemento (estável nas correções) ou o título
const problemKey = (p) => `${p.category}|${p.element ? '#' + p.element + '|' + norm(p.title).slice(0, 24) : norm(p.title).slice(0, 48) + '|' + norm(p.pdfExcerpt || p.description || '').slice(0, 40)}|${p.severity === 'adaptacao' ? 'a' : 'p'}`;

/** ensaio de cada correção sugerida: aplica numa cópia e passa pelos validadores */
function dryRun(base, p, { type, text }) {
  if (!p.operations?.length) return { change: [], fixValid: false, safe: false, fixKind: '' };
  const errs = A.checkSchema({ intent: 'editar', message: 'x', operations: p.operations, warnings: [], requiresConfirmation: true });
  if (errs.length) return { change: [], fixValid: false, safe: false, fixKind: '', fixError: errs.join('; ') };
  const g = A.fromGeminiOps(p.operations);
  const pv = A.buildPreview(base, { message: p.title, operations: g.ops }, { type, text, extraAdaptations: g.adapt });
  const ok = !!pv.previewCode && !pv.incompatibleRequest && !pv.empty && pv.validation?.ok;
  const kinds = new Set(g.ops.map(A.kindOf));
  const fixKind = kinds.has('lógica') ? 'lógica' : kinds.has('texto') ? 'texto' : 'visual';
  return { change: ok ? changeLines(pv.diff) : [], fixValid: ok, fixKind, safe: ok && fixKind !== 'lógica' && !(pv.adaptations || []).length, fixError: ok ? '' : (pv.incompatibleRequest ? 'incompatível com o tipo' : pv.validation && !pv.validation.ok ? pv.validation.problems.map((x) => x.label).join('; ') : pv.message || '') };
}

/** comparação com a análise anterior: nota antes × depois, resolvidos, restantes, novos */
function compareReports(prev, next, changes = 0) {
  if (!prev) return null;
  const pk = new Map((prev.problems || []).filter((p) => !p.ignored).map((p) => [p.key || problemKey(p), p]));
  const nk = new Map((next.problems || []).filter((p) => !p.ignored).map((p) => [p.key || problemKey(p), p]));   // ignorados não contam nos dois lados
  return {
    before: prev.scores?.geral ?? null, after: next.scores.geral, delta: next.scores.geral - (prev.scores?.geral ?? next.scores.geral),
    classificationBefore: prev.classification, classificationAfter: next.classification,
    resolved: [...pk].filter(([k]) => !nk.has(k)).map(([, p]) => p.title + (p.elementLabel ? ` — ${p.elementLabel}` : '')),
    remaining: [...nk].filter(([k]) => pk.has(k)).map(([, p]) => p.title + (p.elementLabel ? ` — ${p.elementLabel}` : '')),
    newProblems: [...nk].filter(([k]) => !pk.has(k)).map(([, p]) => p.title + (p.elementLabel ? ` — ${p.elementLabel}` : '')),
    changes,
  };
}

/**
 * Análise completa.
 * @param req { code, type, text, title, previous (relatório anterior), changes (nº de alterações desde ele), versionLabel }
 */
async function analyze(req, gem = require('./gemini')) {
  const code = String(req.code || '');
  const type = req.type && A.TYPE_INFO[req.type] ? req.type : A.typeOfCode(code);
  const text = String(req.text || '');
  const base = fromMermaid(code);
  const local = localFindings(base, { type, text });
  const simplified = isSimplified(base, type);
  const ctx = {
    tipo: type, nomeDoTipo: simplified ? 'Fluxograma Funcional simplificado (por etapas, sem raias)' : A.typeName(type),
    formato: simplified ? 'SIMPLIFICADO: o documento não identifica responsáveis suficientes, por isso o fluxograma é organizado só por etapas, SEM raias, de propósito. Não aponte falta de raias nem de responsáveis.' : '', direcao: base.direction, versaoAtual: req.versionLabel || 'Original',
    fluxograma: A.toJSON(base, type),
    documento: { titulo: req.title || '', texto: text.slice(0, 200000), cortado: text.length > 200000 },
    verificacoesAutomaticas: local.map((p) => ({ gravidade: p.severity, categoria: p.category, elemento: p.element, titulo: p.title, descricao: p.description })),
    analiseAnterior: req.previous ? { notaGeral: req.previous.scores?.geral, problemas: (req.previous.problems || []).map((p) => ({ titulo: p.title, elemento: p.element, gravidade: p.severity, ignorado: !!p.ignored })) } : null,
  };
  const system = reviewSystem(type, simplified);
  const conv = [{ role: 'user', parts: [{ text: `CONTEXTO ATUAL (JSON):\n${JSON.stringify(ctx)}\n\nPEDIDO DO USUÁRIO: Analise o fluxograma atual.` }] }];
  let r;
  try {
    r = await gem.generateJSON({ system, contents: conv, schema: REVIEW_SCHEMA });
    let errs = checkReview(r.data);
    if (errs.length) {
      r = await gem.generateJSON({ system, schema: REVIEW_SCHEMA, contents: [...conv, { role: 'model', parts: [{ text: r.raw || JSON.stringify(r.data) }] }, { role: 'user', parts: [{ text: `Sua resposta não seguiu o esquema: ${errs.join('; ')}. Responda de novo, só com o JSON correto.` }] }] });
      errs = checkReview(r.data);
      if (errs.length) { const e = new Error('O Gemini respondeu fora do formato combinado, mesmo depois de uma nova tentativa. Nada foi alterado.'); e.code = 'schema'; e.detail = errs.join('; '); throw e; }
    }
  } catch (e) { return { type, ...A.errorOut(e) }; }

  const d = r.data;
  const fromGemini = d.problems.map((p) => {
    const el = p.element && base.nodes.has(p.element) ? p.element : (p.element ? A.findNode(base, p.element)?.id || '' : '');
    const ops = Array.isArray(p.operations) ? p.operations.filter((o) => o && A.OPS.includes(o.op)) : [];
    // trecho do PDF: só o que existe no documento (senão, o trecho mais parecido — nunca um trecho inventado)
    const ex = excerptInDoc(text, p.pdfExcerpt) ? String(p.pdfExcerpt).slice(0, 300) : bestExcerpt(text, p.pdfExcerpt || (el ? base.nodes.get(el).label : ''));
    const H = (x) => humanize(x, base);
    return { source: 'Gemini', severity: p.severity, category: p.category, element: el, elementLabel: el ? base.nodes.get(el).label : '', title: H(String(p.title).slice(0, 120)), description: H(p.description), reason: H(p.reason), pdfExcerpt: ex, suggestion: H(p.suggestion), operations: ops };
  }).filter((p) => !((type !== 'raias' || simplified) && LANE_TALK.test(`${p.title} ${p.description} ${p.suggestion}`)));   // nunca cobrar raias onde o formato não usa
  const ignored = new Set(Array.isArray(req.ignoredKeys) ? req.ignoredKeys : []);
  const problems = mergeProblems(local, fromGemini).map((p, i) => { const key = problemKey(p); return { id: `p${i + 1}`, ...p, key, ignored: ignored.has(key), ...dryRun(base, p, { type, text }) }; });
  const order = { critico: 0, adaptacao: 1, melhoria: 2 };
  problems.sort((a, b) => order[a.severity] - order[b.severity]);
  const scores = computeScores(problems, d.scores);
  const critical = problems.filter((p) => p.severity === 'critico').length;
  const classification = classify(scores.geral, critical);
  const recommendRedo = !!d.recommendRedo || critical >= 5 || scores.geral < 40;
  const report = {
    id: 'r' + Date.now().toString(36), at: Date.now(), type, typeName: A.typeName(type), model: r.model, versionLabel: req.versionLabel || '',
    summary: String(d.summary || '').replace(/\bperfeit[oa]s?\b/gi, 'muito bom'), scores, classification,
    strengths: (Array.isArray(d.strengths) ? d.strengths : []).map((x) => humanize(String(x), base).replace(/\bperfeit[oa]s?\b/gi, 'muito bom')).filter(Boolean).slice(0, 5),
    counts: { critico: critical, melhoria: problems.filter((p) => p.severity === 'melhoria').length, adaptacao: problems.filter((p) => p.severity === 'adaptacao').length },
    problems, recommendRedo, redoReason: recommendRedo ? (d.redoReason || (critical >= 5 ? `${critical} problemas críticos: correções parciais podem não bastar.` : 'A nota geral está muito baixa.')) : '',
    categories: CATEGORIES,
  };
  report.comparison = compareReports(req.previous, report, req.changes || 0);
  return report;
}

/**
 * Correção dos problemas escolhidos (um, vários, os críticos ou os ajustes seguros): devolve uma PRÉVIA validada.
 * Usa as operações já ensaiadas na análise; se faltar operação ou a combinação não passar na validação, pede ao Gemini.
 */
async function fixProblems(req, gem = require('./gemini')) {
  const code = String(req.code || '');
  const type = req.type && A.TYPE_INFO[req.type] ? req.type : A.typeOfCode(code);
  const text = String(req.text || '');
  const problems = (req.problems || []).filter((p) => p && p.title);
  if (!problems.length) return { type, info: true, message: 'Nenhum problema selecionado.' };
  const base = fromMermaid(code);
  const okOps = (p) => Array.isArray(p.operations) && p.operations.length && !A.checkSchema({ intent: 'editar', message: 'x', operations: p.operations, warnings: [], requiresConfirmation: true }).length;
  // 1) correções já ensaiadas, aplicadas juntas numa cópia
  let ready = problems.filter(okOps), pending = problems.filter((p) => !okOps(p));
  let step = null;
  if (ready.length) {
    const g = A.fromGeminiOps(ready.flatMap((p) => p.operations));
    step = A.buildPreview(base, { message: '', operations: g.ops }, { type, text, extraAdaptations: g.adapt });
    if (!(step.previewCode && !step.incompatibleRequest && step.validation.ok)) { pending = problems; ready = []; step = null; }   // não combinam: tudo para o Gemini
  }
  const msgReady = ready.length ? (ready.length === 1 ? `Correção: ${ready[0].title}.` : `${ready.length} correções prontas aplicadas.`) : '';
  if (!pending.length) return { type, provider: 'gemini', ...step, message: problems.length === 1 ? `Correção: ${problems[0].title}.` : `Correção de ${problems.length} problemas.`, fixed: ready.map((p) => p.id), via: 'correções da análise', requiresConfirmation: true };
  // 2) o que falta vai ao Gemini, já sobre o resultado das correções prontas
  const mid = step ? step.previewCode : code;
  const list = pending.map((p, i) => `${i + 1}. [${p.severity}] ${p.title}${p.elementLabel ? ` (etapa "${p.elementLabel}")` : ''}: ${p.description} Sugestão: ${p.suggestion}`).join('\n');
  const res = await A.geminiEdit({ ...req, code: mid, type, request: `Corrija somente estes problemas da análise, sem mudar o resto do fluxograma:\n${list}` }, gem);
  if (!res.previewCode) {
    // o Gemini não conseguiu (ou não respondeu): mostra pelo menos as correções prontas
    if (step) return { type, provider: 'gemini', ...step, message: `${msgReady} O Gemini não conseguiu propor o restante: ${res.short || res.message}`, warnings: [...(step.warnings || []), `Não corrigido agora: ${pending.map((p) => p.title).join('; ')}`], fixed: ready.map((p) => p.id), via: 'correções da análise', requiresConfirmation: true };
    return { ...res, fixed: [], via: 'Gemini' };
  }
  if (!step) return { ...res, fixed: res.validation?.ok ? problems.map((p) => p.id) : [], via: 'Gemini' };
  // 3) prévia única: original → resultado final, validada contra o original
  const fin = fromMermaid(res.previewCode);
  const v = A.validate(base, fin, { type, text });
  const adaptations = [...new Set([...(step.adaptations || []), ...(res.adaptations || []), ...(v.adaptationChecks || []).map((c) => `${c.label}: ${c.detail || ''}`.replace(/:\s*$/, ''))])];
  return {
    ...res, type, previewCode: res.previewCode, diff: A.diff(base, fin), validation: v, adaptations,
    adaptationQuestion: adaptations.length ? (res.adaptationQuestion || step.adaptationQuestion || A.NOT_FOUND) : '',
    effectiveMode: [step.effectiveMode, res.effectiveMode].includes('lógica') ? 'lógica' : [step.effectiveMode, res.effectiveMode].includes('texto') ? 'texto' : 'visual',
    message: `${msgReady} ${res.message}`.trim(), warnings: [...new Set([...(step.warnings || []), ...(res.warnings || [])])],
    fixed: v.ok ? problems.map((p) => p.id) : [], via: 'correções da análise + Gemini', requiresConfirmation: true,
  };
}

module.exports = { humanize, changeLines, isSimplified, analyze, fixProblems, localFindings, computeScores, classify, compareReports, problemKey, checkReview, REVIEW_SCHEMA, CATEGORIES, WEIGHTS, PENALTY, CLASSES, SEVERITY_NAME, excerptInDoc, bestExcerpt };
