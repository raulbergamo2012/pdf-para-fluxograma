'use strict';
/**
 * ASSISTENTE DE FLUXOGRAMA (Copiloto de Processos)
 *
 * O usuário pede ajustes em linguagem natural; o assistente NUNCA edita SVG/HTML/Mermaid diretamente:
 *
 *   código atual ──fromMermaid──▶ estrutura (JSON) ──operações controladas──▶ estrutura nova
 *        ──validação (geral + do tipo)──▶ correção segura ──toMermaid──▶ PRÉVIA  (o usuário aplica ou cancela)
 *
 * As operações vêm da IA (quando há um provedor configurado) ou do interpretador local de comandos (modo Regras,
 * 100% local). Nos dois casos passam pelas mesmas regras:
 *   - o TIPO do fluxograma nunca muda em silêncio (pedido incompatível → aviso e pergunta);
 *   - o MODO limita o que pode mudar (visual: nada da lógica; texto: só rótulos; lógica: tudo, com confirmação);
 *   - tudo o que não está no PDF vira ADAPTAÇÃO MANUAL identificada (nada é inventado em silêncio);
 *   - a prévia só pode ser aplicada se passar na validação.
 * Nada aqui conhece um documento específico: só a estrutura, o texto do documento e regras gerais.
 */
const { fromMermaid, toMermaid, nextId } = require('./model');
const { evaluate, fix, CRITERIA } = require('./prerender');
const { compactAction, compactQuestion, checkActivity, IO_EXPLICIT } = require('./labels');
const { coverage, overlapScore, tokens } = require('./coverage');

// ------------------------------------------------------------------------------------------------- tipos
const TYPE_INFO = {
  raias: { name: 'Fluxograma Funcional (raias)', lanes: true, direction: 'TD' },
  processo: { name: 'Fluxograma de Processo', lanes: false, direction: 'TD' },
  decisao: { name: 'Fluxograma de Decisão', lanes: false, direction: 'TD' },
};
// validações gerais (todos os tipos) e as do Funcional (raias, responsáveis, passagens, resultado)
const GENERAL = [1, 2, 3, 4, 5, 6, 7, 8, 13, 14, 15, 16];
const FUNCTIONAL = [9, 10, 11, 12, 17, 18, 20, 21, 22];
const checksFor = (type) => (type === 'raias' ? [...GENERAL, ...FUNCTIONAL] : GENERAL);

const typeOfCode = (code) => (/^%%\s*tipo:\s*(\w+)/m.exec(String(code)) || [])[1] || 'decisao';
const typeName = (t) => (TYPE_INFO[t] || TYPE_INFO.decisao).name;

// comandos rápidos por tipo (só os compatíveis com o tipo atual aparecem na tela)
const QUICK = [
  { id: 'decisoes', label: 'Corrigir decisões', text: 'Corrigir decisões' },
  { id: 'conexoes', label: 'Organizar conexões', text: 'Organizar conexões' },
  { id: 'textos', label: 'Reduzir textos', text: 'Reduzir textos' },
  { id: 'duplicacoes', label: 'Remover duplicações', text: 'Remover duplicações' },
  { id: 'simbolos', label: 'Corrigir símbolos', text: 'Corrigir símbolos' },
  { id: 'fases', label: 'Organizar fases', text: 'Organizar fases' },
  { id: 'responsaveis', label: 'Organizar responsáveis', text: 'Organizar responsáveis', types: ['raias'] },
  { id: 'visual', label: 'Melhorar visual', text: 'Melhorar o visual sem alterar a lógica' },
  { id: 'fidelidade', label: 'Verificar fidelidade ao PDF', text: 'Verificar fidelidade ao PDF' },
  { id: 'resumir', label: 'Resumir fluxo', text: 'Resumir textos do fluxo' },
  { id: 'completo', label: 'Mostrar fluxo completo', text: 'Mostrar fluxo completo' },
  { id: 'refazer', label: 'Refazer fluxograma', text: 'Refazer fluxograma' },
];
const quickFor = (type) => QUICK.filter((q) => !q.types || q.types.includes(type));

// ------------------------------------------------------------------------------------------------- estrutura
function stagesOf(model) {
  const out = [];
  for (const h of model.header || []) {
    const m = /^%%\s*etapa:\s*(.+?)\s*::\s*(.*)$/i.exec(h);
    if (m) out.push({ title: m[1].trim(), nodes: m[2].split(/\s+/).filter(Boolean) });
  }
  return out;
}
const laneTitle = (model, n) => model.groups.find((g) => g.id === n.group)?.title || '';
const isLaneType = (type) => !!(TYPE_INFO[type] || {}).lanes;

/** estrutura JSON do fluxograma (o que a IA lê e o que o histórico guarda) */
function toJSON(model, type, sources = {}) {
  const stages = stagesOf(model);
  const phaseOf = (id) => stages.find((s) => s.nodes.includes(id))?.title || '';
  return {
    type, typeName: typeName(type), direction: model.direction,
    nodes: [...model.nodes.values()].sort((a, b) => (a.order || 0) - (b.order || 0)).map((n) => ({
      id: n.id, label: n.label, type: n.type, ...(isLaneType(type) ? { lane: laneTitle(model, n) } : { group: laneTitle(model, n) }),
      phase: phaseOf(n.id), ...(sources[n.id] ? { source: sources[n.id] } : {}),
    })),
    edges: model.edges.map((e) => ({ from: e.from, to: e.to, ...(e.label ? { label: e.label } : {}) })),
    lanes: isLaneType(type) ? model.groups.filter((g) => !g.parent).map((g) => g.title) : [],
    phases: stages.map((s) => s.title),
  };
}

// ------------------------------------------------------------------------------------------------- operações
const SHAPE = { process: ['[', ']'], io: ['[/', '/]'], decision: ['{', '}'], start: ['([', '])'], end: ['([', '])'] };
const OP_KIND = {
  layout: 'visual', update_node: 'texto', rename_phase: 'texto', rename_lane: 'texto',
  add_node: 'lógica', remove_node: 'lógica', add_edge: 'lógica', remove_edge: 'lógica', set_type: 'lógica',
  set_lane: 'lógica', set_phase: 'lógica', set_edge_label: 'lógica', merge_nodes: 'lógica',
};
// "update_node" que muda o tipo (ou só o texto) — o texto é "texto"; o tipo é "lógica"
const kindOf = (op) => (op.op === 'update_node' && op.type ? 'lógica' : OP_KIND[op.op] || 'lógica');

/** o texto está no documento? (radicais em comum) — senão é adaptação manual */
function supported(text, label) {
  if (!text || !label) return !text;
  const tk = tokens(label);
  if (!tk.length) return true;
  const sc = overlapScore(label, text);
  return sc.hit >= Math.min(2, tk.length);
}

/** texto pedido pelo usuário: mantido como escrito (só limpo); compactado apenas se passar de 5 palavras */
function userLabel(raw, question) {
  let t = String(raw || '').replace(/\s+/g, ' ').trim().replace(/[.;:]+$/, '');
  if (!t) return '';
  if (t.replace(/\?$/, '').split(' ').length > 5) return question ? compactQuestion(t) : compactAction(t);
  t = t.charAt(0).toUpperCase() + t.slice(1);
  if (question && !/\?$/.test(t)) t += '?';
  return t;
}

function findNode(model, ref) {
  if (!ref) return null;
  if (model.nodes.has(ref)) return model.nodes.get(ref);
  const r = String(ref).toLowerCase().trim();
  const all = [...model.nodes.values()];
  return all.find((n) => n.label.toLowerCase() === r) || all.find((n) => n.label.toLowerCase().includes(r))
    || all.map((n) => ({ n, s: overlapScore(ref, n.label) })).filter((x) => x.s.hit >= Math.max(1, Math.min(2, tokens(ref).length)))
      .sort((a, b) => b.s.hit - a.s.hit || b.s.ratio - a.s.ratio)[0]?.n || null;
}

function dropFromStages(model, id) {
  model.header = (model.header || []).map((h) => (/^%%\s*etapa:/i.test(h) ? h.replace(new RegExp(`(\\s)${id}(?=\\s|$)`, 'g'), '$1').replace(/\s+$/, '') : h));
}
function addToStage(model, id, title, nearId) {
  const lines = model.header || [];
  let idx = title ? lines.findIndex((h) => new RegExp(`^%%\\s*etapa:\\s*${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*::`, 'i').test(h)) : -1;
  if (idx < 0 && nearId) idx = lines.findIndex((h) => /^%%\s*etapa:/i.test(h) && new RegExp(`::.*(?:^|\\s)${nearId}(?:\\s|$)`).test(h));
  if (idx >= 0) lines[idx] = `${lines[idx]} ${id}`;
}

/**
 * Aplica as operações num CLONE do modelo. Cada operação é conferida contra o tipo, o modo e o documento.
 * @returns { model, applied, rejected, adaptations, incompatible }
 */
