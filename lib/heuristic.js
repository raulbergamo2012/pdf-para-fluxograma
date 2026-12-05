'use strict';
const { functionalContext, actorOf, roleSubject, classifySentence, NOT_A_STEP, UNKNOWN, isImperative } = require('./functional');
const { ROLE } = require('./shorten');
const { mergeAlternative, isTip, relatedness, TIP_SRC, TIP_SECTION } = require('./coherence');
const { prepareItems, normalizeConditions, retryTarget, overlap, resolveStepRefs } = require('./interpret');
const { stateOf, opposite, branchOutcome, isCorrective, redundant, norm: snorm } = require('./semantics');

/**
 * Modo REGRAS (sem IA): lê o texto do documento e monta um fluxograma Mermaid limpo.
 *
 *  1. Junta linhas quebradas pelo PDF e separa o documento em SEÇÕES (títulos).
 *  2. Ignora o que não é passo: metadados, visão geral, notas, tabelas, descrições.
 *  3. Seções alternativas ("Instalação por disco" / "Instalação digital") viram
 *     um losango de escolha que abre um ramo por seção, lado a lado.
 *  4. Decisões só são criadas a partir de condições reais do texto:
 *       "Se X, Y"  → {X?} Sim → Y, Não → segue
 *       "Verifique se X" (+ "Caso contrário, Z") → {X?} Não → Z, Sim → segue
 *     Os dois ramos voltam ao fluxo principal mais abaixo (sem setas subindo).
 *  5. Passos lineares consecutivos são agrupados em blocos de até 4 itens.
 *  6. Cada seção vira um subgrafo com o título do documento.
 */

const { shortenAction, shortenQuestion, splitCompound, leadVerb, correctiveAction, wordCount, extractActor, polishLabel, toInfinitive } = require('./shorten');

const ELSE_RE = /^\s*(sen[aã]o|caso contr[aá]rio|do contr[aá]rio|se n[aã]o for o caso|em caso negativo|caso n[aã]o|se n[aã]o(?=\s*,)|n[aã]o(?=\s*[:–-]\s*\S)|negativo(?=\s*[:–-]))\b[,:–\s-]*/i;
// resposta positiva escrita como item: "Sim: X", "Se sim, X", "Em caso positivo, X"
const THEN_RE = /^\s*(?:sim(?=\s*[:–-]\s*\S)|se sim(?=\s*,)|caso sim(?=\s*,)|em caso (?:positivo|afirmativo)|positivo(?=\s*[:–-]))\b[,:–\s-]*/i;
const COND_START = /^\s*(se|caso|quando|em caso de)\s+/i;
const OPTIONAL_COND = /^\s*(?:(?:se|caso)\s+(?:necess[aá]rio|preciso|poss[ií]vel|desejar|desejado|quiser|queira|deseje|aplic[aá]vel|houver necessidade|for o caso|for necess[aá]rio)|quando\s+(?:necess[aá]rio|for necess[aá]rio|aplic[aá]vel|houver necessidade|preciso|solicitad[oa]|pedid[oa])|(?:se|caso)\s+(?:solicitad[oa]|pedid[oa]|for\s+solicitad[oa])|opcional(?:mente)?\s*[:\-–,]?)(?=[,\s]|$)[,\s]*/i;
// marcador de opcional no meio/fim da frase: "Informe o telefone (opcional).", "anexe uma foto, se desejar."
const OPTIONAL_TAIL = /\s*\((?:opcional|se desejar|se aplic[aá]vel|caso queira|se necess[aá]rio|quando solicitad[oa])\)|,?\s+(?:se desejar|caso queira|se quiser|caso deseje|se necess[aá]rio|quando necess[aá]rio|se aplic[aá]vel|caso aplic[aá]vel|quando solicitad[oa]|se solicitad[oa])(?=\s*[.;]?\s*$)/i;
const VALIDATION = /\b(verifi\w*|confir\w*|confira|confere|conferem|conferir|valid\w*|chec\w*|cheq\w*|inspecion\w*|certifique-se|certificar-se|certifica-se|assegure-se|garanta|garante|garantir)\s+(?:de\s+)?(?:se|que)\s+(.+)$/i;
const NOISE_RE = /^(p[aá]gina\s*\d+|page\s*\d+|\d+\s*(de|of)\s*\d+|criado por|created by|last updated|[uú]ltima atualiza|owned by|editado por|vers[aã]o\s*\d|sum[aá]rio|table of contents|[ií]ndice|copyright|confidencial|https?:\/\/|confluence\b|exportado em)/i;
const NOTE_RE = /^(observa[cç][aã]o|obs|nota|dica|importante|aten[cç][aã]o|aviso|exemplo|conclus[aã]o|resultado|refer[eê]ncia|fonte|legenda|tempo estimado)s?\s*[:\-–]/i;
const DESCRIPTIVE_SECTION = /^(vis[aã]o geral|objetivo|introdu|escopo|sobre|resumo|refer[eê]ncias|recursos|links|anexos?|gloss[aá]rio|hist[oó]rico|contatos?|faq|perguntas|d[uú]vidas|considera[cç][oõ]es|requisitos m[ií]nimos|tabela|legenda|observa[cç])/i;
const DESCRIPTIVE_LINE = /^(este|esta|estes|estas|neste|nesta|o objetivo|a finalidade|o presente|aqui voc[eê]|abaixo|a seguir|segue|seguem)\b/i;
// caminho que conclui o atendimento com sucesso → vai direto ao Fim
/** Atividade de ENTRADA ou SAÍDA de dados (símbolo paralelogramo) */
const IO_RE = /^(informar|digitar|preencher|inserir (?:os |as |o |a )?(?:dados|senha|c[oó]digo|chave|nome|e-?mail|valor|informa)|registrar|anotar|imprimir|emitir|exibir|gerar (?:o |a )?(?:relat[oó]rio|nota|boleto|comprovante|recibo)|exportar (?:o |a )?(?:relat[oó]rio|dados|arquivo)|importar (?:os |as )?dados|cadastrar|lan[cç]ar)\b/i;
const DONE_RE = /\b(respond\w* (ao|à|a|o) (cliente|solicitante|usu[aá]rio|requisitante)|encerr\w* (o |a )?(chamado|atendimento|ticket|solicita[cç][aã]o|procedimento|processo)|finaliz\w* (o |a )?(chamado|atendimento|ticket|procedimento|processo))\b|(?:^|\s)e\s+(?:encerr|finaliz|conclu)[a-zà-ú]*\s*$|^(?:encerr|finaliz)[a-zà-ú]*\s*$/i;
const END_RE = /\b(notifica\w*|reprova\w*|cancela\w*|encerra\w*|arquiva\w*|rejeita\w*|interromp\w*|abort\w*)\b/i;
// resultado negativo declarado no ramo ("informa que a troca não é possível", "o pedido é recusado"): o processo
// termina ali — não segue para o próximo passo como se tivesse dado certo
const NEG_END = /\bn[aã]o\s+(?:é|será|seria|foi|está)\s+(?:mais\s+)?(?:poss[ií]vel|permitid|autorizad|aceit|aprovad|vi[aá]vel)|\b(?:recusad[oa]s?|recusa(?:r)?|indeferid[oa]s?|indefere|negad[oa]s?)(?=\s|[.,;]|$)/i;
// "1.", "2)", "4.1", "4.1.2)", marcadores: item de lista (a subnumeração "4.1" também conta)
const NUMBERED = /^\s*(\d{1,2}(?:\.\d{1,2})+[.)]?|\d{1,2}[.)]|[•●▪◦\-–*])\s+/;
// "siga para a configuração inicial", "vá para o passo 6", "pule para a etapa Pagamento" → salto para outro ponto do
// documento (a seta vai até lá; o salto em si não é uma atividade)
// frase que anuncia alternativas: a escolha vira o losango das alternativas, a frase não é uma atividade
const ANNOUNCE_RE = /\b(?:de|em|por)\s+(?:duas|tr[eê]s|quatro|cinco|\d+|v[aá]rias|diferentes)\s+(?:formas|maneiras|modos|op[cç][oõ]es|m[eé]todos|alternativas|vias|caminhos)\b|\b(?:h[aá]|existem|temos)\s+(?:duas|tr[eê]s|quatro|\d+|v[aá]rias)\s+(?:formas|maneiras|op[cç][oõ]es|m[eé]todos|alternativas)\b|\b(?:das|de uma das|uma das)\s+(?:seguintes\s+)?(?:formas|maneiras|op[cç][oõ]es)(?:\s+(?:abaixo|a seguir|seguintes))?\b/i;
const GOTO_RE = /^(?:e\s+)?(?:(?:siga|seguir|segue|v[aá]|ir|prossiga|prosseguir|avance|avan[cç]ar|pule|pular|passe|passar|v[aá] direto)\s+(?:diretamente\s+|direto\s+)?(?:para|at[eé])\s+(?:o |a |os |as )?(.+)|(?:siga|consulte|veja|use|utilize|execute|aplique|realize|fa[cç]a)\s+(?:o |a |os |as )?((?:procedimento|se[cç][aã]o|t[oó]pico|cap[ií]tulo|instru[cç][oõ]es|passos)\s+(?:de|do|da|sobre|para)\s+.+))$/i;
// seções complementares: não entram na sequência principal
const COMPLEMENT_SECTION = /^\s*(dicas?|observa[cç][oõ]es|obs\.?|avisos?|lembretes?|recomenda[cç][oõ]es|boas pr[aá]ticas|cuidados|notas?|curiosidades|informa[cç][oõ]es adicionais|saiba mais|outras (op[cç][oõ]es|informa[cç][oõ]es))\b/i;
const TROUBLE_SECTION = /^\s*(solu[cç][aã]o de problemas|resolu[cç][aã]o de problemas|problemas (comuns|frequentes|conhecidos)|erros (comuns|frequentes)|poss[ií]veis (erros|problemas)|falhas comuns|troubleshooting|em caso de (erro|falha|problema)s?|se algo der errado)\b/i;
// "siga para o próximo passo", "o processo segue normalmente" → só continua
const CONTINUE_RE = /^(?:(?:o|a)\s+[\wÀ-ú]+\s+)?(?:siga|segue|seguir|prossiga|prossegue|prosseguir|continue|continua|continuar)\s+(?:normalmente|(?:para|com)\s+(?:o|a)\s+(?:pr[oó]xim[oa]|seguinte)\b.*|com o (?:processo|procedimento|fluxo)|o (?:processo|procedimento|fluxo))\s*$/i;
// encaminhar para fora do procedimento (suporte, assistência, plantão): o procedimento termina ali
const ESCALATE_RE = /^(contat|entr\w* em contato|acion|abr\w* (um |o )?(chamado|ticket)|encaminh\w* .*(assist|suport|manuten|t[eé]cnic|especialist)|escal|lev\w* .*(assist|t[eé]cnic)|procur\w* (o |a )?(suporte|assist|t[eé]cnic))/i;

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const tidy = (t) => String(t).replace(NUMBERED, '').replace(/\s+/g, ' ').trim();
const esc = (t) => String(t).replace(/"/g, "'").replace(/[<>]/g, ' ').replace(/#/g, '').replace(/\s+/g, ' ').trim();

function similarToTitle(line, titleKey) {
  const norm = (x) => x.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  const a = norm(line), b = new Set(norm(titleKey));
  if (!a.length || a.length > 12 || /[.?]$/.test(line.trim())) return false;
  return a.filter((w) => b.has(w)).length / a.length >= 0.6;
}

const words = (t) => t.split(/\s+/).filter(Boolean);
const isTitleCase = (t) => {
  const w = words(t).filter((x) => x.length > 2);
  if (w.length < 2) return false;
  const capped = w.filter((x) => /^[A-ZÁÉÍÓÚÂÊÔÃÕÇ0-9]/.test(x)).length;
  return capped === w.length || (w.length >= 3 && capped / w.length >= 0.6);
};

/** Título de seção: curto, sem pontuação final, sem verbo de ação no início */
function isHeading(line) {
  const t = line.trim();
  if (NUMBERED.test(t) && /[.!?]$/.test(t)) return false;
  const w = words(tidy(t));
  if (!w.length || w.length > 8 || /[.!?;,:]$/.test(t) || COND_START.test(tidy(t))) return false;
  if (!/^[A-ZÁÉÍÓÚÂÊÔÃÕÇ0-9]/.test(tidy(t))) return false;
  return !leadVerb(tidy(t));
}

// "Passo 1", "Etapa 2", "Fase 3"…: marca o início de uma etapa do passo a passo (mesmo no meio de uma frase)
const MAJOR_RE = /^(passo|etapa|fase|parte|step|stage|m[oó]dulo|cap[ií]tulo)\s*\d+\b/i;
/** "PASSO 2: PREENCHER O FORMULÁRIO" → "Passo 2: Preencher o formulário" (mantém siglas como 2FA, SMS) */
function niceTitle(t) {
  const letters = t.replace(/[^A-Za-zÀ-ú]/g, '');
  if (!letters || letters.replace(/[^A-ZÀ-Ý]/g, '').length / letters.length < 0.7) return t;
  let first = true;
  return t.split(/(\s+)/).map((w) => {
    if (/^\s+$/.test(w) || !/[A-Za-zÀ-ú]/.test(w)) return w;
    const keep = /\d/.test(w) && /[A-Z]/.test(w) || (w.length <= 3 && /^(SMS|PDF|URL|TI|RH|CPF|CNPJ|API|APP|PC|USB|SSD|TV|PIN|ID)$/i.test(w.replace(/[^\wÀ-ú]/g, '')));
    const out = keep ? w : first ? w.charAt(0) + w.slice(1).toLowerCase() : w.toLowerCase();
    first = false;
    return out.replace(/:\s*$/, ':');
  }).join('').replace(/: ([a-zà-ú])/, (m, c) => ': ' + c.toUpperCase());
}

/** 1. linhas → seções com itens */
function parseDocument(text, title, opts = {}) {
  const keepTips = !!opts.keepTips;   // Processo: dicas/avisos são guardados para virar observação dentro dos blocos
  const raw = String(text).replace(/\r/g, '').replace(/­/g, '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim());
  const titleKey = String(title || '').toLowerCase().trim();

  // junta linhas quebradas pela largura da página
  const lines = [];
  for (const l of raw) {
    if (!l) { lines.push(''); continue; }
    const prev = lines.length ? lines[lines.length - 1] : '';
    // "Etapa 3: …" / "Passo 2" nunca é continuação da linha anterior (mesmo que ela não termine com ponto)
    const continuation = prev && !NUMBERED.test(l) && !MAJOR_RE.test(l) && !/[.!?:;]$/.test(prev) && !isHeading(prev)
      && (/^[a-zà-ú(]/.test(l) || prev.length >= 55 || /[,\-–]$/.test(prev));
    if (continuation) lines[lines.length - 1] = (prev.replace(/-$/, '') + (prev.endsWith('-') ? '' : ' ') + l).trim();
    else lines.push(l);
  }

  // marca tabelas: duas ou mais linhas seguidas em "Título Capitalizado" sem verbo
  const tableIdx = new Set();
  for (let i = 0; i < lines.length; i++) {
    let j = i;
    // "Passo 1: …" nunca é célula de tabela (era isso que sumia com o Passo 1 logo abaixo do título)
    while (j < lines.length && lines[j] && !MAJOR_RE.test(lines[j]) && isTitleCase(lines[j]) && !/[.!?]$/.test(lines[j]) && words(lines[j]).length <= 8) j++;
    if (j - i >= 2) for (let k = i; k < j; k++) tableIdx.add(k);
    if (j > i) i = j - 1;
  }

  // cada seção sabe a qual etapa principal pertence (subseções e dicas entram na etapa da qual fazem parte)
  const sections = [{ title: '', major: '', lines: [] }];
  let major = '';
  const open = (title) => {
    const t = niceTitle(title);
    if (MAJOR_RE.test(t)) major = t;
    sections.push({ title: t, major: MAJOR_RE.test(t) ? t : major, lines: [] });
  };
  // "4. Concluir a instalação" seguido de "4.1 …", "4.2 …" é o TÍTULO da seção 4 (mesmo começando com verbo)
  const parentHead = new Set();
  lines.forEach((l, i) => {
    const m = /^\s*(\d{1,2})[.)]\s+\S/.exec(l);
    if (!m || /[.!?;:]$/.test(l) || words(tidy(l)).length > 9) return;
    const nx = lines.slice(i + 1).find((x) => x);
    if (nx && new RegExp(`^\\s*${m[1]}\\.\\d`).test(nx)) parentHead.add(i);
  });
  lines.forEach((l, i) => {
    if (!l || tableIdx.has(i) || l.length < 3) return;
    if (parentHead.has(i)) { open(tidy(l)); return; }
    if (NOISE_RE.test(l) || /^[\d\s./-]+$/.test(l)) return;
    if (titleKey && similarToTitle(l, titleKey)) return;
    const mj = MAJOR_RE.test(tidy(l)) ? /^((?:passo|etapa|fase|parte|step|stage|m[oó]dulo|cap[ií]tulo)\s*\d+)\s*[:.\-–)]?\s*(.*)$/i.exec(tidy(l)) : null;
    if (mj && !isHeading(l)) {
      // "Passo 1: Acesse o site oficial." → etapa "Passo 1" + o passo "Acesse o site oficial."
      const rest = mj[2].trim();
      const short = rest && words(rest).length <= 7 && !/[.!?]$/.test(rest) && !leadVerb(rest);
      open(cap(mj[1].toLowerCase()) + (short ? ': ' + rest : ''));
      if (rest && !short) sections.at(-1).lines.push('1. ' + rest);
      return;
    }
    if (isHeading(l)) { open(tidy(l)); return; }
    sections.at(-1).lines.push(l);
  });

  // filtra o que não é passo
  return sections.map((sec) => {
    const numbered = sec.lines.filter((l) => NUMBERED.test(l)).length;
    // seções descritivas (visão geral, recursos...) só contam se tiverem uma lista de passos
    const tipSec = keepTips && TIP_SECTION.test(sec.title || '');
    if (!tipSec && DESCRIPTIVE_SECTION.test(sec.title) && numbered < 2) {
      // seção descritiva: no Processo, só as dicas/avisos dela são aproveitados (como observação de um bloco)
      const tips = keepTips ? sec.lines.map(tidy).filter((t) => t.length >= 6 && TIP_SRC.test(t)).map((t) => t.replace(TIP_SRC, '').trim()).filter((b) => b.length >= 4).map((b) => b.charAt(0).toUpperCase() + b.slice(1)) : [];
      return { ...sec, items: tips, tipItems: new Set(tips) };
    }
    const hasNumbered = numbered > 0;
    const items = [];
    const tipItems = new Set();
    for (const l of sec.lines) {
      const t = tidy(l);
      // dica/aviso ("Atenção: …", "Dica: …" ou item sem número de uma seção "Dicas de segurança")
      if (keepTips && t.length >= 6 && (TIP_SRC.test(t) || (tipSec && !/^\s*\d+[.)]/.test(l)))) {
        const body = t.replace(TIP_SRC, '').trim();
        if (body.length >= 4) { const b = body.charAt(0).toUpperCase() + body.slice(1); items.push(b); tipItems.add(b); }
        continue;
      }
      if (t.length < 6 || NOTE_RE.test(t) || DESCRIPTIVE_LINE.test(t)) continue;
      // células de tabela e rótulos soltos: sem número e sem pontuação final
      if (!NUMBERED.test(l) && !/[.!?:]$/.test(t) && (words(t).length <= 3 || !hasNumbered || isTitleCase(t))) continue;
      const cond = COND_START.test(t) || ELSE_RE.test(t) || VALIDATION.test(t) || /\?$/.test(t);
      if (hasNumbered && !NUMBERED.test(l) && !cond) continue;          // seção com lista: só os itens numerados
      if (!hasNumbered && !cond && !leadVerb(t)) continue;               // sem lista: só frases com ação
      // frases longas com várias sentenças
      t.split(/(?<=[.;!?])\s+(?=[A-ZÁÉÍÓÚÂÊÔÃÕÇ])/).forEach((p) => p.trim().length >= 6 && items.push(p.trim()));
    }
    return { ...sec, items, tipItems };
  }).filter((s) => s.items.length);
}

