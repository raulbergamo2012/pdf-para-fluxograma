/* Testes de regressão do Fluxograma Funcional (v4.0.8): os 12 casos pedidos + a validação antes de desenhar.
 * Cada documento é curto e genérico (nenhum é cópia de um PDF real): o que se testa é a REGRA, não o exemplo.
 *   node tests/regressao.js          (também roda em: npm test)
 */
const assert = require('assert');
const { heuristicMermaid } = require('../lib/heuristic');
const { finalize } = require('../lib/pipeline');
const { fromMermaid } = require('../lib/model');
const { stripMeta } = require('../lib/docclean');
const { preRender, evaluate } = require('../lib/prerender');

/** gera o Funcional como o servidor (modo Regras): limpeza de metadados → heurística → finalize */
function gen(raw, title = 'Documento') {
  const text = stripMeta(raw).text;
  const report = {};
  const code = heuristicMermaid(text, title, 'TD', 'raias', { report });
  const fin = finalize(code, { text, type: 'raias', interpreted: !!report.warnings.length, content: report.content, sources: report.sources, observations: report.observations, notes: report.warnings, removed: stripMeta(raw).removed });
  const m = fromMermaid(fin.code);
  const nodes = [...m.nodes.values()];
  const by = (re) => nodes.find((n) => re.test(n.label));
  const outs = (n) => m.edges.filter((e) => e.from === n?.id);
  const reaches = (a, b) => { const seen = new Set([a.id]), st = [a.id]; while (st.length) { const id = st.pop(); if (id === b.id) return true; for (const e of m.edges) if (e.from === id && !seen.has(e.to)) { seen.add(e.to); st.push(e.to); } } return false; };
  return { code: fin.code, issues: [...report.warnings.map((m) => ({ level: 'interpretação', message: m })), ...fin.issues], m, nodes, by, outs, reaches, functional: fin.functional, end: nodes.find((n) => n.type === 'end') };
}
/** regras que valem para TODO resultado */
function universal(r) {
  const pre = r.functional?.prerender || [];
  assert.strictEqual(pre.length, 20, 'validação antes de desenhar com 20 critérios');
  const bad = pre.filter((c) => !c.ok && c.id !== 11);
  assert(!bad.length, 'critérios reprovados: ' + bad.map((c) => `${c.id} ${c.detail}`).join(' | '));
  // cobertura: toda instrução do documento está no fluxo, na análise com motivo, ou foi descartada com motivo
  const miss = (r.functional.coverage?.items || []).filter((i) => i.where === 'ausente');
  assert(!miss.length && !pre.find((c) => c.id === 19).registered, 'instruções fora do fluxo sem motivo: ' + miss.map((i) => i.text).join(' | '));
  // nenhuma escolha "Deseja…?" sem marca de opcional no texto
  assert(!r.issues.some((i) => /não é escolha no documento/.test(i.message)), 'escolha inventada chegou à validação final');
  assert(!r.m.groups.some((g) => /n[aã]o especificado/i.test(g.title)), 'raia "Responsável não especificado"');
  assert(!r.nodes.some((n) => /caminho n[aã]o (documentado|descrito)|processo conclu[ií]do/i.test(n.label)), 'caixa inventada');
  for (const n of r.nodes) if (n.type !== 'start' && n.type !== 'end') assert(n.label.split(/\s+/).length <= 5, 'mais de 5 palavras: ' + n.label);
  assert.strictEqual(r.nodes.filter((n) => n.type === 'start').length, 1, 'um Início');
  assert.strictEqual(r.nodes.filter((n) => n.type === 'end').length, 1, 'um Fim');
}

const results = [];
async function t(name, fn) {
  try { await fn(); results.push(['✔', name]); }
  catch (e) { results.push(['✘', name + ' — ' + e.message.split('\n')[0]]); process.exitCode = 1; }
}