function applyOps(base, ops, { type, mode = 'auto', text = '' } = {}) {
  const model = fromMermaid(toMermaid(base));
  const applied = [], rejected = [], adaptations = [], incompatible = [];
  const lanesOk = isLaneType(type);
  for (const raw of Array.isArray(ops) ? ops : []) {
    const op = { ...raw, op: String(raw.op || raw.operation || '').toLowerCase() };
    const kind = kindOf(op);
    const reject = (why) => rejected.push({ op, reason: why });
    if (!OP_KIND[op.op]) { reject('operação desconhecida'); continue; }
    if (mode === 'visual' && kind !== 'visual') { reject('o modo Visual não altera atividades nem conexões'); continue; }
    if (mode === 'texto' && kind !== 'texto' && kind !== 'visual') { reject('o modo Texto não altera a lógica do fluxo'); continue; }
    if (!lanesOk && (op.op === 'set_lane' || op.op === 'rename_lane' || op.lane)) {
      incompatible.push({ op, reason: `${typeName(type)} não usa raias de responsáveis` });
      continue;
    }
    try {
      switch (op.op) {
        case 'layout': applied.push({ op, note: 'layout recalculado pelo desenho (lógica não alterada)' }); break;
        case 'update_node': {
          const n = findNode(model, op.id || op.node);
          if (!n) { reject(`elemento "${op.id || op.node}" não encontrado`); break; }
          const before = { label: n.label, type: n.type };
          if (op.label) {
            const lbl = userLabel(op.label, n.type === 'decision' || /\?$/.test(op.label));
            n.label = lbl;
            // reescrever o verbo é só texto; um CONTEÚDO novo (objeto, sistema, documento) que não está no PDF é adaptação
            const content = lbl.replace(/\?$/, '').split(/\s+/).slice(1).join(' ');
            const fresh = tokens(content).filter((t) => !tokens(before.label).includes(t) && overlapScore(t, text).hit === 0);
            if (text && fresh.length) adaptations.push(`Texto "${lbl}" (em "${before.label}") traz conteúdo que não aparece no documento`);
          }
          if (op.type && SHAPE[op.type] && op.type !== n.type && !['start', 'end'].includes(n.type)) { n.type = op.type; [n.open, n.close] = SHAPE[op.type]; }
          applied.push({ op, before });
          break;
        }
        case 'set_type': {
          const n = findNode(model, op.id || op.node);
          if (!n || ['start', 'end'].includes(n.type)) { reject('elemento não encontrado ou é início/fim'); break; }
          const t = op.type === 'activity' || op.type === 'atividade' ? 'process' : op.type === 'decisao' ? 'decision' : op.type;
          if (!SHAPE[t]) { reject(`tipo "${op.type}" inválido`); break; }
          const before = { type: n.type, label: n.label };
          n.type = t; [n.open, n.close] = SHAPE[t];
          if (t === 'decision' && !/\?$/.test(n.label)) n.label = compactQuestion(n.label + '?');
          if (t === 'decision') { const outs = model.edges.filter((e) => e.from === n.id); if (outs.length === 1 && !outs[0].label) outs[0].label = 'Sim'; }
          if (t !== 'decision' && /\?$/.test(n.label)) n.label = checkActivity('Verificar se ' + n.label.replace(/\?$/, '').replace(/^./, (c) => c.toLowerCase())) || compactAction('Verificar ' + n.label.replace(/\?$/, ''));
          // decisão que vira atividade: as saídas Sim/Não perdem o rótulo; se havia 2 saídas, fica a positiva
          if (before.type === 'decision' && t !== 'decision') {
            const outs = model.edges.filter((e) => e.from === n.id);
            if (outs.length > 1) {
              const keep = outs.find((e) => /^sim$/i.test(e.label || '')) || outs[0];
              model.edges = model.edges.filter((e) => e.from !== n.id || e === keep);
              adaptations.push(`"${before.label}" deixou de ser decisão: a saída "${outs.filter((e) => e !== keep).map((e) => e.label || '?').join('/')}" foi removida`);
            }
            for (const e of model.edges) if (e.from === n.id) e.label = '';
            // o caminho alternativo que só existia por causa da decisão sai junto (e fica registrado como adaptação)
            const reach = new Set(), st = [...model.nodes.values()].filter((x) => x.type === 'start').map((x) => x.id);
            st.forEach((id) => reach.add(id));
            while (st.length) { const id = st.pop(); for (const e of model.edges) if (e.from === id && !reach.has(e.to)) { reach.add(e.to); st.push(e.to); } }
            const orphan = [...model.nodes.values()].filter((x) => !reach.has(x.id) && x.type !== 'note' && x.type !== 'end');
            for (const o of orphan) { model.nodes.delete(o.id); dropFromStages(model, o.id); }
            model.edges = model.edges.filter((e) => model.nodes.has(e.from) && model.nodes.has(e.to));
            if (orphan.length) adaptations.push(`Caminho alternativo removido: ${orphan.map((o) => `"${o.label}"`).join(', ')}`);
          }
          applied.push({ op, before });
          break;
        }
        case 'add_node': {
          const t = op.type === 'decision' || op.type === 'decisao' ? 'decision' : op.type === 'io' ? 'io' : 'process';
          const id = op.id && !model.nodes.has(op.id) ? op.id : nextId(model, t === 'decision' ? 'D' : 'P');
          const label = userLabel(op.label || '', t === 'decision');
          if (!label) { reject('nova atividade sem texto'); break; }
          const after = findNode(model, op.after), beforeN = findNode(model, op.before);
          const ref = after || beforeN;
          const node = { id, label, type: t, open: SHAPE[t][0], close: SHAPE[t][1], group: ref?.group || null, order: (ref?.order ?? model.nodes.size) + (after ? 0.5 : -0.5), classes: new Set() };
          if (lanesOk && op.lane) {
            const g = model.groups.find((x) => x.title.toLowerCase() === String(op.lane).toLowerCase());
            if (g) node.group = g.id;
          }
          model.nodes.set(id, node);
          if (after) {
            // entra logo depois de "after": after → novo → (sucessores de after)
            const outs = model.edges.filter((e) => e.from === after.id);
            const fwd = outs.length === 1 ? outs : outs.filter((e) => !e.label);
            if (fwd.length === 1 && t !== 'decision') { model.edges.push({ from: id, to: fwd[0].to, label: '', style: '-->' }); fwd[0].to = id; }
            else if (fwd.length === 1) { model.edges.push({ from: after.id, to: id, label: fwd[0].label, style: '-->' }); fwd[0].from = id; fwd[0].label = 'Sim'; }
            else model.edges.push({ from: after.id, to: id, label: '', style: '-->' });
          } else if (beforeN) {
            for (const e of model.edges) if (e.to === beforeN.id) e.to = id;
            model.edges.push({ from: id, to: beforeN.id, label: '', style: '-->' });
          }
          addToStage(model, id, op.phase, ref?.id);
          if (!supported(text, label)) adaptations.push(`Atividade "${label}" não foi encontrada no documento original`);
          applied.push({ op: { ...op, id } });
          break;
        }
        case 'remove_node': {
          const n = findNode(model, op.id || op.node);
          if (!n || ['start', 'end'].includes(n.type)) { reject('elemento não encontrado ou é início/fim'); break; }
          const ins = model.edges.filter((e) => e.to === n.id && e.from !== n.id), outs = model.edges.filter((e) => e.from === n.id && e.to !== n.id);
          model.edges = model.edges.filter((e) => e.from !== n.id && e.to !== n.id);
          // os caminhos continuam: quem chegava no elemento segue para onde ele levava
          const targets = n.type === 'decision' ? outs.filter((e) => /^sim$/i.test(e.label || '')).concat(outs.filter((e) => !/^sim$/i.test(e.label || ''))).slice(0, 1) : outs;
          for (const i of ins) for (const o of targets) if (!model.edges.some((e) => e.from === i.from && e.to === o.to)) model.edges.push({ from: i.from, to: o.to, label: i.label || '', style: '-->' });
          model.nodes.delete(n.id); dropFromStages(model, n.id);
          if (text && supported(text, n.label)) adaptations.push(`"${n.label}" está no documento e foi removida do fluxograma`);
          applied.push({ op, before: { label: n.label, type: n.type } });
          break;
        }
        case 'merge_nodes': {
          // une dois elementos (caminhos repetidos ou duplicações): as conexões do "id" passam para "into"
          const n = findNode(model, op.id || op.node), keep = findNode(model, op.into);
          if (!n || !keep || n === keep || ['start', 'end'].includes(n.type)) { reject('elementos para unir não encontrados'); break; }
          for (const e of model.edges) { if (e.to === n.id) e.to = keep.id; if (e.from === n.id) e.from = keep.id; }
          const seen = new Set();
          model.edges = model.edges.filter((e) => { const k = `${e.from}>${e.to}|${e.label || ''}`; if (e.from === e.to || seen.has(k)) return false; seen.add(k); return true; });
          model.nodes.delete(n.id); dropFromStages(model, n.id);
          if (text && supported(text, n.label) && norm(n.label) !== norm(keep.label)) adaptations.push(`"${n.label}" foi unida a "${keep.label}"`);
          applied.push({ op, before: { label: n.label } });
          break;
        }
        case 'add_edge': {
          const a = findNode(model, op.from), b = findNode(model, op.to);
          if (!a || !b) { reject('origem ou destino não encontrado'); break; }
          if (a.type === 'end') { reject('o Fim não tem saídas'); break; }
          if (!model.edges.some((e) => e.from === a.id && e.to === b.id)) model.edges.push({ from: a.id, to: b.id, label: op.label || '', style: '-->' });
          if ((b.order || 0) < (a.order || 0) && text && !/\b(volt|retorn|refa[cç]|repit|novamente|de novo|corrig)/i.test(text)) adaptations.push(`Retorno de "${a.label}" para "${b.label}" não aparece no documento`);
          applied.push({ op });
          break;
        }
        case 'remove_edge': {
          const a = findNode(model, op.from), b = findNode(model, op.to);
          const before = model.edges.length;
          model.edges = model.edges.filter((e) => !(a && b && e.from === a.id && e.to === b.id));
          if (model.edges.length === before) { reject('conexão não encontrada'); break; }
          applied.push({ op });
          break;
        }
        case 'set_edge_label': {
          const a = findNode(model, op.from), b = findNode(model, op.to);
          const e = model.edges.find((x) => a && b && x.from === a.id && x.to === b.id);
          if (!e) { reject('conexão não encontrada'); break; }
          e.label = String(op.label || '');
          applied.push({ op });
          break;
        }
        case 'set_lane': {
          const n = findNode(model, op.id || op.node);
          if (!n) { reject('elemento não encontrado'); break; }
          let g = model.groups.find((x) => !x.parent && x.title.toLowerCase() === String(op.lane).toLowerCase());
          if (!g) {
            g = { id: 'R' + (model.groups.length + 1), title: String(op.lane), parent: null, direction: 'TB' };
            model.groups.push(g);
            if (!supported(text, op.lane)) adaptations.push(`Responsável "${op.lane}" não aparece no documento`);
          }
          const before = { lane: laneTitle(model, n) };
          n.group = g.id;
          applied.push({ op, before });
          break;
        }
        case 'set_phase': {
          const n = findNode(model, op.id || op.node);
          if (!n || !op.phase) { reject('elemento ou fase não encontrado'); break; }
          if (!stagesOf(model).some((s) => s.title.toLowerCase() === String(op.phase).toLowerCase())) { reject(`fase "${op.phase}" não existe`); break; }
          dropFromStages(model, n.id); addToStage(model, n.id, op.phase);
          applied.push({ op });
          break;
        }
        case 'rename_phase': {
          let hit = false;
          model.header = model.header.map((h) => { const m = /^(%%\s*etapa:\s*)(.+?)(\s*::.*)$/i.exec(h); if (m && m[2].trim().toLowerCase() === String(op.from).toLowerCase()) { hit = true; return m[1] + op.to + m[3]; } return h; });
          if (!hit) { reject(`fase "${op.from}" não encontrada`); break; }
          applied.push({ op });
          break;
        }
        case 'rename_lane': {
          const g = model.groups.find((x) => x.title.toLowerCase() === String(op.from).toLowerCase());
          if (!g) { reject(`raia "${op.from}" não encontrada`); break; }
          g.title = String(op.to);
          if (!supported(text, op.to)) adaptations.push(`Responsável "${op.to}" não aparece no documento`);
          applied.push({ op });
          break;
        }
        default: reject('operação desconhecida');
      }
    } catch (e) { reject('erro ao aplicar: ' + e.message); }
  }
  return { model, applied, rejected, adaptations, incompatible };
}

