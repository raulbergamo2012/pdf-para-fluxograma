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
const { compactAction, compactQuestion, eventToAction, MAX, checkActivity, IO_EXPLICIT } = require('./labels');
const { resultLabel } = require('./functional');
const { toInfinitive, ROLE } = require('./shorten');
const { coverage, overlapScore } = require('./coverage');

const SYSTEM_LANE = /^(sistema|aplicativo|app|console|computador|site|plataforma|impressora|servidor|loja|jogo|navegador|roteador|programa)$/i;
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
// caixa que é metadado (cabeçalho, página, aviso legal) — uma atividade (verbo no infinitivo) nunca é
const isMetaNode = (n) => n.type !== 'start' && n.type !== 'end' && !(ACTIVITY(n) && INFINITIVE.test(words(n.label)[0] || '') && !/^p[aá]gina$/i.test(words(n.label)[0] || '')) && !!metaReason(n.label);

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
  [10, 'Paralelogramo só para entrada/saída explícita de dados, de forma consistente'],
  [11, 'Raias são responsáveis reais'],
  [12, 'Atividades na raia correta'],
  [13, 'Cabeçalhos e rodapés fora do desenho'],
  [14, 'Sem passos duplicados desnecessários'],
  [15, 'Sem caminhos ou estados inventados'],
  [16, 'Sem caixas genéricas para informação ausente'],
  [17, 'Decisões criadas só com evidência no documento'],
  [18, 'Nenhuma escolha opcional inventada'],
  [19, 'Todas as atividades do documento preservadas (no fluxo ou na análise, com motivo)'],
  [20, 'Nenhum responsável inventado'],
  [21, 'Nenhuma condição escrita dentro de retângulo'],
  [22, 'Mudanças de responsabilidade visíveis'],
  [23, 'Resultado final documentado representado antes do Fim'],
];
const isResult = (n) => !!(n.classes && (n.classes.has ? n.classes.has('resultado') : false));
// condição dentro de retângulo: "Verificar se…", "Enviar caso…", "Aprovar se o valor…"
const COND_BOX = /^\S+(?:\s+\S+)?\s+se\s+\S|\b(?:caso|se)\s+(?:o|a|os|as|houver|for|estiver|tiver|n[aã]o)\b/i;
const ACT_CATS = new Set(['obrigatória', 'opcional', 'condicional', 'decisão', 'entrada/saída']);
/** resultado final DOCUMENTADO: última frase "resultado" depois da última atividade, com rótulo "X criado/concluído…" */
function finalResult(ctx) {
  const c = ctx.content || [];
  let lastAct = -1;
  c.forEach((x, i) => { if (ACT_CATS.has(x.category)) lastAct = i; });
  for (let i = c.length - 1; i > lastAct; i--) if (c[i].category === 'resultado') { const l = resultLabel(c[i].text); if (l) return { label: l, text: c[i].text }; }
  return null;
}
// marcas de opcional no texto ("se desejar", "pode pular"…) e de condição real ("se", "caso", "?", "ou", resultados)
const OPTIONAL_EVIDENCE = /\b(opcional(?:mente)?|se\s+(?:desejar|quiser|preferir|necess[aá]rio|aplic[aá]vel|solicitad[oa]|for\s+o\s+caso|for\s+necess[aá]rio|houver\s+necessidade)|caso\s+(?:queira|deseje|prefira|necess[aá]rio|aplic[aá]vel|solicitad[oa])|quando\s+(?:necess[aá]rio|aplic[aá]vel|solicitad[oa])|pode\s+(?:pular|dispensar|optar|deixar\s+de)|tamb[eé]m\s+pode|pode(?:m)?\s+tamb[eé]m|podem?\s+[a-zà-ú]+(?:ar|er|ir)\b)/i;
const CONDITION_EVIDENCE = /(\?|\b(se|caso|quando|sen[aã]o|contr[aá]rio|ou|sim|n[aã]o|aprovad|reprovad|recusad|aceit|rejeit|sucesso|erro|falha|correto|incorreto|v[aá]lid|inv[aá]lid|dispon[ií]vel|indispon[ií]vel|at[eé]|acima|abaixo|entre|maior|menor|forma|m[eé]todo|op[cç][aã]o|alternativ)\b)/i;
const OPT_Q = /^(deseja|desejar|quer|precisa|necessita|vai)\b/i;
// fim de rótulo que denuncia corte ("Inserir disco com", "Pagar boleto ou")
const DANGLING = /\s(de|do|da|dos|das|em|no|na|nos|nas|para|pelo|pela|com|por|ao|aos|à|às|e|ou|o|a|os|as|um|uma|que|se)\??$/i;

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

