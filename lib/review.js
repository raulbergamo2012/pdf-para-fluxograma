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
const { compactAction, compactQuestion, checkActivity } = require('./labels');
const { shortenAction, extractActor } = require('./shorten');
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

/** onde fica uma etapa: entre quais etapas, em qual raia e em qual fase (para "Onde:" no painel) */
function locate(model, id, type) {
  const n = model.nodes.get(id);
  if (!n) return '';
  const q = (x) => `"${x}"`;
  const name = (nid) => model.nodes.get(nid)?.label;
  const prev = [...new Set(model.edges.filter((e) => e.to === id && e.from !== id).map((e) => name(e.from)).filter(Boolean))];
  const next = [...new Set(model.edges.filter((e) => e.from === id && e.to !== id).map((e) => name(e.to)).filter(Boolean))];
  const lane = type === 'raias' ? model.groups.find((g) => g.id === n.group && !g.parent)?.title : '';
  const phase = (/^%%\s*etapa:\s*(.+?)\s*::(.*)$/i.exec((model.header || []).find((h) => new RegExp(`::.*(?:^|\\s)${id}(?:\\s|$)`).test(h)) || '') || [])[1];
  const parts = [];
  if (prev.length && next.length) parts.push(`entre ${prev.slice(0, 2).map(q).join(' / ')} e ${next.slice(0, 2).map(q).join(' / ')}`);
  else if (prev.length) parts.push(`depois de ${prev.slice(0, 2).map(q).join(' / ')}`);
  else if (next.length) parts.push(`antes de ${next.slice(0, 2).map(q).join(' / ')}`);
  if (lane && lane.trim()) parts.push(`na raia ${q(lane)}`);
  if (phase) parts.push(`na fase ${q(phase)}`);
  return parts.length ? `${q(n.label)}, ${parts.join(', ')}` : q(n.label);
}
/** vizinhos no fluxo de um passo do PDF que falta: o passo do documento antes e depois que já estão no fluxo */
function missingPlace(model, items, missingText) {
  const i = items.findIndex((x) => x.text === missingText);
  const steps = [...model.nodes.values()].filter((n) => !['start', 'end', 'note'].includes(n.type));
  // passo do documento → etapa do fluxo (pela cobertura ou, se ela não achou, pela etapa com mais palavras em comum)
  const nodeOf = (x) => (x.node && model.nodes.has(x.node) ? model.nodes.get(x.node)
    : steps.map((n) => ({ n, h: overlapScore(n.label, x.text).hit, back: n.classes?.has?.('erro') || model.edges.some((e) => e.from === n.id && (model.nodes.get(e.to)?.order ?? 1e9) < (n.order ?? 0)) }))
      // empate: prefere o caminho principal (não o de correção/retorno) e a etapa mais adiante
      .filter((y) => y.h >= 1).sort((a, b) => b.h - a.h || a.back - b.back || (b.n.order || 0) - (a.n.order || 0))[0]?.n || null);
  // etapas de correção/retorno (o "Não" que volta) não servem de referência: o passo novo vai no caminho principal
  const isBack = (n) => n.classes?.has?.('erro') || model.edges.some((e) => e.from === n.id && (model.nodes.get(e.to)?.order ?? 1e9) < (n.order ?? 0));
  const main = (n) => (n && !isBack(n) ? n : null);
  const before = items.slice(0, i).reverse().map((x) => main(nodeOf(x))).find(Boolean);
  let after = items.slice(i + 1).map((x) => main(nodeOf(x))).find(Boolean);
  // sem passo seguinte no documento: o próximo do fluxo depois de "before" (se for um só)
  if (before && !after) {
    const nx = model.edges.filter((e) => e.from === before.id).map((e) => model.nodes.get(e.to)).filter((n) => n && !isBack(n));
    if (nx.length === 1) after = nx[0];
  }
  return { before: before?.label, after: after?.label };
}
/** frase do documento → texto curto de caixa ("O financeiro realiza o pagamento" → "Pagar") */
function boxText(sentence) {
  const t = String(sentence).replace(/\s*[>»→]+\s*$/, '').trim();
  const x = shortenAction(t) || t;
  if (/^verificar\s+se\b/i.test(x)) return checkActivity(x) || compactAction(x);
  return compactAction(x) || x;
}
const EDITOR_HOW = {
  open: 'Clique em "Abrir o Editor manual" (no fim deste painel).',
  text: 'Clique duas vezes na caixa para editar o texto.',
  save: 'Clique em "Salvar Edições" e depois em "Analisar novamente".',
};

