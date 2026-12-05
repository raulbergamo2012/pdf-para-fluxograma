'use strict';
/**
 * CAMADA 2 — Interpretação inteligente (usada pelo modo Regras, lib/heuristic.js)
 *
 * Recebe os itens de uma seção já extraídos do PDF (camada 1, parseDocument) e entende a sequência operacional:
 *  - separa frases que estavam juntas num item ("Informe a chave. Se não tiver a chave, …");
 *  - tira do fluxo as linhas de objetivo/escopo ("Objetivo: …"), guardadas como objetivo do processo;
 *  - DEPENDÊNCIAS: "X quando/assim que/após Y" e "Após Y, X" → X vai para depois do passo Y;
 *    "Antes de Y, X" → X vai para antes de Y (só com evidência no texto — nunca inventa ordem);
 *  - finalização fora de ordem: "Clique em Concluir…" antes de passos de configuração da mesma seção → vai para o fim;
 *  - instruções vagas ("Talvez seja necessário…", "dependendo da versão") → marcadas como DÚVIDA (aviso, não inventa);
 * e, depois do classify() do heurístico, NORMALIZA as condições:
 *  - "Verifique se há papel" + "Se não houver papel, coloque" → UMA decisão (Não = colocar papel);
 *  - "Se o gestor aprovar, A" + "Se o gestor reprovar, B" → UMA decisão Sim/Não;
 *  - "Informe a chave" + "Se não tiver a chave, clique em…" → "Tem a chave?" Sim → informar / Não → clicar;
 *  - "Se sim, …" / "Se não, …" depois de uma pergunta → ramos da pergunta;
 *  - várias condições seguidas sobre o mesmo assunto ("Se o cliente for A… / for B… / for C…") → decisão com várias saídas;
 *  - "Se o erro persistir após 3 tentativas, …" → saída do laço de repetição.
 * Cada ajuste feito vira um aviso legível na aba Análise.
 */
const { equivalent, contradicts } = require('./semantics');
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w\s-]/g, ' ').replace(/\s+/g, ' ').trim();
const STOP = new Set('para com sem pelo pela pelos pelas como mais menos cada todo toda todos todas outro outra antes depois quando onde voce seu sua seus suas este esta esse essa isso aqui ali sobre entre apos ate desde uma umas uns dos das nos nas pela este estao esta seja sera tiver houver estiver forem fora caso sempre ainda apenas agora'.split(' '));
/** palavras de conteúdo com radical simples ("gravação" ~ "gravar": "grava") */
const stems = (s) => norm(s).split(' ').filter((w) => w.length > 3 && !STOP.has(w)).map((w) => w.slice(0, Math.max(4, Math.min(w.length - 2, 6))));
const overlap = (a, b) => { const B = new Set(stems(b)); return stems(a).filter((w) => B.has(w)).length; };

const GOAL_RE = /^\s*(objetivo|finalidade|prop[oó]sito|escopo|aplica-se|aplica[cç][aã]o|p[uú]blico[- ]alvo|resumo|descri[cç][aã]o)\s*[:\-–]\s*/i;
const HEDGE_RE = /\b(talvez|possivelmente|eventualmente|dependendo d[aoe]s?|pode ser necess[aá]rio|em alguns casos|conforme o caso)\b/i;
const FINISH_RE = /^(clique|clicar|pressione|pressionar|toque|tocar)\s+em\s+(concluir|finalizar|fechar|encerrar|sair|terminar)\b|^(conclua|concluir|finalize|finalizar|encerre|encerrar|feche|fechar)\b/i;
const SETUP_RE = /^(selecione|selecionar|escolha|escolher|marque|marcar|defina|definir|configure|configurar|informe|informar|digite|digitar|preencha|preencher|aceite|aceitar|insira|inserir|conecte|conectar|execute|executar|baixe|baixar|aguarde|aguardar)\b/i;

/** Uma frase por item: "Informe a chave do produto. Se não tiver a chave, clique em …" → 2 itens */
function splitSentences(items) {
  const out = [];
  for (const it of items) {
    const parts = String(it).split(/(?<=[.!?])\s+(?=(?:Se|Caso|Senão|Quando|Após|Depois|Antes|Em seguida|Por fim|Finalmente|Verifique|Confirme|[A-ZÁÉÍÓÚÂÊÔÃÕÇ][a-záéíóúâêôãõç]+[ea]\b))/);
    for (const p of parts) if (p.trim().length >= 3) out.push(p.trim());
  }
  return out;
}