/** frase do documento mais parecida com um texto (para conferir a evidência de uma decisão) */
function bestSentence(text, label) {
  let best = '', score = 0;
  for (const s of String(text || '').split(/\n+|(?<=[.!?])\s+/)) {
    const sc = overlapScore(label, s);
    if (sc.hit > score || (sc.hit === score && sc.hit && s.length < best.length)) { score = sc.hit; best = s; }
  }
  return score >= Math.min(2, words(label).length - 1) && score >= 1 ? best : '';
}
/** palavra cortada: termina em consoante improvável e o texto tem uma palavra mais longa que começa com ela */
function truncated(label, text) {
  if (!text) return [];
  const tw = new Set(String(text).toLowerCase().match(/[a-zà-ú]{3,}/g) || []);
  const ws = words(label).map((w) => w.toLowerCase().replace(/[^a-zà-ú]/g, ''));
  return ws.filter((w, i) => w.length >= 3 && !tw.has(w) && (
    (/[bcdfghjkpqtvn]$/.test(w) && [...tw].some((x) => x.length > w.length && x.startsWith(w)))
    // depois de "é/está/são…" a palavra é estado/qualidade: "titula" quando o documento diz "titular" está cortada
    || (/^(é|são|está|estão|for|forem|seja|sejam|fica|ficam)$/.test(ws[i - 1] || '') && [...tw].some((x) => x.length === w.length + 1 && x.startsWith(w)))));
}
/** trechos do documento que falam do mesmo assunto que o rótulo (frases e linhas com 2+ radicais em comum) */
function related(text, label) {
  const need = Math.min(2, Math.max(1, overlapScore(label, label).hit || 1));
  return String(text || '').split(/\n+|(?<=[.!?])\s+/).filter((x) => x.trim() && overlapScore(label, x).hit >= need);
}
/** sigla ou nome com a caixa estragada ("cNPJ", "playStation"): devolve [errada, forma do documento] */
function badCase(label, text) {
  if (!text) return [];
  return words(label).map((w) => w.replace(/[^A-Za-zÀ-ú0-9-]/g, '')).filter((w) => /^[a-zà-ú][a-zà-ú]*[A-ZÀ-Ú]/.test(w)).map((w) => {
    const m = new RegExp(`\\b${w}\\b`, 'i').exec(String(text));
    return m && m[0] !== w ? [w, m[0]] : null;
  }).filter(Boolean);
}
/** decisão "Deseja/Precisa X?" sem marca de opcional em nenhum trecho do documento sobre X */
// marcas EXPLÍCITAS de opcional (sem "pode"/"também pode"): exigidas quando a atividade é de execução do passo
const STRICT_OPTIONAL = /\b(opcional(?:mente)?|se\s+(?:desejar|quiser|preferir|necess[aá]rio|aplic[aá]vel|solicitad[oa]|for\s+necess[aá]rio|houver\s+necessidade)|caso\s+(?:queira|deseje|prefira|necess[aá]rio|aplic[aá]vel|solicitad[oa])|quando\s+(?:necess[aá]rio|aplic[aá]vel|solicitad[oa])|pode\s+(?:pular|dispensar|optar|deixar\s+de))/i;
const DOING = /^(preencher|digitar|informar|inserir|selecionar|escolher|marcar|acessar|entrar|abrir|clicar|tocar|pressionar|confirmar|avan[cç]ar|continuar|prosseguir|concluir|finalizar|salvar)\b/i;
function inventedOptional(n, ctx) {
  if (n.type !== 'decision' || !OPT_Q.test(n.label) || !ctx.text) return false;
  const core = n.label.replace(OPT_Q, '').replace(/\?$/, '').trim();
  const ev = DOING.test(core) ? STRICT_OPTIONAL : OPTIONAL_EVIDENCE;
  const src = (ctx.sources || {})[n.id];
  if (src && ev.test(src)) return false;
  const rel = related(ctx.text, core);
  return rel.length > 0 && !rel.some((x) => ev.test(x));
}
/** decisão sem nenhuma marca de condição/alternativa nos trechos do documento sobre ela (sem trecho: não julga) */
function noEvidence(n, ctx) {
  if (n.type !== 'decision' || !ctx.text || OPT_Q.test(n.label)) return false;
  const src = (ctx.sources || {})[n.id];
  if (src && CONDITION_EVIDENCE.test(src)) return false;
  const rel = related(ctx.text, n.label.replace(/\?$/, ''));
  // título de seção de um método/forma ("Instalação pelo disco") num documento que anuncia alternativas
  const alt = rel.some((x) => !/[.!?;:]\s*$/.test(x.trim()) && x.trim().split(/\s+/).length <= 8) && /\b(formas?|m[eé]todos?|op[cç][oõ]es|maneiras?|alternativas?|ou)\b/i.test(ctx.text);
  return rel.length > 0 && !alt && !rel.some((x) => CONDITION_EVIDENCE.test(x) || /\b(persist|tentativ|vezes|novamente|repit)/i.test(x));
}

