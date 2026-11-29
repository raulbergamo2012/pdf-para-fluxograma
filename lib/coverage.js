'use strict';
/**
 * Conferência de cobertura: nenhuma atividade do documento some em silêncio.
 *
 * Compara as INSTRUÇÕES do texto extraído (itens numerados/marcados e frases que começam com uma ação ou com
 * "o <responsável> <verbo>") com:
 *   - os nós do fluxograma final;
 *   - o que foi para a análise (observações, avisos com o trecho do documento);
 *   - o que foi descartado na limpeza (metadados) ou classificado como não-atividade (explicação, resultado…).
 * Cada instrução fica com um destino: 'fluxo' | 'análise' | 'descartado' | 'ausente' — sempre com o motivo.
 * Vale para qualquer documento: só compara palavras (radicais), nunca conhece um PDF específico.
 */
const { toInfinitive, ROLE } = require('./shorten');
const { nounToVerb } = require('./labels');

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/<[^>]+>/g, ' ').replace(/[^a-z0-9\s-]/g, ' ').replace(/\s+/g, ' ').trim();
const STOP = new Set('a o os as um uma uns umas de do da dos das em no na nos nas para pelo pela pelos pelas com por ao aos e ou que se seu sua seus suas ja nao sim voce isso este esta esse essa depois entao apos antes quando caso como mais muito tambem ate sobre clique botao opcao tela'.split(' '));
const stem = (w) => w.slice(0, Math.max(4, Math.min(w.length - 2, 5)));
// verbos conjugados viram infinitivo antes do radical ("abre" × "Abrir", "toque" × "Tocar"); o responsável (sujeito)
// não conta — no fluxo ele é a raia, não o texto da caixa
const tokens = (s) => String(s || '').toLowerCase().replace(/<[^>]+>/g, ' ').split(/[^a-zà-ú0-9-]+/i).filter(Boolean)
  .filter((w, i) => i === 0 || !ROLE.test(w))   // 1ª palavra é o verbo ("Teste a estabilidade"), mesmo que coincida com um cargo
  .map((w) => { if (w.length < 4) return norm(w); const inf = nounToVerb(w) || toInfinitive(w, { strict: true }) || (/[ae]m?$/.test(w) && toInfinitive(w)); return norm(inf && inf.length >= 4 ? inf : w); })
  .filter((w) => w.length >= 3 && !STOP.has(w)).map(stem);
const { metaReason } = require('./docclean');
// condição na frente da consequência ("Se X, Y" / "Caso contrário, Y" / "Se não, Y"): a consequência é o que
// precisa estar no fluxo; a condição está no losango ou no rótulo da ligação
const COND = /^(?:se\s+n[aã]o|sen[aã]o|caso\s+contr[aá]rio|do\s+contr[aá]rio|em\s+caso\s+(?:negativo|positivo)|(?:se|caso|quando)\s+[^,]{3,80}?)\s*,\s*/i;
const MARK = /^\s*(?:\d{1,2}(?:\.\d{1,2})*[.)]|[•\-–*▪●◦])\s+/;

/** instruções do documento (o que deveria virar atividade, decisão ou ficar justificado na análise) */
const INTRO_SECTION = /^\s*(?:\d+[.)]\s*)?(objetivos?|escopo|finalidade|introdu[cç][aã]o|vis[aã]o\s+geral|apresenta[cç][aã]o|sobre\s+(?:este|o)\s+(?:guia|documento|manual)|resumo|contexto|aplica[cç][aã]o|abrang[eê]ncia|defini[cç][oõ]es|gloss[aá]rio)\s*:?\s*$/i;
function instructions(text, withSection = false) {
  const out = [];
  // linhas quebradas pelo PDF no meio da frase ("Separe as peças" + "e uma chave Phillips…") voltam a ser uma
  const lines = [];
  for (const raw of String(text || '').split('\n')) {
    const l = raw.trim();
    if (lines.length && l && /^[a-zà-ú(]/.test(l) && !MARK.test(l) && lines[lines.length - 1] && !/[.;!?:]$/.test(lines[lines.length - 1])) lines[lines.length - 1] += ' ' + l;
    else lines.push(l);
  }
  let section = '';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    // título de seção (curto, sem pontuação): guarda para saber se a frase é objetivo/escopo do documento
    if (line.length <= 60 && !/[.;!?]$/.test(line) && !/^\s*\d+[.)]\s+\S+\s+\S+\s+\S+/.test(line)) section = line;
    if (INTRO_SECTION.test(line)) { section = line; continue; }
    const marked = MARK.test(line);
    const body = line.replace(MARK, '').trim();
    for (const s of body.split(/(?<=[.;!?])\s+(?=[A-ZÀ-Ú])/)) {
      const t = s.replace(/[.;!]+$/, '').trim();
      if (t.length < 8 || tokens(t).length < 2) continue;
      const first = norm(t).split(' ')[0] || '';
      const verbFirst = !!toInfinitive(first, { strict: true }) || /^(se|caso|quando|sim|nao|senao|verifique|confira|confirme)$/.test(first);
      const actorFirst = /^(o|a|os|as)\s+\S+\s+\S+/i.test(t) && ROLE.test(t.split(/\s+/)[1] || '');
      // linha de título (sem verbo, sem pontuação) não é instrução
      if (!marked && !verbFirst && !actorFirst) continue;
      if (!marked && !/[.;!?:]$/.test(s.trim()) && !verbFirst) continue;
      // item numerado sem verbo e sem pontuação ("1. Instalação pelo disco") é título de seção
      if (marked && !verbFirst && !actorFirst && !/[.;!?:]$/.test(s.trim()) && t.split(/\s+/).length <= 6) continue;
      out.push(withSection ? { text: t, section, intro: INTRO_SECTION.test(section) } : t);
    }
  }
  return out;
}