/** 2. classifica cada item */
const OPTIONAL_CHOICE = /^(opcionalmente|se (preferir|desejar|quiser|achar necess[aá]rio|for necess[aá]rio|necess[aá]rio|precisar)|caso (prefira|deseje|queira|necess[aá]rio|precise|ache necess[aá]rio))\s*,?\s+/i;
// validações explícitas ("Teste a conexão", "Confirme o e-mail") → no tipo Decisão viram pergunta com volta para corrigir
const VALIDATE_RE = /^(teste|testar|confirme|confirmar|valide|validar|cheque|checar|inspecione|inspecionar)\b/i;
const VALID_Q = { teste: 'funcionando?', testar: 'funcionando?', confirme: 'confirmado?', confirmar: 'confirmado?', valide: 'válido?', validar: 'válido?',
  cheque: 'ok?', checar: 'ok?', inspecione: 'ok?', inspecionar: 'ok?' };

function classify(item) {
  const t = tidy(item).replace(/[.;!]+$/, '');
  if (THEN_RE.test(t)) return { type: 'then', text: t.replace(THEN_RE, '') };
  if (ELSE_RE.test(t)) return { type: 'else', text: t.replace(ELSE_RE, '').replace(/^(seja|for|esteja|estiver|houver|tenha|tiver|ocorra|aconte[cç]a)\b[,\s]*/i, '') };
  if (OPTIONAL_COND.test(t)) return { type: 'action', text: t.replace(OPTIONAL_COND, ''), optional: true };
  if (OPTIONAL_TAIL.test(t) && !COND_START.test(t)) return { type: 'action', text: t.replace(OPTIONAL_TAIL, '').replace(/\s+([.;])$/, '$1'), optional: true };
  // "Se preferir / Se desejar / Opcionalmente / Caso queira, X" → passo opcional (no tipo Decisão vira "Deseja X?")
  if (OPTIONAL_CHOICE.test(t)) return { type: 'action', text: t.replace(OPTIONAL_CHOICE, ''), optional: true };
  let m;
  // condição no gerúndio: "Persistindo a falha, acione o plantão" = "Se a falha persistir, acione o plantão"
  if ((m = /^(persistindo|continuando|permanecendo)\s+(.+?),\s*(.+)$/i.exec(t)) && words(m[3]).length >= 2) return { type: 'if', question: `${m[2]} persistir`, action: m[3] };
  // "O gestor decide se aprova a despesa" → decisão de quem decide (o "Se aprovado/Se reprovado" seguinte são os ramos)
  if ((m = /\b(decid\w*|avali\w*|analis\w*|defin\w*|escolh\w*|determin\w*)\s+se\s+(.{4,})$/i.exec(t)) && !COND_START.test(t)) return { type: 'check', question: m[2], before: '', decider: true };
  if (COND_START.test(t)) {
    const body = t.replace(COND_START, '');
    // "Se X, Y" / "Se X então Y"
    if ((m = /^(.+?)(?:,\s*|\s+ent[aã]o\s+)(.+)$/i.exec(body)) && words(m[2]).length >= 2) {
      // "Caso esteja, ..." → continuação positiva da validação anterior
      if (/^(esteja|estiver|seja|for|tenha|tiver|sim|positivo|haja|houver|estejam|estiverem)$/i.test(m[1].trim())) return { type: 'then', text: m[2] };
      return { type: 'if', question: m[1], action: m[2] };
    }
    return { type: 'if', question: body, action: '' };
  }
  // "Y, se X" / "Y caso X"
  // (depois de verbo de verificação o "se" introduz O QUE se verifica, não uma condição: "confere se a carga está completa")
  if ((m = /^(.+?),?\s+(?:se|caso)\s+(.{6,})$/i.exec(t)) && leadVerb(m[1]) && !/\b(certifi|verifi|confir|confer|valid|chec|cheq|inspecion|test|garant|assegur|observ)\w*\s*$/i.test(m[1])) {
    return { type: 'if', question: m[2], action: m[1] };
  }
  if ((m = VALIDATION.exec(t))) {
    const before = t.slice(0, m.index).replace(/[,\s]+e?\s*$/i, '').trim();
    return { type: 'check', question: m[2], before: before && leadVerb(before) && words(before).length >= 2 ? before : '' };
  }
  if (/\?$/.test(t)) return { type: 'check', question: t, before: '' };
  return { type: 'action', text: t };
}

/**
 * 3. seções alternativas (métodos/opções)
 * Só vira escolha (losango) quando as seções são ALTERNATIVAS de verdade ("Método 1 / Método 2",
 * "Instalação por disco / Instalação digital"). Etapas, fases e partes de um passo a passo são
 * cronológicas e ficam sempre em sequência — nunca "Qual etapa usar?".
 */
const SEQUENTIAL = /^(etapa|passo|parte|fase|se[cç][aã]o|cap[ií]tulo|t[oó]pico|step|stage|part|m[oó]dulo|aula|li[cç][aã]o|item|tarefa|\d+\s*[ºª°.)\-:]?|[ivx]+[.)\-:]|primeir|segund|terceir|quart|quint|sext|[uú]ltim|final|conclus|introdu|prepar|antes|depois|ap[oó]s|in[ií]cio|requisit|pr[eé]-)/i;
/**
 * Opções anunciadas no texto: "Existem três métodos para instalar um jogo: pelo disco, pela loja digital ou pelo
 * download remoto" → { word: 'método', verb: 'instalar', options: ['disco', 'loja digital', 'download remoto'] }.
 * A quantidade de métodos vem do próprio documento (nunca é fixa).
 */
