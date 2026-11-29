'use strict';
/**
 * Validação obrigatória ANTES de desenhar o Fluxograma Funcional.
 *
 *   validar → corrigir o que for seguro → validar de novo → registrar → desenhar
 *
 * São 16 critérios universais (valem para qualquer documento; nada aqui conhece um PDF específico). Cada
 * critério tem um teste e, quando dá para corrigir sem inventar conteúdo, uma correção. O que não dá para corrigir
 * fica registrado como aviso na análise. Nenhuma correção cria caminho, responsável ou atividade que o documento
 * não tenha: no máximo liga um passo final ao Fim, junta duplicatas ou tira do desenho o que não é atividade
 * (levando o texto para a análise).
 */
const { nextId } = require('./model');
const { metaReason } = require('./docclean');
const { compactAction, compactQuestion, eventToAction, MAX } = require('./labels');
const { toInfinitive } = require('./shorten');

const SYSTEM_LANE = /^(sistema|aplicativo|app|console|computador|site|plataforma|impressora|servidor|loja|jogo|navegador|roteador|programa)$/i;
const ENTRY = /^(preencher|informar|digitar|cadastrar|registrar|anotar|lançar|responder\s+(?:o\s+)?(?:formulário|questionário)|inserir\s+(?:os?\s+|as?\s+)?(?:dados|informaç|código|senha|valor|número|nome|e-?mail|cpf|cnpj|endereço|data|telefone))/i;
const GENERIC_LANE = /^(respons[aá]vel\s+n[aã]o\s+(especificado|identificado|informado)|n[aã]o\s+(especificado|identificado|informado)|outros?|geral|diversos|indefinido|desconhecido|\?+)$/i;
// caixas que só dizem que falta informação (a ausência vai para a análise, não para o desenho)
const GENERIC_BOX = /\b(n[aã]o\s+(documentad|descrit|informad|especificad|detalhad|definid)[oa]s?|sem\s+informa[cç][aã]o|informa[cç][aã]o\s+(ausente|indispon[ií]vel)|a\s+definir|caminho\s+desconhecido|consultar\s+documento|ver\s+documento|verificar\s+documenta[cç][aã]o)\b/i;
// estados inventados para fechar o fluxo ("Processo concluído", "Fluxo finalizado") — o Fim já diz isso
const INVENTED_STATE = /^(processo|fluxo|procedimento|atendimento|etapa|fase|tarefa)\s+(conclu[ií]d[oa]|finalizad[oa]|encerrad[oa]|terminad[oa]|completo|completad[oa])$/i;
// verbo no infinitivo (inclui pôr/compor e infinitivos com pronome: "Conectar-se")
const INFINITIVE = /^[a-zà-ú]*(ar|er|ir|or|ôr)(-se|-lo|-la)?$/i;

const words = (t) => String(t || '').replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean);
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const ACTIVITY = (n) => n.type === 'process' || n.type === 'io';

const CRITERIA = [
  [1, 'Exatamente um Início e um Fim'],
  [2, 'Nenhum elemento isolado'],
  [3, 'Nenhuma linha solta (todo passo segue para outro ou para o Fim)'],
  [4, 'Toda conexão aponta para um elemento existente'],
  [5, 'Decisões reais com respostas identificadas (Sim/Não)'],
  [6, 'Todo caminho chega a uma reconvergência, retorno ou ao Fim'],
  [7, 'Textos com no máximo 5 palavras'],
  [8, 'Perguntas só em losangos'],
  [9, 'Atividades em retângulo, começando com verbo'],
  [10, 'Paralelogramo só para entrada de dados, de forma consistente'],
  [11, 'Raias são responsáveis reais'],
  [12, 'Atividades na raia correta'],
  [13, 'Cabeçalhos e rodapés fora do desenho'],
  [14, 'Sem passos duplicados desnecessários'],
  [15, 'Sem caminhos ou estados inventados'],
  [16, 'Sem caixas genéricas para informação ausente'],
];

