'use strict';
/**
 * Textos curtos do Funcional (no máximo 5 palavras), reduzidos pelo SIGNIFICADO e não cortando na 5ª palavra:
 *   "Realizar o preenchimento completo dos dados solicitados" → "Preencher dados solicitados"
 *   "Efetuar a conferência das informações cadastradas"      → "Conferir informações cadastradas"
 *   "Selecionar uma das opções apresentadas pelo sistema"    → "Selecionar opção disponível"
 *   "Verificar se luz do roteador está acesa"                 → "Verificar luz do roteador acesa"
 * Atividade começa com verbo no infinitivo; perguntas ficam com "?"; nenhuma palavra é cortada no meio.
 */
const MAX = 5;
const { toInfinitive, ROLE, fixCaps } = require('./shorten');

// substantivo de ação → verbo (o resto sai por regra: -ação → -ar, -agem → -ar, -amento → -ar, -ência → -ir, -ição → -ir)
const NOUN_VERB = {
  preenchimento: 'preencher', recebimento: 'receber', atendimento: 'atender', cumprimento: 'cumprir', seguimento: 'seguir',
  conferência: 'conferir', análise: 'analisar', cadastro: 'cadastrar', envio: 'enviar', registro: 'registrar', compra: 'comprar',
  venda: 'vender', entrega: 'entregar', consulta: 'consultar', escolha: 'escolher', revisão: 'revisar', devolução: 'devolver',
  abertura: 'abrir', leitura: 'ler', assinatura: 'assinar', impressão: 'imprimir', emissão: 'emitir', conclusão: 'concluir',
  inclusão: 'incluir', exclusão: 'excluir', inspeção: 'inspecionar', admissão: 'admitir', demissão: 'demitir', inscrição: 'inscrever',
  descrição: 'descrever', requisição: 'requisitar', solução: 'solucionar', limpeza: 'limpar', troca: 'trocar', busca: 'buscar',
  pesquisa: 'pesquisar', reserva: 'reservar', confirmação: 'confirmar', retirada: 'retirar', saída: 'sair', chegada: 'chegar',
  correção: 'corrigir', resposta: 'responder', reunião: 'reunir', escrita: 'escrever', transmissão: 'transmitir', permissão: 'permitir',
  apresentação: 'apresentar', avaliação: 'avaliar', manutenção: 'manter', obtenção: 'obter', produção: 'produzir', redução: 'reduzir',
};
const nounToVerb = (w) => {
  const l = w.toLowerCase();
  if (NOUN_VERB[l]) return NOUN_VERB[l];
  if (/ações$|ação$/.test(l)) return l.replace(/aç(ão|ões)$/, 'ar');
  if (/ição$/.test(l)) return l.replace(/ição$/, 'ir');
  if (/agem$/.test(l) && l.length > 6) return l.replace(/agem$/, 'ar');
  if (/amento$/.test(l)) return l.replace(/amento$/, 'ar');
  if (/imento$/.test(l)) return l.replace(/imento$/, 'er');
  if (/ência$/.test(l)) return l.replace(/ência$/, 'ir');
  return '';
};

const ART = /^(o|a|os|as|um|uma|uns|umas)$/i;
const FILLER = /^(completo|completa|completos|completas|completamente|devidamente|corretamente|cuidadosamente|adequadamente|efetivamente|totalmente|integralmente|necessári[oa]s?|respectiv[oa]s?|mesm[oa]s?|referid[oa]s?|seguinte|seguintes|todo|toda|todos|todas)$/i;
const PREP = /^(de|do|da|dos|das|em|no|na|nos|nas|para|pelo|pela|pelos|pelas|com|por|ao|aos|à|às|sobre|até|entre|via)$/i;
const CONTAINER = /^(sistema|portal|plataforma|aplicativo|app|site|página|tela|menu|módulo|ferramenta|formulário|campo|seção|aba)$/i;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const count = (s) => s.split(/\s+/).filter(Boolean).length;