/** "X quando Y" / "Após Y, X" / "Antes de Y, X" → { text: X, after|before: Y } */
function dependencyOf(t) {
  let m;
  const s = String(t).replace(/[.;]+$/, '');
  if (/^\s*(se|caso|sen[aã]o)\b/i.test(s) || /\b(ap[oó]s|depois de)\s+\w+\s+tentativas\b/i.test(s)) return null;   // condição, não ordem
  if ((m = /^(?:ap[oó]s|depois d[aeo]s?|depois que|assim que|uma vez que)\s+(.+?),\s*(.+)$/i.exec(s))) return { text: m[2], after: m[1] };
  // ("quando necessário, X" / "quando aplicável, X" é atividade OPCIONAL, não dependência)
  if ((m = /^quando\s+(.+?),\s*(.+)$/i.exec(s)) && !/\b(erro|falh|problema|n[aã]o)\b/i.test(m[1]) && !/^(for\s+)?(necess[aá]rio|preciso|aplic[aá]vel|houver necessidade|solicitad[oa]|pedid[oa])$/i.test(m[1].trim())) return { text: m[2], after: m[1] };
  if ((m = /^antes de\s+(.+?),\s*(.+)$/i.exec(s))) return { text: m[2], before: m[1] };
  if ((m = /^(.+?),?\s+(?:quando|assim que|depois que|ap[oó]s)\s+(.{6,})$/i.exec(s)) && !/\b(erro|falh|problema)\b/i.test(m[2]) && !/^(for\s+)?(solicitad[oa]|pedid[oa]|necess[aá]rio)\b/i.test(m[2])) return { text: m[1], after: m[2] };
  if ((m = /^(.+?),?\s+antes de\s+(.{6,})$/i.exec(s))) return { text: m[1], before: m[2] };
  return null;
}

/**
 * Prepara os itens de uma seção (antes do classify): frases separadas, objetivo fora do fluxo, ordem pelas
 * dependências explícitas e finalização no fim. Devolve { items, goal, notes[] } — notes são avisos.
 */