function localFindings(model, { type, text = '' }) {
  const out = [];
  const nodes = [...model.nodes.values()];
  const add = (p) => out.push({ source: 'verificação automática', operations: [], steps: [], where: p.element ? locate(model, p.element, type) : '', whatToWrite: '', ...p });
  const lbl = (id) => model.nodes.get(id)?.label || '';
  // estrutura (início/fim, isolados, caminhos sem fim, conexões inválidas)
  for (const s of A.structuralProblems(model)) {
    const ids = [...String(s.detail).matchAll(/"([^"]+)"/g)].map((m) => nodes.find((n) => n.label === m[1])).filter(Boolean);
    if (ids.length) for (const n of ids) {
      const lost = s.id === 'S4';
      add({ severity: 'critico', category: 'logica', element: n.id, title: lost ? 'Etapa solta, sem ligação de entrada' : 'Caminho que não chega ao Fim', description: lost ? `Nenhuma seta chega em "${n.label}", então ninguém passa por essa etapa.` : `Depois de "${n.label}" o fluxo para: não há seta levando até o Fim.`, reason: 'Todo passo precisa estar ligado ao fluxo, e todo caminho precisa terminar no Fim.', suggestion: lost ? `Ligue o passo que vem antes de "${n.label}" a ele.` : `Ligue "${n.label}" ao próximo passo do processo (ou ao Fim, se for o último).`,
        steps: [EDITOR_HOW.open, lost ? `Passe o mouse no passo anterior a "${n.label}" e puxe uma das bolinhas azuis até "${n.label}".` : `Passe o mouse em "${n.label}" e puxe uma das bolinhas azuis até o próximo passo (ou até "Fim").`, EDITOR_HOW.save] });
    }
    else add({ severity: 'critico', category: 'logica', element: '', title: s.label, description: s.detail, reason: 'A estrutura do fluxograma está incompleta.', suggestion: 'Confira se há um Início, um Fim e se todas as setas ligam duas etapas.', steps: [EDITOR_HOW.open, 'Confira o Início, o Fim e as setas soltas.', EDITOR_HOW.save] });
  }
  // decisões sem duas saídas
  for (const n of nodes.filter((x) => x.type === 'decision')) {
    const outs = model.edges.filter((e) => e.from === n.id);
    if (outs.length < 2) {
      const short = compactAction(n.label.replace(/\?$/, '').replace(/^(deseja|quer|precisa|vai)\s+/i, ''));
      add({ severity: 'critico', category: 'decisoes', element: n.id, title: 'Pergunta sem dois caminhos', description: `"${n.label}" está como pergunta (losango), mas só sai ${outs.length === 1 ? 'um caminho' : 'nenhum caminho'} dela. Então, na prática, não há escolha.`, reason: 'Um losango precisa de dois caminhos (Sim e Não). Com um só, ele é uma atividade comum.', pdfExcerpt: bestExcerpt(text, n.label), suggestion: `Transforme em atividade (retângulo)${short ? ` com o texto "${short}"` : ''}. Se o documento disser o que acontece no "Não", ligue esse caminho em vez disso.`, whatToWrite: short || '', operations: [{ op: 'set_type', id: n.id, shape: 'process' }],
        steps: [EDITOR_HOW.open, `Clique com o botão direito em "${n.label}" e troque o formato para retângulo (ou apague o losango e arraste um retângulo da coluna "Formas" para o mesmo lugar, refazendo as setas).`, short ? `Clique duas vezes no retângulo e escreva: ${short}` : EDITOR_HOW.text, EDITOR_HOW.save] });
    } else if (outs.some((e) => !e.label)) add({ severity: 'melhoria', category: 'decisoes', element: n.id, title: 'Caminhos sem Sim/Não', description: `As setas que saem de "${n.label}" não dizem qual é o "Sim" e qual é o "Não".`, reason: 'Sem esse rótulo, quem lê não sabe qual caminho seguir.', suggestion: 'Escreva "Sim" e "Não" nas setas que saem da pergunta.', whatToWrite: 'Sim / Não',
      steps: [EDITOR_HOW.open, `Clique duas vezes em cada seta que sai de "${n.label}" e escreva "Sim" ou "Não".`, EDITOR_HOW.save] });
  }
  // textos longos (com o texto curto sugerido)
  for (const n of nodes) {
    if (['start', 'end', 'note'].includes(n.type) || words(n.label) <= 5) continue;
    const short = n.type === 'decision' ? compactQuestion(n.label) : compactAction(n.label);
    const ok = short && short !== n.label && words(short) <= 5;
    const op = ok ? [{ op: 'update_node', id: n.id, label: short }] : [];
    add({ severity: 'melhoria', category: 'textos', element: n.id, title: 'Texto longo demais', description: `"${n.label}" tem ${words(n.label)} palavras. Fica difícil de ler dentro da caixa.`, reason: 'Caixas com até 5 palavras são lidas de relance.', suggestion: ok ? `Troque por "${short}": diz o mesmo com menos palavras.` : 'Deixe só o verbo e o objeto principal (até 5 palavras).', whatToWrite: ok ? short : '', operations: op,
      steps: [EDITOR_HOW.open, ok ? `Clique duas vezes em "${n.label}" e troque o texto por: ${short}` : `Clique duas vezes em "${n.label}" e encurte o texto para até 5 palavras.`, EDITOR_HOW.save] });
  }
  // etapas do PDF que não aparecem no fluxo
  if (text) {
    try {
      // só o que não tem NENHUMA palavra em comum com o fluxo (sinônimos como "verifica" → "Conferir dados" ficam para o Gemini)
      const labels = nodes.filter((n) => !['start', 'end'].includes(n.type)).map((n) => n.label);
      const cov = coverage(model, { text });
      const missing = cov.missing.filter((m) => !labels.some((l) => overlapScore(l, m.text).hit >= 1));
      for (const m of missing.slice(0, 12)) {
        const { before, after } = missingPlace(model, cov.items, m.text);
        const write = boxText(m.text);
        const actor = type === 'raias' && !isSimplified(model, type) ? extractActor(m.text) : '';
        const lane = actor && model.groups.find((g) => !g.parent && g.title.toLowerCase() === actor.toLowerCase());
        const where = (before && after ? `entre "${before}" e "${after}"` : before ? `logo depois de "${before}"` : after ? `logo antes de "${after}"` : 'no ponto certo do fluxo') + (lane ? `, na raia "${lane.title}"` : '');
        add({ severity: 'critico', category: 'fidelidade', element: '', title: 'Falta um passo do PDF', description: `O documento manda "${m.text}", mas esse passo não está no fluxograma.`, reason: 'Todo passo do documento deve aparecer no fluxograma, senão quem segue o desenho pula essa parte.', pdfExcerpt: m.text, where: `Novo passo ${where}.`, whatToWrite: write,
          suggestion: `Inclua um passo "${write}" ${where}.`,
          steps: [EDITOR_HOW.open, 'Arraste um retângulo da coluna "Formas" (à esquerda) para perto dessas etapas.', `Clique duas vezes nele e escreva: ${write}`, before && after ? `Apague a seta direta de "${before}" para "${after}" (clique nela e aperte Delete) e ligue "${before}" → "${write}" → "${after}" puxando as bolinhas azuis.` : 'Ligue o novo passo às etapas vizinhas puxando as bolinhas azuis.', EDITOR_HOW.save] });
      }
    } catch { /* texto sem instruções reconhecíveis */ }
    // elementos sem nenhum apoio no documento → adaptação
    for (const n of nodes) {
      if (!['process', 'io', 'decision'].includes(n.type) || n.classes?.has?.('resultado')) continue;
      const tk = tokens(n.label);
      if (tk.length && overlapScore(n.label, text).hit === 0) add({ severity: 'adaptacao', category: 'fidelidade', element: n.id, title: 'Passo que não está no PDF', description: `"${n.label}" não aparece em nenhum trecho do documento.`, reason: 'O fluxograma deve seguir o documento. Se esse passo foi uma escolha sua, tudo bem; senão, ele está sobrando.', suggestion: 'Se esse passo não faz parte do processo, retire-o. Se faz (você sabe algo que o PDF não diz), pode clicar em Ignorar.', operations: [{ op: 'remove_node', id: n.id }],
        steps: [EDITOR_HOW.open, `Clique em "${n.label}" e aperte Delete.`, 'Ligue a etapa anterior à seguinte puxando as bolinhas azuis, para o fluxo não ficar quebrado.', EDITOR_HOW.save] });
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
    add({ severity, category, element: el ? el.id : '', title: c.label, description: c.detail || c.label, reason: `Regra ${type === 'raias' ? 'do Fluxograma Funcional' : 'geral'} do projeto.`, pdfExcerpt: el ? bestExcerpt(text, el.label) : '', suggestion: 'Ajuste a etapa indicada conforme essa regra.', steps: el ? [EDITOR_HOW.open, `Procure "${el.label}" e ajuste conforme a regra acima.`, EDITOR_HOW.save] : [] });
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
          suggestion: { type: 'string', description: 'como melhorar, em uma frase de conversa (ex.: Troque "A" por "B", que é o que o PDF pede)' },
          where: { type: 'string', description: 'ONDE no fluxograma: cite a etapa pelo texto e as vizinhas (entre "A" e "B"), a raia e a fase quando houver' },
          whatToWrite: { type: 'string', description: 'o texto EXATO para escrever na caixa (até 5 palavras), ou vazio se não for o caso' },
          steps: { type: 'array', items: { type: 'string' }, description: '2 a 4 passos curtos para fazer no Editor manual, citando as etapas pelo texto' },
        },
        required: ['severity', 'category', 'title', 'description', 'reason', 'suggestion'],
      },
    },
    message: { type: 'string', description: 'mensagem para a pessoa, como numa conversa: 2 a 4 frases em segunda pessoa (você), dizendo como está o fluxograma, o que mais pesa e por onde começar' },
    strengths: { type: 'array', items: { type: 'string' }, description: '2 a 5 pontos fortes do fluxograma, cada um em uma frase curta (o que está bom)' },
    previousCheck: {
      type: 'array', description: 'só quando houver "analiseAnterior": para CADA recomendação anterior, se a pessoa já fez',
      items: { type: 'object', properties: { title: { type: 'string' }, status: { type: 'string', enum: ['feito', 'parcial', 'pendente'] }, comment: { type: 'string', description: 'uma frase, em conversa' } }, required: ['title', 'status'] },
    },
    recommendRedo: { type: 'boolean', description: 'true só se a lógica estiver muito errada ou o tipo for inadequado e correções parciais não bastarem' },
    redoReason: { type: 'string' },
  },
  required: ['message', 'summary', 'scores', 'strengths', 'problems'],
};