function graph(model) {
  const outs = new Map(), ins = new Map();
  for (const id of model.nodes.keys()) { outs.set(id, []); ins.set(id, []); }
  for (const e of model.edges) {
    if (outs.has(e.from)) outs.get(e.from).push(e);
    if (ins.has(e.to)) ins.get(e.to).push(e);
  }
  return { outs, ins };
}

/** remove um nó ligando seus antecessores aos sucessores (o caminho continua, sem o elemento) */
function bypass(model, id) {
  const ins = model.edges.filter((e) => e.to === id && e.from !== id);
  const outs = model.edges.filter((e) => e.from === id && e.to !== id);
  model.edges = model.edges.filter((e) => e.to !== id && e.from !== id);
  for (const i of ins) for (const o of outs) {
    if (!model.edges.some((e) => e.from === i.from && e.to === o.to && (e.label || '') === (i.label || o.label || ''))) model.edges.push({ from: i.from, to: o.to, label: i.label || o.label || '', style: i.style || '-->' });
  }
  model.nodes.delete(id);
  dropFromHeader(model, id);
}
function dropFromHeader(model, id) {
  model.header = (model.header || []).map((h) => (/^%%\s*etapa:/i.test(h) ? h.replace(new RegExp(`(\\s)${id}(?=\\s|$)`, 'g'), '$1').replace(/\s+$/, '') : h));
}