/** os testes; devolve [{id, label, ok, detail}] */
function evaluate(model, ctx = {}) {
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
  const malformed = nodes.filter((n) => n.type !== 'start' && n.type !== 'end').flatMap((n) => [
    ...(DANGLING.test(' ' + n.label) && words(n.label).length > 1 ? [`"${n.label}" termina cortado`] : []),
    ...truncated(n.label, ctx.text).map((w) => `"${n.label}" tem palavra cortada ("${w}")`),
    ...badCase(n.label, ctx.text).map(([w, ok]) => `"${n.label}" escreve "${w}" (no documento: "${ok}")`),
    ...(n.type !== 'decision' && /\?\s*$/.test(n.label) ? [] : []),
  ]);
  set(7, !long.length && !malformed.length, [...long, ...malformed].join(', '));
  const qRect = nodes.filter((n) => ACTIVITY(n) && /\?\s*$/.test(n.label));
  set(8, !qRect.length, qRect.map((n) => `"${n.label}"`).join(', '));
  const notAct = [...nodes.filter((n) => n.type === 'decision' && !/\?\s*$/.test(n.label)).map((n) => `losango sem pergunta: "${n.label}"`),
    ...nodes.filter((n) => ACTIVITY(n) && !isResult(n) && !INFINITIVE.test(words(n.label)[0] || '')).map((n) => `"${n.label}" não começa com verbo`)];
  set(9, !notAct.length, notAct.join('; '));
  const ioBad = nodes.filter((n) => ACTIVITY(n)).filter((n) => {
    return IO_EXPLICIT.test(n.label) !== (n.type === 'io');
  });
  set(10, !ioBad.length, ioBad.map((n) => `"${n.label}" ${n.type === 'io' ? 'em paralelogramo sem ser entrada/saída de dados' : 'é entrada/saída de dados fora do paralelogramo'}`).join('; '));
  const genericL = usedGroups.filter((g) => GENERIC_LANE.test(String(g.title || '').trim()) || !String(g.title || '').trim());
  set(11, !genericL.length && usedGroups.length !== 1, genericL.length ? genericL.map((g) => `"${g.title || '(sem nome)'}"`).join(', ') : usedGroups.length === 1 ? `uma raia só ("${usedGroups[0].title}")` : '');
  const wrongLane = usedGroups.length ? [
    ...nodes.filter((n) => (ACTIVITY(n) || n.type === 'decision') && !n.group).map((n) => `"${n.label}" fora de qualquer raia`),

  ] : [];
  set(12, !wrongLane.length, wrongLane.join('; '));
  const meta = nodes.filter((n) => isMetaNode(n));
  set(13, !meta.length, meta.map((n) => `"${n.label}" (${metaReason(n.label)})`).join(', '));
  const dups = model.edges.filter((e) => { const a = model.nodes.get(e.from), b = model.nodes.get(e.to); return a && b && a !== b && ACTIVITY(a) && ACTIVITY(b) && a.label.toLowerCase() === b.label.toLowerCase(); });
  set(14, !dups.length, dups.map((e) => `"${model.nodes.get(e.from).label}" repetido em sequência`).join(', '));
  const invented = nodes.filter((n) => ACTIVITY(n) && !isResult(n) && INVENTED_STATE.test(n.label.trim()));
  set(15, !invented.length, invented.map((n) => `"${n.label}"`).join(', '));
  const generic = nodes.filter((n) => n.type !== 'start' && n.type !== 'end' && GENERIC_BOX.test(n.label));
  set(16, !generic.length, generic.map((n) => `"${n.label}"`).join(', '));
  const noEv = nodes.filter((n) => noEvidence(n, ctx));
  set(17, !noEv.length, noEv.map((n) => `"${n.label}" sem condição ou alternativa no trecho do documento`).join('; '));
  const invOpt = nodes.filter((n) => inventedOptional(n, ctx));
  set(18, !invOpt.length, invOpt.map((n) => `"${n.label}": o documento não diz que é opcional`).join('; '));
  if (ctx.text) {
    const cov = coverage(model, { ...ctx, issues: ctx.issues || [] });
    r.coverage = cov;
    set(19, !cov.missing.length, cov.missing.map((m) => `"${m.text.length > 70 ? m.text.slice(0, 67) + '…' : m.text}"`).join('; '));
  } else set(19, true);
  // responsável inventado: o nome da raia não aparece no documento (exceto "Usuário" inferido e registrado, e sistemas)
  const inferred = (ctx.issues || []).some((i) => /Responsável inferido/i.test(i.message));
  const invLane = ctx.text ? usedGroups.filter((g) => {
    const t = String(g.title || '');
    if (/^usu[aá]rio$/i.test(t)) return !inferred && !/\busu[aá]rio/i.test(ctx.text);
    if (SYSTEM_LANE.test(t)) return false;
    // cada palavra relevante do nome aparece no documento (sem acento, singular/plural)
    const nt = (x) => String(x).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const doc = nt(ctx.text);
    return !nt(t).split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !/^(de|do|da|dos|das|e)$/.test(w)).some((w) => new RegExp(`\\b${w.replace(/s$/, '')}`, 'i').test(doc));
  }) : [];
  set(20, !invLane.length, invLane.map((g) => `"${g.title}" não aparece no documento`).join(', '));
  const condBox = nodes.filter((n) => ACTIVITY(n) && !isResult(n) && COND_BOX.test(n.label));
  set(21, !condBox.length, condBox.map((n) => `"${n.label}"`).join(', '));
  const handoffs = model.edges.filter((e) => { const a = model.nodes.get(e.from), b = model.nodes.get(e.to); return a?.group && b?.group && a.group !== b.group; });
  set(22, usedGroups.length < 2 || handoffs.length > 0, usedGroups.length >= 2 ? (handoffs.length ? '' : 'há raias, mas nenhuma passagem de responsabilidade aparece') : '');
  r.handoffs = handoffs.length;
  const fr = ctx.content ? finalResult(ctx) : null;
  const endN = ends[0];
  const lastBeforeEnd = endN ? (ins.get(endN.id) || []).map((e) => model.nodes.get(e.from)) : [];
  set(23, !fr || lastBeforeEnd.some((n) => n && n.label.toLowerCase() === fr.label.toLowerCase()), fr ? `o documento termina com "${fr.text.trim()}", que não aparece antes do Fim` : '');

  const out = CRITERIA.map(([id, label]) => ({ id, label, ok: r[id].ok, detail: r[id].ok ? '' : r[id].detail }));
  out.coverage = r.coverage;
  out.handoffs = r.handoffs || 0;
  return out;
}