// ------------------------------------------------------------------------------------------------- validação e diferenças
/** estrutura (todos os tipos): um início e um fim, conexões válidas, todo elemento alcançável a partir do início
 * e com caminho até o fim. Usado na validação das prévias e na análise do revisor. */
function structuralProblems(m) {
  const out = [], nodes = [...m.nodes.values()].filter((n) => n.type !== 'note');
  const starts = nodes.filter((n) => n.type === 'start'), ends = nodes.filter((n) => n.type === 'end');
  if (starts.length !== 1) out.push({ id: 'S1', label: 'Exatamente um Início', detail: `${starts.length} encontrado(s)` });
  if (ends.length !== 1) out.push({ id: 'S2', label: 'Exatamente um Fim', detail: `${ends.length} encontrado(s)` });
  const bad = m.edges.filter((e) => !m.nodes.has(e.from) || !m.nodes.has(e.to));
  if (bad.length) out.push({ id: 'S3', label: 'Conexões válidas', detail: bad.map((e) => `${e.from}→${e.to}`).join(', ') });
  const walk = (from, fwd) => { const seen = new Set(from), st = [...from]; while (st.length) { const id = st.pop(); for (const e of m.edges) { const [a, b] = fwd ? [e.from, e.to] : [e.to, e.from]; if (a === id && !seen.has(b)) { seen.add(b); st.push(b); } } } return seen; };
  const fromStart = walk(starts.map((n) => n.id), true), toEnd = walk(ends.map((n) => n.id), false);
  const lost = nodes.filter((n) => !fromStart.has(n.id)), stuck = nodes.filter((n) => !toEnd.has(n.id));
  if (lost.length) out.push({ id: 'S4', label: 'Nenhum elemento isolado', detail: lost.map((n) => `"${n.label}" não é alcançado a partir do Início`).join('; ') });
  if (stuck.length) out.push({ id: 'S5', label: 'Todos os caminhos chegam ao Fim', detail: stuck.map((n) => `"${n.label}" não tem caminho até o Fim`).join('; ') });
  return out;
}

/** validação geral + do tipo; tenta a correção segura quando a alteração introduziu falhas */
function validate(before, after, { type, text = '', content, adaptations = false } = {}) {
  const ids = new Set(checksFor(type));
  const ctx = { text, content: type === 'raias' ? content : undefined };
  const failing = (m) => evaluate(m, ctx).filter((c) => ids.has(c.id) && !c.ok);
  const was = new Set(failing(before).map((c) => c.id));
  let now = failing(after);
  const introduced = () => now.filter((c) => !was.has(c.id));
  const fixes = [];
  if (introduced().length) {
    const issues = [];
    fixes.push(...fix(after, new Set(introduced().map((c) => c.id)), issues, ctx));
    now = failing(after);
  }
  // estrutura (todos os tipos): um início e um fim, conexões válidas, todo elemento alcançável a partir do início
  // e com caminho até o fim — o que a correção segura não resolveu bloqueia a prévia
  const structural = structuralProblems;
  const wasS = new Set(structural(before).map((c) => c.id));
  const structBad = structural(after).filter((c) => !wasS.has(c.id));
  // fidelidade (evidência, opcional inventado, responsável inventado): quando a diferença vem de um pedido explícito
  // do usuário, não bloqueia — vira ADAPTAÇÃO MANUAL marcada, que só entra depois da confirmação
  const FIDELITY = new Set([17, 18, 20]);
  const all = introduced();
  const bad = [...structBad, ...all.filter((c) => !FIDELITY.has(c.id))];
  const asAdapt = all.filter((c) => !bad.includes(c));
  return { ok: !bad.length, problems: bad.map((c) => ({ id: c.id, label: c.label, detail: c.detail })), adaptationChecks: asAdapt.map((c) => ({ id: c.id, label: c.label, detail: c.detail })), preExisting: [...was], fixes };
}

function diff(a, b) {
  const A = a.nodes, B = b.nodes;
  const added = [...B.values()].filter((n) => !A.has(n.id)).map((n) => ({ id: n.id, label: n.label, type: n.type }));
  const removed = [...A.values()].filter((n) => !B.has(n.id)).map((n) => ({ id: n.id, label: n.label, type: n.type }));
  const lane = (m, n) => m.groups.find((g) => g.id === n.group)?.title || '';
  const changed = [...B.values()].filter((n) => A.has(n.id)).map((n) => {
    const o = A.get(n.id), what = [];
    if (o.label !== n.label) what.push(`texto: "${o.label}" → "${n.label}"`);
    if (o.type !== n.type) what.push(`símbolo: ${o.type} → ${n.type}`);
    if (lane(a, o) !== lane(b, n)) what.push(`responsável: ${lane(a, o) || '—'} → ${lane(b, n) || '—'}`);
    return what.length ? { id: n.id, label: n.label, changes: what } : null;
  }).filter(Boolean);
  const key = (e) => `${e.from}>${e.to}|${e.label || ''}`;
  const ea = new Set(a.edges.map(key)), eb = new Set(b.edges.map(key));
  const nm = (m, id) => m.nodes.get(id)?.label || id;
  return {
    added, removed, changed,
    edgesAdded: b.edges.filter((e) => !ea.has(key(e))).map((e) => `${nm(b, e.from)} → ${nm(b, e.to)}${e.label ? ` (${e.label})` : ''}`),
    edgesRemoved: a.edges.filter((e) => !eb.has(key(e))).map((e) => `${nm(a, e.from)} → ${nm(a, e.to)}${e.label ? ` (${e.label})` : ''}`),
    phasesChanged: JSON.stringify(stagesOf(a).map((s) => s.title)) !== JSON.stringify(stagesOf(b).map((s) => s.title)),
  };
}
const isEmptyDiff = (d) => !d.added.length && !d.removed.length && !d.changed.length && !d.edgesAdded.length && !d.edgesRemoved.length && !d.phasesChanged;

// ------------------------------------------------------------------------------------------------- interpretador local
const Q = /["“”'‘’«»]([^"“”'‘’«»]{2,80})["“”'‘’«»]/g;
const quoted = (t) => [...String(t).matchAll(Q)].map((m) => m[1].trim());
const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/** intenções que a própria tela resolve (sem passar pela estrutura) */
function clientAction(request) {
  const r = norm(request);
  if (/^\s*(desfaz|desfa[cç]a|desfazer)\b/.test(r) || /\bdesfa[cz]\w*\s+(a\s+)?(ultima|última)/.test(r)) return 'undo';
  if (/^\s*refa[zc]\w*\s+(a\s+)?(ultima|última)\s+(modifica|altera)/.test(r) || /^\s*refazer\s*$/.test(r)) return 'redo';
  if (/\brestaur\w*\s+(o\s+)?original\b/.test(r)) return 'restore';
  if (/\blimp\w*\s+(a\s+)?conversa\b/.test(r)) return 'clear';
  if (/\b(refa[cz]\w*|ger\w*\s+novamente|regener\w*)\s+(o\s+|todo\s+o\s+)?(fluxograma|fluxo|diagrama)\b/.test(r)) return 'regenerate';
  return '';
}

/**
 * Interpretador local (modo Regras, sem IA): entende os comandos rápidos e pedidos diretos sobre elementos
 * ("renomeie "X" para "Y"", "remova "X"", "conecte "X" a "Y"", "X não é uma decisão", "mova "X" para "Y"…").
 * Devolve { message, operations, warnings, info, incompatibleRequest }.
 */