function prepareItems(rawItems, opts = {}) {
  const notes = [];
  let goal = '';
  let items = splitSentences(rawItems).filter((t) => {
    if (GOAL_RE.test(t)) { goal ||= t.replace(GOAL_RE, '').replace(/[.;]+$/, ''); return false; }
    return true;
  });
  // dependências explícitas ("quando a gravação terminar", "após reiniciar", "antes de ligar")
  const deps = items.map((t) => dependencyOf(t));
  for (let i = 0; i < items.length; i++) {
    const d = deps[i];
    if (!d) continue;
    const ref = d.after || d.before;
    let j = -1, best = 0;
    items.forEach((o, k) => { if (k !== i) { const s = overlap(ref, deps[k]?.text || o); if (s > best) { best = s; j = k; } } });
    const clean = d.text.charAt(0).toUpperCase() + d.text.slice(1);
    if (j < 0 || best < 1) { items[i] = d.before ? items[i] : clean; continue; }
    if (d.after && j > i) {
      const [x] = items.splice(i, 1); const [dx] = deps.splice(i, 1);
      items.splice(j, 0, clean); deps.splice(j, 0, null);
      notes.push(`Sequência reorganizada: "${short(clean)}" foi para depois de "${short(items[j - 1])}" (o texto diz "${short(ref)}").`);
      void x; void dx;
      i--; continue;
    }
    if (d.before && j < i) {
      items.splice(i, 1); deps.splice(i, 1);
      items.splice(j, 0, clean); deps.splice(j, 0, null);
      notes.push(`Sequência reorganizada: "${short(clean)}" foi para antes de "${short(items[j + 1])}" (o texto diz "antes de ${short(ref)}").`);
      continue;
    }
    items[i] = clean;
    deps[i] = null;
  }
  // finalização no meio da configuração: "Clique em Concluir" antes de "Selecione…/Escolha…" da mesma seção
  for (let i = 0; i < items.length - 1; i++) {
    if (!FINISH_RE.test(items[i].trim())) continue;
    const later = items.slice(i + 1).findIndex((t) => SETUP_RE.test(t.trim()) && !FINISH_RE.test(t.trim()));
    if (later < 0) continue;
    const lastSetup = items.length - 1 - [...items].reverse().findIndex((t) => SETUP_RE.test(t.trim()) && !FINISH_RE.test(t.trim()));
    const [x] = items.splice(i, 1);
    items.splice(lastSetup, 0, x);
    notes.push(`Sequência reorganizada: "${short(x)}" estava antes de passos de configuração e foi para o fim da etapa.`);
    break;
  }
  // instruções vagas: ficam no fluxo, mas com a dúvida registrada
  const doubts = new Map();   // texto limpo → critério vago
  items = items.map((t) => {
    if (!HEDGE_RE.test(t)) return t;
    const crit = (/(dependendo d[aoe]s?\s+[^,.;]+|em alguns casos|conforme o caso)/i.exec(t) || [])[1] || '';
    let c = t.replace(/^\s*(talvez|possivelmente|eventualmente)\s+(seja necess[aá]rio|seja preciso|voc[eê] precise|precise)?\s*/i, '')
      .replace(/^\s*(pode ser necess[aá]rio|em alguns casos,?)\s*/i, '')
      .replace(/,?\s*(dependendo d[aoe]s?\s+[^,.;]+|em alguns casos|conforme o caso)/i, '').trim();
    c = c.replace(/^[\s,;:–—-]+/, '').replace(/\s*\(\s*\)/g, '').trim();   // nunca sobra ", anexe…" (a frase sumia)
    c = c.charAt(0).toUpperCase() + c.slice(1);
    doubts.set(c, crit);
    notes.push(`Instrução sem critério claro no documento: "${short(t)}". Ela foi mantida e marcada com dúvida — confirme no documento original.`);
    return c;
  });
  void opts;
  return { items, goal, notes, doubts };
}
const short = (t) => { const w = String(t).replace(/[.;]+$/, '').split(/\s+/); return w.length > 9 ? w.slice(0, 9).join(' ') + '…' : w.join(' '); };

// ------------------------------------------------------------------ normalização das condições (após classify)
const ANTONYMS = [['aprov', 'reprov'], ['aceit', 'recus'], ['aceit', 'rejeit'], ['corret', 'incorret'], ['valid', 'invalid'], ['sucesso', 'falha'],
  ['disponiv', 'indisponiv'], ['encontr', 'nao encontr'], ['conseg', 'nao conseg'], ['positiv', 'negativ'], ['sim', 'nao'], ['complet', 'incomplet'], ['autoriz', 'nao autoriz']];
const qnorm = (q) => norm(q).replace(/\b(o|a|os|as|um|uma|se|caso|for|forem|estiver|estiverem|esteja|estejam|seja|sejam)\b/g, ' ').replace(/\s+/g, ' ').trim();
/** q2 é a negação de q1? ("há papel" × "não houver papel"; "gestor aprovar" × "gestor reprovar") */
function negates(q1, q2) {
  const a = qnorm(q1), b = qnorm(q2);
  if (!a || !b) return false;
  const strip = (s) => s.replace(/\bnao\b/g, ' ').replace(/\b(ha|houver|haja|tem|tiver|tenha|existe|existir|exista)\b/g, 'ha').replace(/\s+/g, ' ').trim();
  const negA = /\bnao\b/.test(a), negB = /\bnao\b/.test(b);
  if (negA !== negB && overlap(strip(a), strip(b)) >= Math.max(1, Math.min(stems(strip(a)).length, stems(strip(b)).length) - 1)) return true;
  for (const [p, n] of ANTONYMS) {
    if ((a.includes(p) && b.includes(n) && !a.includes(n)) || (a.includes(n) && b.includes(p) && !b.includes(n))) {
      const ra = a.replace(new RegExp(`\\w*(${p}|${n})\\w*`, 'g'), ''), rb = b.replace(new RegExp(`\\w*(${p}|${n})\\w*`, 'g'), '');
      if (overlap(ra, rb) >= 1 || (!stems(ra).length && !stems(rb).length)) return true;
    }
  }
  return false;
}
const PERSIST_LIMIT = /\b(ap[oó]s|depois de)\s+\w+\s+tentativas\b/i;
const PERSIST_RE = /\b(persist\w*|continu\w* (o erro|a falha|com erro|falhando)|ainda (n[aã]o|falh)|ap[oó]s \w+ tentativas|depois de \w+ tentativas|n[aã]o resolver|n[aã]o funcionar novamente)\b/i;