/** correções seguras; cada uma devolve a lista do que fez */
function fix(model, failed, issues, ctx = {}) {
  const done = [];
  const { outs, ins } = graph(model);
  const nodes = () => [...model.nodes.values()];
  const shapes = { process: ['[', ']'], io: ['[/', '/]'], decision: ['{', '}'] };
  const setShape = (n, t) => { n.type = t; [n.open, n.close] = shapes[t]; };
  const lane = (n) => model.groups.find((g) => g.id === n.group);
  const note = (msg) => issues.push({ level: 'observação', message: msg });

  if (failed.has(18)) for (const n of nodes()) { // "Deseja X?" sem evidência: X é atividade obrigatória (o Não inventado sai)
    if (!inventedOptional(n, ctx)) continue;
    const o = model.edges.filter((e) => e.from === n.id);
    const yes = o.find((e) => /^sim$/i.test(e.label || '')) || o[0];
    if (!yes) continue;
    for (const e of model.edges) if (e.to === n.id) e.to = yes.to;
    model.edges = model.edges.filter((e) => e.from !== n.id);
    model.nodes.delete(n.id); dropFromHeader(model, n.id);
    issues.push({ level: 'interpretação', message: `"${n.label}" não é escolha no documento (nenhuma marca de opcional): "${model.nodes.get(yes.to)?.label || ''}" ficou como atividade obrigatória.` });
    done.push(`escolha inventada "${n.label}" removida (atividade obrigatória)`);
  }
  if (failed.has(23) && ctx.content) { // resultado final documentado → estado antes do Fim (só no caminho único até o Fim)
    const fr = finalResult(ctx);
    const endN = nodes().find((n) => n.type === 'end');
    const into = endN ? model.edges.filter((e) => e.to === endN.id) : [];
    if (fr && into.length === 1) {
      const prev = model.nodes.get(into[0].from);
      const id = nextId(model, 'RES');
      model.nodes.set(id, { id, open: '[', close: ']', label: fr.label, type: 'process', group: prev?.group || null, order: (prev?.order || 0) + 0.5, classes: new Set(['resultado']) });
      into[0].to = id;
      model.edges.push({ from: id, to: endN.id, label: '', style: '-->' });
      model.header = (model.header || []).map((h) => (prev && /^%%\s*etapa:/i.test(h) && new RegExp(`::.*(?:^|\\s)${prev.id}(?:\\s|$)`).test(h) ? `${h} ${id}` : h));
      issues.push({ level: 'interpretação', message: `Resultado final informado pelo documento ("${fr.text.trim()}") representado antes do Fim: "${fr.label}".` });
      done.push(`resultado final "${fr.label}" antes do Fim`);
    } else if (fr) issues.push({ level: 'observação', message: `Resultado final do documento (não desenhado porque o processo tem mais de um caminho até o Fim): ${fr.text.trim()}` });
  }
  if (failed.has(4)) { // ligações para elementos que não existem
    const before = model.edges.length;
    model.edges = model.edges.filter((e) => model.nodes.has(e.from) && model.nodes.has(e.to));
    if (before > model.edges.length) done.push(`${before - model.edges.length} ligação(ões) para elementos inexistentes removida(s)`);
  }
  if (failed.has(13)) for (const n of nodes()) if (isMetaNode(n)) { note(`Removido do desenho por não ser atividade (${metaReason(n.label)}): ${n.label}`); done.push(`"${n.label}" (${metaReason(n.label)}) tirado do desenho`); bypass(model, n.id); }
  if (failed.has(16)) for (const n of nodes()) if (n.type !== 'start' && n.type !== 'end' && GENERIC_BOX.test(n.label)) { note(`O documento não descreve este ponto do processo (o gerador não criou uma caixa para isso): ${n.label}`); done.push(`caixa genérica "${n.label}" levada para a análise`); bypass(model, n.id); }
  if (failed.has(15)) for (const n of nodes()) if (ACTIVITY(n) && INVENTED_STATE.test(n.label.trim())) { note(`"${n.label}" não é uma atividade (o Fim já encerra o fluxo): tirado do desenho.`); done.push(`estado "${n.label}" removido (o Fim já encerra o fluxo)`); bypass(model, n.id); }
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
    issues.push({ level: 'interpretação', message: `O documento não diz o que acontece depois de "${n.label}": o ramo termina no Fim.` });
    done.push(`"${n.label}" (último passo do ramo) ligado ao Fim`);
  }
  if (failed.has(8) || failed.has(5) || failed.has(9)) for (const n of nodes()) {
    const o = model.edges.filter((e) => e.from === n.id);
    if (ACTIVITY(n) && /\?\s*$/.test(n.label)) {
      if (o.length >= 2 && o.every((e) => e.label)) { setShape(n, 'decision'); n.label = compactQuestion(n.label); done.push(`pergunta "${n.label}" levada para losango`); }
      else { const b = n.label; const q = n.label.replace(/\?\s*$/, '').replace(/^./, (c) => (/^[A-ZÀ-Ú]{2}/.test(n.label) ? c : c.toLowerCase())); n.label = checkActivity('Verificar se ' + q) || compactAction('Verificar ' + q); done.push(`pergunta sem respostas "${b}" virou a atividade "${n.label}"`); }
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
    } else if (ACTIVITY(n) && !isResult(n) && !INFINITIVE.test(words(n.label)[0] || '')) {
      const b = n.label; let a = eventToAction(compactAction(n.label));
      // verbo conjugado no começo ("Envia o pedido") → infinitivo ("Enviar pedido")
      if (!INFINITIVE.test(words(a)[0] || '')) { const w0 = words(a)[0].toLowerCase(); const inf = toInfinitive(w0, { strict: true }) || (words(a).length >= 2 && /^[a-zà-ú]{4,}(a|e)$/.test(w0) ? toInfinitive(w0) : null); if (inf) a = compactAction(cap(inf) + ' ' + words(a).slice(1).join(' ')); }
      if (a !== b && INFINITIVE.test(words(a)[0] || '')) { n.label = a; done.push(`"${b}" → "${a}"`); }
    }
  }
  if (failed.has(7)) {
    for (const n of nodes()) {
      if (n.type === 'start' || n.type === 'end') continue;
      const b = n.label;
      // palavra cortada → a palavra inteira do documento; fim cortado ("… com", "… ou") sai
      for (const w of truncated(n.label, ctx.text)) {
        const full = (String(ctx.text).toLowerCase().match(new RegExp(`(?<![a-zà-ú])${w}[a-zà-ú]+`, 'g')) || []).sort((a, b) => a.length - b.length)[0];
        if (full) n.label = n.label.replace(new RegExp(`\\b${w}\\b`, 'i'), (m) => (m[0] === m[0].toUpperCase() ? full.charAt(0).toUpperCase() + full.slice(1) : full));
      }
      for (const [w, ok] of badCase(n.label, ctx.text)) n.label = n.label.replace(w, ok);
      const q = n.type === 'decision' && /\?$/.test(n.label);
      let t = n.label.replace(/\?$/, '');
      while (words(t).length > 1 && DANGLING.test(' ' + t)) t = t.replace(/\s+\S+$/, '');
      n.label = t + (q ? '?' : '');
      if (n.label !== b) done.push(`rótulo "${b}" → "${n.label}"`);
    }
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
  if (failed.has(21)) for (const n of nodes()) { // condição dentro de retângulo → ação clara, sem "se"
    if (!ACTIVITY(n) || isResult(n) || !COND_BOX.test(n.label)) continue;
    const b = n.label;
    n.label = checkActivity(n.label) || compactAction(n.label.replace(/\s+(?:se|caso)\s+.*$/i, '').replace(/^(\S+)\s+se\s+/i, '$1 '));
    if (n.label !== b) done.push(`condição dentro do retângulo "${b}" → "${n.label}"`);
  }
  if (failed.has(10) || failed.has(12)) for (const n of nodes()) {
    if (!ACTIVITY(n)) continue;
    const want = IO_EXPLICIT.test(n.label) ? 'io' : 'process';
    if (want !== n.type) { setShape(n, want); done.push(`"${n.label}" ${want === 'io' ? 'é entrada/saída de dados: paralelogramo' : 'é tarefa: retângulo'}`); }
  }
  if (failed.has(12) && model.groups.length) { // atividade sem raia: fica na raia de quem executa o passo anterior
    for (const n of nodes()) {
      if (!(ACTIVITY(n) || n.type === 'decision') || n.group) continue;
      const g = graph(model);
      const prev = g.ins.get(n.id).map((e) => model.nodes.get(e.from)).find((p) => p?.group) || g.outs.get(n.id).map((e) => model.nodes.get(e.to)).find((p) => p?.group);
      if (prev) { n.group = prev.group; done.push(`"${n.label}" colocado na raia ${lane(n)?.title || ''} (mesmo responsável do passo vizinho)`); }
    }
  }
  if (failed.has(19) && ctx.text) { // atividade que não está no fluxo nem na análise: registrada, com o motivo
    const cov = coverage(model, { ...ctx, issues });
    for (const m of cov.missing) {
      // preparação fora da lista de passos ("Separe as peças antes de começar"): requisito para iniciar
      if (/\bantes\s+de\s+(?:come[cç]ar|iniciar|iniciarmos|come[cç]armos|tudo|qualquer)/i.test(m.text)) issues.push({ level: 'observação', message: `Preparação indicada pelo documento antes de começar (fora da lista de passos): ${m.text}` });
      else issues.push({ level: 'aviso', message: `Atividade do documento fora do fluxograma (a interpretação não conseguiu posicioná-la com segurança; confira e inclua no editor se for necessária): "${m.text}"` });
      done.push(`"${m.text.slice(0, 40)}…" registrada na análise`);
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
function preRender(model, issues, ctx = {}) {
  const log = [];
  const c = () => ({ ...ctx, issues });
  let crit = evaluate(model, c());
  const firstFail = new Set(crit.filter((c) => !c.ok).map((c) => c.id));
  for (let round = 0; round < 3; round++) {
    const failed = new Set(crit.filter((c) => !c.ok).map((c) => c.id));
    if (!failed.size) break;
    const done = fix(model, failed, issues, c());
    log.push(...done);
    crit = evaluate(model, c());
    if (!done.length) break;
  }
  for (const x of crit) if (firstFail.has(x.id)) x.fixed = x.ok;
  // 19: o que ficou fora do fluxo está registrado na análise com motivo → critério atendido pelo registro
  const c23 = crit.find((x) => x.id === 23);
  if (c23 && !c23.ok && issues.some((i) => /Resultado final do documento \(não desenhado/.test(i.message))) { c23.ok = true; c23.registered = true; }
  const c19 = crit.find((x) => x.id === 19);
  if (c19 && !c19.ok && log.some((l) => /registrada na análise/.test(l))) { c19.ok = true; c19.fixed = true; c19.registered = true; }
  if (log.length) issues.push({ level: 'corrigido', message: `Validação antes de desenhar — corrigido automaticamente: ${log.slice(0, 5).join('; ')}${log.length > 5 ? ` (+${log.length - 5})` : ''}.` });
  for (const x of crit) if (!x.ok && x.id !== 11) issues.push({ level: 'aviso', message: `Validação antes de desenhar — ${x.label}: ${x.detail}.` });
  const cov = crit.coverage || (ctx.text ? coverage(model, c()) : null);
  return { criteria: crit, log, coverage: cov };
}

module.exports = { preRender, evaluate, fix, CRITERIA, GENERIC_BOX, INVENTED_STATE };