function localInterpret(request, model, { type, text = '', selected } = {}) {
  const r = norm(request), q = quoted(request);
  const sel = selected && model.nodes.get(selected) ? model.nodes.get(selected) : null;
  const target = (i = 0) => (q[i] ? findNode(model, q[i]) : null) || (i === 0 ? sel : null) || refByWords(request, model);
  const ops = [], warnings = [];
  const nodes = [...model.nodes.values()];
  const acts = nodes.filter((n) => n.type === 'process' || n.type === 'io');

  // pedidos que dependem de raias num tipo sem raias → incompatível (nunca troca o tipo em silêncio)
  if (!isLaneType(type) && /\b(raia|raias|respons[aá]ve(l|is)|separ\w*\s+(os\s+)?respons|swimlane)\b/.test(r)) {
    return { message: `Essa alteração não é compatível com o tipo selecionado (${typeName(type)}). Deseja adaptar o formato ou trocar o tipo de fluxograma?`, operations: [], warnings: [], incompatibleRequest: true };
  }
  if (/\b(visual|layout|organiz\w*\s+(as\s+|melhor\s+as\s+)?conex|alinh|espa[cç]|cruzament)/.test(r) && !/\b(texto|decis|remov|adicion|conect\s)/.test(r)) {
    return { message: 'Ajuste visual: o desenho recalcula posições, espaçamento e o traçado das conexões automaticamente. Nenhuma atividade ou conexão lógica foi alterada.', operations: [{ op: 'layout' }], warnings };
  }
  if (/\b(fidelidade|compar\w*\s+.*\b(pdf|documento)|confer\w*\s+com\s+o\s+(pdf|documento))/.test(r)) {
    const cov = coverage(model, { text });
    const miss = cov.missing.map((m) => `• ${m.text}`);
    return { message: cov.items.length ? `Comparação com o documento: ${cov.counts.fluxo || 0} de ${cov.items.length} instruções estão no fluxograma${miss.length ? `. Não encontradas no fluxo:\n${miss.join('\n')}` : '; nenhuma ficou de fora.'}` : 'Não há texto do documento guardado para comparar (envie o PDF de novo).', operations: [], warnings, info: true };
  }
  if (/\bmostr\w*\s+(o\s+)?fluxo\s+completo\b/.test(r)) {
    return { message: `Fluxo completo (${acts.length} atividades, ${nodes.filter((n) => n.type === 'decision').length} decisões):\n` + nodes.filter((n) => !['start', 'end'].includes(n.type)).sort((a, b) => a.order - b.order).map((n) => `• ${n.label}${n.type === 'decision' ? ' (decisão)' : ''}`).join('\n'), operations: [], warnings, info: true };
  }
  if (/\bexpli\w*\b/.test(r)) {
    const n = target();
    if (!n) return { message: 'Indique o elemento entre aspas (ou selecione-o) para eu explicar.', operations: [], warnings, info: true };
    const why = { decision: 'losango: o caminho muda conforme a resposta', io: 'paralelogramo: entrada ou saída explícita de dados', process: 'retângulo: atividade executada', start: 'terminador: início', end: 'terminador: fim' }[n.type] || n.type;
    return { message: `"${n.label}" usa ${why}.${laneTitle(model, n) && isLaneType(type) ? ` Responsável: ${laneTitle(model, n)}.` : ''}`, operations: [], warnings, info: true };
  }
  if (/\b(onde|mostr\w*)\b.*\b(pdf|documento)\b/.test(r)) {
    const n = target();
    const s = n && String(text).split(/\n+|(?<=[.!?])\s+/).filter((x) => overlapScore(n.label, x).hit >= Math.min(2, tokens(n.label).length));
    return { message: n ? (s.length ? `Trecho do documento para "${n.label}":\n${s.slice(0, 3).map((x) => '“' + x.trim() + '”').join('\n')}` : `"${n.label}" não foi encontrado no documento.`) : 'Indique o elemento entre aspas.', operations: [], warnings, info: true };
  }
  // ---- texto
  if (/\b(reduz\w*|encurt\w*|resum\w*|diminu\w*)\b.*\b(texto|textos|caixas|rotulos|rótulos|fluxo)\b/.test(r) || /\bresum\w*\s+(o\s+)?fluxo\b/.test(r)) {
    const max = /\b(4|quatro)\b/.test(r) || /resum/.test(r) ? 4 : 5;
    for (const n of nodes) {
      if (['start', 'end'].includes(n.type)) continue;
      let l = n.type === 'decision' ? compactQuestion(n.label) : compactAction(n.label);
      const w = l.replace(/\?$/, '').split(/\s+/);
      if (w.length > max) { let cut = w.slice(0, max); while (cut.length > 2 && /^(de|do|da|dos|das|em|no|na|com|e|ou|para|por|o|a)$/i.test(cut[cut.length - 1])) cut.pop(); l = cut.join(' ') + (n.type === 'decision' ? '?' : ''); }
      if (l !== n.label) ops.push({ op: 'update_node', id: n.id, label: l });
    }
    return { message: ops.length ? `Reduzi ${ops.length} texto(s) para até ${max} palavras, sem mudar a lógica.` : 'Os textos já estão curtos.', operations: ops, warnings };
  }
  if (/\b(renome\w*|troqu\w*\s+o\s+texto|mud\w*\s+o\s+texto|alter\w*\s+o\s+texto|melhor\w*\s+(este|o)\s+texto)\b/.test(r)) {
    const n = target();
    const to = q.length >= 2 ? q[1] : (/\bpara\s+["“]?(.+?)["”]?\s*$/i.exec(request) || [])[1];
    if (!n) return { message: 'Não encontrei o elemento. Use aspas: renomeie "texto atual" para "texto novo".', operations: [], warnings };
    if (!to) return { message: `Para melhorar "${n.label}", diga o texto novo: renomeie "${n.label}" para "…".`, operations: [], warnings, info: true };
    return { message: `Texto de "${n.label}" → "${to}".`, operations: [{ op: 'update_node', id: n.id, label: to }], warnings };
  }
  if (/\b(renome\w*|mud\w*\s+o\s+nome)\s+(d?a\s+)?fase\b/.test(r) && q.length >= 2) return { message: `Fase "${q[0]}" → "${q[1]}".`, operations: [{ op: 'rename_phase', from: q[0], to: q[1] }], warnings };
  if (/\b(renome\w*|mud\w*\s+o\s+nome)\s+(d?a\s+)?raia\b/.test(r) && q.length >= 2) return { message: `Raia "${q[0]}" → "${q[1]}".`, operations: [{ op: 'rename_lane', from: q[0], to: q[1] }], warnings };
  // ---- lógica
  if (/\b(remov\w*|exclu\w*|apag\w*|tir\w*)\b.*\b(repetid|duplic)/.test(r) || /^\s*remov\w*\s+duplica/.test(r)) {
    const seen = new Map();
    for (const n of acts.sort((a, b) => a.order - b.order)) {
      const k = norm(n.label);
      const prev = seen.get(k);
      // repetição desnecessária: o mesmo texto ligado em sequência
      if (prev && model.edges.some((e) => e.from === prev.id && e.to === n.id)) ops.push({ op: 'remove_node', id: n.id });
      else seen.set(k, n);
    }
    return { message: ops.length ? `Removi ${ops.length} atividade(s) repetida(s) em sequência.` : 'Não há atividades repetidas em sequência (repetições em pontos diferentes do processo são mantidas).', operations: ops, warnings };
  }
  if (/\b(corrig\w*|arrum\w*)\s+(as\s+)?decis/.test(r)) {
    for (const n of nodes.filter((x) => x.type === 'decision')) {
      const outs = model.edges.filter((e) => e.from === n.id);
      const core = n.label.replace(/^(deseja|quer|precisa)\s+/i, '').replace(/\?$/, '');
      const optional = /^(deseja|quer)\b/i.test(n.label);
      const evid = /\b(opcional|se\s+desejar|caso\s+queira|pode\s+pular|se\s+necess|se\s+aplic|quando\s+solicit|se\s+quiser)/i;
      const rel = String(text).split(/\n+|(?<=[.!?])\s+/).filter((x) => overlapScore(core, x).hit >= Math.min(2, tokens(core).length));
      if (outs.length < 2 || (optional && rel.length && !rel.some((x) => evid.test(x)))) ops.push({ op: 'set_type', id: n.id, type: 'process' });
    }
    return { message: ops.length ? `${ops.length} decisão(ões) sem bifurcação real ou sem marca de opcional no documento viraram atividade.` : 'As decisões têm condição real e duas saídas.', operations: ops, warnings };
  }
  if (/\b(corrig\w*|arrum\w*)\s+(os\s+)?s[ií]mbolos\b/.test(r)) {
    for (const n of acts) {
      const want = type === 'raias' ? (IO_EXPLICIT.test(n.label) ? 'io' : 'process') : n.type;
      if (/\?$/.test(n.label)) ops.push({ op: 'set_type', id: n.id, type: model.edges.filter((e) => e.from === n.id).length >= 2 ? 'decision' : 'process' });
      else if (want !== n.type) ops.push({ op: 'set_type', id: n.id, type: want });
    }
    return { message: ops.length ? `Ajustei ${ops.length} símbolo(s) ao padrão do ${typeName(type)}.` : 'Os símbolos já seguem o padrão do tipo.', operations: ops, warnings };
  }
  if (/\b(organiz\w*)\s+(as\s+)?fases\b/.test(r)) {
    const st = stagesOf(model);
    return { message: st.length ? `Fases: ${st.map((s) => `${s.title} (${s.nodes.length})`).join(' · ')}. Para mudar, use: mova "atividade" para a fase "Nome", ou renomeie a fase "Atual" para "Nova".` : 'Este fluxograma não tem fases no documento.', operations: [], warnings, info: true };
  }
  if (/\b(organiz\w*)\s+(os\s+)?respons/.test(r)) {
    const ls = model.groups.filter((g) => !g.parent);
    return { message: ls.length ? `Raias: ${ls.map((g) => `${g.title} (${nodes.filter((n) => n.group === g.id).length})`).join(' · ')}. Para mudar, use: mova "atividade" para a raia "Responsável".` : 'O documento não identifica responsáveis suficientes: o fluxo está organizado só por etapas. Para criar raias, informe quem executa cada atividade na aba Análise.', operations: [], warnings, info: true };
  }
  if (/\bn[aã]o\s+[eé]\s+(uma\s+)?decis/.test(r) || /\b(transform|vir|convert|mud)\w*\b.*\b(em|para)\s+(uma\s+)?(atividade|tarefa|ret[aâ]ngulo)\b/.test(r)) {
    const n = target();
    return n ? { message: `"${n.label}" vira atividade.`, operations: [{ op: 'set_type', id: n.id, type: 'process' }], warnings } : { message: 'Indique o elemento entre aspas.', operations: [], warnings };
  }
  if (/\b(transform|vir|convert|mud)\w*\b.*\b(em|para)\s+(uma\s+)?(decis|losango|pergunta)/.test(r) || /\bdeveria\s+ser\s+(uma\s+)?decis/.test(r)) {
    const n = target();
    if (!n) return { message: 'Indique o elemento entre aspas.', operations: [], warnings };
    if (/deveria/.test(r) && !/\b(transform|vir|convert)/.test(r)) {
      const outs = model.edges.filter((e) => e.from === n.id).length;
      return { message: outs >= 2 ? `"${n.label}" já tem ${outs} saídas: faz sentido ser decisão.` : `"${n.label}" tem uma saída só: pelo documento não há caminhos diferentes, então fica como atividade. Se houver, diga: transforme "${n.label}" em decisão.`, operations: [], warnings, info: true };
    }
    // uma decisão precisa de duas saídas: o destino do "Não" vem do pedido (nunca é inventado)
    const no = q.length >= 2 ? findNode(model, q[q.length - 1]) : null;
    if (!no || no === n) return { message: `Uma decisão precisa de duas saídas. Diga para onde vai o "Não": transforme "${n.label}" em decisão; se não, vá para "elemento". (Uma decisão precisa de duas saídas.)`, operations: [], warnings, info: true };
    return { message: `"${n.label}" vira decisão: Sim segue o fluxo; Não vai para "${no.label}".`, operations: [{ op: 'set_type', id: n.id, type: 'decision' }, { op: 'add_edge', from: n.id, to: no.id, label: 'Não' }], warnings };
  }
  if (/\b(remov\w*|exclu\w*|apag\w*)\b/.test(r)) {
    const n = target();
    return n ? { message: `Remover "${n.label}" (os caminhos continuam ligados).`, operations: [{ op: 'remove_node', id: n.id }], warnings } : { message: 'Indique o elemento entre aspas: remova "texto".', operations: [], warnings };
  }
  if (/\b(adicion\w*|acrescent\w*|inclu\w*|insir\w*|cri\w*)\b.*\bretorno\b/.test(r) || /\b(retorn\w*|volt\w*)\b.*\bpara\b/.test(r) && q.length >= 2) {
    const a = q[0] ? findNode(model, q[0]) : sel, b = q[1] ? findNode(model, q[1]) : (q[0] && sel ? findNode(model, q[0]) : null);
    if (!a || !b) return { message: 'Indique origem e destino: adicione um retorno de "elemento" para "elemento".', operations: [], warnings };
    return { message: `Retorno de "${a.label}" para "${b.label}".`, operations: [{ op: 'add_edge', from: a.id, to: b.id, label: a.type === 'decision' ? 'Não' : '' }], warnings };
  }
  if (/\b(conect\w*|lig\w*)\b/.test(r)) {
    const a = q[0] ? findNode(model, q[0]) : sel, b = q[1] ? findNode(model, q[1]) : null;
    const prevOf = sel && /\banterior\b/.test(r) ? nodes.filter((x) => x.order < sel.order && !['end'].includes(x.type)).sort((x, y) => y.order - x.order)[0] : null;
    if (prevOf) return { message: `Conectar "${prevOf.label}" a "${sel.label}".`, operations: [{ op: 'add_edge', from: prevOf.id, to: sel.id }], warnings };
    if (!a || !b) return { message: 'Indique origem e destino: conecte "elemento" a "elemento".', operations: [], warnings };
    const lbl = (/\b(sim|n[aã]o)\b/i.exec(request.replace(Q, '')) || [])[1] || '';
    return { message: `Conectar "${a.label}" a "${b.label}".`, operations: [{ op: 'add_edge', from: a.id, to: b.id, label: lbl ? lbl.charAt(0).toUpperCase() + lbl.slice(1).toLowerCase() : '' }], warnings };
  }
  if (/\b(desconect\w*|remov\w*\s+a\s+conex)/.test(r) && q.length >= 2) {
    const a = findNode(model, q[0]), b = findNode(model, q[1]);
    return a && b ? { message: `Remover a conexão "${a.label}" → "${b.label}".`, operations: [{ op: 'remove_edge', from: a.id, to: b.id }], warnings } : { message: 'Conexão não encontrada.', operations: [], warnings };
  }
  if (/\b(adicion\w*|acrescent\w*|inclu\w*|insir\w*)\b/.test(r)) {
    const label = q[0];
    const after = /\b(depois|ap[oó]s)\b/.test(r) ? (q[1] ? findNode(model, q[1]) : sel) : null;
    const before = /\bantes\b/.test(r) ? (q[1] ? findNode(model, q[1]) : sel) : null;
    if (!label) return { message: 'Diga o texto da nova atividade entre aspas: adicione "texto" depois de "elemento".', operations: [], warnings };
    const t = /\bdecis/.test(r) ? 'decision' : 'process';
    return { message: `Adicionar ${t === 'decision' ? 'a decisão' : 'a atividade'} "${label}"${after ? ` depois de "${after.label}"` : before ? ` antes de "${before.label}"` : ''}.`, operations: [{ op: 'add_node', label, type: t, ...(after ? { after: after.id } : {}), ...(before ? { before: before.id } : {}) }], warnings };
  }
  if (/\bmov\w*\b/.test(r)) {
    const n = target(), dest = q[1] || (/\bpara\s+(?:a\s+)?(?:raia|fase|etapa|respons[aá]vel)?\s*["“]?(.+?)["”]?\s*$/i.exec(request) || [])[1];
    if (!n || !dest) return { message: 'Use: mova "atividade" para a raia "Responsável" (ou para a fase "Nome").', operations: [], warnings };
    if (/\b(fase|etapa)\b/.test(r)) return { message: `Mover "${n.label}" para a fase "${dest}".`, operations: [{ op: 'set_phase', id: n.id, phase: dest }], warnings };
    return { message: `Mover "${n.label}" para a raia "${dest}".`, operations: [{ op: 'set_lane', id: n.id, lane: dest }], warnings };
  }
  return { message: 'Não entendi o pedido no modo local (sem IA). Use um dos comandos rápidos ou escreva, por exemplo: renomeie "X" para "Y", remova "X", conecte "X" a "Y", "X" não é uma decisão, adicione "Y" depois de "X". Com uma IA configurada (⚙️ Configurações), pedidos livres também funcionam.', operations: [], warnings, info: true, notUnderstood: true };
}
/** elemento citado sem aspas: o rótulo com mais palavras em comum com o pedido */
function refByWords(request, model) {
  const clean = String(request).replace(/\b(remov\w*|exclu\w*|apag\w*|renome\w*|transform\w*|mova|mover|conect\w*|adicion\w*|explique|explica\w*|este|esta|essa|esse|atividade|decis[aã]o|elemento|caixa|n[aã]o|[eé]|uma|um|em|para|o|a)\b/gi, ' ');
  const best = [...model.nodes.values()].filter((n) => !['start', 'end'].includes(n.type)).map((n) => ({ n, s: overlapScore(n.label, clean) }))
    .filter((x) => x.s.hit >= Math.min(2, tokens(x.n.label).length)).sort((a, b) => b.s.hit - a.s.hit || b.s.ratio - a.s.ratio)[0];
  return best ? best.n : null;
}