function compactAction(label) {
  let t = fixCaps(String(label || '').replace(/\s+/g, ' ').trim());   // MAIÚSCULAS de ênfase (também nos rótulos da IA)
  if (!t) return t;
  // "Realizar/Efetuar/Fazer/Executar o preenchimento (completo) dos dados" → "Preencher dados"
  t = t.replace(/^(realizar|efetuar|fazer|executar|proceder\s+(?:com|à|ao)|promover)\s+(?:o|a|os|as)?\s*([a-zà-ú]+)((?:\s+(?:completo|completa|completos|completas|total|integral|devid[oa]|corret[oa]))*)(\s+(?:de|do|da|dos|das)(?=\s))?\s*/i, (all, v, noun, adj, de) => {
    const verb = nounToVerb(noun);
    return verb ? cap(verb) + ' ' : all;
  });
  // "Verificar se luz do roteador está acesa" → "Verificar luz do roteador acesa" (só quando passa do limite)
  if (count(t) > MAX) t = t.replace(/^(verificar|conferir|confirmar|checar|validar)\s+se\s+(.+?)\s+(?:está|estão|é|são|foi|foram)\s+(.+)$/i, (a, v, sub, st) => {
    const full = `${cap(v.toLowerCase())} ${sub} ${st}`;
    // ainda longo: o ESTADO verificado é o que importa ("Verificar se console está em Modo de Repouso" → "Verificar Modo de Repouso")
    const state = st.replace(/^(em|no|na|com|sem)\s+(o|a|os|as\s+)?/i, '');
    return count(full) > MAX && count(state) >= 2 && count(state) <= MAX - 1 ? `${cap(v.toLowerCase())} ${state}` : full;
  });
  // "uma das opções apresentadas pelo sistema" → "opção disponível"
  t = t.replace(/\b(?:uma|um)\s+(?:das|dos)\s+([a-zà-ú]+?)(?:ões|ãos|ães|s)\s+(?:apresentad[oa]s|exibid[oa]s|listad[oa]s|disponíveis|disponibilizad[oa]s|mostrad[oa]s)(?:\s+(?:pelo|pela|no|na)\s+[a-zà-ú]+)?/i, (a, base) => `${base}${/ç$/.test(base) ? 'ão' : /[^aeiou]$/i.test(base) ? 'ão' : ''} disponível`.replace(/opçã?o?ão/, 'opção'));
  t = t.replace(/\b(?:uma|um)\s+(?:das|dos)\s+/i, '');
  let w = t.split(' ');
  // artigos e palavras de enchimento (depois do verbo)
  // ("Começar a jogar", "Voltar a responder": o "a" antes do infinitivo fica)
  w = w.filter((x, i) => i === 0 || !(ART.test(x) && !(/^a$/i.test(x) && /^(começ|comec|volt|pass|aprend|continu|torn|cheg)/i.test(w[i - 1] || '') && /(ar|er|ir)$/i.test(w[i + 1] || ''))));
  // enchimento ("devidamente", "completo") só sai quando o texto passa do limite, e nunca quando é o ESTADO
  // verificado ("Verificar documentos completos": "completos" é o que se verifica)
  if (w.length > MAX) w = w.filter((x, i) => i === 0 || !FILLER.test(x) || i === w.length - 1 || /^(e|ou)$/i.test(w[i + 1] || '') || /^(está|estão|é|são|esteja|estejam)$/i.test(w[i - 1] || ''));
  // ainda longo: tira o "sistema de"/"portal de" quando vem um termo mais específico depois
  for (let i = 1; count(w.join(' ')) > MAX && i < w.length - 2; i++) {
    if (PREP.test(w[i]) && CONTAINER.test(w[i + 1]) && /^(de|do|da)$/i.test(w[i + 2] || '')) { w.splice(i + 1, 2); i--; }
  }
  // ainda longo: tira o complemento inteiro do fim (antes de "em/no/para/com/por/ou…"), nunca corta no meio de um
  // nome composto ("ambiente de teste", "código de barras": o "de" liga as palavras)
  // ainda longo: antes de cortar uma enumeração ("usuário e senha"), tira o complemento do FIM ("de acesso") —
  // "Informar usuário e senha de acesso" → "Informar usuário e senha" (e não "Informar usuário")
  if (w.length > MAX && w.slice(1, -2).some((x) => /^(e|ou)$/i.test(x))) {
    const tail = w.length - 2;
    // ("data de nascimento", "número de série", "código de barras": o nome não existe sem o complemento)
    const HEAD = /^(data|datas|número|numero|números|nome|nomes|código|codigo|códigos|tipo|tipos|forma|formas|valor|valores|local|hora|horário|prazo|motivo|ordem|modelo|centro|meio|meios|grau|nível|ponto|taxa)$/i;
    if (/^(de|do|da|dos|das)$/i.test(w[tail]) && !/^(e|ou)$/i.test(w[tail - 1] || '') && !HEAD.test(w[tail - 1] || '') && w.length - 2 <= MAX) w = w.slice(0, tail);
  }
  if (w.length > MAX) {
    const BREAK = /^(em|no|na|nos|nas|para|pelo|pela|pelos|pelas|com|por|ao|aos|à|às|sobre|até|via|ou|e|após|antes|durante|conforme)$/i;
    let cut = -1;
    for (let i = Math.min(w.length - 1, MAX); i >= 2; i--) if (BREAK.test(w[i]) && i <= MAX) { cut = i; break; }
    if (cut < 0) { cut = MAX; while (cut > 2 && (PREP.test(w[cut - 1]) || ART.test(w[cut - 1]))) cut--; }
    w = w.slice(0, cut);
    // particípio solto no fim ("Copiar código Pix exibido") sai junto
    while (w.length > 2 && ((/^[a-zà-ú]{4,}(ad|id)[oa]s?$/i.test(w[w.length - 1]) && !/^(e|ou)$/i.test(w[w.length - 2])) || PREP.test(w[w.length - 1]) || ART.test(w[w.length - 1]) || /^(e|ou)$/i.test(w[w.length - 1]))) w.pop();
  }
  t = w.join(' ').trim();
  return cap(t);
}