/** os 16 testes; devolve [{id, label, ok, detail}] */
function evaluate(model) {
  const { outs, ins } = graph(model);
  const nodes = [...model.nodes.values()];
  const starts = nodes.filter((n) => n.type === 'start'), ends = nodes.filter((n) => n.type === 'end');
  const lane = (n) => model.groups.find((g) => g.id === n.group);
  const usedGroups = model.groups.filter((g) => !g.parent && nodes.some((n) => n.group === g.id));
  const r = {};
  const set = (id, ok, detail = '') => { r[id] = { ok, detail }; };

  set(1, starts.length === 1 && ends.length === 1, `${starts.length} início(s) e ${ends.length} fim(ns)`);
  const isolated = nodes.filter((n) => !outs.get(n.id).length && !ins.get(n.id).length && model.nodes.size > 1);
  set(2, !isolated.length, isolated.map((n) => `"${n.label}"`).join(', '));
  const dangling = nodes.filter((n) => n.type !== 'end' && n.type !== 'note' && !outs.get(n.id).length && ins.get(n.id).length);
  set(3, !dangling.length, dangling.map((n) => `"${n.label}" não segue para nenhum passo`).join('; '));
  const broken = model.edges.filter((e) => !model.nodes.has(e.from) || !model.nodes.has(e.to));
  set(4, !broken.length, broken.map((e) => `${e.from} → ${e.to}`).join(', '));
  const badDec = nodes.filter((n) => n.type === 'decision').filter((n) => { const o = outs.get(n.id); return o.length < 2 || o.some((e) => !String(e.label || '').trim()); });
  set(5, !badDec.length, badDec.map((n) => `"${n.label}" com ${outs.get(n.id).length} saída(s)${outs.get(n.id).some((e) => !e.label) ? ' sem resposta' : ''}`).join('; '));
  // alcança o Fim? (busca reversa a partir dos fins)
  const reach = new Set(ends.map((n) => n.id)), stack = [...reach];
  while (stack.length) { const id = stack.pop(); for (const e of ins.get(id) || []) if (!reach.has(e.from)) { reach.add(e.from); stack.push(e.from); } }
  const stuck = ends.length ? nodes.filter((n) => n.type !== 'note' && !reach.has(n.id) && (outs.get(n.id).length || ins.get(n.id).length)) : [];
  set(6, !!ends.length && !stuck.length, ends.length ? stuck.map((n) => `"${n.label}"`).join(', ') : 'não há Fim');
  const long = [...nodes.filter((n) => n.type !== 'start' && n.type !== 'end').filter((n) => words(n.label).length > MAX).map((n) => `"${n.label}"`),
    ...model.edges.filter((e) => words(e.label).length > MAX).map((e) => `"${e.label}" (ligação)`)];
  set(7, !long.length, long.join(', '));
  const qRect = nodes.filter((n) => ACTIVITY(n) && /\?\s*$/.test(n.label));
  set(8, !qRect.length, qRect.map((n) => `"${n.label}"`).join(', '));
  const notAct = [...nodes.filter((n) => n.type === 'decision' && !/\?\s*$/.test(n.label)).map((n) => `losango sem pergunta: "${n.label}"`),
    ...nodes.filter((n) => ACTIVITY(n) && !INFINITIVE.test(words(n.label)[0] || '')).map((n) => `"${n.label}" não começa com verbo`)];
  set(9, !notAct.length, notAct.join('; '));
  const ioBad = nodes.filter((n) => ACTIVITY(n)).filter((n) => {
    const entry = ENTRY.test(n.label) && !SYSTEM_LANE.test(lane(n)?.title || '');
    return entry !== (n.type === 'io');
  });
  set(10, !ioBad.length, ioBad.map((n) => `"${n.label}" ${n.type === 'io' ? 'em paralelogramo sem ser entrada de dados' : 'é entrada de dados fora do paralelogramo'}`).join('; '));
  const genericL = usedGroups.filter((g) => GENERIC_LANE.test(String(g.title || '').trim()) || !String(g.title || '').trim());
  set(11, !genericL.length && usedGroups.length !== 1, genericL.length ? genericL.map((g) => `"${g.title || '(sem nome)'}"`).join(', ') : usedGroups.length === 1 ? `uma raia só ("${usedGroups[0].title}")` : '');
  const wrongLane = usedGroups.length ? [
    ...nodes.filter((n) => (ACTIVITY(n) || n.type === 'decision') && !n.group).map((n) => `"${n.label}" fora de qualquer raia`),
    ...nodes.filter((n) => n.type === 'io' && SYSTEM_LANE.test(lane(n)?.title || '')).map((n) => `"${n.label}" (entrada de pessoa) na raia ${lane(n).title}`),
  ] : [];
  set(12, !wrongLane.length, wrongLane.join('; '));
  const meta = nodes.filter((n) => n.type !== 'start' && n.type !== 'end' && metaReason(n.label));
  set(13, !meta.length, meta.map((n) => `"${n.label}" (${metaReason(n.label)})`).join(', '));
  const dups = model.edges.filter((e) => { const a = model.nodes.get(e.from), b = model.nodes.get(e.to); return a && b && a !== b && ACTIVITY(a) && ACTIVITY(b) && a.label.toLowerCase() === b.label.toLowerCase(); });
  set(14, !dups.length, dups.map((e) => `"${model.nodes.get(e.from).label}" repetido em sequência`).join(', '));
  const invented = nodes.filter((n) => ACTIVITY(n) && INVENTED_STATE.test(n.label.trim()));
  set(15, !invented.length, invented.map((n) => `"${n.label}"`).join(', '));
  const generic = nodes.filter((n) => n.type !== 'start' && n.type !== 'end' && GENERIC_BOX.test(n.label));
  set(16, !generic.length, generic.map((n) => `"${n.label}"`).join(', '));

  return CRITERIA.map(([id, label]) => ({ id, label, ok: r[id].ok, detail: r[id].ok ? '' : r[id].detail }));
}