// ------------------------------------------------------------------------------------------------- IA
function systemPrompt(type, mode) {
  return `Você é o Assistente de Fluxograma. Recebe a ESTRUTURA JSON de um fluxograma, trechos do documento original e um
pedido do usuário. Responda SOMENTE com JSON válido, sem texto fora dele:
{"message": "resumo curto em português", "operations": [ ... ], "warnings": ["..."], "requiresConfirmation": true}

Tipo atual: ${typeName(type)} (${type}). NUNCA troque o tipo. ${isLaneType(type) ? 'Preserve as raias de responsáveis reais.' : 'Este tipo NÃO usa raias: não crie raias nem responsáveis; se o pedido exigir, devolva operations vazio e explique que é incompatível com o tipo e pergunte se deseja trocar o tipo.'}
Modo: ${mode}. ${mode === 'visual' ? 'Só operação {"op":"layout"}; não altere atividades nem conexões.' : mode === 'texto' ? 'Só update_node com label, rename_phase e rename_lane (se houver raias); não altere a lógica.' : 'Pode alterar a lógica.'}

Operações permitidas (use os ids da estrutura):
- {"op":"update_node","id":"P3","label":"Novo texto"}            texto com no máximo 5 palavras, verbo no infinitivo
- {"op":"set_type","id":"D2","type":"process"|"decision"|"io"}   decisão só com condição real e 2 saídas
- {"op":"add_node","label":"Texto","type":"process"|"decision"|"io","after":"P3"} (ou "before")${isLaneType(type) ? ',"lane":"Responsável"' : ''}
- {"op":"remove_node","id":"P5"}                                 os caminhos continuam ligados
- {"op":"add_edge","from":"D2","to":"P1","label":"Não"}          retorno ou ligação
- {"op":"remove_edge","from":"P3","to":"P4"}
- {"op":"set_edge_label","from":"D2","to":"P4","label":"Sim"}
- {"op":"set_phase","id":"P3","phase":"Nome da fase existente"}
- {"op":"rename_phase","from":"Etapa 1","to":"Nome"}${isLaneType(type) ? '\n- {"op":"set_lane","id":"P3","lane":"Responsável"}\n- {"op":"rename_lane","from":"A","to":"B"}' : ''}
- {"op":"layout"}                                                ajuste só visual

Regras: não invente atividades, responsáveis, decisões, retornos, sistemas, aprovações ou resultados que não estejam no
documento; se o usuário pedir algo que não está no documento, faça e avise em "warnings" que é adaptação manual.
Pequenos ajustes = poucas operações; não reescreva o fluxograma inteiro. Textos curtos, sem palavras cortadas.`;
}