// evento do sistema "Download inicia em paralelo" → "Iniciar download em paralelo" (atividade com verbo no infinitivo)
function eventToAction(label) {
  const m = /^([A-ZÀ-Ú][a-zà-ú]+)\s+([a-zà-ú]+)(\s.*)?$/.exec(String(label || '').trim());
  if (!m || /(ar|er|ir|ôr|or)$/i.test(m[1])) return label;
  const inf = toInfinitive(m[2], { strict: true }) || (/^[a-zà-ú]{4,}(a|e)$/.test(m[2]) ? toInfinitive(m[2]) : '');
  if (!inf || inf === m[2] || /^(é|está|são|estão|fica|ficam)$/i.test(m[2])) return label;
  const rest = (m[3] || '').trim();
  // quem faz é o sujeito (um papel, um sistema, ou há objeto depois do verbo: "Console inicia instalação") → sai,
  // a raia já diz quem é; senão o sujeito é o objeto ("Download inicia em paralelo" → "Iniciar download em paralelo")
  const actor = ROLE.test(m[1]) || /^(sistema|console|aplicativo|app|portal|site|plataforma|computador|servidor|impressora|equipamento|dispositivo)$/i.test(m[1])
    || (rest && !/^(em|no|na|nos|nas|para|por|pelo|pela|com|ao|à|automaticamente|imediatamente|novamente|em\s)/i.test(rest));
  return actor ? `${cap(inf)}${rest ? ' ' + rest : ''}` : `${cap(inf)} ${m[1].toLowerCase()}${rest ? ' ' + rest : ''}`;
}

function compactQuestion(label) {
  let t = fixCaps(String(label || '').replace(/\s+/g, ' ').trim().replace(/\?+$/, ''));
  if (count(t) <= MAX) return t + '?';
  let w = t.split(' ').filter((x) => !ART.test(x));
  const COP = /^(está|estão|é|são|esteja|estejam|foi|foram|tem|têm|há)$/i;
  if (w.length > MAX) w = w.filter((x, i) => i === 0 || !FILLER.test(x) || COP.test(w[i - 1] || '') || /^(e|ou)$/i.test(w[i + 1] || ''));
  if (w.length > MAX) {
    let cut = MAX;
    while (cut > 2 && (PREP.test(w[cut - 1]) || /^(e|ou)$/i.test(w[cut - 1]) || COP.test(w[cut - 1]))) cut--;
    w = w.slice(0, cut);
  }
  return cap(w.join(' ')) + '?';
}

/**
 * Verificação SEM bifurcação vira ação clara, sem "se" (condição não fica dentro de retângulo):
 *   "Verificar se os dados estão corretos"   → "Conferir dados"          (estado de conferência: correto, completo…)
 *   "Validar se o usuário é autorizado"      → "Confirmar autorização"   (estado que vira substantivo)
 *   "Verificar se o cabo está conectado"     → "Confirmar cabo conectado"
 *   "Verificar se é o titular da conta"      → "Confirmar titularidade da conta"
 * Regras gerais de português (sufixos), nada de palavras de um documento.
 */