/** quanto do texto `s` aparece em `target` (0..1), com radicais (conjugações diferentes contam) */
function overlapScore(s, target) {
  const a = tokens(s), b = new Set(tokens(target));
  if (!a.length || !b.size) return 0;
  const hit = a.filter((w) => b.has(w)).length;
  return { hit, ratio: hit / Math.min(a.length, b.size) };
}

/**
 * @param model   modelo final (depois das correções)
 * @param ctx     { text, content:[{text,category}], observations:[], removed:[{text,reason}], issues:[], notes:[] }
 * @returns { items:[{text, where, reason, node?}], counts, missing }
 */
function coverage(model, ctx = {}) {
  // cada nó com o texto das ligações que chegam nele ("até R$ 500" → "Aprovar despesa"): ramos de decisão contam
  // (e com o nome da etapa a que pertence: "siga para a configuração inicial" é a seta para a 1ª atividade dela)
  const stageOf = new Map();
  for (const h of model.header || []) { const m = /^%%\s*etapa:\s*(.+?)\s*::\s*(.*)$/i.exec(h); if (m) for (const id of m[2].split(/\s+/)) if (id && !stageOf.has(id)) stageOf.set(id, m[1]); }
  const firstOfStage = new Set([...new Set(stageOf.values())].map((st) => [...stageOf.entries()].find(([, v]) => v === st)?.[0]));
  // destino de retorno: a seta fecha um ciclo (o destino alcança a origem) — "repita a reinicialização" = seta de volta
  const reaches = (a, b) => { const seen = new Set([a]), st = [a]; while (st.length) { const id = st.pop(); if (id === b) return true; for (const e of model.edges) if (e.from === id && !seen.has(e.to)) { seen.add(e.to); st.push(e.to); } } return false; };
  const returnTarget = new Set(model.edges.filter((e) => e.from !== e.to && reaches(e.to, e.from)).map((e) => e.to));
  const src = ctx.sources || {};
  const nodes = [...model.nodes.values()].filter((n) => n.type !== 'start' && n.type !== 'end').map((n) => ({
    ...n, orig: n.label, label: [n.label, ...model.edges.filter((e) => e.to === n.id && e.label).map((e) => e.label), firstOfStage.has(n.id) ? stageOf.get(n.id) : ''].join(' '),
  }));
  const RETRY = /\b(novamente|de novo|outra vez|repit\w*|repet\w*|refa[cç]\w*|refaz\w*|reabr\w*|volt\w*|retorn\w*|reenvi\w*)\b/i;
  const GOTO = /\b(siga|v[aá]|avance|prossiga|passe|pule)\s+(?:para|at[eé]|à|ao)\b/i;
  const analysis = [...(ctx.issues || []).map((i) => i.message), ...(ctx.notes || []), ...(ctx.observations || [])];
  const cat = new Map((ctx.content || []).map((c) => [norm(c.text).replace(/^\d+\s*/, ''), c.category]));
  const removed = ctx.removed || [];
  const items = [];
  const lanes = (model.groups || []).filter((g) => !g.parent);
  const HANDOFF = /\b(?:segue|seguem|vai|v[aã]o|passa|passam|[eé]\s+(?:encaminhad|enviad|repassad|transferid)[oa]s?|s[aã]o\s+(?:encaminhad|enviad)[oa]s)\s+(?:para|ao|à|aos|às)\s+(?:o\s+|a\s+|os\s+|as\s+)?([\wÀ-ú-]+(?:\s+[\wÀ-ú-]+)?)/i;
  const nt = (x) => String(x).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  for (const ins of instructions(ctx.text, true)) {
    const t = ins.text;
    // objetivo/escopo do documento ("1. Objetivo — Descrever o fluxo de…") não é atividade do processo
    if (ins.intro) { items.push({ text: t, where: 'descartado', reason: `descreve o documento (seção "${ins.section.replace(/^\s*\d+[.)]\s*/, '')}"), não é atividade do processo` }); continue; }
    // passagem de responsabilidade ("a solicitação segue para o Financeiro") = seta para a raia desse responsável
    const ho = HANDOFF.exec(t);
    const toLane = ho && lanes.find((g) => nt(ho[1]).startsWith(nt(g.title).split(' ')[0]));
    if (toLane && model.edges.some((e) => model.nodes.get(e.to)?.group === toLane.id && model.nodes.get(e.from)?.group !== toLane.id)) {
      items.push({ text: t, where: 'fluxo', reason: `passagem para a raia "${toLane.title}" (seta entre raias)` }); continue;
    }
    if (metaReason(t) || /\bp[aá]gina\s+\d+(\s+de\s+\d+)?\b/i.test(t)) { items.push({ text: t, where: 'descartado', reason: metaReason(t) || 'cabeçalho/rodapé' }); continue; }
    const conseq = COND.test(t) ? t.replace(COND, '') : t;
    // retorno ("Caso contrário, refaça a triagem"): a consequência é uma seta de volta para a atividade citada
    const sentence = tokens(conseq).length >= 1 ? conseq : t;
    // 1. no fluxo: o nó que mais se parece com a instrução (2+ radicais, ou o rótulo inteiro dentro da instrução)
    let best = null, bestScore = 0;
    for (const n of nodes) {
      const sc = overlapScore(n.label, sentence), sc2 = overlapScore(sentence, n.label);
      const lt = tokens(n.label).length;
      const ok = sc.hit >= 2 || (sc.hit >= 1 && (lt <= 2 || tokens(sentence).length <= 2) && sc.ratio === 1)
        || (sc.hit >= 1 && RETRY.test(t) && returnTarget.has(n.id)) || (sc.hit >= 1 && GOTO.test(t) && firstOfStage.has(n.id))
        // salto "siga para X": X está no trecho do documento que originou a atividade de destino
        || (GOTO.test(t) && src[n.id] && overlapScore(t.replace(/^.*?\b(?:siga|v[aá]|avance|prossiga|passe|pule)\s+(?:para|at[eé]|à|ao)\s+/i, ''), src[n.id]).ratio === 1);
      const score = ok ? Math.max(sc.hit, 1) + sc2.ratio : 0;
      if (score > bestScore) { bestScore = score; best = n; }
    }
    if (best) { items.push({ text: t, where: 'fluxo', node: best.id, reason: `representada em "${best.orig || best.label}"` }); continue; }
    // 2. na análise (observação, aviso que cita o trecho, alternativa, requisito…)
    const inAnalysis = analysis.find((m) => { const sc = overlapScore(t, m); return sc.hit >= Math.min(3, tokens(t).length) && sc.ratio >= 0.6; });
    if (inAnalysis) { items.push({ text: t, where: 'análise', reason: inAnalysis.length > 140 ? inAnalysis.slice(0, 137) + '…' : inAnalysis }); continue; }
    // 3. classificada como não-atividade (explicação, resultado esperado…) ou removida na limpeza
    const c = cat.get(norm(t)) || [...cat.entries()].find(([k]) => k.includes(norm(t)) || norm(t).includes(k))?.[1];
    if (c && !['obrigatória', 'opcional', 'condicional', 'decisão', 'entrada/saída'].includes(c)) { items.push({ text: t, where: 'descartado', reason: `classificada como ${c} (não é uma atividade do processo)` }); continue; }
    const rm = removed.find((r) => norm(r.text) === norm(t));
    if (rm) { items.push({ text: t, where: 'descartado', reason: rm.reason }); continue; }
    items.push({ text: t, where: 'ausente', reason: 'não aparece no fluxograma nem na análise' });
  }
  const counts = items.reduce((m, i) => ((m[i.where] = (m[i.where] || 0) + 1), m), {});
  return { items, counts, missing: items.filter((i) => i.where === 'ausente') };
}

module.exports = { coverage, instructions, overlapScore, tokens };