/** trechos do documento relacionados ao pedido (não manda o PDF inteiro a cada mensagem) */
function excerpts(text, request, model, selected, max = 8) {
  const sents = String(text || '').split(/\n+|(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length > 6);
  const focus = [request, ...(selected && model.nodes.get(selected) ? [model.nodes.get(selected).label] : []), ...quoted(request)].join(' ');
  const scored = sents.map((s, i) => ({ s, i, sc: overlapScore(focus, s).hit })).filter((x) => x.sc > 0).sort((a, b) => b.sc - a.sc).slice(0, max).sort((a, b) => a.i - b.i);
  return { summary: sents.slice(0, 3).join(' ').slice(0, 400), excerpts: scored.map((x) => x.s) };
}

function parseAIJSON(raw) {
  const s = String(raw || '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('resposta da IA sem JSON');
  const j = JSON.parse(s.slice(a, b + 1));
  return { message: String(j.message || ''), operations: Array.isArray(j.operations) ? j.operations : [], warnings: Array.isArray(j.warnings) ? j.warnings.map(String) : [] };
}

// ------------------------------------------------------------------------------------------------- pedido completo
/**
 * @param req   { code, type, request, mode, text, content, selected, history }
 * @param ai    { provider, cfg, chat(provider,cfg,system,user), local, label } — ausente = interpretador local
 */
async function handle(req, ai) {
  const code = String(req.code || '');
  const type = req.type && TYPE_INFO[req.type] ? req.type : typeOfCode(code);
  const mode = ['visual', 'texto', 'lógica', 'logica', 'auto'].includes(req.mode) ? (req.mode === 'logica' ? 'lógica' : req.mode) : 'auto';
  const text = String(req.text || '');
  const request = String(req.request || '').trim();
  const base = fromMermaid(code);
  const out = { type, typeName: typeName(type), mode, provider: ai ? ai.provider : 'local', model: ai?.model || '', external: !!(ai && !ai.local), quick: quickFor(type) };
  if (!request) return { ...out, message: 'Escreva o que deseja ajustar.', operations: [], applied: [], info: true };
  const action = clientAction(request);
  if (action) return { ...out, action, message: { undo: 'Desfazer a última alteração aplicada.', redo: 'Refazer a alteração desfeita.', restore: 'Restaurar a versão original.', clear: 'Limpar a conversa.', regenerate: 'Refazer o fluxograma a partir do documento substitui o resultado atual (a versão atual fica no histórico). Confirma?' }[action], operations: [], requiresConfirmation: action === 'regenerate' };

  let plan, aiError = '';
  if (ai) {
    try {
      const ctx = excerpts(text, request, base, req.selected);
      const sel = req.selected && base.nodes.get(req.selected) ? (() => {
        const n = base.nodes.get(req.selected);
        return { id: n.id, label: n.label, type: n.type, in: base.edges.filter((e) => e.to === n.id).map((e) => e.from), out: base.edges.filter((e) => e.from === n.id).map((e) => e.to) };
      })() : null;
      const user = JSON.stringify({ request, mode, flowchart: toJSON(base, type), selected: sel, documentSummary: ctx.summary, documentExcerpts: ctx.excerpts, recentHistory: (req.history || []).slice(-6) });
      plan = parseAIJSON(await ai.chat(ai.provider, ai.cfg, systemPrompt(type, mode), user));
    } catch (e) { aiError = e.message; }
  }
  if (!plan) {
    plan = localInterpret(request, base, { type, text, selected: req.selected });
    if (aiError) plan.warnings = [`A IA não respondeu corretamente (${aiError}); o pedido foi interpretado pelo modo local.`, ...(plan.warnings || [])];
  }
  if (plan.incompatibleRequest || plan.info || !plan.operations.length) return { ...out, ...plan, operations: plan.operations || [], applied: [], requiresConfirmation: !!plan.incompatibleRequest };

  return { ...out, ...buildPreview(base, plan, { type, mode, text, content: req.content }) };
}

const NOT_FOUND = 'Essa alteração não aparece no documento original. Deseja aplicá-la como adaptação manual?';
const REMOVES = 'Essa alteração remove conteúdo do documento original. Deseja aplicá-la como adaptação manual?';
const INCOMPATIBLE = 'Essa alteração não é compatível com o tipo selecionado. Deseja adaptar o formato ou trocar o tipo de fluxograma?';

/** aplica o plano numa CÓPIA, valida e monta a prévia (comum ao Gemini e aos comandos locais) */
function buildPreview(base, plan, { type, mode = 'auto', text = '', content, extraAdaptations = [] }) {
  const res = applyOps(base, plan.operations, { type, mode, text });
  if (res.incompatible.length && !res.applied.length) {
    return { message: INCOMPATIBLE.replace('tipo selecionado', `tipo selecionado (${typeName(type)})`), operations: plan.operations, applied: [], incompatible: res.incompatible, rejected: res.rejected, incompatibleRequest: true, requiresConfirmation: true };
  }
  res.adaptations.push(...extraAdaptations.filter((x) => x && !res.adaptations.includes(x)));
  const v = validate(base, res.model, { type, text, content });
  // falhas de fidelidade causadas pelo pedido viram adaptação manual identificada (nunca entram em silêncio)
  for (const c of v.adaptationChecks || []) res.adaptations.push(`${c.label}: ${c.detail || ''}`.replace(/:\s*$/, ''));
  const d = diff(base, res.model);
  const kinds = new Set(res.applied.map((a) => kindOf(a.op)));
  const effective = kinds.has('lógica') ? 'lógica' : kinds.has('texto') ? 'texto' : 'visual';
  const warnings = [...(plan.warnings || []), ...res.incompatible.map((x) => `Ignorado (${x.reason}): ${x.op.op}`), ...res.rejected.map((x) => `Não aplicado (${x.reason}): ${x.op.op}`)];
  // pergunta de confirmação: conteúdo novo (fora do PDF) ou conteúdo do PDF retirado
  const onlyRemovals = res.adaptations.length && res.adaptations.every((x) => /foi removida do fluxograma|deixou de ser decisão|Caminho alternativo removido/.test(x));
  const adaptationQuestion = res.adaptations.length ? (onlyRemovals ? REMOVES : NOT_FOUND) : '';
  if (adaptationQuestion) warnings.push(adaptationQuestion);
  if (isEmptyDiff(d) && effective !== 'visual') {
    const why = res.rejected.length ? res.rejected.map((x) => x.reason).join('; ') : 'o fluxograma já está assim';
    return { message: `Nenhuma alteração necessária: ${why}.`, operations: plan.operations, applied: [], rejected: res.rejected, warnings, info: true, empty: true };
  }
  return {
    message: plan.message || 'Alterações propostas.', operations: plan.operations, applied: res.applied, rejected: res.rejected,
    incompatible: res.incompatible, adaptations: res.adaptations, adaptationQuestion, warnings, diff: d, empty: false,
    effectiveMode: effective, previewCode: toMermaid(res.model), validation: v,
    criteria: type === 'raias' ? evaluate(res.model, { text }).map((c) => ({ id: c.id, label: c.label, ok: c.ok, detail: c.detail })) : undefined,
    requiresConfirmation: effective === 'lógica' || res.adaptations.length > 0 || !v.ok,
  };
}

// ================================================================================================= Gemini
/** regras de cada tipo — enviadas ao Gemini a cada mensagem */
const TYPE_RULES = {
  processo: `Fluxograma de Processo: fluxo contínuo de cima para baixo (TD), sem raias de responsáveis e sem subgrafos.
Símbolos: terminador (Início/Fim), retângulo = atividade, losango = decisão com saídas Sim/Não, paralelogramo = entrada/saída explícita de dados.
Fases (etapas do documento) podem agrupar as atividades. Alternativas simples ficam em sequência.`,
  decisao: `Fluxograma de Decisão (ramificado): o foco são as perguntas e os caminhos. Direção de cima para baixo (TD), sem raias.
Cada losango tem pergunta curta terminada em "?" e saídas rotuladas (Sim/Não ou opções do documento) que saem pelas laterais.
Todos os ramos convergem ou chegam ao Fim. Retângulo = atividade; paralelogramo = entrada/saída explícita.`,
  raias: `Fluxograma Funcional (raias): cada raia é um RESPONSÁVEL REAL citado no documento (pessoa, área ou sistema).
Passagens de responsabilidade entre raias devem ficar visíveis. Fases do documento ficam como faixas secundárias, com nome.
Decisão só quando o documento traz condição real com caminhos diferentes; verificação sem bifurcação é atividade ("Conferir X").
Escolha opcional só com marca no texto (opcional, se desejar, caso queira, pode pular, se necessário, se aplicável, quando solicitado).
Paralelogramo só para entrada/saída explícita de dados (anexar, receber, gerar, emitir, imprimir arquivo/documento).
O resultado final documentado é o último bloco antes do Fim. Nunca use "Responsável não especificado".`,
};
const COMMON_RULES = `Regras gerais (todos os tipos): exatamente um Início e um Fim; nenhum elemento isolado ou linha solta; todos os
caminhos chegam ao Fim; decisões com duas ou mais saídas coerentes; textos com até 5 palavras, verbo no infinitivo, sem
palavras cortadas; sem duplicações desnecessárias; atividades do documento preservadas.`;

const OPS = ['update_node', 'set_type', 'add_node', 'remove_node', 'add_edge', 'remove_edge', 'set_edge_label', 'merge_nodes', 'set_lane', 'set_phase', 'rename_phase', 'rename_lane', 'layout'];
const INTENTS = ['editar', 'informar', 'incompativel', 'refazer_fluxograma', 'desfazer', 'refazer_desfeito', 'restaurar_original', 'esclarecer'];
/** esquema da saída estruturada (JSON Schema aceito pela Gemini API) */
const GEMINI_SCHEMA = {
  type: 'object',
  properties: {
    intent: { type: 'string', enum: INTENTS, description: 'editar = propor operações; informar = só responder (ex.: comparar com o PDF, explicar); incompativel = pedido não cabe no tipo atual; refazer_fluxograma = o usuário pediu explicitamente para refazer tudo; desfazer/refazer_desfeito/restaurar_original = comandos de versão; esclarecer = falta informação, pergunte.' },
    changeKind: { type: 'string', enum: ['visual', 'texto', 'logica', 'nenhuma'] },
    message: { type: 'string', description: 'Resposta curta ao usuário, em português do Brasil.' },
    operations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          op: { type: 'string', enum: OPS },
          id: { type: 'string', description: 'id do elemento (nó) afetado, da estrutura JSON' },
          label: { type: 'string', description: 'novo texto (update_node, add_node) ou rótulo da conexão (add_edge, set_edge_label: Sim/Não)' },
          shape: { type: 'string', enum: ['process', 'decision', 'io'], description: 'símbolo: process = retângulo, decision = losango, io = paralelogramo' },
          after: { type: 'string', description: 'add_node: id do elemento depois do qual o novo entra' },
          before: { type: 'string', description: 'add_node: id do elemento antes do qual o novo entra' },
          from: { type: 'string', description: 'add_edge/remove_edge/set_edge_label: id de origem; rename_phase/rename_lane: nome atual' },
          to: { type: 'string', description: 'add_edge/remove_edge/set_edge_label: id de destino; rename_phase/rename_lane: nome novo' },
          into: { type: 'string', description: 'merge_nodes: id do elemento que permanece (o "id" é unido a ele)' },
          lane: { type: 'string', description: 'set_lane/add_node: nome do responsável (só no Funcional)' },
          phase: { type: 'string', description: 'set_phase: nome de uma fase existente' },
          inDocument: { type: 'boolean', description: 'false se o conteúdo desta operação NÃO aparece no documento' },
          reason: { type: 'string', description: 'justificativa curta (trecho do documento ou motivo)' },
        },
        required: ['op'],
      },
    },
    warnings: { type: 'array', items: { type: 'string' } },
    adaptations: { type: 'array', items: { type: 'string' }, description: 'o que a proposta traz que não está no documento' },
    requiresConfirmation: { type: 'boolean' },
  },
  required: ['intent', 'message', 'operations', 'warnings', 'requiresConfirmation'],
};