function announcedOptions(text) {
  for (const sent of String(text).replace(/\n+/g, ' ').split(/(?<=[.!?])\s+/)) {
    if (!ANNOUNCE_RE.test(sent)) continue;
    const wm = /\b(m[eé]todos?|formas?|maneiras?|modos?|op[cç][oõ]es|op[cç][aã]o|alternativas?|vias|caminhos)\b(?:\s+(?:para|de)\s+([a-zà-ú]+(?:ar|er|ir)))?/i.exec(sent);
    const colon = sent.indexOf(':');
    let list = colon >= 0 ? sent.slice(colon + 1) : (/\b(?:formas|maneiras|m[eé]todos|op[cç][oõ]es)\b[^:]*?\b(?:pel[oa]s?|por|via|no|na|com)\b(.+)$/i.exec(sent) || [])[1] || '';
    list = list.replace(/[.!?]+\s*$/, '');
    const opts = list.split(/\s*(?:,|;|\bou\b|\be\b(?=\s+(?:pel[oa]s?|por|via|no|na|com|usando|atrav[eé]s)\b))\s*/i)
      .map((o) => o.trim().replace(/^(?:pel[oa]s?|por|via|no|na|nos|nas|com|usando|atrav[eé]s d[oa]s?|a partir d[oa]s?|o|a|os|as)\s+/i, '').replace(/^(?:o|a|os|as)\s+/i, '').trim())
      .filter((o) => o && words(o).length <= 5);
    if (opts.length >= 2) {
      const sing = (w) => w.toLowerCase().replace(/ões$/, 'ão').replace(/s$/, '');
      // verbo da escolha: "métodos PARA INSTALAR" ou "pode PAGAR … de três formas"
      const vb = (wm && wm[2]) || (/\b(?:pode|podem|poder[aá]|consegue|[eé] poss[ií]vel|d[aá] para)\s+([a-zà-ú]+(?:ar|er|ir))\b/i.exec(sent) || [])[1] || '';
      return { word: wm ? sing(wm[1]) : 'opção', verb: vb.toLowerCase(), options: opts };
    }
  }
  return null;
}
const stem4 = (w) => String(w).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').slice(0, 5);
/** a seção trata da opção anunciada? (título com a palavra principal da opção: "Download remoto" ↔ "download remoto") */
function sectionMatches(sec, opt) {
  const tw = words(sec.title || '').map(stem4);
  const all = words(opt);
  const ow = (all.length === 1 ? all.filter((w) => w.length >= 3) : all.filter((w) => w.length >= 4)).map(stem4);   // "Pix" é uma opção válida
  return ow.length && ow.some((w) => tw.includes(w));
}

function findAlternatives(sections, text = '') {
  // 1. opções anunciadas no texto → as N seções seguidas que tratam de cada opção (em qualquer ordem)
  const ann = announcedOptions(text);
  const annGroups = [];
  if (ann) {
    for (let i = 0; i < sections.length; i++) {
      const used = new Set(); let j = i;
      while (j < sections.length && sections[j].title) {
        const k = ann.options.findIndex((o, x) => !used.has(x) && sectionMatches(sections[j], o));
        if (k < 0) break;
        used.add(k); j++;
      }
      if (j - i >= 2 && j - i >= Math.min(ann.options.length, 2)) {
        const g = [i, j]; g.options = ann; annGroups.push(g); i = j - 1;
        if (j - i >= ann.options.length) break;
      }
    }
  }
  const inAnn = (k) => annGroups.some(([a, b]) => k >= a && k < b);
  const firstWord = (t) => (words(t)[0] || '').toLowerCase();
  const ALT = /^(op[cç][aã]o|m[eé]todo|alternativa|forma|cen[aá]rio|via|pelo|pela|por|caminho|modo)\b/i;
  // o documento indica escolha? ("ou", "alternativamente", "escolha", "uma das opções"...)
  const CHOICE = /\b(alternativ\w*|escolh\w*|op[cç][aã]o|op[cç][oõ]es|m[eé]todos?|ou ent[aã]o|uma das|de duas formas|de tr[eê]s formas|outra forma|outra maneira|caso prefira|se preferir)\b/i;
  const docOffersChoice = CHOICE.test(text);
  const compatible = (a, b) => {
    if (!a.title || !b.title) return false;
    if (SEQUENTIAL.test(a.title) || SEQUENTIAL.test(b.title)) return false;           // etapas em sequência
    if (ALT.test(a.title) && ALT.test(b.title)) return true;                           // "Método…" / "Opção…"
    return docOffersChoice && firstWord(a.title).length >= 4 && firstWord(a.title) === firstWord(b.title);
  };
  const groups = [];
  for (let i = 0; i < sections.length; i++) {
    // seção que só ANUNCIA as alternativas ("O solicitante pode enviar de duas formas: pelo portal ou por e-mail")
    // é a introdução da escolha, não uma das alternativas
    if ((sections[i].items || []).length && sections[i].items.every((x) => ANNOUNCE_RE.test(typeof x === 'string' ? x : x?.raw || x?.text || ''))) continue;
    if (inAnn(i)) continue;
    let j = i + 1;
    while (j < sections.length && !inAnn(j) && compatible(sections[i], sections[j])) j++;
    if (j - i >= 2) { groups.push([i, j]); i = j - 1; }
  }
  return [...annGroups, ...groups].sort((a, b) => a[0] - b[0]);
}

function altLabel(title, common) {
  const paren = (/\(([^)]+)\)/.exec(title) || [])[1];
  let diff = words(title.replace(/\([^)]*\)/g, '')).slice(common).join(' ')
    .replace(/^(?:\d+|[a-z])\s*[:.)\-–]\s*/i, '')                   // "Método 1: pelo site" → "pelo site"
    .replace(/^(por|pelo|pela|via|com|de|do|da|no|na|em)\s+/i, '').trim();
  if (!diff || words(diff).length > 2) diff = paren && words(paren).length <= 3 ? paren : diff;
  return cap(words(diff || title).slice(0, 3).join(' '));
}

// ------------------------------------------------------------------ montagem
/**
 * Gera o Mermaid a partir do texto, em um dos 3 tipos de fluxograma:
 *  - 'processo' → linear: UM fluxo contínuo de cima para baixo, sem seções/colunas; losangos só nas condições reais do texto
 *  - 'raias'    → funcional (swimlane): cada passo na raia do responsável (cliente, suporte, financeiro…)
 *  - 'decisao'  → tomada de decisão: perguntas Sim/Não com ramificações claras
 */
