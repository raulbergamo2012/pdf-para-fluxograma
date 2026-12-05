'use strict';
/**
 * Orquestra as camadas do gerador (o texto do PDF já chega extraído pela camada 1, no navegador):
 *   2. interpretação  — lib/heuristic.js + lib/interpret.js (modo Regras) ou a IA (lib/ai.js + lib/prompt.js)
 *   3. representação  — lib/model.js (nós tipados, ligações, grupos)
 *   4. validação      — lib/validate.js (corrige o que for seguro e lista avisos)
 *   5. renderização   — navegador (public/swimlane.mjs + public/visual-model.mjs), a partir do código validado
 * Também escolhe o TIPO de fluxograma quando o usuário deixa no Automático.
 */
const { heuristicMermaid } = require('./heuristic');
const { fromMermaid, toMermaid, nextId } = require('./model');
const { reviewModel } = require('./textreview');
const { compactAction, compactQuestion, eventToAction, checkActivity, IO_EXPLICIT } = require('./labels');
const { checks: semChecks } = require('./semcheck');
const { validateModel } = require('./validate');
const { preRender } = require('./prerender');
const { coverage } = require('./coverage');
const { UNKNOWN, functionalContext, actorOf, classifySentence } = require('./functional');

/**
 * Tipo automático, pela estrutura do documento:
 *  - responsáveis/departamentos (2+ raias de pessoas/áreas)  → Funcional (raias)
 *  - 3+ decisões reais, ou processo extenso com etapas         → Ramificado por etapas (decisão sem perguntas artificiais)
 *  - o resto                                                  → Processo (linear, vertical)
 */