/**
 * Normaliza a lista do classify(): devolve nova lista com tipos que o emissor entende:
 *  action · tip · if{question, action, elseText?, positive?} · check{question, before, elseText?} ·
 *  multi{subject, branches[{label, action}]} · persist{question, action}
 */
function normalizeConditions(list, raw, notes) {
  const out = [];
  for (let k = 0; k < list.length; k++) {
    const it = { ...list[k], raw: raw[k] };
    const last = out[out.length - 1];
    // a condição "aberta" mais recente (pulando o "Se sim, …" que fica logo depois da pergunta)
    const prev = last?.type === 'then' && ['if', 'check'].includes(out[out.length - 2]?.type) ? out[out.length - 2] : last;
    // "Caso contrário / Senão, B" → ramo Não da condição aberta
    if (it.type === 'else' && prev && (prev.type === 'if' || prev.type === 'check') && !prev.elseText) { prev.elseText = it.text; continue; }
    if (it.type === 'then' && prev && prev.type === 'check' && last === prev && !prev.thenText) { prev.thenText = it.text; continue; }
    // "Se não, B" logo depois de uma pergunta/condição → ramo Não
    if (it.type === 'if' && /^n[aã]o$/i.test((it.question || '').trim()) && prev && (prev.type === 'if' || prev.type === 'check') && !prev.elseText) {
      prev.elseText = it.action; continue;
    }
    // condição que é a negação da anterior → ramo Não da mesma decisão
    if (it.type === 'if' && prev && (prev.type === 'if' || prev.type === 'check') && !prev.elseText && it.action && negates(prev.question, it.question)) {
      prev.elseText = it.action;
      notes.push(`Condições "${short(prev.question)}" e "${short(it.question)}" unidas em uma única decisão Sim/Não.`);
      continue;
    }
    // "Informe a chave" + "Se não tiver a chave, clique em …" → "Tem a chave?" Sim → informar / Não → clicar
    if (it.type === 'if' && it.action && /^n[aã]o\s/i.test(it.question.trim()) && prev && prev.type === 'action' && !prev.optional && overlap(prev.text, it.question) >= 1) {
      // a pergunta herda o objeto completo da ação ("tiver a chave" + "Informe a chave do produto" → "tiver a chave do produto")
      let pq = it.question.trim().replace(/^n[aã]o\s+/i, '');
      const lastNoun = norm(pq).split(' ').pop();
      const idx = lastNoun ? norm(prev.text).indexOf(lastNoun) : -1;
      if (idx >= 0) { const tail = prev.text.slice(idx + lastNoun.length).replace(/[.;]+$/, '').trim(); if (tail && tail.split(/\s+/).length <= 3 && /^(d[oae]s?|de)\b/i.test(tail)) pq += ' ' + tail; }
      out[out.length - 1] = { type: 'if', question: pq, action: prev.text, elseText: it.action, raw: prev.raw };
      continue;
    }
    // mesma condição dita de novo ("O gestor decide se aprova a despesa." + "Se aprovado, …"; "Verifique se o serviço
    // voltou a responder." + "Se o serviço responder, …") → é o ramo Sim da decisão aberta, não uma decisão nova
    if (it.type === 'if' && it.action && prev && prev.type === 'check' && !prev.thenText && !prev.persist && equivalent(prev.question, it.question)) {
      prev.thenText = it.action;
      if (norm(prev.question) !== norm(it.question)) notes.push(`"${short(prev.question)}" e "${short(it.question)}" são a mesma condição: uma única decisão.`);
      continue;
    }
    // estado oposto sobre o mesmo assunto ("aprovado" × "recusado"; "a conexão voltar" × "o problema persistir";
    // "o equipamento ligar" × "ainda não ligar") → ramo Não da mesma decisão
    if (it.type === 'if' && it.action && prev && (prev.type === 'if' || prev.type === 'check') && !prev.elseText && !PERSIST_LIMIT.test(it.question) && contradicts(prev.question, it.question)) {
      prev.elseText = it.action;
      notes.push(`Condições "${short(prev.question)}" e "${short(it.question)}" unidas em uma única decisão Sim/Não (resultados opostos).`);
      continue;
    }
    // "Se o erro persistir após 3 tentativas, …" → saída do laço anterior
    if (it.type === 'if' && PERSIST_RE.test(it.question) && prev && (prev.type === 'check' || prev.type === 'if') && prev.elseText) {
      prev.persist = { question: it.question, action: it.action };
      continue;
    }
    // várias condições seguidas sobre o mesmo assunto → uma decisão com várias saídas
    if (it.type === 'if' && it.action && prev && prev.type === 'if' && prev.action && !prev.elseText && !negates(prev.question, it.question)) {
      const pw = qnorm(prev.subjectQ || prev.question).split(' '), cw = qnorm(it.question).split(' ');
      let c = 0; while (c < pw.length && c < cw.length && pw[c] === cw[c]) c++;
      // faixas de valor sobre o mesmo assunto ("até R$ 500", "entre R$ 500 e R$ 5.000", "acima de R$ 5.000") são
      // alternativas exclusivas: uma decisão com várias saídas, não decisões encadeadas
      const RANGE = /^(de\s+)?(ate|entre|acima|abaixo|maior|menor|mais de|menos de|superior|inferior|igual|a partir|r\s?\d|\d|ate\s)/;
      const ranges = c >= 1 && RANGE.test(pw.slice(c).join(' ')) && RANGE.test(cw.slice(c).join(' '));
      if ((c >= 2 || ranges) && c < cw.length) {
        const subject = (prev.subjectQ || prev.question).split(/\s+/).slice(0, c + (/^(o|a|os|as)$/i.test(prev.question.split(/\s+/)[0]) ? 1 : 0)).join(' ');
        const multi = prev.type === 'multi' ? prev : { type: 'multi', subject, branches: [{ question: prev.question, action: prev.action }], raw: prev.raw };
        multi.branches.push({ question: it.question, action: it.action });
        out[out.length - 1] = multi;
        continue;
      }
    }
    if (it.type === 'if' && prev && prev.type === 'multi' && it.action && qnorm(it.question).startsWith(qnorm(prev.subject))) {
      prev.branches.push({ question: it.question, action: it.action }); continue;
    }
    out.push(it);
  }
  for (const m of out.filter((x) => x.type === 'multi')) notes.push(`Decisão com ${m.branches.length} saídas criada para "${short(m.subject)}".`);
  return out;
}