const TYPES = ['processo', 'raias', 'decisao'];
/** 1ª letra minúscula, mas nunca em siglas e nomes com maiúsculas internas ("CNPJ", "PlayStation") */
const lc1 = (p) => (/^[A-ZÀ-Ú]{2}|^[A-ZÀ-Ú][a-zà-ú]*[A-ZÀ-Ú]/.test(String(p)) ? String(p) : String(p).charAt(0).toLowerCase() + String(p).slice(1));
/** "o console está em Modo de Repouso" → "Verificar console em Modo de Repouso" */
const MODAL_OPT = /^(?:(?:(?:o|a|os|as)\s+[\wÀ-ú-]+(?:\s+(?:de|do|da)\s+[\wÀ-ú-]+)?|você|voce)\s+)?(?:também\s+)?(?:pode|podem|poderá|poderão)\s+(?:também\s+)?(?=[\wÀ-ú]+(?:ar|er|ir)\b)|^é possível\s+/i;
/** tira a fórmula de atribuição: "Cabe ao gestor aprovar as contas" → "aprovar as contas" */
function stripDuty(t) {
  return String(t)
    .replace(/^\s*(?:cabe|compete|incumbe)\s+(?:ao|à|aos|às)\s+[\wÀ-ú-]+(?:\s+(?:de|do|da)\s+[\wÀ-ú-]+|\s+[a-zà-ú]+(?=\s+[\wÀ-ú]+(?:ar|er|ir)\b))?\s+/i, '')
    .replace(/^\s*fica\s+a\s+cargo\s+d[oa]s?\s+[\wÀ-ú-]+(?:\s+(?:de|do|da)\s+[\wÀ-ú-]+)?\s+/i, '')
    .replace(/^\s*(?:o|a)\s+[\wÀ-ú-]+(?:\s+(?:de|do|da)\s+[\wÀ-ú-]+)?\s+(?:é|será)\s+respons[aá]vel\s+por\s+/i, '')
    // fórmula de obrigação: "É necessário informar o CPF" → "informar o CPF" (a obrigação é a própria atividade)
    .replace(/^\s*(?:é|será|se\s+faz)\s+(?:necess[aá]rio|obrigat[oó]rio|preciso|imprescind[ií]vel|indispens[aá]vel|exigido)\s+(?=[a-zà-ú]+(?:ar|er|ir)\b)(?!ter\b|possuir\b|estar\b)/i, '')
    .replace(/^\s*deve-se\s+(?=[a-zà-ú]+(?:ar|er|ir)\b)/i, '');
}
function checkLabel(q) {
  const parts = String(q).replace(/[.;]+$/, '').split(/\s+(?:ou|e)\s+se\s+/i).map((p) => shortenQuestion('se ' + p).replace(/\?$/, '')
    .replace(/\bbem\s+/i, '').trim()).filter(Boolean);
  if (!parts.length) return '';
  return 'Verificar se ' + parts.map(lc1).join(' e se ');
}
function heuristicMermaid(text, title, direction = 'TD', type = 'decisao', opts = {}) {
  if (!TYPES.includes(type)) type = 'decisao';
  text = resolveStepRefs(text);
  // natural: layout ramificado por etapas SEM perguntas acrescentadas ("Deseja…?", "Passo N concluído?") — usado no Automático
  const decide = type === 'decisao' && !opts.natural;
  const linear = type === 'processo';
  const tipsInside = linear || !!opts.natural || type === 'raias';   // Funcional também: dica/aviso não é atividade   // dicas/avisos viram observação dentro do bloco (Processo e Automático)
  let sections = parseDocument(text, title, { keepTips: tipsInside });
  if (!sections.length) {
    // nada reconhecido como passo: usa todas as frases com verbo de ação
    const items = String(text).split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter((x) => x.length > 8 && (leadVerb(x) || COND_START.test(x)));
    sections = [{ title: '', items: items.slice(0, 40) }];
  }

  // Funcional: contexto de responsáveis do documento inteiro (quem aparece, como o sistema é chamado)
  const fctx = type === 'raias' ? functionalContext(sections.flatMap((x) => (x.items || []).map((it) => (typeof it === 'string' ? it : it?.raw || it?.text || '')))) : null;
  if (fctx) fctx.actorOf = (t) => actorOf(t, fctx);
  const nodes = new Map();   // id → { label, shape, cls, sg }
  const edges = [];          // { from, to, label, dotted }
  const sgs = [];            // { id, title, ids[] }
  let seq = 0;
  let secIdx = 0;
  const warnings = [];   // avisos da interpretação (aparecem na aba Análise)
  const sources = {};    // id → trecho original do documento
  const content = [];    // Funcional: cada informação do documento com a sua categoria
  let goal = '';
  const observations = [];   // Funcional: observações do documento (vão para a análise, não para dentro das caixas)
  if (opts.report) { opts.report.sources = sources; opts.report.content = content; opts.report.warnings = warnings; opts.report.observations = observations; Object.defineProperty(opts.report, 'goal', { get: () => goal, configurable: true, enumerable: true }); }
  let currentSg = null;
  let lane = '';   // responsável atual (fluxograma Funcional)
  let hasAlternatives = false;
  let altCtx = null;
  const complements = [];   // seções complementares (dicas, solução de problemas) — fora da sequência principal   // alternativas que acabaram de convergir { labels, titles, until }   // o documento tem seções alternativas (métodos/opções)
  let lastHuman = '';   // último responsável humano (para instruções no imperativo depois de uma ação do sistema)
  let curRaw = '';  // trecho original do documento que está sendo convertido (referência de cada atividade)
  const add = (prefix, label, shape = 'proc', cls = '', ln = lane) => {
    const id = prefix + (++seq);
    // revisão final do texto (infinitivos, palavras repetidas, cortes)
    label = shape === 'dec' ? polishLabel(label, 'question') : shape === 'term' ? label : polishLabel(label, shape === 'note' ? 'note' : 'action');
    nodes.set(id, { label, shape, cls, sg: currentSg, lane: ln, sec: secIdx });
    if (curRaw && shape !== 'term') sources[id] = String(curRaw).replace(/\s+/g, ' ').trim().slice(0, 300);
    currentSg?.ids.push(id);
    return id;
  };
  const edge = (from, to, label = '', dotted = false) => edges.push({ from, to, label, dotted });
  // nota lateral (fluxograma de Processo): a exceção fica registrada sem abrir um caminho novo
  const note = (txt, prefix = '') => {
    const at = pending[0]?.from;
    if (!at || !txt) return;
    const n = add('N', esc(prefix + txt), 'note', 'nota', nodes.get(at)?.lane);
    edges.push({ from: at, to: n, label: '', note: true });
  };

  nodes.set('INICIO', { label: 'Início', shape: 'term', cls: 'inicioFim' });
  let pending = [{ from: 'INICIO', label: '' }];
  let lastStep = null;   // último passo de ação (destino de "corrigir e tentar de novo")
  const connect = (id) => {
    pending.forEach((p) => edge(p.from, id, p.label));
    pending = [{ from: id, label: '' }];
    if (/^P/.test(id)) lastStep = id;
  };
  const RETRY = /\b(corre[cç][aã]o|corrig\w*|tent\w* novamente|\w+ novamente|de novo|outra vez|refa[cz]\w*|retorn\w*|volt(?!ad[oa]s?\b)\w*|repet\w*|reenvi\w*|ajust\w* e|por mais|mais \d+ minutos?|mais um pouco|mais alguns minutos)\b/i;
  let endNo = null;
  const toEndNo = (id, label = '') => { endNo ||= (nodes.set('FIMN', { label: 'Fim sem conclusão', shape: 'term', cls: 'inicioFim' }), 'FIMN'); edge(id, endNo, label); };
  // saltos "siga para X": resolvidos no fim, quando todos os blocos já existem
  const gotos = [];
  const findTarget = (t) => {
    const k = snorm(t).replace(/^(o|a)\s+/, '').replace(/^(passo|etapa|secao|item|fase|parte|topico|capitulo|procedimento|instrucoes|passos)\s+((de|do|da|sobre|para)\s+)?/, '');
    if (k.length < 3 || /^(proxim|seguinte)/.test(k)) return null;
    const num = /^(\d{1,2})\b/.exec(k);
    for (let i = 0; i < sections.length; i++) {
      const sec = sections[i], st = snorm(sec.title || '');
      if (st && (st === k || st.startsWith(k) || (k.startsWith(st) && st.length >= 6))) return { sec: i + 1 };
      for (const l of sec.lines || []) {
        if (num && new RegExp(`^\\s*${num[1]}[.)]\\s`).test(l)) return { raw: tidy(l) };
        const nl = snorm(tidy(l));
        if (!num && nl.startsWith(k) && nl.length > k.length + 3) return { raw: tidy(l) };
      }
    }
    return null;
  };
  /**
   * Liga um ramo à decisão conforme o SIGNIFICADO do ramo: salto ("siga para X"), continuação ("segue normalmente"),
   * resultado ("o problema foi resolvido" → Fim; "o pedido fica pendente" → falha) ou ações.
   * Devolve { open, pend, kind, end }: open = o caminho continua para o próximo passo do documento.
   */
  const link = (d, r, label) => {
    if (r.goto) { gotos.push({ from: d, label, target: r.goto, text: r.text }); return { open: false, kind: 'goto', target: r.goto }; }
    if (r.cont) return { open: true, pend: { from: d, label }, kind: 'cont' };
    if (r.result) {
      if (r.result.ends) { if (r.result.state === 'falha') toEndNo(d, label); else edge(d, 'FIM', label); return { open: false, kind: 'end' }; }
      return { open: true, pend: { from: d, label }, kind: 'result', state: r.result.state };
    }
    edge(d, r.start, label);
    return r.closed ? { open: false, kind: 'closed', end: r.end } : { open: true, pend: { from: r.end, label: '' }, kind: 'action', end: r.end };
  };

  // passos lineares consecutivos → UM bloco por ação, ligados em sequência (nada de listas de tarefas)
  let run = [];
  const deferredTips = [];   // dicas que não couberam (2 por bloco) esperam o próximo bloco de ação
  const flush = () => {
    // Processo: subtarefas seguidas com o mesmo verbo viram um passo só ("Conectar monitor" + "Conectar teclado" → "Conectar monitor e teclado")
    if (linear) run = mergeSameVerb(run);
    // alternativas em sequência ("Abrir Google Play Store" → "Abrir App Store") e repetições viram UM passo
    run = run.reduce((acc, r) => {
      const prev = acc[acc.length - 1];
      // dica/aviso ("Não usar nome real", "Anotar senha em local seguro") → observação dentro do bloco de ação anterior
      // Regra universal do Processo: dica/aviso NUNCA é bloco. Vai para o bloco de ação mais relacionado
      // (palavras em comum: "Anotar senha…" → "Criar senha forte"); senão para o bloco anterior.
      if (tipsInside && (r.tip || isTip(r.label))) {
        const cands = [...acc.filter((x) => !x.tipOnly), ...[...nodes.entries()].filter(([id]) => /^P/.test(id)).map(([id, n]) => ({ node: n, label: n.label }))];
        const best = cands.map((c) => [c, relatedness(r.label, c.label)]).filter(([, k]) => k > 0).sort((x, y) => y[1] - x[1])[0]?.[0];
        const atPending = pending.length === 1 && /^P/.test(pending[0].from) ? { node: nodes.get(pending[0].from) } : null;
        const full = (t) => ((t.node ? t.node.tips : t.tips) || []).length >= 2;
        const target = [best, prev, atPending].find((t) => t && !full(t));
        if (target) {
          if (target.node) { (target.node.tips ||= []).push(polishLabel(r.label, 'action')); }
          else (target.tips ||= []).push(r.label);
          return acc;
        }
        // blocos anteriores já com 2 observações: a dica vai para o próximo bloco de ação
        deferredTips.push(polishLabel(r.label, 'action'));
        return acc;
      }
      // a mesma ação dita duas vezes ("Clique em Salvar." + "Salve as alterações.") → um bloco só (o outro texto
      // fica como observação, nada se perde)
      const dup = prev && prev.lane === r.lane && !prev.tip && redundant(prev.label, r.label);
      if (dup) {
        const other = dup === prev.label ? r.label : prev.label;
        if (dup !== prev.label) { prev.label = dup; prev.raw = r.raw || prev.raw; }
        if (snorm(other) !== snorm(dup)) (prev.tips ||= []).push(other);
        warnings.push(`Atividades equivalentes unidas em um bloco: "${other}" + "${dup}"${r.raw ? ` (texto do documento: "${String(r.raw).trim()}")` : ''}.`);
        return acc;
      }
      const m = prev && prev.lane === r.lane && mergeAlternative(prev.label, r.label);
      // passos que dizem a mesma ação (ou alternativas de plataforma) viram um só — registrado com o texto original
      if (m) { warnings.push(`Passos que descrevem a mesma ação foram unidos em "${m}": "${String(prev.raw || prev.label).trim()}" + "${String(r.raw || r.label).trim()}".`); prev.label = m; }
      else acc.push({ ...r });
      return acc;
    }, []);
    run.forEach((r) => {
      const keepRaw = curRaw; curRaw = r.raw || curRaw;
      const id = add('P', r.label, 'proc', '', r.lane);
      curRaw = keepRaw;
      if (r.tips) (nodes.get(id).tips ||= []).push(...r.tips.map((t) => polishLabel(t, 'action')));
      const n = nodes.get(id);
      while (deferredTips.length && (n.tips || []).length < 2) (n.tips ||= []).push(deferredTips.shift());
      connect(id);
    });
    run = [];
  };
  const PURPOSE = /^(.+?)\s+e\s+(.+?)\s+para\s+((?:abrir|acessar|entrar|exibir|iniciar|chegar|ver|ativar|liberar|carregar)\b.+)$/i;
  // Funcional: o responsável já está na raia — tira o sujeito do texto ("o conselho fiscal refaz o parecer" → "refaz o parecer")
  const stripSubject = (t) => {
    if (!fctx) return t;
    const m = /^(?:o|a|os|as)\s+[\wÀ-ú-]+(?:\s+(?:de|do|da|dos|das)\s+[\wÀ-ú-]+|\s+[a-zà-ú]+(?:al|ico|ica|eiro|eira|ivo|iva|or|ora))?\s+(?=[a-zà-ú])/i.exec(String(t));
    if (!(m && roleSubject(String(t), false, fctx.agents))) return t;
    const rest = String(t).slice(m[0].length);
    // só tira o sujeito se o verbo que sobra vira infinitivo ("refaz" → "Refazer"); senão o texto original resolve melhor
    return /^[A-ZÀ-Ú][a-zà-ú]+(ar|er|ir|ôr|or)\b/.test(shortenAction(rest)) ? rest : t;
  };
  const pushAction = (txt0) => {
    const txt = stripSubject(txt0);
    const tip = tipsInside && TIP_SRC.test(txt);
    // "Ligue o computador e pressione F12… para abrir o menu de boot" → "Ligar computador e abrir menu de boot"
    // (o detalhe de COMO fazer vira observação do bloco)
    const pm = PURPOSE.exec(String(txt).replace(/[.;]+$/, ''));
    if (pm && leadVerb(pm[1]) && leadVerb(pm[2])) {
      const a1 = shortenAction(pm[1]), a2 = shortenAction(pm[3]);
      const l = a1 && a2 ? esc(`${a1} e ${lc1(a2)}`) : '';
      const how = shortenTip(pm[2]);
      if (l) { run.push({ raw: curRaw, label: l, lane, tip, tips: how ? [how] : undefined }); return; }
    }
    splitCompound(txt).forEach((p) => { const l = esc(shortenAction(p)); if (l && wordCount(l) >= 1) run.push({ raw: curRaw, label: l, lane, tip }); });
  };

  // ação composta de um ramo ("resolve e responde ao cliente") → blocos encadeados
  const chain = (txt, prefix = 'P', cls = '') => {
    const parts = splitCompound(txt).map((p) => esc(shortenAction(p))).filter(Boolean);
    if (!parts.length) parts.push(esc(shortenAction(txt)));
    const idsC = parts.map((l) => add(prefix, l, 'proc', cls));
    for (let i = 1; i < idsC.length; i++) edge(idsC[i - 1], idsC[i]);
    return [idsC[0], idsC[idsC.length - 1]];
  };
  /**
   * Ramo de uma decisão: ações encadeadas; se a última for uma repetição ("execute o backup novamente",
   * "reinicie o computador") o ramo VOLTA ao passo existente em vez de duplicá-lo. "Responder ao cliente/encerrar"
   * vai ao Fim; notificar/cancelar/reprovar encerra em "Fim sem conclusão". persist: saída do laço
   * ("Se o erro persistir após 3 tentativas, abra um chamado"). Devolve { start, end, closed }.
   */
  const branch = (txt, prefix, cls, validated, persist, asAction = false) => {
    if (txt) curRaw = String(txt);   // referência ao trecho do ramo (não à frase da condição inteira)
    {
      const bare = String(txt || '').trim().replace(/[.;!]+$/, '');
      if (CONTINUE_RE.test(bare)) return { cont: true, closed: false };
      const gm = GOTO_RE.exec(bare);
      const tg = gm && findTarget(gm[1] || gm[2]);
      if (tg) return { goto: tg, text: bare, closed: true };
      // "verifique o erro e siga o procedimento de solução de problemas": ações + salto no fim
      const tm = /^(.+?)(?:,\s*|\s+e\s+)((?:siga|v[aá]|prossiga|avance|pule|passe|consulte|veja|use|utilize|execute|aplique)\b.+)$/i.exec(bare);
      const g2 = tm && GOTO_RE.exec(tm[2]);
      const tg2 = g2 && findTarget(g2[1] || g2[2]);
      if (tg2) {
        const h = branch(tm[1], prefix, cls, validated);
        if (h.start && !h.closed) { gotos.push({ from: h.end, label: '', target: tg2, text: tm[2] }); return { start: h.start, end: h.end, closed: true }; }
      }
      const oc = branchOutcome(bare);
      // Funcional: "o pedido é cancelado", "o atendimento é encerrado" são AÇÕES de encerramento (alguém cancela,
      // encerra, arquiva) — viram atividade antes do Fim; não somem dentro da seta para o Fim
      const pas = !asAction && type === 'raias' && oc.kind === 'resultado' && /(?:^|\be\s+)((?:o|a|os|as)\s+[\wÀ-ú-]+(?:\s+(?:de|do|da)\s+[\wÀ-ú-]+)?\s+(?:é|são|será|serão)\s+[a-zà-ú]+(?:ad|id)[oa]s?\b.*)$/i.exec(bare);
      if (pas && !/\b(?:é|são|será|serão)\s+(?:resolvid|solucionad|aprovad|conclu[ií]d|finalizad)/i.test(pas[1])) {
        const r = branch(pas[1], prefix, cls, validated, persist, true);
        if (r.start && !r.closed && oc.ends) { toEndNo(r.end); return { start: r.start, end: r.end, closed: true }; }
        return r;
      }
      if (oc.kind === 'resultado' && !persist && !asAction) return { result: oc, closed: oc.ends };
    }
    let text = String(txt).replace(/^(?:a|o)?\s*[\wÀ-ú]+ segue para (?:o |a )?/i, 'encaminhe para o ');
    // "…e tente novamente / e repita" no fim é o próprio retorno: vira a seta de volta, não texto do bloco
    const tailRetry = /,?\s+e\s+(tente|tentar|repita|repetir|fa[cç]a|fazer)\s+(novamente|de novo|outra vez|o processo|o procedimento|a opera[cç][aã]o)[.;]?\s*$/i;
    // oração relativa com outro responsável: "devolve o pedido ao solicitante, que ajusta o pedido e envia novamente"
    // → "…ao solicitante. O solicitante ajusta o pedido e envia novamente" (cada ação na raia de quem a faz)
    let relSplit = false;
    if (fctx) text = text.replace(/\b(ao|à|a|o|para o|para a)\s+([\wÀ-ú-]+),\s*que\s+/i, (m, art, who2) => (ROLE.test(who2) ? (relSplit = true, `${art} ${who2}. O ${who2} `) : m));
    const hadTailRetry = tailRetry.test(text);
    if (hadTailRetry) text = text.replace(tailRetry, '');
    const raws = text.split(/(?<=\S)\.\s+(?=[A-ZÀ-Ú])/).flatMap((x) => splitCompound(x))
      // "ajusta o pedido e envia novamente": a ação e o retorno são partes diferentes (o retorno vira a seta de volta)
      .flatMap((x) => (relSplit ? x.split(/\s+e\s+(?=[\wÀ-ú]+\s+(?:[\wÀ-ú]+\s+)?(?:novamente|de novo|outra vez)\b)/i) : [x]));
    const cand = (all) => [...nodes.entries()].filter(([id, n]) => /^[PE]/.test(id) && n.shape === 'proc' && (all || n.sec === secIdx)).map(([id, n], i) => ({ id, label: n.label, order: i }));
    let loop = retryTarget(raws[raws.length - 1], cand(false)) || retryTarget(raws[raws.length - 1], cand(true));
    if (loop) raws.pop();
    else if ((hadTailRetry || RETRY.test(text)) && validated && nodes.has(validated)) {
      // "troque a tomada e tente LIGAR novamente": nova tentativa de outra ação (vira bloco), não volta ao passo verificado
      const rv = /\b(?:tent\w*\s+)?([a-zà-ú]+(?:ar|er|ir))\s+(?:novamente|de novo|outra vez)\b/i.exec(text);
      const other = rv && !/^(tentar|fazer|repetir|enviar|reenviar|submeter|encaminhar|apresentar|mandar|executar)$/i.test(rv[1])
        && !snorm(nodes.get(validated).label).startsWith(snorm(rv[1]).slice(0, 4));
      if (!other) loop = validated;
    }
    // responsável de cada ação do ramo: "o colaborador é notificado e corrige a solicitação" → notificar fica com
    // quem está agindo (gestor) e "corrigir" vai para a raia do colaborador
    const who = fctx ? actorOf(text, fctx) : extractActor(text);
    const passive = who && /^(?:(?:o|a|os|as)\s+)?[\wÀ-ú -]+?\s+(?:é|são|foi|foram|será|serão)\s+[\wÀ-ú]+(?:ad|id)[oa]s?\b/i.test(text);
    const base = (i) => (!who ? lane : passive ? (i === 0 ? lane : who) : who);
    // cada parte do ramo: o seu próprio sujeito, senão o da parte anterior ("o solicitante ajusta… e envia novamente")
    const laneArr = [];
    raws.forEach((p, i) => { laneArr[i] = (fctx && i > 0 && actorOf(p, fctx)) || (fctx && i > 0 && relSplit ? laneArr[i - 1] : base(i)); });
    const parts = raws.map((p, i) => ({ l: esc(shortenAction(stripSubject(p))), ln: laneArr[i], raw: p })).filter((x) => x.l);
    const labels = parts.map((x) => x.l);
    // "repita até 3 vezes": o limite de tentativas vai para a pergunta de saída do laço
    const lim = /\bat[eé]\s+(\d+|duas|tr[eê]s|quatro|cinco)\s+(?:vezes|tentativas)\b/i.exec(text);
    if (persist && lim && !/tentativa/i.test(persist.question)) persist = { ...persist, question: `${persist.question.replace(/\s+persistir$/i, ' persistir')} após ${lim[1]} tentativas` };
    if (!labels.length && loop) {
      if (persist) return persistExit(null, loop, persist);
      return { start: loop, end: loop, closed: true };
    }
    if (!labels.length) labels.push(esc(shortenAction(text)));
    // cada bloco guarda o SEU trecho do documento (o responsável de "o comprador corrige os dados" é o comprador)
    const ids = labels.map((l, i) => { if (parts[i]?.raw && parts.length > 1) curRaw = parts[i].raw; return add(prefix, l, 'proc', cls, parts[i]?.ln ?? lane); });
    for (let i = 1; i < ids.length; i++) edge(ids[i - 1], ids[i]);
    const start = ids[0], end = ids[ids.length - 1];
    if (loop) {
      if (persist) { const r = persistExit(end, loop, persist); return { start, end: r.end, closed: r.closed }; }
      edge(end, loop);
      return { start, end, closed: true };
    }
    if (DONE_RE.test(text)) { if (cls === 'erro') nodes.get(start).cls = ''; edge(end, 'FIM'); return { start, end, closed: true }; }
    if ((END_RE.test(text) || NEG_END.test(text)) && !/\b(seguir|encaminh)/i.test(text)) { nodes.get(end).cls = 'erro'; toEndNo(end); return { start, end, closed: true }; }
    return { start, end, closed: false };
  };
  // laço com limite: "erro persiste após 3 tentativas?" Não → tenta de novo; Sim → escalonamento e segue
  const persistExit = (from, loop, persist) => {
    const d2 = add('D', question(persist.question, true), 'dec', 'decisao');
    if (from) edge(from, d2);
    edge(d2, loop, 'Não');
    const r = persist.action ? branch(persist.action, 'E', 'erro', null) : null;
    if (r && r.start) { edge(d2, r.start, 'Sim'); return { start: from || d2, end: r.end, closed: r.closed }; }
    if (r) { const L = link(d2, r, 'Sim'); return { start: from || d2, end: L.pend?.from || d2, closed: !L.open, label: L.pend?.label }; }
    return { start: from || d2, end: d2, closed: false, label: 'Sim' };
  };
  const question = (q, conditional) => esc(shortenQuestion((conditional ? 'se ' : '') + q));
  const genericQ = (q) => !q || /^(contr[aá]rio|condi[cç][aã]o|ok|sim|n[aã]o|decis[aã]o|verificar)\??$/i.test(q.replace(/\?$/, ''));

  const emitSection = (sec) => {
    secIdx = sections.indexOf(sec) + 1;   // posição no documento (os saltos "siga para a seção X" usam esse número)
    // Funcional: seção cujo título é um RESPONSÁVEL ("Responsabilidades do gestor", "Equipe de TI") → as atividades sem
    // sujeito ficam com ele, e o título não vira faixa de etapa
    const secActor = fctx ? fctx.sectionActor(sec.title) : '';
    if (secActor) { lane = secActor; if (currentSg) currentSg.role = true; }
    // camada 2: frases separadas, objetivo fora do fluxo, dependências e finalização em ordem, dúvidas marcadas
    const prep = prepareItems(sec.items);
    warnings.push(...prep.notes);
    goal ||= prep.goal;
    const items = normalizeConditions(prep.items.map(classify), prep.items, warnings);
    const seqStart = seq;
    for (let k = 0; k < items.length; k++) {
      if (tipsInside && sec.tipItems?.has(items[k].raw)) {
        if (type === 'raias') { observations.push(String(items[k].raw).replace(/\s+/g, ' ').trim()); continue; }
        const l = esc(shortenTip(items[k].raw));
        if (l) run.push({ raw: curRaw, label: l, lane, tip: true });
        continue;
      }
      curRaw = items[k].raw || items[k].text || '';
      if (hasAlternatives && ANNOUNCE_RE.test(curRaw)) {
        if (fctx) {
          content.push({ text: String(curRaw).replace(/\s+/g, ' ').trim().slice(0, 300), category: 'explicativa' });
          // "O solicitante pode enviar de duas formas…": quem escolhe é quem executa as instruções seguintes
          const w = actorOf(curRaw, fctx);
          if (w && w !== fctx.systemName) { lane = w; lastHuman = w; }
        }
        continue;   // a escolha já é o losango das alternativas
      }
      if (fctx && items[k].type === 'action' && !items[k].optional) {
        // Funcional: cada frase de um item é classificada sozinha ("Selecione o estilo. Depois você pode alterar roupas.")
        const parts = String(items[k].text || '').split(/(?<=[.!?])\s+(?=[A-ZÀ-Ú])/).map((x) => x.trim()).filter((x) => x.length > 3);
        if (parts.length > 1) { items.splice(k, 1, ...parts.map((x) => ({ type: 'action', text: x.replace(/[.;!]+$/, ''), raw: x }))); k--; continue; }
      }
      if (fctx) {
        // classificação da informação: recomendação, observação, explicação e resultado NÃO viram caixa do processo —
        // no máximo uma observação dentro da atividade relacionada
        const cat = classifySentence(curRaw, fctx);
        content.push({ text: String(curRaw).replace(/\s+/g, ' ').trim().slice(0, 300), category: cat });
        // requisito de ESTADO ("o console precisa estar em repouso"): condição para a atividade, vira observação
        if (items[k].type === 'action' && cat === 'pré-requisito' && /\b(precisa|precisam|deve|devem)\s+estar\b/i.test(curRaw)) {
          // Funcional: requisito vai para a análise (texto do documento), não para dentro da caixa
          observations.push(String(curRaw).replace(/\s+/g, ' ').trim());
          continue;
        }
        if (items[k].type === 'action' && !items[k].optional && NOT_A_STEP.has(cat)) {
          if (cat !== 'explicativa') observations.push(String(curRaw).replace(/\s+/g, ' ').trim());
          continue;
        }
      }
      const who = fctx ? actorOf(items[k].raw || '', fctx) : extractActor(items[k].raw || '');
      if (who) lane = who;                         // o responsável vale para este passo e os seguintes
      // instrução no imperativo ("Aguarde a resposta automática") é do LEITOR, nunca do sistema: mencionar tecnologia
      // não faz do sistema o executor — volta para o último responsável humano (ou para a raia genérica)
      else if (fctx && lane && lane === fctx.systemName && isImperative(String(items[k].action || items[k].thenText || items[k].text || items[k].raw || '').trim())) lane = lastHuman || UNKNOWN;
      if (fctx && lane && lane !== fctx.systemName) lastHuman = lane;
      const it = items[k];
      const next = items[k + 1];
      if (fctx && it.type === 'action') {
        // "Cabe ao gestor aprovar as contas" / "O analista é responsável por validar…" → a ação é só "aprovar as contas"
        it.text = stripDuty(it.text);
        // possibilidade de um responsável ("O cliente pode solicitar…", "Você pode…", "É possível…") → atividade opcional
        const bare = it.text.replace(/^(depois|em seguida|ent[aã]o|ap[oó]s isso|feito isso|na sequ[eê]ncia|por fim|al[eé]m disso)\s*,?\s+/i, '');
        const mo = MODAL_OPT.exec(bare);
        // "pode levar/demorar/variar/ocorrer" descreve, não é escolha de ninguém
        const descriptive = mo && /^(levar|demorar|variar|ocorrer|acontecer|haver|existir|durar|custar|ser|estar|ficar|parecer|exigir|depender|aparecer|surgir|falhar)\b/i.test(bare.slice(mo[0].length));
        if (!it.optional && mo && !descriptive && (/^(você|voce)(?=\s|$)/i.test(bare) || /^é possível/i.test(bare) || (who && who !== fctx.systemName))) {
          // "pode" sozinho NÃO é opcional ("O usuário pode selecionar o perfil" costuma ser como fazer o passo):
          // só vira escolha com evidência no texto — "também pode", "pode optar/escolher/pular", "pode, se quiser"
          const rest = bare.slice(mo[0].length);
          // marcas de opcional (lista do processo): opcional, se desejar, caso queira, pode pular, se necessário,
          // se aplicável, quando solicitado. "Também pode" só conta para verbos que não são de execução do passo
          const doingVerb = /^(preencher|digitar|informar|inserir|selecionar|escolher|marcar|acessar|entrar|abrir|clicar|tocar|pressionar|confirmar|avan[cç]ar|continuar|prosseguir|concluir|finalizar|salvar)\b/i.test(rest);
          const explicit = (/\btamb[eé]m\b/i.test(mo[0]) && !doingVerb) || /^(?:optar|preferir|pular|dispensar|deixar\s+de)\b/i.test(rest)
            || /\b(se\s+(?:quiser|desejar|preferir|necess[aá]rio|aplic[aá]vel|solicitad[oa])|caso\s+(?:queira|deseje|prefira|solicitad[oa])|quando\s+solicitad[oa]|opcional(?:mente)?)\b/i.test(bare);
          // verbo de EXECUÇÃO do passo (preencher, digitar, selecionar, acessar, confirmar, avançar…): "pode" diz como
          // fazer, não que o passo é dispensável → atividade obrigatória
          const doing = /^(preencher|digitar|informar|inserir|selecionar|escolher|marcar|acessar|entrar|abrir|clicar|tocar|pressionar|confirmar|avan[cç]ar|continuar|prosseguir|concluir|finalizar|salvar|enviar\s+o\s+formul|usar|utilizar|localizar|buscar|pesquisar|consultar|visualizar|conferir|verificar|acompanhar)\b/i.test(rest);
          it.text = rest.replace(/^optar\s+por\s+/i, '');
          if (explicit) it.optional = true;
          else if (!doing) {
            // permissão de um participante ("Os moradores podem enviar sugestões"): escolha, registrada como interpretação
            it.optional = true;
            warnings.push(`"${String(items[k].raw || bare).trim()}": entendido como possibilidade (pode ou não acontecer), por isso virou escolha. Se for obrigatório no processo, ajuste no editor.`);
          } else warnings.push(`"${String(items[k].raw || bare).trim()}": "pode" descreve como executar o passo, sem indicação de opcional — ficou como atividade (nenhuma escolha inventada).`);
        }
      }
      if (fctx && it.type === 'action' && it.optional) {
        // Funcional: atividade OPCIONAL não é obrigatória — escolha na raia de quem a faz; o "Não" segue em frente
        flush();
        const act = polishLabel(esc(shortenAction(it.text)), 'action');
        if (act) {
          const vp = lc1(act);
          // necessidade/solicitação ("se necessário", "se aplicável", "quando solicitado") → "Precisa…?"; desejo → "Deseja…?"
          const need = /\b(se|caso|quando)\s+(for\s+)?(necess[aá]rio|preciso|houver necessidade|o caso|aplic[aá]vel|solicitad[oa]|pedid[oa])\b/i.test(items[k].raw || '');
          const q = `${need ? 'Precisa' : 'Deseja'} ${vp.split(' ').slice(0, 4).join(' ')}?`;
          const d = add('D', q, 'dec', 'decisao');
          connect(d);
          const y = add('P', act);
          edge(d, y, 'Sim');
          pending = [{ from: y, label: '' }, { from: d, label: 'Não' }];
          continue;
        }
      }
      if (decide && it.type === 'action' && it.optional) {
        // escolha do usuário: "Deseja personalizar avatar?" → Sim faz; Não segue em frente
        flush();
        const act = polishLabel(esc(shortenAction(it.text)), 'action');
        const verbPhrase = lc1(act);
        const q = `Deseja ${verbPhrase.split(' ').slice(0, 4).join(' ')}?`;
        const d = add('D', q, 'dec', 'decisao');
        connect(d);
        const y = add('P', act);
        edge(d, y, 'Sim');
        pending = [{ from: y, label: '' }, { from: d, label: 'Não' }];
        continue;
      }
      if (decide && it.type === 'action' && VALIDATE_RE.test(it.text.trim())) {
        // validação: "Testar conexão" → "Conexão funcionando?" · Não → corrigir e testar de novo
        pushAction(it.text); flush();
        const step = pending[0]?.from;
        const label = step ? nodes.get(step).label : '';
        const verb = (VALIDATE_RE.exec(it.text.trim())[1] || '').toLowerCase();
        const obj = label.split(' ').slice(1).join(' ');
        if (step && obj) {
          const d = add('D', `${obj.charAt(0).toUpperCase() + obj.slice(1)} ${VALID_Q[verb] || 'ok?'}`.split(' ').slice(0, 5).join(' ').replace(/([^?])$/, '$1?'), 'dec', 'decisao');
          connect(d);
          const z = add('E', `Corrigir ${obj}`.split(' ').slice(0, 5).join(' '), 'proc', 'erro');
          edge(d, z, 'Não');
          edge(z, step);
          pending = [{ from: d, label: 'Sim' }];
        }
        continue;
      }
      if (it.type === 'action') {
        const gm = GOTO_RE.exec(String(it.text).trim());
        const tg = gm && !CONTINUE_RE.test(String(it.text).trim()) && findTarget(gm[1] || gm[2]);
        if (tg) {
          // salto no fluxo principal: os caminhos abertos vão direto para o ponto citado
          flush();
          for (const p of pending) gotos.push({ from: p.from, label: p.label, target: tg, text: it.text });
          pending = [];
          continue;
        }
        if (CONTINUE_RE.test(String(it.text).trim())) continue;   // "siga para o próximo passo": não é atividade
        // atividade específica de um método depois da convergência: mantém a ramificação daquele método
        const only = altCtx && secIdx <= altCtx.until ? altCtx.labels.map((l, j) => [l, j]).filter(([l]) => {
          const key = snorm(l).replace(/^(o|a|pelo|pela|por|via)\s+/, '');
          return key.length >= 3 && new RegExp(`(^|\\s)${key.replace(/[-]/g, '.?')}(\\s|$)`).test(snorm(it.text));
        }) : [];
        if (only.length === 1) {
          flush();
          const [l, j] = only[0];
          const tt = altCtx.titles[j] || '';
          const q = tt && wordCount(tt) <= 4 ? `${tt.replace(/[:.]+$/, '')}?` : `Opção ${l.toLowerCase()}?`;
          const d = add('D', esc(q), 'dec', 'decisao');
          connect(d);
          pushAction(it.text); flush();
          const act = pending[0]?.from;
          edges.splice(edges.findIndex((e) => e.from === d && e.to === act), 1);
          edge(d, act, 'Sim');
          pending = [{ from: act, label: '' }, { from: d, label: 'Não' }];
          warnings.push(`"${nodes.get(act).label}" cita "${l}", que só existe no caminho "${tt || l}": a atividade ficou só nesse caminho (decisão "${q}").`);
          continue;
        }
        pushAction(it.text);
        if (prep.doubts.has(it.raw)) {
          // instrução vaga ("talvez", "dependendo da versão"): fica no fluxo, marcada com dúvida — nada é inventado
          flush();
          const id = pending[0]?.from;
          const crit = prep.doubts.get(it.raw);
          if (id && nodes.has(id) && /^P/.test(id)) { const n = nodes.get(id); n.cls = 'duvida'; (n.tips ||= []).push(crit ? `Critério não definido: ${crit}` : 'Critério não definido no documento'); }
        }
        continue;
      }
      if (it.type === 'else' || it.type === 'then') { pushAction(it.text); continue; } // sem decisão antes: vira passo

      flush();
      if (it.type === 'multi') {
        // várias condições sobre o mesmo assunto → um losango com uma saída por caso
        const COP = /^(for|forem|estiver|estiverem|tiver|tiverem|seja|sejam|esteja|estejam|houver|é|são|está|estão)$/i;
        const subj = it.subject.replace(/\s+(for|forem|estiver|estiverem|tiver|tiverem|seja|sejam|esteja|estejam|houver)$/i, '').replace(/^(o|a|os|as)\s+/i, '');
        // faixas de valor ("até R$ 500" / "entre…" / "acima de…") → "Qual o valor da despesa?"
        const rests = it.branches.map((br) => {
          const w = br.question.split(/\s+/); let c = 0;
          const sw = it.subject.split(/\s+/).filter((x) => !COP.test(x));
          while (c < w.length && (sw.some((x) => x.toLowerCase() === w[c].toLowerCase()) || COP.test(w[c]) || /^(o|a|os|as)$/i.test(w[c]))) c++;
          return w.slice(c).join(' ').replace(/^de\s+(?=at[eé](\s|$))/i, '').replace(/[,.;]+$/, '') || br.question;
        });
        const isRange = rests.every((r) => /^(at[eé](?=\s|$)|entre|acima|abaixo|maior|menor|mais de|menos de|superior|inferior|igual|a partir|de\s+r?\$?\s?\d|r\$|\d)/i.test(r));
        const s0 = subj.split(/\s+/).filter((x) => !COP.test(x)).join(' ');
        const dq = isRange ? `Qual o valor ${/a$/i.test(s0.split(' ')[0]) ? 'da' : 'do'} ${s0}?` : `${s0.charAt(0).toUpperCase() + s0.slice(1)}: qual caso?`;
        const d = add('D', esc(dq), 'dec', 'decisao');
        connect(d);
        const after = [];
        for (const [bi, br] of it.branches.entries()) {
          const rest = rests[bi];
          const lbl = (isRange ? rest.split(/\s+/).slice(0, 6) : rest.split(/\s+/).slice(0, 4)).join(' ').replace(/[,.;]+$/, '');
          const L = link(d, branch(br.action, 'P', '', null), lbl);
          if (L.open) after.push(L.pend);
        }
        pending = after;
        continue;
      }
      if (it.type === 'check' && it.before) { pushAction(it.before); flush(); }
      // "Certifique-se/Verifique se X" sem NENHUMA consequência no documento: é um passo de verificação,
      // não uma decisão (não inventa um caminho "Não" de volta para o passo anterior)
      {
        const hasYes = it.type === 'if' ? !!it.action : !!(it.thenText || next?.type === 'then');
        const hasNo = !!(it.elseText || items[k + 1]?.type === 'else' || it.persist);
        if (it.type === 'check' && !hasYes && !hasNo && (!/\?\s*$/.test(it.raw || '') || type === 'raias')) {
          const lbl = checkLabel(it.question);
          if (lbl) {
            if (type === 'raias' && /\?\s*$/.test(it.raw || '')) warnings.push(`"${String(it.raw).trim()}": o documento não diz o que acontece em cada resposta; ficou como verificação (sem caminhos inventados).`);
            run.push({ raw: curRaw, label: esc(lbl), lane }); continue;
          }
        }
        // Funcional: condição sem nenhuma consequência no documento ("Se houver atualização pendente.") não é uma
        // decisão real — nada de caixa "Caminho não descrito"; a ausência fica registrada na análise
        if (type === 'raias' && it.type === 'if' && !hasYes && !hasNo) {
          warnings.push(`"${String(it.raw || it.question).trim()}": condição sem o que fazer em cada caso no documento; não virou decisão (nenhum caminho inventado).`);
          continue;
        }
      }
      const q = question(it.question, it.type === 'if');
      if (genericQ(q)) { pushAction(it.action || it.question); continue; }
      // passo que esta decisão verifica (destino dos retornos "corrigir e tentar de novo")
      const validated = pending.length === 1 && /^[PE]/.test(pending[0].from) ? pending[0].from : lastStep;
      const d = add('D', q, 'dec', 'decisao');
      connect(d);
      const after = [];
      // ---- Sim
      let yesText = it.type === 'if' ? it.action : (it.thenText || '');
      if (!yesText && it.type === 'check' && next?.type === 'then') { yesText = next.text; k++; }
      const Y = yesText ? link(d, branch(yesText, 'P', '', validated), 'Sim') : null;
      // ---- Não
      let noText = it.elseText || '';
      if (!noText && items[k + 1]?.type === 'else') noText = items[++k].text;
      const Z = noText ? link(d, branch(noText, 'E', 'erro', validated, it.persist), 'Não') : null;
      // significado das respostas: numa pergunta negativa ("Internet não funciona?") o Sim é a FALHA
      const sYes = stateOf(it.question);
      const S = sYes === 'falha' ? Z : sYes === 'sucesso' ? Y : null;   // caminho de sucesso
      const F = sYes === 'falha' ? Y : sYes === 'sucesso' ? Z : null;   // caminho de falha
      const nxt = items[k + 1];
      const nxtText = nxt ? String(nxt.text || nxt.question || nxt.raw || '') : '';
      const verifies = nxt && (['check', 'if'].includes(nxt.type) || /^(?:(?:ap[oó]s|depois de|feito isso)[^,]*,\s*)?(teste|testar|verifique|verificar|confira|conferir|confirme|confirmar|cheque|checar|valide|validar)\b/i.test(nxtText));
      const failEnd = (X, why) => { toEndNo(X.end); if (/^P/.test(X.end)) nodes.get(X.end).cls ||= 'erro'; if (why) warnings.push(why); X.open = false; };
      if (F && F.open && F.kind === 'action') {
        const fl = nodes.get(F.end).label;
        const nl = nxt && nxt.type === 'action' ? shortenAction(nxt.text) : '';
        const sl = S && S.end && nodes.has(S.end) ? nodes.get(S.end).label : '';
        const dependsOnF = !!nl && overlap(nl, fl) > overlap(nl, sl);
        const gotoNext = S && S.kind === 'goto' && nxt && S.target.raw && snorm(nxt.raw || '').startsWith(snorm(S.target.raw).slice(0, 25));
        if (S && S.open && !dependsOnF) {
          // os dois resultados descritos: o processo continua pelo SUCESSO; a falha não "vira" sucesso sem o documento dizer
          failEnd(F, nxt ? `O documento não diz o que acontece depois de "${fl}" (resultado negativo de "${q}"): esse caminho termina em "Fim sem conclusão" em vez de seguir para as atividades do caminho de sucesso.` : '');
        } else if (S && !S.open && !dependsOnF && (ESCALATE_RE.test(fl) || gotoNext)) {
          failEnd(F, nxt ? `"${fl}" encerra o procedimento (resultado negativo de "${q}"): não segue para as atividades do outro caminho.` : '');
        } else if (isCorrective(fl) && !verifies && nxt) {
          warnings.push(`Depois de "${fl}", o documento não diz se o problema foi resolvido: o fluxo segue para o próximo passo.`);
        }
      } else if (!S && Z && Z.open && Z.kind === 'action' && yesText) {
        // condição neutra: o próximo passo usa o resultado do ramo Sim e não o do Não → o Não encerra aqui
        const nl = nxt && nxt.type === 'action' ? shortenAction(nxt.text) : '';
        if (nl && overlap(nl, shortenAction(yesText)) > overlap(nl, shortenAction(noText))) {
          failEnd(Z, `"${nl}" depende do ramo Sim de "${q}"; o ramo Não termina em "Fim sem conclusão".`);
        }
      }
      if (Y) { if (Y.open) after.push(Y.pend); } else after.push({ from: d, label: 'Sim' });
      if (Z) { if (Z.open) after.push(Z.pend); } else if (yesText && it.type === 'check') {
        // só o "Sim" tem ação ("Verifique se X. Caso esteja, Y"): Y é opcional — o "Não" segue para o próximo passo
        after.push({ from: d, label: 'Não' });
      } else if (it.type === 'check' || (it.type === 'if' && !it.action && /\?$/.test(it.raw || ''))) {
        // validação sem o que fazer se falhar: volta ao passo verificado para refazê-lo (retorno deduzido e avisado,
        // sem inventar uma ação técnica); sem passo anterior, a falta do caminho fica marcada como dúvida
        if (validated && validated !== d && nodes.has(validated)) {
          edge(d, validated, 'Não');
          warnings.push(`O documento não diz o que fazer se "${q.replace(/\?$/, '')}" falhar: o caminho "Não" volta para "${nodes.get(validated).label}" (refazer o passo).`);
        } else if (type === 'raias') {
          // Funcional: o "Não" segue o fluxo (reconverge) e a ausência fica na análise — sem caixa genérica
          after.push({ from: d, label: 'Não' });
          warnings.push(`O documento não diz o que acontece quando "${q.replace(/\?$/, '')}" não ocorre: o caminho "Não" segue para o próximo passo.`);
        } else {
          const u = add('U', 'Caminho não descrito no documento', 'proc', 'duvida');
          edge(d, u, 'Não');
          warnings.push(`Condição sem o caminho "Não" no documento: "${q}". Foi marcada como dúvida — confirme no documento original.`);
        }
      } else if (it.type === 'if' && !it.action && type === 'raias') {
        after.push({ from: d, label: 'Não' });
        warnings.push(`O documento não diz o que acontece quando "${q.replace(/\?$/, '')}" não ocorre: o caminho "Não" segue para o próximo passo.`);
      } else if (it.type === 'if' && !it.action) {
        // condição sem consequência no documento: indica a dúvida em vez de inventar o caminho
        const u = add('U', 'Caminho não descrito no documento', 'proc', 'duvida');
        edge(d, u, 'Não');
        warnings.push(`Condição sem o caminho "Não" no documento: "${q}". Foi marcada como dúvida — confirme no documento original.`);
      } else after.push({ from: d, label: 'Não' });
      pending = after;
    }
    flush();
    // tipo Decisão com poucas condições no texto: ponto de verificação ao fim de cada etapa (Não → refaz a etapa)
    if (decide && opts.checkpoints && sec.title) {
      const own = [...nodes.keys()].filter((id) => Number(id.replace(/\D+/g, '')) > seqStart && nodes.get(id).shape !== 'note');
      if (own.length >= 2) {
        // "Passo 2 concluído?" / "Etapa 1 concluída?"; seções sem número: "Telefone ok?"
        const num = /^(passo|etapa|fase|parte|step)\s*(\d+)/i.exec(sec.title);
        let q;
        if (num) q = `${num[1].charAt(0).toUpperCase() + num[1].slice(1).toLowerCase()} ${num[2]} ${/^(etapa|fase|parte)$/i.test(num[1]) ? 'concluída' : 'concluído'}?`;
        else {
          const w = sec.title.replace(/[:.]+$/, '').split(/\s+/).filter((x) => !/^(o|a|os|as)$/i.test(x)).slice(0, 3);
          while (w.length > 1 && /^(de|do|da|dos|das|e|com|para|em|no|na)$/i.test(w.at(-1))) w.pop();
          q = `${w.join(' ')} ok?`;
        }
        const d = add('D', q, 'dec', 'decisao');
        connect(d);
        edge(d, own[0], 'Não');
        pending = [{ from: d, label: 'Sim' }];
      }
    }
  };

  const alts = findAlternatives(sections, text);
  hasAlternatives = alts.length > 0;
  // Processo (linear): fluxo contínuo, sem blocos de seção. Demais tipos: cada seção com título vira um bloco
  const useSubgraphs = !linear && sections.some((s) => s.title);
  for (let i = 0; i < sections.length; i++) {
    const group = alts.find(([a]) => a === i);
    if (group) {
      // losango de escolha + um ramo (subgrafo) por alternativa
      const alt = sections.slice(group[0], group[1]);
      const tw = alt.map((s) => words(s.title.replace(/\([^)]*\)/g, '')).map((w) => w.toLowerCase()));
      let common = 0;
      while (tw.every((w) => w[common] && w[common] === tw[0][common])) common++;
      let labels = alt.map((s) => altLabel(s.title, common));
      const subject = words(alt[0].title).slice(0, common).join(' ').toLowerCase().replace(/^\d+(\.\d+)*[.)]?\s*/, '');
      let q = alt.length === 2
        ? `${labels[0]} ou ${lc1(labels[1])}?`
        : `Qual ${subject || 'opção'} usar?`;
      if (group.options) {
        // opções anunciadas: o rótulo de cada caminho é a opção do texto; a pergunta usa a palavra do documento
        // ("Qual método de instalação?"), sem títulos nem números de seção
        const ann = group.options;
        labels = alt.map((sec) => { const o = ann.options.find((x) => sectionMatches(sec, x)) || sec.title; return cap(words(o).slice(0, 3).join(' ')); });
        const vs = ann.verb ? stem4(ann.verb).slice(0, 4) : '';
        const noun = vs ? (String(text).toLowerCase().match(new RegExp(`\\b${ann.verb.slice(0, -2)}(?:a[cç][aã]o|i[cç][aã]o|amento|imento|mento|agem|gem|o)\\b`, 'i')) || [])[0] : '';
        q = alt.length === 2 ? q : `Qual ${ann.word}${noun ? ' de ' + noun : ''}?`;
      }
      currentSg = null;
      const d = add('D', esc(wordCount(q) <= 5 ? q : `Qual ${subject || 'opção'} usar?`), 'dec', 'decisao');
      connect(d);
      const ends = [];
      alt.forEach((sec, j) => {
        currentSg = linear ? null : { id: 'S' + (sgs.length + 1), title: sec.title, lane: laneTitle(sec), ids: [] };
        if (currentSg) sgs.push(currentSg);
        pending = [{ from: d, label: labels[j] }];
        emitSection(sec);
        ends.push(...pending);
      });
      pending = ends;
      i = group[1] - 1;
      // depois da convergência, uma atividade que cita UMA das alternativas ("Retire o disco") só vale para ela
      altCtx = { labels, titles: alt.map((x) => x.title), until: i + 2 };
      continue;
    }
    const sec = sections[i];
    // Funcional: "Dicas", "Observações" → nota; "Solução de problemas" → caminho próprio, só a partir de onde o
    // documento manda ir para ele (não é executado em sequência depois do fim)
    if (type === 'raias' && sec.title && i > 0 && (COMPLEMENT_SECTION.test(sec.title) || TROUBLE_SECTION.test(sec.title))) { complements.push(i); continue; }
    currentSg = useSubgraphs && sec.title ? { id: 'S' + (sgs.length + 1), title: sec.title, lane: laneTitle(sec), ids: [] } : null;
    if (currentSg) sgs.push(currentSg);
    emitSection(sec);
  }
  currentSg = null;
  // procedimentos complementares
  const mainEnd = [...pending];
  const noteParts = [];
  for (const i of complements) {
    const sec = sections[i];
    const referenced = gotos.some((g) => g.target.sec === i + 1);
    if (TROUBLE_SECTION.test(sec.title) && referenced) {
      // caminho de solução de problemas: começa no salto do documento e termina sem conclusão descrita
      pending = [];
      currentSg = useSubgraphs ? { id: 'S' + (sgs.length + 1), title: sec.title, lane: laneTitle(sec), ids: [] } : null;
      if (currentSg) sgs.push(currentSg);
      emitSection(sec);
      currentSg = null;
      for (const p of pending) toEndNo(p.from, p.label);
      if (pending.length) warnings.push(`"${sec.title}": o documento não diz o que acontece depois desses procedimentos; o caminho termina em "Fim sem conclusão".`);
      continue;
    }
    // dicas / observações / problemas não citados: uma nota ao lado do fluxo (procedimento complementar, não etapa)
    const txt = sec.items.map((x) => {
      const t0 = tidy(String(x)).replace(TIP_SRC, '');
      // problema → solução fica com o texto do documento ("Se o boleto vencer, gere um novo boleto")
      if (/^(se|caso|quando)\s/i.test(t0)) return t0.replace(/[.]+$/, '').slice(0, 90);
      const pre = /^É recomendado\b/i.test(t0) ? 'Recomendado: ' : /^(?:você\s+)?(?:também\s+)?pode\b/i.test(t0) ? 'Opcional: ' : '';
      const b = shortenTip(t0.replace(/^É recomendado\s+/i, '').replace(/^(?:você\s+)?(?:também\s+)?pode\s+/i, ''));
      return b ? pre + (pre ? b.charAt(0).toLowerCase() + b.slice(1) : b) : '';
    }).filter(Boolean).slice(0, 4);
    if (txt.length) noteParts.push(`${sec.title}: ${txt.join(' · ')}${sec.items.length > 4 ? ' · …' : ''}`);
    if (fctx) for (const x of sec.items) content.push({ text: String(x).slice(0, 300), category: TROUBLE_SECTION.test(sec.title) ? 'complementar' : (classifySentence(String(x), fctx) === 'opcional' ? 'opcional' : 'recomendação') });
  }
  // uma nota só, com cada seção complementar em uma linha (várias notas no mesmo ponto ficariam sobrepostas)
  pending = mainEnd.length ? mainEnd : pending;
  if (noteParts.length) {
    note(noteParts.join(' ¶ '));
    // a quebra de linha entre as seções é aplicada depois do polimento do texto (que remove marcação)
    const nid = [...nodes.keys()].filter((id) => nodes.get(id).shape === 'note').pop();
    if (nid) nodes.get(nid).label = nodes.get(nid).label.split(/\s*¶\s*/).join('<br/>');
  }
  pending = mainEnd;
  // Decisão de verdade: se o texto quase não tem condições, refaz com pontos de verificação por etapa
  if (decide && !opts.checkpoints && [...nodes.values()].filter((n) => n.shape === 'dec').length < 2 && sections.filter((x) => x.title).length >= 2) {
    return heuristicMermaid(text, title, direction, type, { ...opts, checkpoints: true });
  }
  // saltos "siga para X": a seta vai até o primeiro bloco do ponto citado
  for (const g of gotos) {
    let to = null;
    if (g.target.sec) to = [...nodes.keys()].find((id) => nodes.get(id).sec === g.target.sec && /^[PDE]/.test(id));
    else {
      const key = snorm(g.target.raw).slice(0, 25);
      to = Object.keys(sources).find((id) => nodes.has(id) && /^[PDE]/.test(id) && snorm(sources[id]).startsWith(key));
    }
    if (to && to !== g.from) { edge(g.from, to, g.label); continue; }
    // destino não encontrado: o salto fica como atividade (texto do documento) e segue para o fim
    const keep = curRaw; curRaw = g.text;
    const id = add('P', esc(shortenAction(g.text)) || 'Seguir', 'proc', '', nodes.get(g.from)?.lane);
    curRaw = keep;
    edge(g.from, id, g.label);
    pending.push({ from: id, label: '' });
    warnings.push(`"${g.text}": o ponto do documento citado não foi encontrado; confira a ligação.`);
  }
  nodes.set('FIM', { label: 'Fim', shape: 'term', cls: 'inicioFim' });
  connect('FIM');

  // ------------------------------------------------------------ serialização
  const def = (id) => {
    const n = nodes.get(id);
    if (n.shape === 'dec') return `${id}{"${n.label}"}`;
    if (n.shape === 'term') return `${id}(["${n.label}"])`;
    if (n.shape === 'note') return `${id}("${n.label}")`;
    // entrada/saída de dados (informar, digitar, preencher, registrar, imprimir…) → paralelogramo
    if (IO_RE.test(n.label) && !/^E/.test(id)) {
      const tipsIo = [...new Set(n.tips || [])].filter(Boolean).slice(0, 2);
      return `${id}[/"${n.label}${tipsIo.map((t) => `<br/>(${t})`).join('')}"/]`;
    }
    // observações/dicas do bloco (Processo): até 2 linhas "(…)" em itálico, sem repetir
    const tips = [...new Set(n.tips || [])].filter(Boolean).slice(0, 2);
    return `${id}["${n.label}${tips.map((t) => `<br/>(${t})`).join('')}"]`;
  };
  const edgeLine = (e) => `    ${e.from} ${e.note ? '-.-' : e.dotted ? '-.->' : '-->'}${e.label ? `|${esc(e.label)}|` : ''} ${e.to}`;
  const classLines = () => {
    const out = [
      '    classDef inicioFim fill:#E8F5E9,stroke:#2E7D32,stroke-width:2px,color:#1B5E20',
      '    classDef decisao fill:#FFF8E1,stroke:#F9A825,stroke-width:2px,color:#5D4037',
      '    classDef erro fill:#FFEBEE,stroke:#C62828,stroke-width:1.5px,color:#B71C1C',
    ];
    if ([...nodes.values()].some((n) => n.cls === 'duvida')) out.push('    classDef duvida fill:#FFF8E6,stroke:#C98A00,stroke-width:1.5px,stroke-dasharray:5 3,color:#6B4E00');
    if ([...nodes.values()].some((n) => n.cls === 'nota')) out.push('    classDef nota fill:#FFFDE7,stroke:#9E9E9E,stroke-width:1px,stroke-dasharray:4 3,color:#555555');
    const byCls = {};
    for (const [id, n] of nodes) if (n.cls) (byCls[n.cls] ||= []).push(id);
    for (const [c, ids] of Object.entries(byCls)) out.push(`    class ${ids.join(',')} ${c}`);
    return out;
  };

  if (type === 'raias') {
    const together = parallelSections(nodes, edges, sgs);
    return serializeLanes({ nodes, edges, sgs, title, direction, def, edgeLine, classLines, together });
  }
  const L = [`flowchart ${direction}`];
  const top = [...nodes.keys()].filter((id) => !nodes.get(id).sg && id !== 'INICIO' && id !== 'FIM' && id !== 'FIMN');
  const ends = ['FIMN', 'FIM'].filter((id) => nodes.has(id));
  const filled = sgs.filter((s) => s.ids.length);
  // direção explícita em cada bloco (sem isso o Mermaid alterna a direção dos blocos internos)
  const sgDir = direction === 'LR' || direction === 'RL' ? 'LR' : 'TB';
  const sgBlock = (sg, ind) => {
    L.push(`${ind}subgraph ${sg.id}["${esc(sg.title).slice(0, 60)}"]`);
    L.push(`${ind}    direction ${sgDir}`);
    sg.ids.forEach((id) => L.push(ind + '    ' + def(id)));
    L.push(`${ind}end`);
  };
  if (filled.length === 1) {
    // uma seção: Início é o primeiro e Fim o último elemento DENTRO dela
    const sg = filled[0];
    L.push(`    subgraph ${sg.id}["${esc(sg.title).slice(0, 60)}"]`);
    L.push(`        direction ${sgDir}`);
    ['INICIO', ...top, ...sg.ids, ...ends].forEach((id) => L.push('        ' + def(id)));
    L.push('    end');
  } else if (filled.length > 1) {
    // várias seções: um bloco principal (título do documento) contém Início, as seções e o Fim
    L.push(`    subgraph PRINCIPAL["${esc(title || 'Processo').slice(0, 70)}"]`);
    L.push(`        direction ${sgDir}`);
    ['INICIO', ...top].forEach((id) => L.push('        ' + def(id)));
    filled.forEach((sg) => sgBlock(sg, '        '));
    ends.forEach((id) => L.push('        ' + def(id)));
    L.push('    end');
  } else {
    ['INICIO', ...top, ...ends].forEach((id) => L.push('    ' + def(id)));
  }
  L.push('');
  for (const e of edges) L.push(edgeLine(e));
  L.push('', ...classLines());
  return (linear ? '%% tipo: processo\n' : '%% tipo: decisao\n') + L.join('\n') + '\n';
}