function chooseType(text, title) {
  const lanes = heuristicMermaid(text, title, 'TD', 'raias');
  // Funcional quando o documento cita 2+ responsáveis REAIS (a raia genérica "não especificado" não conta)
  const titles = [...lanes.matchAll(/^\s*subgraph\s+\w+\["([^"]*)"\]/gm)].map((m) => m[1]);
  const real = titles.filter((t) => t !== UNKNOWN);
  if (real.length >= 2) return { type: 'raias', natural: true, reason: `${real.length} responsáveis identificados (${real.join(', ')})` };
  // preparos/atividades em paralelo (o Início abre 2+ frentes) → Funcional, com as frentes lado a lado
  if ((lanes.match(/^\s*INICIO\s*-->/gm) || []).length >= 2) return { type: 'raias', natural: true, reason: 'atividades em paralelo identificadas' };
  const flat = heuristicMermaid(text, title, 'TD', 'processo');
  const decisions = (flat.match(/\{"/g) || []).length;
  const steps = (flat.match(/^\s*[PE]\d+[[(/]/gm) || []).length;
  const staged = heuristicMermaid(text, title, 'TD', 'decisao', { natural: true });
  const stages = (staged.match(/^\s*subgraph\b/gm) || []).length;
  if (decisions >= 3) return { type: 'decisao', natural: true, reason: `${decisions} decisões no documento` };
  if (steps > 18 && stages >= 2) return { type: 'decisao', natural: true, reason: `processo extenso: ${steps} passos em ${stages} etapas` };
  return { type: 'processo', natural: false, reason: decisions ? `${decisions} decisão(ões), ${steps} passos` : `${steps} passos em sequência` };
}

/** Camadas 3 e 4: código → modelo → validação/correção → código final. Nunca lança: em último caso devolve o original. */
/**
 * Representação intermediária do Fluxograma Funcional (independente do desenho), validada antes de ir à tela:
 *   lanes[]      { id, title, generic, system }            raias = responsáveis (entidades separadas das atividades)
 *   stages[]     { id, title, ids }                         etapas = agrupamento secundário
 *   activities[] { id, label, notes[], type, category, responsible, lane, lane_id, stage, stage_id,
 *                  conditions[], deps[], in[], out[], source }
 *   handoffs[]   ligações que TRANSFEREM a responsabilidade (de uma raia para outra)
 *   content[]    cada informação do documento com a sua categoria (obrigatória, opcional, recomendação…)
 *   checks[]     as 14 verificações do Funcional { id, label, ok, detail }
 */
const SYSTEM_LANE = /^(sistema|aplicativo|app|console|computador|site|plataforma|impressora|servidor|loja|jogo|navegador|roteador|programa)$/i;
function functionalModel(model, code, sources = {}, extra = {}) {
  const groups = model.groups.filter((g) => [...model.nodes.values()].some((n) => n.group === g.id));
  const lanes = groups.map((g) => ({ id: g.id, title: g.title, generic: g.title === UNKNOWN, system: SYSTEM_LANE.test(g.title) }));
  const laneG = (id) => groups.find((g) => g.id === model.nodes.get(id)?.group);
  const stages = [...String(code).matchAll(/^\s*%%\s*etapa:\s*(.+?)\s*::\s*(.*)$/gm)].map((m, i) => ({ id: 'E' + (i + 1), title: m[1].trim(), ids: m[2].trim().split(/\s+/).filter(Boolean) }));
  const stageOf = (id) => stages.find((st) => st.ids.includes(id));
  const flow = model.edges.filter((e) => !e.note && model.nodes.get(e.to)?.type !== 'note');
  const catOf = (src) => (src ? classifySentence(src, extra.fctx || {}) : '');
  const activities = [...model.nodes.values()].filter((n) => n.type !== 'note').map((n) => {
    const [main, ...rest] = String(n.label).split(/<br\s*\/?>/i);
    const g = laneG(n.id), st = stageOf(n.id);
    const category = n.type === 'decision' ? 'decisão' : n.type === 'start' || n.type === 'end' ? n.type === 'start' ? 'início' : 'encerramento'
      : n.type === 'io' ? 'entrada/saída' : flow.some((e) => e.to === n.id && model.nodes.get(e.from)?.type === 'decision' && /^deseja|^precisa/i.test(model.nodes.get(e.from).label)) ? 'opcional'
      : flow.some((e) => e.to === n.id && model.nodes.get(e.from)?.type === 'decision') ? 'condicional' : 'obrigatória';
    return {
      id: n.id, label: main.trim(), notes: rest.map((x) => x.replace(/^\(|\)$/g, '').trim()).filter(Boolean), type: n.type, category,
      responsible: g?.title || '', lane: g?.title || '', lane_id: g?.id || '', stage: st?.title || '', stage_id: st?.id || '',
      deps: flow.filter((e) => e.to === n.id).map((e) => e.from),
      conditions: flow.filter((e) => e.to === n.id && model.nodes.get(e.from)?.type === 'decision' && e.label)
        .map((e) => ({ decision: e.from, question: model.nodes.get(e.from).label, answer: e.label })),
      in: flow.filter((e) => e.to === n.id).map((e) => e.from),
      out: flow.filter((e) => e.from === n.id).map((e) => ({ to: e.to, label: e.label || '' })),
      source: sources[n.id] || '', source_category: catOf(sources[n.id]),
    };
  });
  const handoffs = flow.filter((e) => laneG(e.from) && laneG(e.to) && laneG(e.from).id !== laneG(e.to).id)
    .map((e) => ({ from: e.from, to: e.to, fromLane: laneG(e.from).title, toLane: laneG(e.to).title, label: e.label || '' }));
  return { lanes, stages, activities, handoffs, content: extra.content || [] };
}

/** As 14 verificações do Fluxograma Funcional (avisa; só corrige o que é seguro — a correção estrutural já foi feita) */
function functionalChecks(fm, issues, text, fctx) {
  const A = fm.activities, byId = new Map(A.map((a) => [a.id, a]));
  const steps = A.filter((a) => !['start', 'end', 'note'].includes(a.type));
  const norm = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const T = norm(text);
  const has = (re) => issues.some((i) => re.test(i.message));
  const list = [];
  const chk = (id, label, ok, detail = '') => list.push({ id, label, ok: !!ok, detail: ok ? '' : detail });
  const generic = fm.lanes.filter((l) => l.generic);
  chk(1, 'Responsáveis identificados', !generic.length, `atividades sem responsável no documento ficaram em "${UNKNOWN}"`);
  const unjust = fm.lanes.filter((l) => !l.generic && !l.system && !T.includes(norm(l.title).split(' ')[0].replace(/(es|s)$/, '')));
  const empty = fm.lanes.filter((l) => !A.some((a) => a.lane_id === l.id && !['start', 'end'].includes(a.type)));
  chk(2, 'Raias com justificativa no documento', !unjust.length && !empty.length, [...unjust.map((l) => `"${l.title}" não aparece no texto`), ...empty.map((l) => `"${l.title}" sem atividades`)].join('; '));
  const wrong = fctx ? steps.filter((a) => {
    if (!a.source || a.type === 'decision') return false;
    const who = actorOf(a.source, fctx);
    return who && who !== UNKNOWN && who !== a.lane && fm.lanes.some((l) => l.title === who) && !/,\s*que\s/i.test(a.source) && !/(?:^|\s)(?:é|são|foi|será)\s+[\wÀ-ú]+(?:ad|id)[oa]s?\b/i.test(a.source);
  }) : [];
  chk(3, 'Cada atividade na raia de quem a executa', !wrong.length, wrong.slice(0, 3).map((a) => `"${a.label}" está em ${a.lane}`).join('; '));
  const loose = A.filter((a) => (a.type !== 'start' && !a.in.length) || (a.type !== 'end' && !a.out.length));
  chk(4, 'Nenhuma atividade desconectada', !loose.length, loose.slice(0, 3).map((a) => `"${a.label}"`).join(', '));
  const badDec = A.filter((a) => a.type === 'decision' && (a.out.length < 2 || a.out.some((o) => !o.label)));
  chk(5, 'Decisões com caminhos coerentes', !badDec.length && !has(/decis[aã]o.*(uma sa[ií]da|sem r[oó]tulo)/i), badDec.slice(0, 3).map((a) => `"${a.label}"`).join(', '));
  chk(6, 'Sequência válida (sem laço sem saída, sem caminho sem fim)', !has(/la[cç]o sem sa[ií]da|caminho sem fim|n[aã]o chega ao fim/i), 'veja os avisos de sequência');
  const seen = new Map(), dups = [];
  for (const a of steps) { const k = a.lane_id + '|' + norm(a.label); if (seen.has(k)) dups.push(a); else seen.set(k, a); }
  chk(7, 'Sem ações duplicadas na mesma raia', !dups.length, dups.slice(0, 3).map((a) => `"${a.label}"`).join(', '));
  const recoAsTask = steps.filter((a) => a.type !== 'decision' && ['recomendação', 'observação', 'explicativa'].includes(a.source_category));
  chk(8, 'Recomendações e observações não viraram tarefa', !recoAsTask.length, recoAsTask.slice(0, 3).map((a) => `"${a.label}"`).join(', '));
  const optAsMand = steps.filter((a) => a.source_category === 'opcional' && a.category !== 'opcional' && a.category !== 'condicional' && a.type !== 'decision');
  chk(9, 'Atividades opcionais representadas como escolha', !optAsMand.length, optAsMand.slice(0, 3).map((a) => `"${a.label}"`).join(', '));
  const badHand = fm.handoffs.filter((h) => byId.get(h.from)?.type === 'end' || byId.get(h.to)?.type === 'start');
  const decLane = fctx ? A.filter((a) => a.type === 'decision' && a.source && /^(se|caso)\s/i.test(a.source.trim()) && (() => { const w = actorOf(a.source, fctx); return w && fm.lanes.some((l) => l.title === w) && w !== a.lane; })()) : [];
  chk(10, 'Conexões entre raias corretas (decisão na raia de quem decide)', !badHand.length && !decLane.length, [...badHand.map((h) => `${h.from}→${h.to}`), ...decLane.map((a) => `"${a.label}" em ${a.lane}`)].join('; '));
  const starts = A.filter((a) => a.type === 'start'), ends = A.filter((a) => a.type === 'end');
  chk(11, 'Início único e encerramentos coerentes', starts.length === 1 && ends.length >= 1 && ends.every((e) => e.in.length), `${starts.length} início(s), ${ends.length} fim(ns)`);
  chk(12, 'Posicionamento visual (sobreposições, setas sobre caixas)', true, '');   // conferido no navegador, ao desenhar
  chk(13, 'Sem omissões de informações do documento', !has(/omiss/i), 'veja os avisos de omissão');
  chk(14, 'Textos completos e com sentido', !has(/texto incerto|cortad|sem sentido|incomplet/i), 'veja os avisos de texto');
  return list;
}

/**
 * Funcional: quando caminhos de várias raias terminam no MESMO "Fim", cada raia ganha o seu próprio símbolo de Fim
 * (convenção de swimlane). Sem isso, as setas descem pelo diagrama inteiro até uma raia distante, cruzando as
 * passagens de responsabilidade no caminho. O Fim original fica na raia de onde chega o fluxo principal.
 */
function splitEnds(model) {
  const main = model.nodes.get('FIM');
  if (!main || main.type !== 'end') return 0;
  const ins = model.edges.filter((e) => e.to === 'FIM' && model.nodes.get(e.from));
  const laneOf = (id) => model.nodes.get(id).group;
  if (new Set(ins.map((e) => laneOf(e.from))).size < 2) return 0;
  if (!ins.some((e) => laneOf(e.from) === main.group)) {
    main.group = laneOf(ins.reduce((a, b) => (model.nodes.get(a.from).order > model.nodes.get(b.from).order ? a : b)).from);
  }
  const made = new Map();
  for (const e of ins) {
    const lane = laneOf(e.from);
    if (lane === main.group) continue;
    if (!made.has(lane)) {
      const id = nextId(model, 'FIM');
      const src = model.nodes.get(e.from);
      model.nodes.set(id, { id, type: 'end', open: '([', close: '])', label: main.label || 'Fim', group: lane, order: src.order + 0.5, bare: false, classes: new Set(['inicioFim']) });
      made.set(lane, id);
      // a etapa (faixa horizontal) do novo Fim é a da atividade que termina nele
      model.header = model.header.map((h) => (/^%%\s*etapa:/i.test(h) && new RegExp(`::.*(?:^|\\s)${e.from}(?:\\s|$)`).test(h) ? `${h} ${id}` : h));
    }
    e.to = made.get(lane);
  }
  return made.size;
}

/**
 * Raias REAIS (Funcional). Vale para o modo Regras e para a IA:
 *  - instruções no imperativo sem responsável, num processo com outros responsáveis (ou com um sistema que responde
 *    ao leitor), são de quem segue o documento → raia "Usuário", registrada como INFERIDA;
 *  - nenhum responsável real, ou um só (sem sistema): sem raias — o fluxo fica organizado só pelas etapas, e a
 *    análise explica por quê. Nunca aparece a raia "Responsável não especificado".
 */
function realLanes(model, issues) {
  const used = (g) => [...model.nodes.values()].some((n) => n.group === g.id);
  const groups = model.groups.filter((g) => !g.parent && used(g));
  const unknown = groups.filter((g) => g.title === UNKNOWN || /^respons[aá]vel n[aã]o (especificado|identificado)$/i.test(g.title));
  const real = groups.filter((g) => !unknown.includes(g));
  const sys = real.filter((g) => SYSTEM_LANE.test(g.title));
  const drop = (gs) => { for (const n of model.nodes.values()) if (gs.some((g) => g.id === n.group)) n.group = null; model.groups = model.groups.filter((g) => !gs.includes(g)); };
  if (unknown.length && real.length) {
    const user = real.find((g) => /^usu[aá]rio/i.test(g.title));
    if (user) { for (const n of model.nodes.values()) if (unknown.some((g) => g.id === n.group)) n.group = user.id; model.groups = model.groups.filter((g) => !unknown.includes(g)); }
    else { unknown[0].title = 'Usuário'; if (unknown.length > 1) { for (const n of model.nodes.values()) if (unknown.slice(1).some((g) => g.id === n.group)) n.group = unknown[0].id; model.groups = model.groups.filter((g) => !unknown.slice(1).includes(g)); } }
    issues.push({ level: 'interpretação', message: `Responsável inferido pelo contexto: as instruções no imperativo, sem quem executa, ficaram na raia "Usuário" (${sys.length ? `quem usa ${/(ção|dade|gem|ora|forma|loja)$/i.test(sys[0].title) ? 'a' : 'o'} ${sys[0].title.toLowerCase()}` : 'quem segue o documento e interage com os demais responsáveis'}). Confira na aba Análise.` });
    return 'inferred';
  }
  const humans = real.filter((g) => !SYSTEM_LANE.test(g.title));
  if (!real.length) {
    drop(groups);
    issues.push({ level: 'aviso', message: 'Formato funcional simplificado: o documento não identifica responsáveis suficientes para um fluxograma funcional completo, então o fluxo foi organizado só pelas etapas, sem raias (nenhum responsável foi inventado). Você pode definir os responsáveis na aba Análise.' });
    return 'none';
  }
  if (real.length === 1 && humans.length === 1) {
    drop(groups);
    issues.push({ level: 'interpretação', message: `Formato funcional simplificado: só há um responsável no documento ("${real[0].title}"), e raias não acrescentam informação; o fluxo foi organizado pelas etapas. Você pode acrescentar responsáveis na aba Análise.` });
    return 'single';
  }
  return 'ok';
}

/**
 * Funcional: nada de observações DENTRO das caixas nem notas soltas no desenho (cada elemento tem até 5 palavras).
 * Dicas, recomendações, requisitos e observações vão para a análise, ligados à atividade a que se referem.
 */
/**
 * Fases com nome significativo: "Etapa 3: Verificação e recuperação de conta" → "Verificação e recuperação de conta".
 * Fase sem nome no documento ("Etapa 1") fica numerada — nada é inventado — e a análise registra a limitação.
 */
function phaseNames(model, issues) {
  const unnamed = [];
  model.header = (model.header || []).map((h) => {
    const m = /^(%%\s*etapa:\s*)(.+?)(\s*::.*)$/i.exec(h);
    if (!m) return h;
    const t = m[2].trim();
    const named = /^(?:etapa|fase|passo|parte|se[cç][aã]o|bloco|est[aá]gio)\s*\d+\s*[:.–—-]\s*(.{3,})$/i.exec(t);
    if (named) return m[1] + named[1].charAt(0).toUpperCase() + named[1].slice(1) + m[3];
    if (/^(?:etapa|fase|passo|parte|se[cç][aã]o|bloco|est[aá]gio)\s*\d+$/i.test(t)) unnamed.push(t);
    return h;
  });
  if (unnamed.length) issues.push({ level: 'interpretação', message: `O documento não dá nome a ${unnamed.length === 1 ? 'esta fase' : 'estas fases'} (${unnamed.join(', ')}): a numeração foi mantida (nenhum nome de fase foi inventado).` });
}

function notesToAnalysis(model, issues) {
  let moved = 0;
  const clean = (t) => String(t).replace(/^\(|\)$/g, '').replace(/\s+/g, ' ').trim();
  for (const n of [...model.nodes.values()]) {
    if (n.type === 'note' || n.classes?.has('nota')) {
      const at = model.edges.find((e) => e.to === n.id || e.from === n.id);
      const host = at ? model.nodes.get(at.from === n.id ? at.to : at.from) : null;
      for (const part of String(n.label).split(/<br\/?>/)) if (clean(part)) issues.push({ level: 'observação', message: `${host ? `${host.label.replace(/<br\/?>.*/, '')} — ` : ''}${clean(part)}` });
      model.edges = model.edges.filter((e) => e.to !== n.id && e.from !== n.id);
      model.nodes.delete(n.id);
      moved++;
      continue;
    }
    const i = String(n.label || '').search(/<br\/?>/);
    if (i < 0 || n.type === 'start' || n.type === 'end') continue;
    const main = n.label.slice(0, i).trim();
    for (const part of n.label.slice(i).split(/<br\/?>/)) if (clean(part)) issues.push({ level: 'observação', message: `${main} — ${clean(part)}` });
    n.label = main;
    moved++;
  }
  return moved;
}

/**
 * Funcional: símbolos e textos padronizados antes de desenhar (corrige e registra o que corrigiu):
 *  - pergunta só em losango; ação comum nunca em losango; losango com uma saída só vira atividade;
 *  - paralelogramo só para dados que uma PESSOA informa/preenche (mesmo verbo → mesmo símbolo em todo o fluxo);
 *  - no máximo 5 palavras, reduzidas pelo significado (lib/labels.js), começando com verbo no infinitivo;
 *  - atividades com o mesmo nome em pontos diferentes ganham o destino quando o documento o informa.
 */
function normalizeFunctional(model, issues, sources = {}) {
  const fixes = [];
  const outs = (id) => model.edges.filter((e) => e.from === id && model.nodes.get(e.to)?.type !== 'note');
  const laneTitle = (n) => model.groups.find((g) => g.id === n.group)?.title || '';
  const setShape = (n, type) => {
    const shapes = { process: ['[', ']'], io: ['[/', '/]'], decision: ['{', '}'] };
    n.type = type; [n.open, n.close] = shapes[type];
  };
  // duas ações numa caixa longa ("Abrir loja de aplicativos e tocar no ícone de lupa") → duas caixas em sequência
  // (encurtar perderia a segunda ação)
  for (const n of [...model.nodes.values()]) {
    if (n.type !== 'process' && n.type !== 'io') continue;
    const m = /^(.+?)\s+e\s+((?:[a-zà-ú]+)(?:ar|er|ir)\b.*)$/i.exec(n.label);
    // 1ª parte de uma palavra só vale quando é um verbo que se completa sozinho ("Avançar e ler Política…" → "Avançar"
    // + "Ler Política…"); "Revisar e assinar contrato" (mesmo objeto) continua junto
    const lone = /^(avançar|avancar|continuar|prosseguir|seguir|aguardar|esperar|voltar|retornar|sair|entrar|concluir|finalizar|recomeçar|reiniciar)$/i.test(m?.[1] || '');
    if (!m || n.label.split(/\s+/).length <= 5 || (m[1].split(/\s+/).length < 2 && !lone) || m[2].split(/\s+/).length < 2) continue;
    const id = nextId(model, n.id.replace(/\d+$/, '') + 'b');
    model.nodes.set(id, { ...n, id, label: m[2].charAt(0).toUpperCase() + m[2].slice(1), order: n.order + 0.5, classes: new Set([...(n.classes || [])]) });
    for (const e of model.edges) if (e.from === n.id) e.from = id;
    model.edges.push({ from: n.id, to: id, label: '', style: '-->' });
    n.label = m[1];
    model.header = model.header.map((h) => (/^%%\s*etapa:/i.test(h) && new RegExp(`::.*(?:^|\\s)${n.id}(?:\\s|$)`).test(h) ? `${h} ${id}` : h));
    if (sources[n.id]) sources[id] = sources[n.id];
    fixes.push(`"${n.label} e ${m[2]}" tinha duas ações: virou duas atividades`);
  }
  // "A ou B" longo (duas formas de fazer a mesma coisa): a caixa fica com A; B vai para a análise como alternativa
  for (const n of model.nodes.values()) {
    if (n.type !== 'process' && n.type !== 'io') continue;
    const m = /^(.+?)\s+ou\s+([a-zà-ú]+(?:ar|er|ir)\b.*)$/i.exec(n.label);
    if (!m || n.label.split(/\s+/).length <= 5) continue;
    issues.push({ level: 'observação', message: `${m[1]} — alternativa do documento: ${m[2]}` });
    n.label = m[1];
  }
  for (const n of model.nodes.values()) {
    if (['start', 'end', 'note', 'doubt'].includes(n.type)) continue;
    const before = n.label;
    const o = outs(n.id);
    if (n.type === 'decision') {
      if (o.length <= 1) {
        // "losango" com uma saída só não decide nada: é uma atividade
        setShape(n, 'process');
        n.label = compactAction(n.label.replace(/\?$/, '').replace(/^(deseja|precisa)\s+/i, (m) => '').replace(/^./, (c) => c.toUpperCase()));
        fixes.push(`"${before}" tinha uma saída só: virou atividade`);
      } else {
        n.label = compactQuestion(n.label);
        for (const e of o) if (e.label && e.label.split(/\s+/).length > 5) e.label = e.label.replace(/^entre\s+(.+?)\s+e\s+(.+)$/i, '$1 a $2').split(/\s+/).slice(0, 5).join(' ');
      }
    } else if (n.type === 'process' || n.type === 'io') {
      if (/\?\s*$/.test(n.label)) {
        if (o.length >= 2 && o.every((e) => e.label)) { setShape(n, 'decision'); n.label = compactQuestion(n.label); fixes.push(`pergunta "${before}" estava num retângulo: virou losango`); }
        else {
          const q = n.label.replace(/\?\s*$/, '').replace(/^./, (c) => (/^[A-ZÀ-Ú]{2}/.test(n.label) ? c : c.toLowerCase()));
          n.label = checkActivity('Verificar se ' + q) || compactAction('Verificar ' + q);
          fixes.push(`pergunta "${before}" sem respostas no documento: virou a atividade "${n.label}"`);
        }
      } else if (checkActivity(n.label)) {
        // verificação sem bifurcação: ação clara, sem "se" ("Verificar se os dados estão corretos" → "Conferir dados")
        n.label = checkActivity(n.label);
        fixes.push(`verificação "${before}" sem caminhos diferentes: virou a atividade "${n.label}"`);
      } else n.label = eventToAction(compactAction(n.label));
      if (n.type !== 'decision') {
        // paralelogramo só para entrada/saída explícita de dados; tarefas (digitar, preencher, selecionar…) são retângulos
        const want = IO_EXPLICIT.test(n.label) ? 'io' : 'process';
        if (want !== n.type) setShape(n, want);
      }
    }
  }
  // mesmo nome em pontos diferentes: o destino informado no documento diferencia ("Avançar para validação")
  const by = new Map();
  for (const n of model.nodes.values()) if (n.type === 'process' || n.type === 'io') { const k = n.label.toLowerCase(); (by.get(k) || by.set(k, []).get(k)).push(n); }
  for (const [, list] of by) {
    if (list.length < 2) continue;
    const dest = list.map((n) => { const m = /\b(?:para|até|ao|à)\s+(?:a\s+|o\s+)?(?:etapa\s+de\s+|fase\s+de\s+|área\s+de\s+|setor\s+de\s+|equipe\s+de\s+)?([a-zà-ú]{4,})/i.exec(String(sources[n.id] || '')); return m && !n.label.toLowerCase().includes(m[1].toLowerCase()) ? m[1].toLowerCase() : ''; });
    if (dest.every(Boolean) && new Set(dest).size === dest.length) list.forEach((n, i) => { if (n.label.split(/\s+/).length + 2 <= 5) n.label = `${n.label} para ${dest[i]}`; });
  }
  if (fixes.length) issues.push({ level: 'corrigido', message: `Símbolos corrigidos antes de desenhar: ${fixes.slice(0, 4).join('; ')}${fixes.length > 4 ? ` (+${fixes.length - 4})` : ''}.` });
  return fixes.length;
}

/** um único Fim: "Fim sem conclusão" e Fins por raia são unidos ao Fim principal (a ausência fica na análise) */
function singleEnd(model) {
  const ends = [...model.nodes.values()].filter((n) => n.type === 'end');
  if (ends.length <= 1) return 0;
  const main = ends.find((n) => n.id === 'FIM') || ends.find((n) => !/sem conclus/i.test(n.label)) || ends[0];
  for (const e of ends) {
    if (e === main) continue;
    for (const ed of model.edges) if (ed.to === e.id) ed.to = main.id;
    model.nodes.delete(e.id);
  }
  main.label = 'Fim';
  // ligações repetidas para o Fim (dois ramos do mesmo losango, ou o mesmo bloco duas vezes)
  const seen = new Set();
  model.edges = model.edges.filter((ed) => { const k = ed.from + '>' + ed.to + '>' + (ed.label || ''); if (seen.has(k)) return false; seen.add(k); return true; });
  model.header = model.header.map((h) => (/^%%\s*etapa:/i.test(h) ? h.replace(/\s+(FIM\d+|FIMN)\b/g, '') : h));
  return ends.length - 1;
}

function finalize(code, ctx = {}) {
  try {
    const model = fromMermaid(code);
    const { issues } = validateModel(model, ctx);
    if (ctx.type === 'raias') {
      for (const o of ctx.observations || []) issues.push({ level: 'observação', message: o });
      notesToAnalysis(model, issues);
    }
    // revisão do texto dos blocos (palavras quebradas, frases incompletas, estados no lugar de ações) — ANTES de
    // encurtar: o corte não pode esconder um erro de extração
    reviewModel(model, ctx.text || '', issues, ctx.sources || {});
    if (ctx.type === 'raias') normalizeFunctional(model, issues, ctx.sources || {});
    if (ctx.type === 'raias') {
      realLanes(model, issues);
      phaseNames(model, issues);
      singleEnd(model);
    }
    // validação obrigatória antes de desenhar (16 critérios): valida → corrige → revalida → registra
    const pctx = { text: ctx.text, sources: ctx.sources || {}, content: ctx.content, observations: ctx.observations, removed: ctx.removed, notes: ctx.notes };
    const pre = ctx.type === 'raias' ? preRender(model, issues, pctx) : null;
    // demais tipos: a mesma conferência de cobertura (nenhuma atividade some em silêncio)
    if (!pre && ctx.text) {
      const cov = coverage(model, { ...pctx, issues });
      for (const m of cov.missing) issues.push({ level: 'aviso', message: `Atividade do documento fora do fluxograma (confira e inclua no editor se for necessária): "${m.text}"` });
    }
    const out = toMermaid(model);
    if (ctx.type === 'raias') {
      const sentences = String(ctx.text || '').split(/\n+|(?<=[.!?])\s+/).map((x) => x.trim()).filter((x) => x.length > 3);
      const fctx = functionalContext(sentences);
      fctx.actorOf = (t) => actorOf(t, fctx);
      const functional = functionalModel(model, out, ctx.sources, { content: ctx.content, fctx });
      // responsáveis: avisa quando o documento não permite uma divisão funcional confiável (nada é inventado)
      // validação semântica sobre a estrutura intermediária (as 14 verificações)
      functional.checks = semChecks(functional, model, issues, { text: ctx.text, fctx, titles: (functional.stages || []).map((x) => x.title) });
      // a verificação de responsáveis por frase (quem o documento diz que executa) entra na 5
      const wrong = functionalChecks(functional, issues, ctx.text, ctx.text ? fctx : null).find((c) => c.id === 3);
      const c11 = functional.checks.find((c) => c.id === 11);
      if (wrong && !wrong.ok && c11) { c11.ok = false; c11.detail = [c11.detail, wrong.detail].filter(Boolean).join('; '); }
      for (const c of functional.checks) if (!c.ok && c.id !== 10) issues.push({ level: 'aviso', message: `Validação — ${c.label}: ${c.detail}.` });
      functional.prerender = pre.criteria;
      functional.coverage = pre.coverage ? { counts: pre.coverage.counts, items: pre.coverage.items.map((i) => ({ text: i.text, where: i.where, reason: i.reason })) } : null;
      functional.simplified = !model.groups.some((g) => !g.parent && [...model.nodes.values()].some((n) => n.group === g.id));
      return { code: out, issues, model, functional };
    }
    return { code: out, issues, model };
  } catch (err) {
    return { code, issues: [{ level: 'aviso', message: `Não foi possível validar a estrutura automaticamente (${err.message}).` }], model: null };
  }
}

/** Resumo do modelo (para a aba Análise): contagem por tipo de símbolo */
function summary(model) {
  if (!model) return null;
  const count = {};
  for (const n of model.nodes.values()) count[n.type] = (count[n.type] || 0) + 1;
  return { nodes: model.nodes.size, edges: model.edges.length, groups: model.groups.length, types: count };
}

module.exports = { chooseType, finalize, summary, functionalModel, functionalChecks };