/**
 * Passo existente que uma ação de repetição retoma ("execute o backup novamente" → "Executar backup";
 * "reinicie o computador" → "Ligar computador…"; "envie a página de teste novamente" → "Enviar página de teste").
 * candidates: [{ id, label }] em ordem de criação. Devolve o id ou null.
 */
const RETRY_WORDS = /\b(novamente|de novo|outra vez|mais uma vez)\b/i;
const VERB_EQUIV = { reabr: '', reiniciar: 'ligar', religar: 'ligar', reenviar: 'enviar', refazer: 'fazer', reexecutar: 'executar', reinstalar: 'instalar', repetir: '', retomar: '', recome: 'comecar' };
function retryTarget(text, candidates) {
  // "o RH reabre a triagem": o sujeito sai antes de ver se a ação é uma repetição
  const t = norm(text).replace(/^(?:o|a|os|as)\s+\S+(?:\s+(?:de|do|da)\s+\S+)?\s+(?=re[a-z]{3})/, '');
  const isRetry = RETRY_WORDS.test(text) || /^(reinici|reenvi|refa|reexecut|repit|repet|retom|religu|reabr)/.test(t);
  if (!isRetry) return null;
  let [verb, ...rest] = t.replace(RETRY_WORDS, ' ').replace(/\s+/g, ' ').trim().split(' ');
  rest = rest.filter((w) => !/^(o|a|os|as|um|uma)$/.test(w));
  // "repita a reinicialização", "retome o envio": o objeto diz o que repetir (sem exigir o verbo)
  for (const [k, v] of Object.entries(VERB_EQUIV)) if (verb.startsWith(k.slice(0, 6)) || (k === 'repetir' && /^repit/.test(verb))) { verb = v; break; }
  const obj = rest.join(' ');
  let best = null, score = 0;
  for (const c of candidates) {
    const cl = norm(c.label);
    const ov = overlap(obj, cl), vm = verb && cl.split(' ')[0].startsWith(verb.slice(0, 4));
    // repetir é refazer a MESMA ação: "reinicie o roteador" não volta para "Verificar luz do roteador" só porque
    // os dois falam do roteador — o verbo precisa bater (ou o objeto inteiro, com 2+ palavras em comum)
    // (objeto que é o nome de uma ação — "reinicie a instalação", "refaça o envio" — já diz o que repetir)
    if (verb && !vm && ov < 2 && !/(cao|coes|mento|agem|ncia)$/.test(rest[0] || '')) continue;
    const s = ov * 2 + (vm ? 1 : 0);
    if (s > score || (s === score && s > 0 && best && c.section === best.section && c.order < best.order)) { score = s; best = c; }
  }
  return score >= 2 ? best.id : null;
}