/** correções seguras; cada uma devolve a lista do que fez */
function fix(model, failed, issues) {
  const done = [];
  const { outs, ins } = graph(model);
  const nodes = () => [...model.nodes.values()];
  const shapes = { process: ['[', ']'], io: ['[/', '/]'], decision: ['{', '}'] };
  const setShape = (n, t) => { n.type = t; [n.open, n.close] = shapes[t]; };
  const lane = (n) => model.groups.find((g) => g.id === n.group);
  const note = (msg) => issues.push({ level: 'observação', message: msg });

  if (failed.has(4)) { // ligações para elementos que não existem
    const before = model.edges.length;
    model.edges = model.edges.filter((e) => model.nodes.has(e.from) && model.nodes.has(e.to));
    if (before > model.edges.length) done.push(`${before - model.edges.length} ligação(ões) para elementos inexistentes removida(s)`);
  }
  if (failed.has(13)) for (const n of nodes()) if (n.type !== 'start' && n.type !== 'end' && metaReason(n.label)) { done.push(`"${n.label}" (${metaReason(n.label)}) tirado do desenho`); bypass(model, n.id); }
  if (failed.has(16)) for (const n of nodes()) if (n.type !== 'start' && n.type !== 'end' && GENERIC_BOX.test(n.label)) { note(`O documento não descreve este ponto do processo (o gerador não criou uma caixa para isso): ${n.label}`); done.push(`caixa genérica "${n.label}" levada para a análise`); bypass(model, n.id); }
  if (failed.has(15)) for (const n of nodes()) if (ACTIVITY(n) && INVENTED_STATE.test(n.label.trim())) { done.push(`estado "${n.label}" removido (o Fim já encerra o fluxo)`); bypass(model, n.id); }
  if (failed.has(14)) { // mesma atividade duas vezes em sequência → uma só
    let again = true;
    while (again) {
      again = false;
      for (const e of model.edges) {
        const a = model.nodes.get(e.from), b = model.nodes.get(e.to);
        if (!a || !b || a === b || !ACTIVITY(a) || !ACTIVITY(b) || a.label.toLowerCase() !== b.label.toLowerCase()) continue;
        if (model.edges.filter((x) => x.from === a.id).length !== 1) continue;
        for (const x of model.edges) if (x.to === a.id) x.to = b.id;
        model.edges = model.edges.filter((x) => x.from !== a.id);
        model.nodes.delete(a.id); dropFromHeader(model, a.id);
        done.push(`"${b.label}" repetido em sequência: unido`);
        again = true; break;
      }
    }
  }
  if (failed.has(1)) {
    const ends = nodes().filter((n) => n.type === 'end');
    if (ends.length > 1) {
      const main = ends.find((n) => n.id === 'FIM') || ends[0];
      for (const x of ends) if (x !== main) { for (const e of model.edges) if (e.to === x.id) e.to = main.id; model.nodes.delete(x.id); dropFromHeader(model, x.id); }
      main.label = 'Fim';
      done.push(`${ends.length} fins unidos num só`);
    }
    if (!nodes().some((n) => n.type === 'end')) { model.nodes.set('FIM', { id: 'FIM', open: '([', close: '])', label: 'Fim', type: 'end', group: null, order: 1e9, classes: new Set() }); done.push('Fim acrescentado'); }
    const starts = nodes().filter((n) => n.type === 'start');
    if (starts.length > 1) {
      const main = starts.find((n) => n.id === 'INICIO') || starts[0];
      for (const x of starts) if (x !== main) { for (const e of model.edges) if (e.from === x.id) e.from = main.id; model.nodes.delete(x.id); dropFromHeader(model, x.id); }
      main.label = 'Início';
      done.push(`${starts.length} inícios unidos num só`);
    }
    if (!nodes().some((n) => n.type === 'start')) {
      const g = graph(model);
      const first = nodes().filter((n) => n.type !== 'end' && !g.ins.get(n.id).length).sort((a, b) => (a.order || 0) - (b.order || 0))[0];
      model.nodes.set('INICIO', { id: 'INICIO', open: '([', close: '])', label: 'Início', type: 'start', group: null, order: -1, classes: new Set() });
      if (first) model.edges.unshift({ from: 'INICIO', to: first.id, label: '', style: '-->' });
      done.push('Início acrescentado');
    }
  }
  const end = nodes().find((n) => n.type === 'end');
  if (failed.has(2)) for (const n of nodes()) { // elemento solto: o texto vai para a análise (não se inventa onde ele entra)
    if (n.type === 'start' || n.type === 'end') continue;
    if (model.edges.some((e) => e.from === n.id || e.to === n.id)) continue;
    note(`Item do documento sem ligação com o fluxo: ${n.label}`);
    model.nodes.delete(n.id); dropFromHeader(model, n.id);
    done.push(`elemento isolado "${n.label}" levado para a análise`);
  }
  if (failed.has(3) && end) for (const n of nodes()) { // último passo de um ramo: o documento termina ali → Fim
    if (n.type === 'end' || n.type === 'note' || n.type === 'decision') continue;
    const g = graph(model);
    if (g.outs.get(n.id).length || !g.ins.get(n.id).length) continue;
    model.edges.push({ from: n.id, to: end.id, label: '', style: '-->' });
    done.push(`"${n.label}" (último passo do ramo) ligado ao Fim`);
  }
  if (failed.has(8) || failed.has(5) || failed.has(9)) for (const n of nodes()) {
    const o = model.edges.filter((e) => e.from === n.id);
    if (ACTIVITY(n) && /\?\s*$/.test(n.label)) {
      if (o.length >= 2 && o.every((e) => e.label)) { setShape(n, 'decision'); n.label = compactQuestion(n.label); done.push(`pergunta "${n.label}" levada para losango`); }
      else { const b = n.label; n.label = compactAction('Verificar se ' + n.label.replace(/\?\s*$/, '').replace(/^./, (c) => c.toLowerCase())); done.push(`pergunta sem respostas "${b}" virou a verificação "${n.label}"`); }
    } else if (n.type === 'decision') {
      if (o.length < 2) { const b = n.label; setShape(n, 'process'); n.label = compactAction(n.label.replace(/\?\s*$/, '')); done.push(`losango "${b}" com uma saída virou atividade`); }
      else {
        if (!/\?\s*$/.test(n.label)) { n.label = n.label.replace(/[.:;]+$/, '') + '?'; done.push(`losango "${n.label}" ganhou a forma de pergunta`); }
        // duas saídas, uma com resposta e outra sem: a sem resposta é a oposta
        const blank = o.filter((e) => !String(e.label || '').trim());
        if (o.length === 2 && blank.length === 1) {
          const other = o.find((e) => e !== blank[0]).label;
          const opp = /^sim$/i.test(other) ? 'Não' : /^n[aã]o$/i.test(other) ? 'Sim' : '';
          if (opp) { blank[0].label = opp; done.push(`saída sem resposta de "${n.label}" identificada como ${opp}`); }
        }
      }
    } else if (ACTIVITY(n) && !INFINITIVE.test(words(n.label)[0] || '')) {
      const b = n.label; let a = eventToAction(compactAction(n.label));
      // verbo conjugado no começo ("Envia o pedido") → infinitivo ("Enviar pedido")
      if (!INFINITIVE.test(words(a)[0] || '')) { const w0 = words(a)[0].toLowerCase(); const inf = toInfinitive(w0, { strict: true }) || (words(a).length >= 2 && /^[a-zà-ú]{4,}(a|e)$/.test(w0) ? toInfinitive(w0) : null); if (inf) a = compactAction(cap(inf) + ' ' + words(a).slice(1).join(' ')); }
      if (a !== b && INFINITIVE.test(words(a)[0] || '')) { n.label = a; done.push(`"${b}" → "${a}"`); }
    }
  }
  if (failed.has(7)) {
    for (const n of nodes()) {
      if (n.type === 'start' || n.type === 'end' || words(n.label).length <= MAX) continue;
      const b = n.label;
      n.label = n.type === 'decision' ? compactQuestion(n.label) : compactAction(n.label);
      if (words(n.label).length > MAX) n.label = cap(words(n.label).slice(0, MAX).join(' ').replace(/\s+(de|do|da|dos|das|em|no|na|para|com|e|ou|o|a|os|as)$/i, '')) + (n.type === 'decision' && !/\?$/.test(n.label) ? '?' : '');
      if (n.label !== b) { note(`Texto completo do documento: ${b}`); done.push(`"${b}" → "${n.label}"`); }
    }
    for (const e of model.edges) if (words(e.label).length > MAX) { const b = e.label; e.label = e.label.replace(/^entre\s+(.+?)\s+e\s+(.+)$/i, '$1 a $2'); if (words(e.label).length > MAX) e.label = words(e.label).slice(0, MAX).join(' '); done.push(`ligação "${b}" → "${e.label}"`); }
  }
  if (failed.has(11)) { // uma raia só não divide responsabilidades: o fluxo fica organizado pelas etapas
    const used = model.groups.filter((g) => !g.parent && nodes().some((n) => n.group === g.id));
    if (used.length === 1 && !GENERIC_LANE.test(used[0].title || '')) {
      for (const n of nodes()) n.group = null;
      model.groups = [];
      issues.push({ level: 'interpretação', message: `Só há um responsável no fluxo ("${used[0].title}"): o fluxo foi organizado pelas etapas, sem raias.` });
      done.push('raia única removida (fluxo por etapas)');
    }
  }
  if (failed.has(10) || failed.has(12)) for (const n of nodes()) {
    if (!ACTIVITY(n)) continue;
    const want = ENTRY.test(n.label) && !SYSTEM_LANE.test(lane(n)?.title || '') ? 'io' : 'process';
    if (want !== n.type) { setShape(n, want); done.push(`"${n.label}" ${want === 'io' ? 'é entrada de dados: paralelogramo' : 'não é entrada de pessoa: retângulo'}`); }
  }
  if (failed.has(12) && model.groups.length) { // atividade sem raia: fica na raia de quem executa o passo anterior
    for (const n of nodes()) {
      if (!(ACTIVITY(n) || n.type === 'decision') || n.group) continue;
      const g = graph(model);
      const prev = g.ins.get(n.id).map((e) => model.nodes.get(e.from)).find((p) => p?.group) || g.outs.get(n.id).map((e) => model.nodes.get(e.to)).find((p) => p?.group);
      if (prev) { n.group = prev.group; done.push(`"${n.label}" colocado na raia ${lane(n)?.title || ''} (mesmo responsável do passo vizinho)`); }
    }
  }
  return done;
}

