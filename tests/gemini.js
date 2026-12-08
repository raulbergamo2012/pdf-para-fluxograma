/* Testes da integração com o Gemini (v4.4.0) — em TODOS os tipos (Processo, Decisão e Funcional).
 *
 * O Gemini real não é chamado: um servidor HTTP local imita a Gemini API (generateContent / models.get), com as mesmas
 * respostas de erro do Google. As respostas "do Gemini" são montadas a partir do CONTEXTO que o app enviou (estrutura
 * JSON, histórico, versões) — assim o teste confere o que o app manda e o que faz com a resposta.
 * Documentos curtos e genéricos; nada depende de um documento específico.
 *   node tests/gemini.js          (também roda em: npm test)
 */
const assert = require('assert');
const http = require('http');
const { heuristicMermaid } = require('../lib/heuristic');
const { finalize } = require('../lib/pipeline');
const { fromMermaid } = require('../lib/model');
const A = require('../lib/assistant');

const DOCS = {
  reembolso: `Solicitação de reembolso
Etapa 1: Envio
1. O colaborador anexa o comprovante da despesa.
2. O colaborador informa o valor e a data.
Etapa 2: Análise
3. O gestor verifica se os dados estão corretos.
4. Se o valor estiver dentro do limite, o gestor aprova a solicitação. Caso contrário, o colaborador corrige a solicitação e volta ao passo 2.
Etapa 3: Pagamento
5. O financeiro realiza o pagamento.
6. O colaborador recebe a confirmação por e-mail.`,
  cadastro: `Cadastro de fornecedor
1. O comprador recebe a ficha do fornecedor.
2. O comprador confere os documentos enviados.
3. Se algum documento estiver vencido, o comprador solicita a atualização ao fornecedor e aguarda o novo envio.
4. O analista fiscal valida o CNPJ no sistema.
5. O analista fiscal registra o fornecedor no cadastro.
6. O comprador comunica a liberação ao fornecedor.`,
};
const TYPES = ['processo', 'decisao', 'raias'];
const gen = (text, type) => { const report = {}; const code = heuristicMermaid(text, 'Documento', 'TD', type, { report }); return finalize(code, { text, type, content: report.content, sources: report.sources, observations: report.observations, notes: report.warnings }).code; };
const typeOf = (code) => (/^%%\s*tipo:\s*(\w+)/m.exec(code) || [])[1];