/** confere a resposta contra o esquema (a API garante JSON válido, não a semântica) */
function checkSchema(d) {
  const e = [];
  if (!d || typeof d !== 'object' || Array.isArray(d)) return ['a resposta não é um objeto JSON'];
  if (!INTENTS.includes(d.intent)) e.push(`intent inválido: ${JSON.stringify(d.intent)}`);
  if (typeof d.message !== 'string' || !d.message.trim()) e.push('message ausente');
  if (!Array.isArray(d.operations)) e.push('operations deve ser uma lista');
  if (!Array.isArray(d.warnings)) e.push('warnings deve ser uma lista');
  if (typeof d.requiresConfirmation !== 'boolean') e.push('requiresConfirmation deve ser booleano');
  for (const [i, op] of (Array.isArray(d.operations) ? d.operations : []).entries()) {
    if (!op || typeof op !== 'object') { e.push(`operations[${i}] não é objeto`); continue; }
    if (!OPS.includes(op.op)) { e.push(`operations[${i}].op inválido: ${JSON.stringify(op.op)}`); continue; }
    const need = { update_node: ['id'], set_type: ['id', 'shape'], add_node: ['label'], remove_node: ['id'], add_edge: ['from', 'to'], remove_edge: ['from', 'to'], set_edge_label: ['from', 'to'], merge_nodes: ['id', 'into'], set_lane: ['id', 'lane'], set_phase: ['id', 'phase'], rename_phase: ['from', 'to'], rename_lane: ['from', 'to'] }[op.op] || [];
    for (const k of need) if (typeof op[k] !== 'string' || !op[k].trim()) e.push(`operations[${i}] (${op.op}) sem "${k}"`);
    if (op.op === 'update_node' && !op.label && !op.shape) e.push(`operations[${i}] (update_node) sem label nem shape`);
  }
  return e;
}

/** operações do Gemini → operações internas; adaptações declaradas pelo próprio Gemini */
function fromGeminiOps(ops) {
  const out = [], adapt = [];
  for (const o of ops || []) {
    const x = { ...o };
    if (o.shape) x.type = o.shape;
    if (o.op === 'rename_phase' || o.op === 'rename_lane') { x.from = o.from; x.to = o.to; }
    if (o.inDocument === false) adapt.push(o.reason ? `${o.label || o.lane || o.to || o.op}: ${o.reason}` : `${o.op} ${o.label || o.lane || o.to || o.id || ''}`.trim() + ' (não aparece no documento)');
    out.push(x);
  }
  return { ops: out, adapt };
}

function geminiSystem(type) {
  return `Você é o Gemini — Assistente do Fluxograma, dentro de um app que transforma documentos (PDF) em fluxogramas.
O usuário conversa com você em linguagem natural para ajustar o fluxograma ATUAL. Entenda pedidos livres, sem exigir
comandos exatos ou aspas, e use o histórico da conversa (pedidos anteriores, propostas aplicadas ou canceladas).

Tipo atual: ${typeName(type)} (${type}). NUNCA troque o tipo e nunca transforme um tipo em outro em silêncio.
${TYPE_RULES[type] || TYPE_RULES.decisao}
${COMMON_RULES}

Você NÃO edita imagem, SVG, HTML nem o código visual. Você propõe OPERAÇÕES sobre a estrutura JSON (ids dos nós):
- update_node {id, label?, shape?} · set_type {id, shape} · add_node {label, shape, after|before, lane?}
- remove_node {id} (os caminhos continuam ligados) · add_edge {from, to, label?} (retornos e ligações)
- remove_edge {from, to} · set_edge_label {from, to, label} · merge_nodes {id, into} (unir caminhos/duplicações)
- set_phase {id, phase} · rename_phase {from, to}${type === 'raias' ? ' · set_lane {id, lane} · rename_lane {from, to}' : ''}
- layout {} (reorganizar o visual: espaçamento, alinhamento, conexões; o desenho é recalculado sem mudar a lógica)
Para ajustes pequenos, poucas operações: não refaça tudo. Use intent "refazer_fluxograma" só se o usuário pedir
explicitamente para refazer o fluxograma inteiro (ou se uma alteração parcial for inviável — explique em message).
"Refaça somente essa parte" = operações só no trecho selecionado/citado.
Se o pedido exigir outro formato (ex.: raias num tipo sem raias), use intent "incompativel" e responda exatamente:
"${INCOMPATIBLE}"
Desfazer/refazer/restaurar o original: use os intents correspondentes, sem operações.
Comparar com o PDF/explicar: intent "informar", sem operações, usando "documentCoverage" e o texto do documento.

FIDELIDADE: compare cada operação com o texto do documento. Se o conteúdo não aparece no documento (atividade,
responsável, decisão, retorno, aprovação, sistema, caminho alternativo, resultado), marque inDocument=false, liste em
"adaptations" e inclua em warnings: "${NOT_FOUND}". Nunca invente nada em silêncio.
Textos: até 5 palavras, verbo no infinitivo, sem palavras cortadas. Decisão = pergunta curta com "?" e duas saídas.
Responda sempre em português do Brasil, no JSON do esquema. message = resumo curto do que será alterado.
LINGUAGEM da message (o usuário não é técnico): frases curtas; NUNCA escreva ids (P3, D4…), "nó", "JSON" nem o código
do tipo ("raias", "decisao") — cite as etapas pelo texto entre aspas. Os ids só aparecem dentro de "operations".`;
}