/** Junta passos seguidos com o mesmo verbo enquanto couber em 5 palavras (mesmo responsável) */
/** Texto da observação: frase de ação vira infinitivo (até 7 palavras); frase descritiva fica inteira até a 1ª vírgula */
function shortenTip(t) {
  const s = String(t).replace(/[.;!]+\s*$/, '').trim();
  // frase curta de ação: mantém inteira (as teclas/valores são o que importa), só com o verbo no infinitivo
  const w0 = s.split(/\s+/);
  const inf = w0.length <= 12 && leadVerb(s) ? toInfinitive(w0[0].toLowerCase(), { strict: true }) || toInfinitive(w0[0].toLowerCase()) : null;
  if (inf) return polishLabel([inf, ...w0.slice(1)].join(' ').replace(/\s+(o|a|os|as)\s+(?=\S)/gi, ' '), 'action');
  if (leadVerb(s) || /^(n[aã]o|nunca|jamais)\s/i.test(s)) return shortenAction(s, 7);
  const first = s.split(/[,;:(]\s*/)[0].trim();
  const w = first.split(/\s+/);
  // nunca corta no meio: até 14 palavras fica inteira; acima disso, só se houver um ponto natural de corte (" e ", " mas ")
  if (w.length <= 14) return first;
  const cut = first.split(/\s+(?:e|mas|porém|pois|porque)\s+/)[0];
  return cut.split(/\s+/).length <= 14 ? cut : '';
}

function mergeSameVerb(run) {
  const out = [];
  for (const r of run) {
    const prev = out[out.length - 1];
    const [v, ...obj] = r.label.split(' ');
    if (prev && !r.tip && !prev.tip && prev.lane === r.lane && prev.verb === v && obj.length && obj.length <= 2) {
      const objs = [...prev.objs, obj.join(' ')];
      const label = `${v} ${objs.length === 2 ? objs.join(' e ') : objs.slice(0, -1).join(', ') + ' e ' + objs.at(-1)}`;
      if (label.split(' ').length <= 6) { Object.assign(prev, { label, objs }); continue; }
    }
    out.push({ ...r, verb: v, objs: [obj.join(' ')] });
  }
  return out.map(({ label, lane, tip, tips, raw }) => ({ label, lane, tip, tips, raw }));
}

/** "os cabos estão conectados" → "Conferir cabos conectados" (passo de verificação no fluxo linear) */
function limitCheck(q) {
  const w = String(q).split(/\s+/).filter(Boolean);
  if (w[0]) w[0] = w[0].charAt(0).toLowerCase() + w[0].slice(1);
  const body = w.length > 3 ? w.filter((x) => !/^(est[aá]|est[aã]o|foi|foram|ficou|ficaram)$/i.test(x)) : w;
  return ['Verificar se', ...body].slice(0, 4).join(' ').split(' ').slice(0, 5).join(' ');
}

/**
 * Fluxograma Funcional (swimlane): um subgrafo por raia (responsável), na ordem em que aparecem.
 * Sem responsáveis no texto, as raias são as seções do documento.
 * O desenho final das raias (colunas/linhas) é feito no navegador (public/swimlane.mjs).
 */
/** Nome da raia de uma seção: a etapa principal (Passo N) quando houver; dicas e subseções entram nela */
function laneTitle(sec) {
  if (sec.major) return sec.major;
  return sec.title;
}

/**
 * Funcional: preparos paralelos ("Preparo da massa" / "Preparo da cobertura", "Massa" / "Recheio") não são uma fila.
 * Cada preparo nasce na sua raia logo no começo (mesma origem do 1º preparo) e se junta ao fluxo no passo que usa
 * o seu resultado ("Espalhar cobertura") ou, se nenhum citar, no 1º passo depois do grupo.
 */
const PREP_WORD = /^(preparo|prepara[cç][aã]o|montagem|confec[cç][aã]o|produ[cç][aã]o|fabrica[cç][aã]o|para)$/i;
const COMPONENT = /^(massa|recheio|cobertura|calda|molho|creme|tempero|marinada|guarni[cç][aã]o|base|farofa|glac[eê])$/i;
function parallelSections(nodes, edges, sgs) {
  const groups = [];
  const order = [...nodes.keys()];
  const head = (t) => String(t || '').trim().split(/\s+/)[0].toLowerCase();
  const key = (t) => String(t || '').trim().split(/\s+/).filter((w) => w.length > 3).pop()?.toLowerCase() || '';
  const isPar = (a, b) => a.title && b.title && ((PREP_WORD.test(head(a.title)) && head(a.title) === head(b.title))
    || (COMPONENT.test(key(a.title)) && COMPONENT.test(key(b.title)) && key(a.title) !== key(b.title)));
  for (let i = 0; i < sgs.length - 1; i++) {
    let j = i;
    while (j + 1 < sgs.length && isPar(sgs[j], sgs[j + 1]) && sgs[j + 1].ids.length) j++;
    if (j === i) continue;
    const group = sgs.slice(i, j + 1);
    const inGroup = new Set(group.flatMap((g) => g.ids));
    const firstOf = (g) => g.ids.find((id) => nodes.get(id)?.shape !== 'term') || g.ids[0];
    const origins = edges.filter((e) => e.to === firstOf(group[0]) && !inGroup.has(e.from)).map((e) => e.from);
    const exitEdges = edges.filter((e) => inGroup.has(e.from) && !inGroup.has(e.to));
    const next = exitEdges[0]?.to;
    if (!origins.length || !next) { i = j; continue; }
    const lastIdx = Math.max(...group.flatMap((g) => g.ids.map((id) => order.indexOf(id))));
    const later = order.slice(lastIdx + 1).filter((id) => /^P|^E/.test(id));
    group.forEach((g, k) => {
      const gi = new Set(g.ids);
      if (k > 0) {
        // corta a fila "fim do preparo anterior → começo deste" e liga este preparo à mesma origem do 1º
        const prevIds = new Set(group[k - 1].ids);
        for (let x = edges.length - 1; x >= 0; x--) if (prevIds.has(edges[x].from) && edges[x].to === firstOf(g)) edges.splice(x, 1);
        origins.forEach((o) => edges.push({ from: o, to: firstOf(g), label: '', dotted: false }));
      }
      // fim do preparo: vai ao passo que usa o seu resultado, senão ao 1º passo depois do grupo
      const kw = key(g.title);
      const user = later.find((id) => kw && new RegExp('\\b' + kw.slice(0, Math.max(4, kw.length - 1)), 'i').test(nodes.get(id).label));
      const target = user || next;
      const outs = edges.filter((e) => gi.has(e.from) && !gi.has(e.to) && (k === group.length - 1 ? !inGroup.has(e.to) || true : true));
      const lastNode = g.ids.filter((id) => nodes.get(id)?.shape !== 'term').filter((id) => !edges.some((e) => e.from === id && gi.has(e.to))).pop();
      for (const e of outs) edges.splice(edges.indexOf(e), 1);
      if (lastNode && !edges.some((e) => e.from === lastNode && e.to === target)) edges.push({ from: lastNode, to: target, label: '', dotted: false });
    });
    groups.push(group);
    i = j;
  }
  return groups;
}

function serializeLanes({ nodes, edges, sgs, title, direction, def, edgeLine, classLines, together = [] }) {
  const ids = [...nodes.keys()];
  // ---- RAIAS = RESPONSÁVEIS (lib/functional.js decidiu quem executa cada atividade). Nunca etapas/títulos.
  const L = new Map(ids.map((id) => [id, nodes.get(id).lane || '']));
  // atividades sem responsável explícito herdam o do vizinho (o seguinte para as iniciais, o anterior para as demais)
  const succ = (id) => edges.filter((e) => e.from === id && !e.note).map((e) => e.to);
  const pred = (id) => edges.filter((e) => e.to === id && !e.note).map((e) => e.from);
  for (let pass = 0; pass < 4; pass++) {
    for (const id of ids) {
      if (L.get(id)) continue;
      const preds = id === 'FIM' || id === 'FIMN' ? pred(id).sort((a, b) => ids.indexOf(b) - ids.indexOf(a)) : pred(id);
      const near = [...(id === 'INICIO' ? succ(id) : preds), ...(id === 'INICIO' ? [] : succ(id))].map((x) => L.get(x)).find(Boolean);
      if (near) L.set(id, near);
    }
  }
  // documento sem NENHUM responsável identificável: uma raia genérica, sem inventar setores (a Análise avisa)
  const first = [...L.values()].find(Boolean) || UNKNOWN;
  for (const id of ids) if (!L.get(id)) L.set(id, first);
  for (const e of edges) if (e.note) L.set(e.to, L.get(e.from));

  let lanes = [];
  for (const id of ids) { const l = L.get(id); if (!lanes.includes(l)) lanes.push(l); }
  // ordem das raias: a de quem começa fica à esquerda; as outras na ordem que encurta as passagens entre raias
  if (lanes.length >= 3 && lanes.length <= 7) {
    const flow = edges.filter((e) => !e.note && L.get(e.from) !== L.get(e.to));
    const cost = (ord) => flow.reduce((c, e) => c + Math.abs(ord.indexOf(L.get(e.from)) - ord.indexOf(L.get(e.to))), 0)
      + ord.reduce((c, l, i) => c + Math.abs(i - lanes.indexOf(l)) * 0.01, 0);
    const perms = (arr) => (arr.length <= 1 ? [arr] : arr.flatMap((x, i) => perms([...arr.slice(0, i), ...arr.slice(i + 1)]).map((p) => [x, ...p])));
    let best = lanes, bestCost = cost(lanes);
    for (const p of perms(lanes.slice(1))) { const ord = [lanes[0], ...p]; const c = cost(ord); if (c < bestCost - 1e-9) { best = ord; bestCost = c; } }
    lanes = best;
  }

  // ---- ETAPAS = agrupamento SECUNDÁRIO (faixas horizontais que atravessam as raias), não substituem as raias
  const titled = sgs.filter((s) => s.ids.length && s.title && !s.role);   // título que é responsável não vira etapa
  const stageOf = new Map();
  if (titled.length >= 2) {
    const nameOf = new Map(titled.map((sg) => [sg, sg.lane || sg.title]));
    const firstOf = (sg) => sg.ids.find((id) => nodes.get(id)?.shape !== 'term') || sg.ids[0];
    const alt = [];
    for (const [d, n] of nodes) {
      if (n.shape !== 'dec') continue;
      const targets = new Set(edges.filter((e) => e.from === d).map((e) => e.to));
      const grp = titled.filter((sg) => targets.has(firstOf(sg)) && !sg.ids.includes(d));
      if (grp.length >= 2) alt.push(grp);
    }
    // etapas paralelas ou alternativas acontecem lado a lado: ficam na mesma faixa
    for (const grp of [...together, ...alt]) {
      const names = [...new Set(grp.map((sg) => nameOf.get(sg)).filter(Boolean))];
      if (names.length < 2) continue;
      const clean = names.map((x) => x.replace(/\s*\([^)]*\)/g, '').trim());
      const head = clean[0].split(/\s+/)[0];
      // "Método 1: pelo site" / "Método 2: pelo aplicativo" → "Método: pelo site · pelo aplicativo" (sem os números)
      const rest = clean.map((x) => x.split(/\s+/).slice(1).join(' ').replace(/^(?:\d+|[a-z])\s*[:.)\-–]\s*/i, ''));
      const joined = clean.every((x) => x.split(/\s+/)[0].toLowerCase() === head.toLowerCase() && x.split(/\s+/).length > 1)
        ? (rest.every((r) => /^(de|do|da|dos|das|por|pelo|pela|com|via|no|na)\s/i.test(r)) ? `${head} ${rest.join(' · ')}` : `${head}: ${rest.join(' · ')}`)
        : clean.join(' · ');
      for (const [sg, nm] of nameOf) if (names.includes(nm)) nameOf.set(sg, joined);
    }
    for (const sg of titled) for (const id of sg.ids) stageOf.set(id, nameOf.get(sg));
    const firstTitled = ids.findIndex((id) => stageOf.has(id));
    ids.slice(0, Math.max(0, firstTitled)).forEach((id) => { if (id !== 'INICIO' && !stageOf.has(id)) stageOf.set(id, 'Etapa inicial'); });
    for (let pass = 0; pass < 3; pass++) for (const id of ids) {
      if (stageOf.has(id) || nodes.get(id).shape === 'term') continue;
      const near = [...pred(id), ...succ(id)].map((x) => stageOf.get(x)).find(Boolean);
      if (near) stageOf.set(id, near);
    }
  }
  const stageNames = [...new Set(ids.map((id) => stageOf.get(id)).filter(Boolean))];

  const order = (id) => (id === 'INICIO' ? -1 : id === 'FIM' || id === 'FIMN' ? 1e9 : ids.indexOf(id));
  const sgDir = direction === 'LR' ? 'LR' : 'TB';
  const out = ['%% tipo: raias'];
  if (stageNames.length >= 2) {
    for (const st of stageNames) out.push(`%% etapa: ${st.replace(/::/g, ':').slice(0, 120)} :: ${ids.filter((id) => stageOf.get(id) === st).join(' ')}`);
  }
  out.push(`flowchart ${direction}`);
  lanes.forEach((ln, i) => {
    out.push(`    subgraph R${i + 1}["${esc(ln).slice(0, 60)}"]`, `        direction ${sgDir}`);
    ids.filter((id) => L.get(id) === ln).sort((a, b) => order(a) - order(b)).forEach((id) => out.push('        ' + def(id)));
    out.push('    end');
  });
  out.push('');
  for (const e of edges) out.push(edgeLine(e));
  out.push('', ...classLines());
  return out.join('\n') + '\n';
}

module.exports = { heuristicMermaid, parseDocument, TYPES };