// ------------------------------------------------------------------ Gemini simulado (HTTP, mesmo formato da API)
let reply = () => ({ intent: 'informar', message: 'ok', operations: [], warnings: [], requiresConfirmation: false });
const calls = [];
const structuredSeen = [];
let failMode = '';   // '', 'bad_key', 'unavailable', 'garbage', 'quota'
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const send = (st, obj) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const key = req.headers['x-goog-api-key'];
    if (failMode === 'bad_key' || key === 'CHAVE-INVALIDA-0000000000000') return send(400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } });
    if (failMode === 'unavailable') return send(503, { error: { code: 503, message: 'The model is overloaded.', status: 'UNAVAILABLE' } });
    if (failMode === 'busyPrimary' && /gemini-3\.8-flash/.test(req.url)) return send(503, { error: { code: 503, message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.', status: 'UNAVAILABLE' } });
    if (failMode === 'once503') { failMode = ''; return send(503, { error: { code: 503, message: 'The model is overloaded.', status: 'UNAVAILABLE' } }); }
    if (failMode === 'slow') return setTimeout(() => { try { send(200, { candidates: [] }); } catch { /* cliente já desistiu */ } }, 1500);
    if (failMode === 'nothinking' && req.method === 'POST' && /thinkingConfig/.test(body)) return send(400, { error: { code: 400, message: 'Invalid JSON payload received. Unknown name "thinkingConfig" at \'generation_config\': Cannot find field.', status: 'INVALID_ARGUMENT' } });
    if (failMode === 'quota') return send(429, { error: { code: 429, message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED' } });
    if (req.method === 'GET') return send(200, { name: 'models/x' });
    const j = JSON.parse(body || '{}');
    if (process.env.GEMINI_STRUCTURED === 'on') assert(j.generationConfig?.responseFormat?.text?.schema, 'modo estruturado: esquema na API');
    else assert(!j.generationConfig?.responseFormat && /FORMATO DA RESPOSTA[\s\S]*"required"/.test(j.systemInstruction.parts[0].text), 'modo texto: esquema nas instruções');
    structuredSeen.push(!!j.generationConfig?.responseFormat);
    // o contexto vai na mensagem do pedido; nas rodadas de correção a última mensagem é a explicação do erro
    const withCtx = [...j.contents].reverse().find((c) => c.role === 'user' && c.parts[0].text.includes('CONTEXTO ATUAL (JSON):')).parts[0].text;
    const ctx = JSON.parse(/CONTEXTO ATUAL \(JSON\):\n([\s\S]*?)\n\nPEDIDO DO USUÁRIO:/.exec(withCtx)?.[1] || 'null');
    const pedido = (/PEDIDO DO USUÁRIO: ([\s\S]*)$/.exec(withCtx) || [])[1] || withCtx;
    calls.push({ url: req.url, ctx, pedido, contents: j.contents, system: j.systemInstruction.parts[0].text, thinking: j.generationConfig.thinkingConfig });
    const out = failMode === 'garbage' ? { resposta: 'não sei o formato' } : reply(ctx, pedido, j.contents);
    send(200, { candidates: [{ content: { role: 'model', parts: [{ text: typeof out === 'string' ? out : JSON.stringify(out) }] }, finishReason: 'STOP' }] });
  });
});

const edit = (ops, extra = {}) => ({ intent: 'editar', changeKind: 'logica', message: extra.message || 'Proposta', operations: ops, warnings: [], requiresConfirmation: true, ...extra });
const acts = (ctx) => ctx.fluxograma.nodes.filter((n) => n.type === 'process' || n.type === 'io');
const decs = (ctx) => ctx.fluxograma.nodes.filter((n) => n.type === 'decision');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { failed++; console.log('  ✗ ' + name + '\n      ' + (e.stack || e.message).split('\n').slice(0, 4).join('\n      ')); }
}
function sound(r, type) {
  assert(!r.error, 'erro: ' + r.message);
  assert(r.previewCode, 'deveria haver prévia: ' + r.message);
  assert.strictEqual(typeOf(r.previewCode), type, 'o tipo mudou');
  assert(r.validation.ok, 'validação: ' + JSON.stringify(r.validation.problems));
  const m = fromMermaid(r.previewCode), nodes = [...m.nodes.values()];
  assert.strictEqual(nodes.filter((n) => n.type === 'start').length, 1);
  assert.strictEqual(nodes.filter((n) => n.type === 'end').length, 1);
}

(async () => {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  process.env.GEMINI_BASE_URL = `http://127.0.0.1:${mock.address().port}/v1beta`;
  process.env.GEMINI_API_KEY = 'CHAVE-DE-TESTE-1234567890abcdef';
  process.env.GEMINI_RETRY_MS = '50';
  delete process.env.GEMINI_MODEL;
  const G = require('../lib/gemini');
  const ask = (code, type, text, request, extra = {}) => A.geminiEdit({ code, type, text, request, title: 'Documento', ...extra }, G);

  console.log('Gemini — Assistente do Fluxograma · casos × 3 tipos');
  for (const [docName, text] of Object.entries(DOCS)) {
    for (const type of TYPES) {
      const code = gen(text, type);
      const tag = `[${type} · ${docName}]`;

      await test(`${tag} contexto enviado: pedido, tipo, JSON, texto do PDF, resumo, regras, versões, adaptações, seleção`, async () => {
        reply = () => ({ intent: 'informar', message: 'Entendi.', operations: [], warnings: [], requiresConfirmation: false });
        const m = fromMermaid(code); const sel = [...m.nodes.values()].find((n) => n.type === 'process');
        await ask(code, type, text, 'O que você acha?', { selected: sel.id, versions: [{ label: 'Original', change: 'Gerado' }], adaptations: [{ version: 'Versão 2', text: 'X' }], versionLabel: 'Versão 2' });
        const c = calls[calls.length - 1];
        assert.strictEqual(c.pedido, 'O que você acha?');
        assert.strictEqual(c.ctx.tipo, type);
        assert(c.ctx.fluxograma.nodes.length >= 4 && c.ctx.fluxograma.edges.length >= 3, 'estrutura JSON');
        assert(c.ctx.documento.texto.includes(text.split('\n')[2].slice(0, 20)), 'texto do PDF');
        assert(c.ctx.documento.resumo, 'resumo');
        assert.strictEqual(c.ctx.elementoSelecionado.id, sel.id);
        assert.strictEqual(c.ctx.versaoAtual, 'Versão 2');
        assert(c.ctx.versoesAnteriores.length === 1 && c.ctx.adaptacoesJaFeitas.length === 1);
        assert(/NUNCA troque o tipo/.test(c.system) && c.system.includes(A.NOT_FOUND) && c.system.includes(A.INCOMPATIBLE), 'regras do tipo e fidelidade');
      });

      await test(`${tag} conversa com várias mensagens (contexto e resultado atualizado)`, async () => {
        reply = (ctx) => edit([{ op: 'update_node', id: acts(ctx)[0].id, label: 'Registrar entrada' }], { changeKind: 'texto' });
        const r1 = await ask(code, type, text, 'O primeiro passo ficou estranho, melhore o texto.');
        sound(r1, type);
        // aplicado → a próxima mensagem já parte do resultado atualizado, com o histórico e a versão
        reply = (ctx, _p, contents) => {
          assert(ctx.fluxograma.nodes.some((n) => n.label === 'Registrar entrada'), 'o Gemini recebe o resultado atualizado');
          assert(contents.length >= 3 && contents[0].role === 'user' && contents[1].role === 'model', 'histórico em turnos alternados');
          return edit([{ op: 'update_node', id: acts(ctx)[1].id, label: 'Registrar dados' }], { changeKind: 'texto' });
        };
        const hist = [{ role: 'user', text: 'O primeiro passo ficou estranho, melhore o texto.' }, { role: 'bot', text: r1.message }, { role: 'bot', text: 'Aplicado como Versão 2.' }];
        const r2 = await ask(r1.previewCode, type, text, 'Agora faça o mesmo com o segundo.', { history: hist, versions: [{ label: 'Original' }, { label: 'Versão 2', change: 'texto do primeiro passo' }], versionLabel: 'Versão 2' });
        sound(r2, type);
        assert(r2.previewCode.includes('Registrar entrada') && r2.previewCode.includes('Registrar dados'));
      });

      await test(`${tag} alteração textual (nomes das fases)`, async () => {
        reply = (ctx) => ctx.fluxograma.phases.length
          ? edit(ctx.fluxograma.phases.map((p, i) => ({ op: 'rename_phase', from: p, to: `Fase ${['Inicial', 'Central', 'Final', 'Extra'][i] || i}` })), { changeKind: 'texto' })
          : edit([{ op: 'update_node', id: acts(ctx)[0].id, label: 'Receber pedido' }], { changeKind: 'texto' });
        const r = await ask(code, type, text, 'Os nomes das fases não ficaram bons. Renomeie.');
        if (r.empty) return;   // sem fases neste tipo/documento e texto equivalente
        sound(r, type);
        assert(['texto'].includes(r.effectiveMode), 'detecta alteração de texto sem o usuário escolher modo');
        assert.deepStrictEqual(r.diff.edgesAdded, []);
      });

      await test(`${tag} alteração visual (organizar conexões)`, async () => {
        reply = () => ({ intent: 'editar', changeKind: 'visual', message: 'Reorganizei o traçado.', operations: [{ op: 'layout' }], warnings: [], requiresConfirmation: false });
        const r = await ask(code, type, text, 'Organize melhor as conexões.');
        assert(!r.error && r.effectiveMode === 'visual' && r.previewCode && r.diff.added.length === 0 && r.diff.removed.length === 0);
      });

      await test(`${tag} alteração lógica (retorno para a validação)`, async () => {
        reply = (ctx) => { const a = acts(ctx); return edit([{ op: 'add_edge', from: a[a.length - 1].id, to: a[1].id, label: '', reason: 'retorno pedido' }]); };
        const r = await ask(code, type, text, 'Esse caminho deveria retornar para a validação.');
        sound(r, type);
        assert.strictEqual(r.effectiveMode, 'lógica');
        assert(r.requiresConfirmation && r.diff.edgesAdded.length === 1);
      });

      await test(`${tag} decisão corrigida (não deveria ser decisão)`, async () => {
        reply = (ctx) => { const d = decs(ctx)[0]; return d ? edit([{ op: 'set_type', id: d.id, shape: 'process' }]) : { intent: 'informar', message: 'Não há decisões.', operations: [], warnings: [], requiresConfirmation: false }; };
        const r = await ask(code, type, text, 'Essa atividade não deveria ser uma decisão.');
        if (r.info) return;
        sound(r, type);
        assert(r.diff.changed.some((c) => c.changes.some((x) => /símbolo: decision → process/.test(x))));
        assert(r.adaptations.length, 'caminho do documento retirado = adaptação');
      });

      await test(`${tag} conexão corrigida`, async () => {
        reply = (ctx) => { const a = acts(ctx); const e = ctx.fluxograma.edges.find((x) => x.from === a[1].id); return edit([{ op: 'remove_edge', from: e.from, to: e.to }, { op: 'add_edge', from: a[1].id, to: e.to, label: '' }, { op: 'add_edge', from: a[0].id, to: a[a.length - 1].id }]); };
        const r = await ask(code, type, text, 'Ligue também o primeiro passo ao último.');
        sound(r, type);
        assert(r.diff.edgesAdded.length >= 1);
      });

      await test(`${tag} elemento adicionado (sustentado pelo documento)`, async () => {
        reply = (ctx) => edit([{ op: 'add_node', label: 'Conferir comprovante', shape: 'process', after: acts(ctx)[0].id, inDocument: true }]);
        const r = await ask(code, type, text, 'Falta conferir o comprovante depois do primeiro passo.');
        sound(r, type);
        assert(r.diff.added.some((n) => n.label === 'Conferir comprovante'));
      });

      await test(`${tag} elemento removido`, async () => {
        reply = (ctx) => edit([{ op: 'remove_node', id: acts(ctx)[1].id }]);
        const r = await ask(code, type, text, 'Tire esse segundo passo.');
        sound(r, type);
        assert(r.diff.removed.length === 1 && r.adaptations.length, 'remover conteúdo do PDF pede confirmação');
      });

      await test(`${tag} prévia cancelada / alteração aplicada (o servidor nunca altera o original)`, async () => {
        reply = (ctx) => edit([{ op: 'remove_node', id: acts(ctx)[1].id }]);
        const before = code;
        const r = await ask(code, type, text, 'Tire esse segundo passo.');
        assert(r.previewCode && r.previewCode !== before && code === before);
        assert(r.requiresConfirmation, 'Gemini nunca aplica sozinho');
      });

      await test(`${tag} desfazer / refazer / restaurar original por conversa`, async () => {
        for (const [intent, action, msg] of [['desfazer', 'undo', 'Desfaça a última alteração.'], ['refazer_desfeito', 'redo', 'Refaça o que desfiz.'], ['restaurar_original', 'restore', 'Volte para o original.']]) {
          reply = () => ({ intent, message: 'ok', operations: [], warnings: [], requiresConfirmation: false });
          const r = await ask(code, type, text, msg);
          assert.strictEqual(r.action, action);
        }
      });

      await test(`${tag} refazer o fluxograma inteiro só quando pedido`, async () => {
        reply = () => ({ intent: 'refazer_fluxograma', message: 'Vou refazer o fluxograma a partir do documento.', operations: [], warnings: [], requiresConfirmation: true });
        const r = await ask(code, type, text, 'Refaça o fluxograma.');
        assert(r.action === 'regenerate' && r.requiresConfirmation);
      });

      await test(`${tag} solicitação incompatível com o tipo`, async () => {
        reply = (ctx) => ctx.tipo === 'raias'
          ? edit([{ op: 'set_lane', id: acts(ctx)[0].id, lane: 'Sistema', inDocument: false, reason: 'Sistema não é citado' }])
          : { intent: 'incompativel', message: A.INCOMPATIBLE, operations: [], warnings: [], requiresConfirmation: true };
        const r = await ask(code, type, text, 'Separe Usuário e Sistema.');
        if (type === 'raias') { sound(r, type); assert(r.adaptations.length, 'responsável fora do documento = adaptação'); return; }
        assert(r.incompatibleRequest && r.message.includes(A.INCOMPATIBLE) && !r.previewCode);
        // mesmo se o Gemini tentar operações de raia num tipo sem raias, o servidor bloqueia
        reply = (ctx) => edit([{ op: 'set_lane', id: acts(ctx)[0].id, lane: 'Sistema' }]);
        const r2 = await ask(code, type, text, 'Separe Usuário e Sistema.');
        assert(r2.incompatibleRequest && !r2.previewCode, 'servidor barra operação de raia');
      });

      await test(`${tag} adaptação não presente no PDF`, async () => {
        reply = (ctx) => edit([{ op: 'add_node', label: 'Emitir certificado digital', shape: 'process', after: acts(ctx)[0].id, inDocument: false, reason: 'não há certificado no documento' }], { warnings: [A.NOT_FOUND] });
        const r = await ask(code, type, text, 'Inclua a emissão do certificado digital.');
        sound(r, type);
        assert(r.adaptations.length && r.adaptationQuestion === A.NOT_FOUND);
      });

      await test(`${tag} tentativa de gerar fluxo inválido → correção pelo Gemini ou recusa`, async () => {
        let n = 0;
        reply = (ctx) => {
          n++;
          const a = acts(ctx);
          if (n === 1) return edit(ctx.fluxograma.edges.filter((e) => e.to === a[1].id).map((e) => ({ op: 'remove_edge', from: e.from, to: e.to })));   // ilha
          return edit([{ op: 'remove_node', id: a[1].id }], { message: 'Removi o passo em vez de deixá-lo solto.' });
        };
        const r = await ask(code, type, text, 'Desligue o segundo passo do resto.');
        assert.strictEqual(n, 2, 'o Gemini recebeu os problemas da validação');
        sound(r, type);
        assert(r.warnings.some((w) => /recusada pela validação/.test(w)), 'explica a correção');
        n = 0;
        reply = (ctx) => { const a = acts(ctx); return edit(ctx.fluxograma.edges.filter((e) => e.to === a[1].id).map((e) => ({ op: 'remove_edge', from: e.from, to: e.to }))); };
        const r2 = await ask(code, type, text, 'Desligue o segundo passo do resto.');
        assert(r2.validation && !r2.validation.ok && /correção também falhou/.test(r2.message), 'sem correção possível: bloqueado e explicado');
      });
    }
  }

  console.log('Erros e esquema');
  const code = gen(DOCS.reembolso, 'raias'), text = DOCS.reembolso;
  await test('resposta fora do esquema → nova tentativa → erro claro, nada aplicado', async () => {
    failMode = 'garbage';
    const before = calls.length;
    const r = await ask(code, 'raias', text, 'Reduza os textos das caixas.');
    failMode = '';
    assert.strictEqual(calls.length - before, 2, 'tentou de novo uma vez');
    assert(r.error === 'schema' && /fora do formato/.test(r.message) && !r.previewCode);
  });
  await test('resposta fora do esquema corrigida na segunda tentativa', async () => {
    let n = 0;
    reply = (ctx) => (++n === 1 ? { intent: 'editar', message: 'x', operations: [{ op: 'pintar_de_azul' }], warnings: [], requiresConfirmation: true } : edit([{ op: 'update_node', id: acts(ctx)[0].id, label: 'Anexar comprovante' }], { changeKind: 'texto' }));
    const r = await ask(code, 'raias', text, 'Melhore o primeiro texto.');
    assert(n === 2 && !r.error);
  });
  await test('erro de chave (API_KEY_INVALID)', async () => {
    failMode = 'bad_key';
    const r = await ask(code, 'raias', text, 'Reduza os textos.');
    const st = await G.status(true);
    failMode = '';
    assert(r.error === 'bad_key' && /chave do Gemini foi recusada/.test(r.message) && !r.previewCode);
    assert(!st.ok && st.code === 'bad_key');
  });
  await test('Gemini sobrecarregado (503 em todos os modelos) e sem conexão', async () => {
    failMode = 'unavailable';
    const r = await ask(code, 'raias', text, 'Reduza os textos.');
    failMode = '';
    assert(r.error === 'overloaded' && /sobrecarregados/.test(r.message) && r.short === 'O Gemini está sobrecarregado no momento.', JSON.stringify(r).slice(0, 200));
    const keep = process.env.GEMINI_BASE_URL;
    process.env.GEMINI_BASE_URL = 'http://127.0.0.1:9/v1beta';
    const r2 = await ask(code, 'raias', text, 'Reduza os textos.');
    process.env.GEMINI_BASE_URL = keep;
    assert(r2.error === 'unavailable');
  });
  await test('padrão: JSON pedido por texto (sem saída estruturada da API), resposta com texto em volta é aceita', async () => {
    reply = () => 'Claro! Aqui está:\n```json\n' + JSON.stringify({ intent: 'informar', message: 'Tudo certo.', operations: [], warnings: [], requiresConfirmation: false }) + '\n```';
    const n = structuredSeen.length;
    const r = await ask(code, 'raias', text, 'Oi');
    assert(!r.error && r.info && r.message === 'Tudo certo.', JSON.stringify(r).slice(0, 200));
    assert.strictEqual(structuredSeen[n], false);
  });
  await test('GEMINI_STRUCTURED=on usa a saída estruturada da API', async () => {
    process.env.GEMINI_STRUCTURED = 'on';
    reply = () => ({ intent: 'informar', message: 'ok', operations: [], warnings: [], requiresConfirmation: false });
    const n = structuredSeen.length;
    const r = await ask(code, 'raias', text, 'Oi');
    delete process.env.GEMINI_STRUCTURED;
    assert(!r.error && structuredSeen[n] === true);
  });
  await test('raciocínio baixo (thinkingLevel low) para responder mais rápido', async () => {
    reply = () => ({ intent: 'informar', message: 'ok', operations: [], warnings: [], requiresConfirmation: false });
    await ask(code, 'raias', text, 'Oi');
    assert.deepStrictEqual(calls[calls.length - 1].thinking, { thinkingLevel: 'low' });
  });
  await test('modelo que não aceita thinkingConfig: repete sem o campo', async () => {
    failMode = 'nothinking';
    const r = await ask(code, 'raias', text, 'Oi');
    failMode = '';
    assert(!r.error && r.info, JSON.stringify(r).slice(0, 200));
    assert.strictEqual(calls[calls.length - 1].thinking, undefined);
  });
  await test('sobrecarga momentânea (503 uma vez): nova tentativa automática', async () => {
    process.env.GEMINI_RETRY_MS = '50';
    failMode = 'once503';
    const r = await ask(code, 'raias', text, 'Oi');
    assert(!r.error && r.info, 'a segunda tentativa funcionou');
  });
  await test('demora demais: erro "timeout" com mensagem própria (não "sem conexão")', async () => {
    process.env.GEMINI_TIMEOUT_MS = '300';
    failMode = 'slow';
    const r = await ask(code, 'raias', text, 'Reduza os textos.');
    failMode = ''; delete process.env.GEMINI_TIMEOUT_MS;
    assert(r.error === 'timeout' && r.short === 'O Gemini demorou demais para responder.' && /demorou demais/.test(r.message) && /0 s/.test(r.detail), JSON.stringify(r).slice(0, 300));
  });
  await test('modelo principal sobrecarregado ("high demand"): outro modelo Gemini responde', async () => {
    failMode = 'busyPrimary';
    reply = () => ({ intent: 'informar', message: 'Respondido pelo reserva.', operations: [], warnings: [], requiresConfirmation: false });
    const r = await ask(code, 'raias', text, 'Oi');
    failMode = '';
    assert(!r.error && r.message === 'Respondido pelo reserva.' && r.model === G.DEFAULT_FALLBACKS[0], JSON.stringify(r).slice(0, 200));
    assert(/gemini-3\.6-flash/.test(calls[calls.length - 1].url));
  });
  await test('GEMINI_FALLBACK_MODELS=off: sem reserva, erro "sobrecarregado" claro', async () => {
    process.env.GEMINI_FALLBACK_MODELS = 'off';
    failMode = 'busyPrimary';
    const r = await ask(code, 'raias', text, 'Oi');
    failMode = ''; delete process.env.GEMINI_FALLBACK_MODELS;
    assert(r.error === 'overloaded' && /HTTP 503/.test(r.detail));
  });
  await test('limite de uso (429)', async () => {
    failMode = 'quota';
    const r = await ask(code, 'raias', text, 'Reduza os textos.');
    failMode = '';
    assert(r.error === 'quota' && /cota/.test(r.message));
  });
  await test('sem chave configurada', async () => {
    const k = process.env.GEMINI_API_KEY; delete process.env.GEMINI_API_KEY;
    const r = await ask(code, 'raias', text, 'Reduza os textos.');
    const st = await G.status(false);
    process.env.GEMINI_API_KEY = k;
    assert(r.error === 'no_key' && r.message === 'Gemini ainda não configurado. Configure sua chave para conversar e modificar o fluxograma.');
    assert(!st.configured && st.message === r.message);
  });
  await test('status mascara a chave', async () => {
    const st = await G.status(true);
    assert(st.ok && st.configured && st.key === '••••cdef' && !JSON.stringify(st).includes('CHAVE-DE-TESTE'));
  });
  await test('esquema: rejeita intent/operação inválidos e campos ausentes', () => {
    assert(A.checkSchema({ intent: 'voar', message: '', operations: {}, warnings: [], requiresConfirmation: 'sim' }).length >= 4);
    assert(A.checkSchema({ intent: 'editar', message: 'm', operations: [{ op: 'add_edge', from: 'A' }], warnings: [], requiresConfirmation: true }).some((e) => /sem "to"/.test(e)));
    assert.deepStrictEqual(A.checkSchema({ intent: 'editar', message: 'm', operations: [{ op: 'layout' }], warnings: [], requiresConfirmation: false }), []);
  });
  await test('.env: grava e lê a chave só no servidor', () => {
    const fs = require('fs'), os = require('os'), path = require('path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gem-'));
    const k = process.env.GEMINI_API_KEY;
    G.saveDotEnv(dir, 'GEMINI_API_KEY', 'AIzaTESTE_123456789012345678901');
    assert(/GEMINI_API_KEY=AIzaTESTE_/.test(fs.readFileSync(path.join(dir, '.env'), 'utf8')));
    delete process.env.GEMINI_API_KEY; G.loadDotEnv(dir);
    assert.strictEqual(process.env.GEMINI_API_KEY, 'AIzaTESTE_123456789012345678901');
    process.env.GEMINI_API_KEY = k;
    assert(/^\.env$/m.test(fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8')), '.env fora do git');
  });

  mock.close();
  console.log(`\n${passed} passaram, ${failed} falharam`);
  process.exit(failed ? 1 : 0);
})();