function checkReview(d) {
  const e = [];
  if (!d || typeof d !== 'object' || Array.isArray(d)) return ['a resposta não é um objeto JSON'];
  if (typeof d.summary !== 'string') e.push('summary ausente');
  if (!d.scores || typeof d.scores !== 'object') e.push('scores ausente');
  else for (const k of Object.keys(CATEGORIES)) if (!Number.isFinite(+d.scores[k]) || +d.scores[k] < 0 || +d.scores[k] > 100) e.push(`scores.${k} inválido`);
  if (!Array.isArray(d.problems)) e.push('problems deve ser uma lista');
  if (d.strengths !== undefined && !Array.isArray(d.strengths)) e.push('strengths deve ser uma lista');
  if (d.previousCheck !== undefined && !Array.isArray(d.previousCheck)) e.push('previousCheck deve ser uma lista');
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
COMO ESCREVER (muito importante): escreva como uma pessoa conversando com outra — em português do Brasil natural,
falando direto com a pessoa ("você"), com frases completas e simples, como um colega experiente explicando com
calma. Nada de tom de relatório, listas de jargões ou frases soltas. Explique o porquê de forma concreta, citando o que
o PDF diz. Em "message", comece pela visão geral (como está), diga o que mais pesa na nota e por onde começar.
Em cada problema, seja específico: "where" diz ONDE (etapa pelo texto, entre quais etapas, raia e fase), "whatToWrite"
dá o texto EXATO para escrever, e "steps" diz o passo a passo no Editor manual (no editor: arrastar formas da coluna
"Formas", clique duplo edita o texto, puxar as bolinhas azuis liga as etapas, Delete apaga, botão "Salvar Edições").
Se houver "analiseAnterior", preencha "previousCheck" com CADA recomendação anterior: "feito", "parcial" ou "pendente",
com um comentário curto (ex.: "Você trocou o texto, ficou ótimo."; "Falta ligar a nova etapa ao Fim.").
LINGUAGEM (o usuário não é técnico): título com até 6 palavras, direto (ex.: "Digitar o nome é obrigatório");
descrição em uma ou duas frases; motivo em uma frase. NUNCA escreva ids internos (P3, D4, E6…), nomes de campos, "nó",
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
      if (!twin.whatToWrite && g.whatToWrite) twin.whatToWrite = g.whatToWrite;
      if (g.steps?.length && (!twin.steps?.length || twin.title === 'Falta um passo do PDF' && !/entre "/.test(twin.where || ''))) twin.steps = g.steps;
      if (!twin.where && g.where) twin.where = g.where;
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
    analiseAnterior: req.previous ? { notaGeral: req.previous.scores?.geral, recomendacoes: (req.previous.problems || []).filter((p) => !p.ignored).map((p) => ({ titulo: p.title, etapa: p.elementLabel || '', onde: p.where || '', sugestao: p.suggestion || '', textoSugerido: p.whatToWrite || '' })) } : null,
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
    const steps = (Array.isArray(p.steps) ? p.steps : []).map((x) => H(String(x))).filter(Boolean).slice(0, 5);
    const write = String(p.whatToWrite || '').replace(/^["“]|["”]$/g, '').trim();
    return { source: 'Gemini', severity: p.severity, category: p.category, element: el, elementLabel: el ? base.nodes.get(el).label : '', title: H(String(p.title).slice(0, 120)), description: H(p.description), reason: H(p.reason), pdfExcerpt: ex, suggestion: H(p.suggestion), operations: ops,
      where: H(p.where) || (el ? locate(base, el, type) : ''), whatToWrite: write.split(/\s+/).length <= 8 ? write : '', steps: steps.length ? [...steps.filter((x) => !/salvar edi/i.test(x)), EDITOR_HOW.save] : [] };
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
    message: humanize(String(d.message || ''), base).replace(/\bperfeit[oa]s?\b/gi, 'muito bom'),
    previousCheck: req.previous && Array.isArray(d.previousCheck) ? d.previousCheck.filter((x) => x && x.title && ['feito', 'parcial', 'pendente'].includes(x.status)).map((x) => ({ title: humanize(String(x.title), base), status: x.status, comment: humanize(String(x.comment || ''), base) })).slice(0, 30) : [],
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

module.exports = { locate, boxText, humanize, changeLines, isSimplified, analyze, fixProblems, localFindings, computeScores, classify, compareReports, problemKey, checkReview, REVIEW_SCHEMA, CATEGORIES, WEIGHTS, PENALTY, CLASSES, SEVERITY_NAME, excerptInDoc, bestExcerpt };