/** monta a conversa: histórico (alternando usuário/modelo) + contexto completo na última mensagem */
function geminiContents(req, ctx) {
  const turns = [];
  for (const m of (req.history || []).slice(-20)) {
    const role = m.role === 'user' ? 'user' : 'model';
    const text = String(m.text || '').slice(0, 1500);
    if (!text) continue;
    if (turns.length && turns[turns.length - 1].role === role) turns[turns.length - 1].parts[0].text += '\n' + text;
    else turns.push({ role, parts: [{ text }] });
  }
  while (turns.length && turns[0].role !== 'user') turns.shift();
  const last = `CONTEXTO ATUAL (JSON):\n${JSON.stringify(ctx)}\n\nPEDIDO DO USUÁRIO: ${req.request}`;
  if (turns.length && turns[turns.length - 1].role === 'user') turns[turns.length - 1].parts[0].text += '\n\n' + last;
  else turns.push({ role: 'user', parts: [{ text: last }] });
  return turns;
}

/**
 * Conversa com o Gemini: interpreta → operações estruturadas → validação → cópia → prévia (nada é aplicado aqui).
 * @param req { code, type, request, text, title, selected, history, versions, adaptations, versionLabel, content }
 * @param gem cliente (lib/gemini.js); os testes passam um simulado
 */
async function geminiEdit(req, gem = require('./gemini')) {
  const code = String(req.code || '');
  const type = req.type && TYPE_INFO[req.type] ? req.type : typeOfCode(code);
  const text = String(req.text || '');
  const request = String(req.request || '').trim();
  const base = fromMermaid(code);
  const out = { type, typeName: typeName(type), provider: 'gemini', model: '', quick: quickFor(type) };
  if (!request) return { ...out, message: 'Escreva o que deseja ajustar.', operations: [], applied: [], info: true };

  const sel = req.selected && base.nodes.get(req.selected) ? (() => {
    const n = base.nodes.get(req.selected);
    return { id: n.id, label: n.label, type: n.type, entradas: base.edges.filter((e) => e.to === n.id).map((e) => e.from), saidas: base.edges.filter((e) => e.from === n.id).map((e) => `${e.to}${e.label ? ' (' + e.label + ')' : ''}`) };
  })() : null;
  let cov = null;
  try { const c = coverage(base, { text }); cov = { total: c.items.length, noFluxo: c.counts.fluxo || 0, foraDoFluxo: c.missing.slice(0, 30).map((m) => m.text) }; } catch { /* sem texto */ }
  const ctx = {
    tipo: type, nomeDoTipo: typeName(type), direcao: base.direction, versaoAtual: req.versionLabel || 'Original',
    fluxograma: toJSON(base, type),
    elementoSelecionado: sel,
    documento: { titulo: req.title || '', resumo: excerpts(text, request, base, req.selected).summary, texto: text.slice(0, 200000), cortado: text.length > 200000 },
    documentCoverage: cov,
    versoesAnteriores: (req.versions || []).slice(-12).map((v) => ({ versao: v.label, quando: v.at ? new Date(v.at).toISOString() : '', alteracao: v.change || '', adaptacoes: v.adaptations || [] })),
    adaptacoesJaFeitas: (req.adaptations || []).slice(-30).map((a) => (typeof a === 'string' ? a : `${a.version}: ${a.text}`)),
    ultimaAnalise: req.report ? { notaGeral: req.report.scores?.geral, classificacao: req.report.classification, problemas: (req.report.problems || []).filter((p) => !p.ignored).slice(0, 40).map((p) => ({ id: p.id, gravidade: p.severity, titulo: p.title, elemento: p.element, sugestao: p.suggestion, operacoesSugeridas: p.operations || [] })) } : null,
  };
  const system = geminiSystem(type);
  let contents = geminiContents({ ...req, request }, ctx);

  // 1) pergunta ao Gemini (saída estruturada) — fora do esquema: uma nova tentativa explicando o erro
  const ask = async (conv) => {
    let r = await gem.generateJSON({ system, contents: conv, schema: GEMINI_SCHEMA });
    let errs = checkSchema(r.data);
    if (errs.length) {
      const retry = [...conv, { role: 'model', parts: [{ text: r.raw || JSON.stringify(r.data) }] }, { role: 'user', parts: [{ text: `Sua resposta não seguiu o esquema: ${errs.join('; ')}. Responda de novo, só com o JSON correto.` }] }];
      r = await gem.generateJSON({ system, contents: retry, schema: GEMINI_SCHEMA });
      errs = checkSchema(r.data);
      if (errs.length) { const e = new (gem.GeminiError || Error)('schema', errs.join('; ')); e.code = 'schema'; if (!e.message || e.message === 'schema') e.message = 'O Gemini respondeu fora do formato combinado, mesmo depois de uma nova tentativa. Nada foi alterado; reformule o pedido.'; throw e; }
    }
    return r;
  };
  let r;
  try { r = await ask(contents); } catch (e) { return { ...out, ...errorOut(e), operations: [], applied: [] }; }
  out.model = r.model;
  let plan = r.data;
  const actions = { desfazer: 'undo', refazer_desfeito: 'redo', restaurar_original: 'restore', refazer_fluxograma: 'regenerate' };
  if (actions[plan.intent]) return { ...out, action: actions[plan.intent], message: plan.message, operations: [], requiresConfirmation: plan.intent === 'refazer_fluxograma' };
  if (plan.intent === 'incompativel') return { ...out, message: plan.message.includes('não é compatível com o tipo selecionado') ? plan.message : `${INCOMPATIBLE}\n${plan.message}`, operations: [], applied: [], incompatibleRequest: true, requiresConfirmation: true, warnings: plan.warnings };
  if (plan.intent !== 'editar' || !plan.operations.length) return { ...out, message: plainIds(plan.message, base), operations: [], applied: [], info: true, warnings: plan.warnings };

  // 2) aplica numa cópia e valida; se a validação reprovar, o Gemini recebe os problemas e corrige (uma rodada)
  const run = (p) => { const g = fromGeminiOps(p.operations); return buildPreview(base, { message: p.message, operations: g.ops, warnings: [...(p.warnings || [])] }, { type, text, content: req.content, extraAdaptations: [...g.adapt, ...(p.adaptations || [])] }); };
  let pv = run(plan), repaired = '';
  const broken = (x) => (x.validation && !x.validation.ok) || (x.incompatibleRequest && !x.applied?.length);
  if (broken(pv)) {
    const why = pv.incompatibleRequest ? 'as operações não são compatíveis com o tipo do fluxograma' : pv.validation.problems.map((p) => `${p.label}${p.detail ? ': ' + p.detail : ''}`).join('; ');
    try {
      const fixConv = [...contents, { role: 'model', parts: [{ text: r.raw || JSON.stringify(plan) }] }, { role: 'user', parts: [{ text: `A validação automática recusou essa proposta: ${why}. Proponha operações corrigidas que atendam ao pedido sem deixar o fluxograma inválido (ou explique por que não é possível).` }] }];
      const r2 = await ask(fixConv);
      if (r2.data.intent === 'editar' && r2.data.operations.length) {
        const pv2 = run(r2.data);
        if (!broken(pv2)) { pv = pv2; plan = r2.data; repaired = `A primeira proposta foi recusada pela validação (${why}); o Gemini corrigiu e esta é a nova prévia.`; }
        else pv.message = `${plan.message}\nA validação recusou a proposta e a correção também falhou: ${why}.`;
      } else pv.message = `${plan.message}\n${r2.data.message}`;
    } catch (e) { pv.warnings = [...(pv.warnings || []), `Correção automática pelo Gemini indisponível: ${e.message}`]; }
  }
  if (repaired) pv.warnings = [repaired, ...(pv.warnings || [])];
  pv.message = plainIds(pv.message, base);
  return { ...out, changeKind: plan.changeKind, ...pv, requiresConfirmation: true };
}

/** ids internos que escaparem no texto (P3, D4…) viram o texto da etapa */
function plainIds(text, model) {
  return String(text || '').replace(/\s*\(([A-Z]{1,3}\d{1,3})\)/g, (m, id) => (model.nodes.has(id) ? '' : m))
    .replace(/\b(?:o |O )?n[óo]\s+([A-Z]{1,3}\d{1,3})\b/g, (m, id) => (model.nodes.has(id) ? `"${model.nodes.get(id).label}"` : m))
    .replace(/\b([A-Z]{1,3}\d{1,3})\b/g, (m, id) => (model.nodes.has(id) ? `"${model.nodes.get(id).label}"` : m));
}

const SHORT_ERRORS = {
  no_key: 'Gemini ainda não configurado.', bad_key: 'A chave do Gemini foi recusada.', quota: 'Limite de uso do Gemini atingido.',
  unavailable: 'Não foi possível conectar ao Gemini.', overloaded: 'O Gemini está sobrecarregado no momento.', timeout: 'O Gemini demorou demais para responder.', model: 'Modelo do Gemini não encontrado.', schema: 'O Gemini respondeu num formato inesperado.',
  blocked: 'O Gemini não respondeu a este pedido.',
};
/** erro para a tela: mensagem curta + detalhes técnicos (recolhidos na interface) */
function errorOut(e) {
  const code = e.code || 'erro';
  return { error: code, message: e.message, short: SHORT_ERRORS[code] || 'Não foi possível concluir o pedido ao Gemini.', detail: [e.message, e.detail].filter(Boolean).join(' — ') };
}

module.exports = { handle, typeName, structuralProblems, errorOut, kindOf, TYPE_RULES, COMMON_RULES, OPS, applyOps, findNode, geminiEdit, buildPreview, checkSchema, fromGeminiOps, geminiSystem, geminiContents, GEMINI_SCHEMA, INCOMPATIBLE, NOT_FOUND, applyOps, localInterpret, validate, diff, toJSON, typeOfCode, quickFor, clientAction, systemPrompt, excerpts, parseAIJSON, TYPE_INFO, CRITERIA };