/**
 * "(volta ao passo 2)", "retorne à etapa 3", "voltar para o item 1": a referência numérica vira a ação do passo citado
 * + "novamente", para o retorno apontar para o passo certo (o número da lista do documento, não um palpite).
 * O passo citado é o item numerado mais próximo ACIMA da referência (listas que recomeçam em cada seção).
 * Referência a um número que não existe fica como está.
 */
const STEP_REF = /\s*\(?\s*(?:e\s+|,\s*)?(?:volt\w*|retorn\w*|regress\w*|reinici\w*\s+(?:a\s+partir\s+d)?)\s*(?:ao|à|a|para\s+o|para\s+a|pelo|pela|o|do|da)\s+(?:passo|etapa|item|step)\s+(?:n[º°o.]?\s*)?(\d{1,2})(?:\s+d[aoe]\s+(?:a\s+|o\s+)?(etapa|fase|se[cç][aã]o|parte|m[oó]dulo|passo)\s+(\d{1,2}))?\s*\)?/i;
function resolveStepRefs(text) {
  const lines = String(text || '').split('\n');
  return lines.map((l, i) => {
    const m = STEP_REF.exec(l);
    if (!m) return l;
    let step = '';
    if (m[2]) {
      // "passo 3 da Etapa 1": o item 3 da lista que vem depois do título "Etapa 1"
      const h = lines.findIndex((x) => new RegExp(`^\\s*${m[2]}\\s*${m[3]}\\b`, 'i').test(x.trim()));
      for (let j = h + 1; h >= 0 && j < lines.length && !step; j++) {
        if (j > h + 1 && new RegExp(`^\\s*${m[2]}\\s*\\d`, 'i').test(lines[j].trim())) break;
        const k = new RegExp(`^\\s*${m[1]}[.)]\\s+(.+)$`).exec(lines[j]); if (k) step = k[1];
      }
    } else for (let j = i - 1; j >= 0 && !step; j--) { const k = new RegExp(`^\\s*${m[1]}[.)]\\s+(.+)$`).exec(lines[j]); if (k) step = k[1]; }
    if (!step || /\?\s*$/.test(step) || /^\s*(se|caso|quando)\b/i.test(step)) return l;
    const act = step.trim().replace(/[.;!]+$/, '').replace(/^(?:o|a|os|as)\s+[\wÀ-ú-]+(?:\s+(?:de|do|da)\s+[\wÀ-ú-]+)?\s+(?=[a-zà-ú]+(?:a|e|am|em)\b)/i, '');
    const before = l.slice(0, m.index).replace(/[\s,;]+$/, ''), after = l.slice(m.index + m[0].length);
    return `${before}${/[.:]\s*$/.test(before) || !before.trim() || /[:–-]\s*$/.test(before) ? ' ' : ' e '}${/^[A-ZÀ-Ú]{2}/.test(act) ? act : act.charAt(0).toLowerCase() + act.slice(1)} novamente${after.replace(/^\s*\)?/, '')}`;
  }).join('\n');
}

module.exports = { resolveStepRefs, prepareItems, normalizeConditions, retryTarget, negates, dependencyOf, splitSentences, overlap, HEDGE_RE, PERSIST_RE, RETRY_WORDS, GOAL_RE };