/**
 * Roda a validação completa. Devolve { criteria, log } e acrescenta às issues:
 *  - 'corrigido' com o que foi corrigido automaticamente;
 *  - 'aviso' com cada critério que continuou falhando depois da correção.
 * O critério 11 (raias reais) é resolvido antes, em realLanes(); aqui ele só é conferido.
 */
function preRender(model, issues) {
  const log = [];
  let crit = evaluate(model);
  const firstFail = new Set(crit.filter((c) => !c.ok).map((c) => c.id));
  for (let round = 0; round < 3; round++) {
    const failed = new Set(crit.filter((c) => !c.ok).map((c) => c.id));
    if (!failed.size) break;
    const done = fix(model, failed, issues);
    log.push(...done);
    crit = evaluate(model);
    if (!done.length) break;
  }
  for (const c of crit) if (firstFail.has(c.id)) c.fixed = c.ok;
  if (log.length) issues.push({ level: 'corrigido', message: `Validação antes de desenhar — corrigido automaticamente: ${log.slice(0, 5).join('; ')}${log.length > 5 ? ` (+${log.length - 5})` : ''}.` });
  for (const c of crit) if (!c.ok && c.id !== 11) issues.push({ level: 'aviso', message: `Validação antes de desenhar — ${c.label}: ${c.detail}.` });
  return { criteria: crit, log };
}

module.exports = { preRender, evaluate, CRITERIA, GENERIC_BOX, INVENTED_STATE };