(async () => {
  const { cleanPages } = await import('../public/cleanpdf.mjs');

  await t('01 responsável único → só etapas, explicado na análise', () => {
    const r = gen(`Conferência de notas fiscais\n\n1. O analista recebe a nota fiscal.\n2. O analista confere os valores da nota.\n3. O analista arquiva a nota no sistema de documentos.`);
    universal(r);
    assert(!r.m.groups.length, 'sem raias com um responsável só');
    assert(r.issues.some((i) => /só há um responsável/i.test(i.message)), 'análise explica a ausência de raias');
  });

  await t('02 vários responsáveis → uma raia por responsável real', () => {
    const r = gen(`Pedido de compra\n\n1. O solicitante preenche o pedido de compra.\n2. O gestor aprova o pedido.\n3. O comprador cota os preços com fornecedores.\n4. O comprador emite a ordem de compra.\n5. O almoxarife recebe o material.`);
    universal(r);
    const titles = r.m.groups.map((g) => g.title);
    assert(titles.length >= 3, 'raias: ' + titles);
    assert(/Solicitante/.test(titles) && /Gestor/.test(titles) && /Comprador/.test(titles), 'raias reais: ' + titles);
    const lane = (re) => r.m.groups.find((g) => g.id === r.by(re)?.group)?.title;
    assert.strictEqual(lane(/^Emitir ordem/), 'Comprador', 'atividade na raia de quem executa');
  });

  await t('03 nenhum responsável → sem raias e aviso na análise', () => {
    const r = gen(`Limpeza do filtro\n\n1. Desligue o aparelho da tomada.\n2. Retire a tampa frontal.\n3. Lave o filtro com água corrente.\n4. Deixe o filtro secar à sombra.\n5. Recoloque o filtro e a tampa.`);
    universal(r);
    assert(!r.m.groups.length, 'sem raias');
    assert(r.issues.some((i) => /não identifica responsáveis/.test(i.message)), 'análise registra a falta de responsáveis');
  });

  await t('04 decisão completa → losango com Sim/Não e os dois caminhos concluídos', () => {
    const r = gen(`Análise de crédito\n\n1. O analista avalia a proposta de crédito.\n2. Se a proposta for aprovada, o analista libera o crédito.\n3. Caso contrário, o analista comunica a recusa ao cliente.\n4. O cliente recebe a resposta.`);
    universal(r);
    const d = r.nodes.find((n) => n.type === 'decision');
    assert(d && /\?$/.test(d.label), 'losango com pergunta');
    const ans = r.outs(d).map((e) => e.label).sort();
    assert.deepStrictEqual(ans, ['Não', 'Sim'], 'respostas: ' + ans);
    for (const e of r.outs(d)) assert(r.reaches(r.m.nodes.get(e.to), r.end), `ramo ${e.label} chega ao Fim`);
  });

  await t('05 verificação sem desvio → retângulo, não losango', () => {
    const r = gen(`Instalação da impressora\n\n1. Ligue a impressora.\n2. Verifique se o cabo USB está conectado.\n3. Instale o driver no computador.\n4. Imprima uma página de teste.`);
    universal(r);
    assert(!r.nodes.some((n) => n.type === 'decision'), 'nenhum losango sem desvio no documento');
    const v = r.by(/^Verificar/);
    assert(v && v.type === 'process', 'verificação como atividade: ' + v?.label);
  });

  await t('06 ação opcional → Sim faz a atividade, Não segue, e os dois reconvergem', () => {
    const r = gen(`Envio de relatório\n\n1. O colaborador redige o relatório mensal.\n2. Se desejar, o colaborador anexa gráficos ao relatório.\n3. O colaborador envia o relatório ao coordenador.\n4. O coordenador revisa o relatório.`);
    universal(r);
    const d = r.nodes.find((n) => n.type === 'decision');
    assert(d, 'opção que muda o fluxo vira decisão');
    const sim = r.outs(d).find((e) => e.label === 'Sim'), nao = r.outs(d).find((e) => e.label === 'Não');
    assert(sim && nao, 'Sim e Não');
    const send = r.by(/^Enviar relatório/);
    assert(/^Anexar/.test(r.m.nodes.get(sim.to).label), 'Sim → atividade opcional');
    assert(r.reaches(r.m.nodes.get(sim.to), send) && nao.to === send.id, 'reconvergência no passo seguinte');
  });

  await t('07 retorno a etapa anterior → seta de volta ao passo indicado', () => {
    const r = gen(`Cadastro de fornecedor\n\n1. O fornecedor envia os documentos.\n2. O analista confere os documentos.\n3. Os documentos estão completos?\n   - Sim: o analista cadastra o fornecedor.\n   - Não: o fornecedor envia os documentos novamente (volta ao passo 1).\n4. O sistema envia a confirmação ao fornecedor.`);
    universal(r);
    const d = r.nodes.find((n) => n.type === 'decision');
    const back = r.outs(d).find((e) => e.label === 'Não');
    assert(back, 'saída Não');
    const target = r.m.nodes.get(back.to);
    assert(/^Enviar documentos/.test(target.label) && target.order < d.order, 'Não volta ao passo 1: ' + target.label);
  });

  await t('07b retorno por número ("volta ao passo 2") → seta para o passo 2 da lista', () => {
    const r = gen(`Reembolso\n\n1. O colaborador reúne os comprovantes.\n2. O colaborador preenche o formulário de reembolso.\n3. O gestor analisa o pedido.\n4. O pedido foi aprovado?\n   - Sim: o financeiro paga o reembolso.\n   - Não: o colaborador corrige o pedido (volta ao passo 2).`);
    universal(r);
    const fix = r.by(/^Corrigir pedido/), form = r.by(/^Preencher formulário/);
    assert(fix && form && r.outs(fix).some((e) => e.to === form.id), 'Corrigir pedido → Preencher formulário: ' + r.outs(fix).map((e) => r.m.nodes.get(e.to).label));
    assert.strictEqual(r.by(/^Reunir comprovantes/)?.label, 'Reunir comprovantes', '"reúne" → "Reunir"');
  });

  await t('08 cabeçalho e rodapé repetidos → fora do texto e do desenho', () => {
    const pages = [1, 2, 3].map((p) => ['Manual de Procedimentos — Setor Financeiro', 'MP-FIN-007 · Revisão 3',
      ...(p === 1 ? ['Reembolso de despesas', '1. O colaborador reúne os comprovantes.', '2. O colaborador preenche o formulário de reembolso.']
        : p === 2 ? ['3. O gestor aprova o reembolso.', '4. O financeiro confere os comprovantes.'] : ['5. O financeiro realiza o pagamento.', 'Disponível em: https://intranet.exemplo/mp-fin-007']),
      'Uso interno', `Página ${p} de 3`]);
    const { text: clean, removed } = cleanPages(pages);
    assert(!/Página \d de 3/.test(clean) && !/MP-FIN-007 · Revisão/.test(clean), 'rodapé/cabeçalho removidos na extração');
    assert((removed || []).length >= 6, 'linhas removidas registradas');
    assert(clean.split('\n')[0] === 'Reembolso de despesas', 'título próprio do documento no lugar do cabeçalho: ' + clean.split('\n')[0]);
    const r = gen(clean);
    universal(r);
    assert(!r.nodes.some((n) => /manual|página|uso interno|intranet|revis[aã]o 3/i.test(n.label)), 'nada de metadado no desenho');
    assert(r.by(/^Realizar pagamento|^Pagar/), 'conteúdo real preservado');
  });

  await t('09 atividades repetidas → diferenciadas pelo destino; iguais em sequência unidas', () => {
    const r = gen(`Revisão de contrato\n\n1. O redator envia o contrato para o jurídico.\n2. O jurídico revisa as cláusulas.\n3. O redator envia o contrato para a diretoria.\n4. A diretoria assina o contrato.`);
    universal(r);
    const sends = r.nodes.filter((n) => /^Enviar contrato/.test(n.label));
    assert.strictEqual(sends.length, 2, 'dois envios');
    assert.notStrictEqual(sends[0].label, sends[1].label, 'envios diferenciados pelo destino: ' + sends.map((n) => n.label));
    // duplicata consecutiva (mesmo texto, um seguido do outro) é unida pela validação antes de desenhar
    const m = fromMermaid('%% tipo: raias\nflowchart TD\n  INICIO(["Início"])\n  P1["Conferir dados"]\n  P2["Conferir dados"]\n  P3["Emitir recibo"]\n  FIM(["Fim"])\n  INICIO --> P1\n  P1 --> P2\n  P2 --> P3\n  P3 --> FIM');
    const pre = preRender(m, []);
    assert.strictEqual([...m.nodes.values()].filter((n) => n.label === 'Conferir dados').length, 1, 'duplicata unida');
    assert(pre.criteria.find((c) => c.id === 14).fixed, 'registrada como corrigida');
  });

  await t('10 entrada de dados → paralelogramo, de forma consistente', () => {
    const r = gen(`Abertura de conta\n\n1. O cliente acessa o aplicativo do banco.\n2. O cliente informa o CPF.\n3. O cliente preenche os dados pessoais.\n4. O sistema valida as informações.\n5. O cliente cria a senha de acesso.`);
    universal(r);
    for (const re of [/^Informar CPF/, /^Preencher dados pessoais/]) assert.strictEqual(r.by(re)?.type, 'io', 'entrada de dados em paralelogramo: ' + r.by(re)?.label);
    assert.strictEqual(r.by(/^Validar informações/)?.type, 'process', 'ação do sistema em retângulo');
    assert.strictEqual(r.by(/^Acessar aplicativo/)?.type, 'process', 'ação comum em retângulo');
  });

  await t('11 fases diferentes → cada atividade na sua etapa, sem estado inventado', () => {
    const r = gen(`Admissão de funcionário\n\nEtapa 1 – Documentação\n1. O candidato entrega os documentos.\n2. O RH confere os documentos.\n\nEtapa 2 – Integração\n1. O RH agenda o treinamento.\n2. O gestor apresenta a equipe ao novo funcionário.`);
    universal(r);
    const stages = r.m.header.filter((h) => /^%%\s*etapa:/.test(h));
    assert(stages.length >= 2, 'duas etapas: ' + stages);
    const inStage = (re, st) => stages.some((h) => h.includes(st) && new RegExp(`\\b${r.by(re)?.id}\\b`).test(h.split('::')[1] || ''));
    assert(inStage(/^Conferir documentos/, 'Documentação'), 'conferência na etapa Documentação');
    assert(inStage(/^Agendar treinamento/, 'Integração'), 'treinamento na etapa Integração');
    assert(!r.nodes.some((n) => /conclu[ií]d[oa]$/i.test(n.label) && n.type !== 'decision'), 'sem "Processo concluído"');
  });

  await t('12 caminho alternativo → métodos em paralelo que reconvergem', () => {
    const r = gen(`Emissão de segunda via\n\nO cliente pode solicitar a segunda via de duas formas: pelo site ou pela central telefônica.\n\nPelo site\n1. O cliente acessa a área do cliente.\n2. O cliente baixa a segunda via.\n\nPela central telefônica\n1. O cliente liga para a central.\n2. O atendente envia a segunda via por e-mail.\n\nDepois da emissão\n1. O cliente paga a fatura.`);
    universal(r);
    const pay = r.by(/^Pagar fatura/);
    const site = r.by(/^Baixar segunda via/), phone = r.by(/^Enviar segunda via/);
    assert(site && phone && pay, 'os dois métodos e o passo comum');
    assert(r.reaches(site, pay) && r.reaches(phone, pay), 'os dois métodos reconvergem no pagamento');
    assert(!r.reaches(site, phone) && !r.reaches(phone, site), 'métodos alternativos, não em sequência');
  });

  await t('validação antes de desenhar corrige e registra', () => {
    const code = '%% tipo: raias\nflowchart TD\n  subgraph R1["Cliente"]\n    INICIO(["Início"])\n    P1["Página 2 de 5"]\n    P2["Envia o pedido"]\n    P3["Pedido está correto?"]\n    P4["Caminho não documentado"]\n    P9["Processo concluído"]\n    FIM(["Fim"])\n  end\n  subgraph R2["Vendedor"]\n    P5["Separar o pedido e conferir cuidadosamente todos os itens solicitados"]\n    P6["Informar código de rastreio"]\n    P7["Item solto"]\n  end\n  INICIO --> P1\n  P1 --> P2\n  P2 --> P3\n  P3 --> P4\n  P4 --> P5\n  P5 --> P6\n  P6 --> P9\n  P9 --> FIM\n  P2 --> X9';
    const m = fromMermaid(code), issues = [];
    m.nodes.delete('X9'); // ligação para um elemento que não existe (o parser cria o nó; aqui ele some)
    const before = evaluate(m).filter((c) => !c.ok).map((c) => c.id);
    for (const id of [2, 4, 7, 8, 9, 13, 15, 16]) assert(before.includes(id), `critério ${id} detectado antes: ${before}`);
    const pre = preRender(m, issues);
    const left = pre.criteria.filter((c) => !c.ok).map((c) => c.id);
    assert(!left.length, 'tudo corrigido: ' + JSON.stringify(pre.criteria.filter((c) => !c.ok)));
    const labels = [...m.nodes.values()].map((n) => n.label);
    assert(!labels.some((l) => /Página|não documentado|concluído|Item solto/.test(l)), 'metadado, caixa genérica, estado inventado e item solto fora: ' + labels);
    assert(labels.includes('Enviar pedido') && labels.includes('Verificar se pedido está correto'), 'texto em verbo e pergunta sem respostas virou verificação: ' + labels);
    assert(issues.some((i) => i.level === 'corrigido' && /Validação antes de desenhar/.test(i.message)), 'log de correção');
    assert(issues.some((i) => i.level === 'observação' && /Item solto/.test(i.message)), 'item solto levado para a análise');
    assert([...m.nodes.values()].find((n) => /^Informar código/.test(n.label)).type === 'io', 'entrada de dados em paralelogramo');
  });

  await t('raias criadas pelo usuário num fluxo sem raias (todas as atividades com responsável)', async () => {
    const { laneInfo, applyLaneEdits } = await import('../public/functional.mjs');
    const r = gen(`Limpeza do filtro\n\n1. Desligue o aparelho da tomada.\n2. Retire a tampa frontal.\n3. Lave o filtro com água corrente.`);
    const info = laneInfo(r.code);
    assert(!info.lanes.length && info.free.length === 3, 'atividades soltas: ' + JSON.stringify(info.free));
    assert.strictEqual(applyLaneEdits(r.code, { move: { [info.free[0].id]: 'novo:Técnico' } }), r.code, 'incompleto: não muda nada');
    const code = applyLaneEdits(r.code, { move: Object.fromEntries(info.free.map((a, i) => [a.id, i < 2 ? 'novo:Técnico' : 'novo:Auxiliar'])) });
    const m = fromMermaid(code);
    assert.deepStrictEqual(m.groups.map((g) => g.title), ['Técnico', 'Auxiliar']);
    assert(m.nodes.get('INICIO').group === m.groups[0].id && m.nodes.get('FIM').group === m.groups[1].id, 'Início com o 1º passo, Fim com o último');
  });

  // ---------------------------------------------------------------- pedido de 29/11 (madrugada): fidelidade
  await t('N01 atividade obrigatória com "pode" (selecionar, digitar, avançar) não vira decisão', () => {
    const r = gen(`Cadastro no portal\n\n1. Acesse o portal do cliente.\n2. O usuário pode selecionar o tipo de conta na lista.\n3. Você pode digitar o CPF no campo indicado.\n4. Clique em Avançar.\n5. Confirme os dados do cadastro.`);
    universal(r);
    assert(!r.nodes.some((n) => n.type === 'decision'), 'nenhum losango: ' + r.nodes.filter((n) => n.type === 'decision').map((n) => n.label));
    assert(r.by(/^Selecionar tipo de conta/) && r.by(/^Digitar CPF/) && r.by(/^Clicar em Avançar|^Avançar/) && r.by(/^Confirmar dados/), 'atividades obrigatórias presentes: ' + r.nodes.map((n) => n.label));
    assert.strictEqual(r.by(/^Digitar CPF/).type, 'io', 'digitar dado = entrada de dados');
    assert(r.issues.some((i) => /"pode" descreve como executar o passo/.test(i.message)), 'análise explica por que "pode" não virou escolha');
  });

  await t('N02 escolha "Deseja…?" sem evidência (ex.: vinda da IA) é desfeita na validação final', () => {
    const text = 'Abertura de conta\n1. O cliente preenche o formulário de abertura.\n2. O cliente envia os documentos.\n3. O banco analisa a proposta.';
    const code = '%% tipo: raias\nflowchart TD\n  INICIO(["Início"])\n  D1{"Deseja preencher formulário?"}\n  P1[/"Preencher formulário de abertura"/]\n  P2["Enviar documentos"]\n  P3["Analisar proposta"]\n  FIM(["Fim"])\n  INICIO --> D1\n  D1 -->|Sim| P1\n  D1 -->|Não| P2\n  P1 --> P2\n  P2 --> P3\n  P3 --> FIM';
    const m = fromMermaid(code), issues = [];
    const pre = preRender(m, issues, { text });
    assert(!m.nodes.has('D1') && m.edges.some((e) => e.from === 'INICIO' && e.to === 'P1'), 'escolha inventada removida; preencher é obrigatório');
    assert(pre.criteria.find((c) => c.id === 18).fixed, 'critério 18 corrigido');
    assert(issues.some((i) => /não é escolha no documento/.test(i.message)), 'registrado na análise');
  });

  await t('N03 opcional explícito ("(opcional)", "pode pular", "se necessário") vira escolha que reconverge', () => {
    const r = gen(`Inscrição no curso\n\n1. O aluno preenche a ficha de inscrição.\n2. O aluno anexa o currículo (opcional).\n3. O aluno pode pular a carta de apresentação.\n4. Se necessário, o aluno solicita bolsa de estudos.\n5. A secretaria confirma a inscrição.`);
    universal(r);
    const ds = r.nodes.filter((n) => n.type === 'decision');
    assert(ds.length >= 2, 'escolhas com evidência: ' + ds.map((n) => n.label));
    const conf = r.by(/^Confirmar inscrição/);
    for (const d of ds) for (const e of r.outs(d)) assert(r.reaches(r.m.nodes.get(e.to), conf), `ramo ${e.label} de "${d.label}" reconverge`);
  });

  await t('N04 verificação com caminhos diferentes → decisão "X está correto?" com Sim e Não', () => {
    const r = gen(`Conferência de nota fiscal\n\n1. O analista recebe a nota fiscal.\n2. O analista confere os dados da nota.\n3. Se os dados estiverem corretos, o analista lança a nota no sistema.\n4. Caso contrário, o analista devolve a nota ao fornecedor.\n5. O analista arquiva a nota.`);
    universal(r);
    const conf = r.by(/^Conferir dados/), d = r.nodes.find((n) => n.type === 'decision');
    assert(conf && conf.type === 'process', 'conferir = atividade');
    assert(d && /corretos\?$/.test(d.label), 'pergunta no losango: ' + d?.label);
    assert.deepStrictEqual(r.outs(d).map((e) => e.label).sort(), ['Não', 'Sim']);
    assert(r.by(/^Devolver nota/), 'caminho Não preservado');
  });

  await t('N05 encerramento na voz passiva ("o pedido é cancelado") vira atividade antes do Fim', () => {
    const r = gen(`Separação de pedido\n\n1. O operador recebe o pedido.\n2. O operador confere o estoque.\n3. Se houver estoque, o operador separa os itens. Caso contrário, o pedido é cancelado.\n4. O operador embala os itens.`);
    universal(r);
    const c = r.by(/^Cancelar pedido$/);
    assert(c && r.outs(c).some((e) => e.to === r.end.id), '"Cancelar pedido" → Fim');
  });

  await t('N06 passo que parece metadado ("Marque o documento como confidencial") é preservado', () => {
    const r = gen(`Classificação de documentos\n\n1. O analista recebe o documento.\n2. Marque o documento como confidencial.\n3. O analista envia o documento ao arquivo.\nUso interno\nPágina 1 de 1`);
    universal(r);
    assert(r.by(/^Marcar documento/), 'passo preservado: ' + r.nodes.map((n) => n.label));
    assert(!r.nodes.some((n) => /^Uso interno|^Página/.test(n.label)), 'metadado de verdade removido');
  });

  await t('N07 passos equivalentes unidos ficam registrados na análise (nada some em silêncio)', () => {
    const r = gen(`Instalar o aplicativo\n\n1. Acesse a loja de aplicativos do celular.\n2. Abra a Google Play Store (Android) ou a App Store (iPhone).\n3. Pesquise pelo aplicativo.\n4. Toque em Instalar.`);
    universal(r);
    const cov = r.functional.coverage.items.find((i) => /Google Play/.test(i.text));
    assert(cov && cov.where !== 'ausente', 'passo unido aparece na cobertura com motivo: ' + JSON.stringify(cov));
  });

  await t('N08 rótulos: sem palavra cortada nem preposição solta no fim (correção automática)', () => {
    const text = 'Processo\n1. Reúna os comprovantes da viagem.\n2. Insira o disco com a etiqueta voltada para cima.';
    const code = '%% tipo: raias\nflowchart TD\n  INICIO(["Início"])\n  P1["Reún comprovantes"]\n  P2["Inserir disco com"]\n  FIM(["Fim"])\n  INICIO --> P1\n  P1 --> P2\n  P2 --> FIM';
    const m = fromMermaid(code), issues = [];
    const before = evaluate(m, { text }).find((c) => c.id === 7);
    assert(!before.ok && /cortad/.test(before.detail), 'detectado: ' + before.detail);
    preRender(m, issues, { text });
    assert.deepStrictEqual([m.nodes.get('P1').label, m.nodes.get('P2').label], ['Reunir comprovantes', 'Inserir disco'], 'corrigido');
  });

  await t('N09 responsável inventado é apontado (raia que não está no documento)', () => {
    const text = 'Pedido\n1. O cliente faz o pedido.\n2. O vendedor confirma o pedido.';
    const code = '%% tipo: raias\nflowchart TD\n  subgraph R1["Cliente"]\n    INICIO(["Início"])\n    P1["Fazer pedido"]\n  end\n  subgraph R2["Diretoria"]\n    P2["Confirmar pedido"]\n    FIM(["Fim"])\n  end\n  INICIO --> P1\n  P1 --> P2\n  P2 --> FIM';
    const c20 = evaluate(fromMermaid(code), { text }).find((c) => c.id === 20);
    assert(!c20.ok && /Diretoria/.test(c20.detail) && !/Cliente/.test(c20.detail), JSON.stringify(c20));
  });

  await t('N10 sem responsáveis → resultado marcado como Funcional simplificado', () => {
    const r = gen(`Troca de lâmpada\n\n1. Desligue o disjuntor.\n2. Retire a lâmpada queimada.\n3. Instale a lâmpada nova.\n4. Ligue o disjuntor.`);
    universal(r);
    assert(r.functional.simplified === true, 'simplificado');
    assert(r.issues.some((i) => /simplificado/i.test(i.message)), 'análise diz que o formato foi simplificado');
  });

  await t('N11 retorno "passo N da Etapa M" e siglas preservadas ("CNPJ")', () => {
    const r = gen(`Cadastro de fornecedor\n\nEtapa 1 - Solicitação\n1. O comprador acessa o portal.\n2. O comprador preenche os dados cadastrais do fornecedor.\n\nEtapa 2 - Análise\n1. O analista verifica se o CNPJ está ativo.\n2. O analista confere os documentos.\n3. Se os documentos estiverem corretos, o analista aprova o cadastro.\n4. Caso contrário, o comprador corrige o cadastro (volta ao passo 2 da Etapa 1).`);
    universal(r);
    const fix = r.by(/^Corrigir cadastro/), form = r.by(/^Preencher dados cadastrais/);
    assert(fix && form && r.outs(fix).some((e) => e.to === form.id), 'Corrigir → passo 2 da Etapa 1: ' + r.outs(fix).map((e) => r.m.nodes.get(e.to).label));
    assert(r.by(/CNPJ/) && !r.nodes.some((n) => /cNPJ/.test(n.label)), 'sigla com a caixa do documento: ' + r.by(/cnpj/i)?.label);
  });

  // ---------------------------------------------------------------- 05/12: rótulos (regras gerais, vários assuntos)
  await t('R01 palavra em -ar depois de "é/está" não é conjugada nem cortada (titular, regular, similar, particular)', () => {
    const docs = [
      ['Conta bancária\n1. Informe o número da conta.\n2. Verifique se é o titular da conta.\n3. Confirme a transferência.', /titular/],
      ['Inspeção\n1. Meça a pressão do pneu.\n2. Se a pressão estiver regular, libere o veículo. Caso contrário, calibre o pneu.\n3. Registre a inspeção.', /regular/],
      ['Compra\n1. Compare os produtos.\n2. Verifique se o modelo é similar ao anterior.\n3. Finalize a compra.', /similar/],
      ['Atendimento\n1. Identifique o cliente.\n2. Se o cliente for a titular, libere o acesso. Caso contrário, solicite autorização.\n3. Encerre o atendimento.', /titular/],
    ];
    for (const [d, re] of docs) {
      const r = gen(d);
      universal(r);
      assert(r.nodes.some((n) => re.test(n.label)), `palavra preservada (${re}): ` + r.nodes.map((n) => n.label).join(' | '));
      assert(!r.nodes.some((n) => /\b(titula|regula|simila|particula|mulhe)\b/i.test(n.label)), 'palavra cortada: ' + r.nodes.map((n) => n.label).join(' | '));
    }
  });

  await t('R02 "um/uma dos/das X" vira o item no singular (sem "das X" quebrado)', () => {
    const r = gen('Agendamento\n1. Acesse o portal da clínica.\n2. Escolha um dos horários disponíveis.\n3. Selecione uma das contas bancárias cadastradas.\n4. Selecione uma das sugestões automáticas.\n5. Confirme o agendamento.');
    universal(r);
    for (const re of [/^Escolher horário disponível$/, /^Selecionar conta bancária cadastrada$/, /^Selecionar sugestão automática$/]) assert(r.by(re), `${re}: ` + r.nodes.map((n) => n.label).join(' | '));
    assert(!r.nodes.some((n) => /\b(das|dos)\s+\S+s\b/.test(n.label) && /^(Escolher|Selecionar)\s+d[oa]s/.test(n.label)), 'sem "Selecionar das…"');
  });

  await t('R03 duas ações separadas por vírgula viram duas atividades; "verbo e verbo" com o mesmo objeto fica junto', () => {
    const r = gen('Contrato\n1. Avance, leia os termos do contrato.\n2. Clique em Continuar, confira os dados do cliente.\n3. Revise e assine o contrato.\n4. Envie o contrato ao setor jurídico.');
    universal(r);
    for (const re of [/^Avançar$/, /^Ler termos do contrato$/, /^Clicar em Continuar$/, /^Conferir dados do cliente$/, /^Revisar e assinar contrato$/]) assert(r.by(re), `${re}: ` + r.nodes.map((n) => n.label).join(' | '));
    assert(!r.nodes.some((n) => /\b(leia|confira|assine)\b/.test(n.label)), 'verbo no imperativo dentro do rótulo');
  });

  await t('R04 aberturas ("Pronto,", "Em seguida,", "Feito isso,") e "por favor" saem do rótulo', () => {
    const r = gen('Cadastro\n1. Acesse, por favor, o portal do fornecedor.\n2. Em seguida, informe o CNPJ da empresa.\n3. Feito isso, salve o cadastro.\n4. Pronto, agora clique em Enviar.');
    universal(r);
    for (const re of [/^Acessar portal do fornecedor$/, /^Informar CNPJ da empresa$/, /^Salvar cadastro$/, /^Clicar em Enviar$/]) assert(r.by(re), `${re}: ` + r.nodes.map((n) => n.label).join(' | '));
    assert(!r.nodes.some((n) => /favor|seguida|feito isso|pronto/i.test(n.label)), 'abertura no rótulo');
  });

  await t('R05 MAIÚSCULAS de ênfase viram minúsculas; siglas ficam; botão com inicial maiúscula', () => {
    const r = gen('Matrícula\n1. Acesse a ÁREA DO ALUNO.\n2. Preencha os DADOS PESSOAIS.\n3. Informe o CPF e o CEP.\n4. Escolha o E-MAIL de contato.\n5. Clique em ENVIAR.');
    universal(r);
    for (const re of [/^Acessar área do aluno$/, /^Preencher dados pessoais$/, /^Informar CPF e CEP$/, /^Escolher e-mail de contato$/, /^Clicar em Enviar$/]) assert(r.by(re), `${re}: ` + r.nodes.map((n) => n.label).join(' | '));
  });

  await t('R06 validação final detecta e corrige palavra cortada depois de "é" (qualquer palavra do documento)', () => {
    const text = 'Processo\n1. Verifique se o documento é original.\n2. Verifique se o cliente é titular.';
    const code = '%% tipo: raias\nflowchart TD\n  INICIO(["Início"])\n  P1["Verificar se documento é origina"]\n  P2["Verificar se cliente é titula"]\n  FIM(["Fim"])\n  INICIO --> P1\n  P1 --> P2\n  P2 --> FIM';
    const m = fromMermaid(code);
    assert(!evaluate(m, { text }).find((c) => c.id === 7).ok, 'detectado');
    preRender(m, [], { text });
    assert.deepStrictEqual([m.nodes.get('P1').label, m.nodes.get('P2').label], ['Verificar se documento é original', 'Verificar se cliente é titular']);
  });

  await t('R07 "e a Política de Privacidade", "e senha de acesso": substantivo depois de "e" não vira verbo', () => {
    const r = gen('Acesso\n1. Clique em Avançar, leia os Termos de Serviço e a Política de Privacidade.\n2. Informe o usuário e a senha de acesso.\n3. Preencha o formulário e a ficha de inscrição.\n4. Clique em Entrar.');
    universal(r);
    assert(!r.nodes.some((n) => /pol[ií]ticar|senhar|fichar/i.test(n.label)), 'substantivo conjugado: ' + r.nodes.map((n) => n.label).join(' | '));
    assert(r.by(/^Ler Termos de Serviço/) && r.by(/^Informar usuário e senha/) && r.by(/^Preencher formulário/), r.nodes.map((n) => n.label).join(' | '));
  });

  await t('R08 verbo que se completa sozinho + outra ação vira duas atividades; mesmo objeto fica junto', () => {
    const r = gen('Termos\n1. Avance e leia a Política de Privacidade e os Termos de Serviço.\n2. Aguarde e confira o e-mail de confirmação recebido.\n3. Revise e assine o contrato de prestação de serviços.\n4. Envie o contrato.');
    universal(r);
    for (const re of [/^Avançar$/, /^Ler Política de Privacidade$/, /^Aguardar$/, /^Conferir e-mail de confirmação/, /^Revisar e assinar contrato/]) assert(r.by(re), `${re}: ` + r.nodes.map((n) => n.label).join(' | '));
    assert(!r.nodes.some((n) => /\bPolítica$/.test(n.label)), 'nome cortado no meio ("…ler Política")');
  });

  for (const [ok, name] of results) console.log(`${ok} ${name}`);
  console.log(results.every((r) => r[0] === '✔') ? `\n✔ ${results.length} testes de regressão aprovados` : '\n✘ há testes de regressão com falha');
})();