const EVALUATIVE = /^(corret|cert|v[aá]lid|complet|preenchid|leg[ií]ve|adequad|atualizad|consistent|exat|ok$|conforme$|integr|[ií]ntegr)/i;
const NOUN_OF = { autorizado: 'autorização', aprovado: 'aprovação', validado: 'validação', habilitado: 'habilitação', liberado: 'liberação', cadastrado: 'cadastro', registrado: 'registro', assinado: 'assinatura', pago: 'pagamento', conectado: 'conexão', confirmado: 'confirmação', ativado: 'ativação', instalado: 'instalação', vinculado: 'vínculo', elegível: 'elegibilidade', apto: 'aptidão', maior: 'maioridade' };
function stateNoun(adj) {
  const a = String(adj).toLowerCase().replace(/(as|os|a)$/, (m) => (m === 'a' ? 'o' : m === 'as' ? 'o' : 'o')).replace(/os$/, 'o');
  const base = String(adj).toLowerCase();
  const key = base.replace(/(a|os|as)$/, 'o');
  if (NOUN_OF[key] || NOUN_OF[base]) return NOUN_OF[key] || NOUN_OF[base];
  if (/vel$/.test(base)) return base.replace(/ável$/, 'abilidade').replace(/ível$/, 'ibilidade');
  if (/^[a-zà-ú]{4,}ar$/.test(base)) return base + 'idade';                 // titular → titularidade, regular → regularidade
  return a && '';
}
function checkActivity(label) {
  const m = /^(verificar|validar|conferir|confirmar|checar|certificar-se\s+de)\s+(?:se|que)\s+(.+)$/i.exec(String(label || '').trim());
  if (!m) return '';
  let rest = m[2].replace(/[?.]$/, '');
  rest = ' ' + rest;
  const art = (/^\s*(o|a|os|as)\s+/i.exec(rest) || [])[1] || '';
  const c = /^\s*(?:(?:o|a|os|as|seu|sua|seus|suas)\s+)?(.*?)(?:^|\s)(?:está|estão|esteja|estejam|é|são|seja|sejam|foi|foram|ficou|fica|tem|têm|possui|possuem)\s+(?:o\s+|a\s+|os\s+|as\s+|um\s+|uma\s+)?(.+)$/i.exec(rest);
  if (!c) return '';
  const subj = c[1].trim(), states = c[2].split(/\s+e\s+/);
  const first = states[0].split(/\s+/), adj = first[0], tail = first.slice(1).join(' ');
  const PERSON = ROLE.test(subj) || /^(voc[eê]|ele|ela|usu[aá]ri[oa]|cliente|solicitante|titular|colaborador|candidat[oa]|aluno|paciente)$/i.test(subj);
  let out;
  if (/^(em|no|na|nos|nas|com|sem|dentro|fora|ligad[oa]|desligad[oa])$/i.test(adj) && /^(em|no|na|nos|nas|com|sem)$/i.test(adj)) {
    out = `Confirmar ${tail}`;                                                       // "está em Modo de Repouso" → "Confirmar Modo de Repouso"
  } else if (/^[a-zà-ú]{3,}ando$/i.test(adj) && subj) {
    // gerúndio: "o projetor está funcionando" → "Conferir funcionamento do projetor"
    // sem artigo no rótulo: gênero pela terminação (projetor/sistema → do; impressora/conexão → da)
    const head = subj.split(/\s+/)[0].toLowerCase();
    const g = art ? art.toLowerCase() : /(a|ção|são|dade|gem|ice|ade)$/.test(head) && !/(ema|ama|dia|eta)$/.test(head) ? 'a' : /s$/.test(head) ? (/(as|ões|ns)$/.test(head) ? 'as' : 'os') : 'o';
    const de = { o: 'do', a: 'da', os: 'dos', as: 'das' }[g];
    out = `Conferir ${adj.toLowerCase().replace(/ando$/, 'amento')} ${de} ${subj}`;
  } else if (EVALUATIVE.test(adj) && subj) {
    out = `Conferir ${subj}`;                                                        // "Conferir dados"
    const extra = states.slice(1).map((x) => stateNoun(x.split(/\s+/)[0])).filter(Boolean);
    if (extra.length) out += ' e ' + extra.join(' e ');                               // "Conferir nota e assinatura"
  } else {
    const noun = stateNoun(adj);
    const t2 = noun === 'maioridade' ? tail.replace(/^de\s+idade\b\s*/i, '') : tail;
    if (noun && (!subj || PERSON)) out = `Confirmar ${noun}${t2 ? ' ' + t2 : ''}`;   // "Confirmar autorização", "…titularidade da conta"
    else out = `Confirmar ${subj ? subj + ' ' : ''}${adj}${tail ? ' ' + tail : ''}`;     // "Confirmar cabo conectado"
  }
  return compactAction(out.replace(/\s+/g, ' '));
}

/**
 * Paralelogramo = ENTRADA ou SAÍDA explícita de dados (um arquivo/documento que entra ou sai do processo):
 * "Receber documentos", "Importar planilha", "Anexar comprovante", "Gerar relatório", "Emitir nota fiscal".
 * Tarefas do participante ("Digitar nome", "Preencher formulário", "Selecionar opção") são retângulos.
 */
const IO_EXPLICIT = /^(receber|importar|carregar|anexar|fazer\s+upload|subir|exportar|gerar|emitir|imprimir|baixar|fazer\s+download|digitalizar|escanear)\b.*\b(arquivos?|documentos?|dados|relat[oó]rios?|planilhas?|comprovantes?|notas?\s+fisca(?:l|is)|boletos?|certificados?|protocolos?|recibos?|declara[cç](?:[aã]o|[oõ]es)|contratos?|faturas?|extratos?|guias?|laudos?|pdfs?|xml|csv|backups?|anexos?|fotos?|imagens?|digitaliza[cç][aã]o)\b/i;

module.exports = { IO_EXPLICIT, checkActivity, compactAction, compactQuestion, eventToAction, nounToVerb, MAX };
