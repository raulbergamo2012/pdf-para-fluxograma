/* Teste de ponta a ponta pelo SERVIDOR REAL (o mesmo caminho do navegador: POST /api/generate).
 *   node tests/e2e_api.js          (também roda em: npm test)
 *
 * 1. Atividade obrigatória NUNCA vira pergunta opcional ("Deseja…?"/"Precisa…?"), em várias formas de escrever
 *    um passo obrigatório. Falha se isso acontecer — inclusive se a correção estiver numa lógica que o servidor não usa.
 * 2. Opcional explícito continua virando escolha (o teste não passa "desligando" as decisões).
 * 3. A resposta identifica versão, esquema, motor, gerador e prompt; cada geração tem um identificador próprio.
 * 4. Motor recarregável: com o servidor rodando, uma mudança em lib/ vale já no pedido seguinte (sem reiniciar).
 * 5. Arquivos da tela saem com "?v=" (o navegador não mistura versões) e sem cache.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = process.env.FLUXO_ROOT || path.join(__dirname, '..');   // FLUXO_ROOT: testar outra cópia (ex.: versão antiga)
const results = [];
// Gemini simulado: responde no formato da API (generateContent) com uma operação de texto sobre o 1º passo
const http = require('http');
let GEM_PORT = 0;
const gemCalls = [];
const gemMock = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.method === 'GET') return res.end('{"name":"models/x"}');
    const j = JSON.parse(b); gemCalls.push({ key: req.headers['x-goog-api-key'], body: j });
    const t = j.contents[j.contents.length - 1].parts[0].text;
    const ctx = JSON.parse(/CONTEXTO ATUAL \(JSON\):\n([\s\S]*?)\n\nPEDIDO DO USUÁRIO:/.exec(t)[1]);
    const first = ctx.fluxograma.nodes.find((n) => n.type === 'process' || n.type === 'io');
    const fix = [{ op: 'update_node', id: first.id, label: 'Registrar pedido' }];
    const out = (j.systemInstruction.parts[0].text.includes('atuando como REVISOR'))
      ? { summary: 'Bom, com um texto a melhorar.', scores: { fidelidade: 90, logica: 90, decisoes: 90, visual: 85, textos: 70, regrasTipo: 90 }, problems: first.label === 'Registrar pedido' ? [] : [{ severity: 'melhoria', category: 'textos', element: first.id, title: 'Texto pouco claro', description: 'd', reason: 'r', pdfExcerpt: 'O vendedor registra o pedido no sistema', suggestion: 'Registrar pedido', operations: fix }] }
      : { intent: 'editar', changeKind: 'texto', message: 'Encurtei o primeiro texto.', operations: fix, warnings: [], requiresConfirmation: true };
    res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(out) }] } }] }));
  });
});
const t = async (name, fn) => { try { await fn(); results.push(['✔', name]); } catch (e) { results.push(['✘', `${name} — ${e.message.split('\n')[0]}`]); process.exitCode = 1; } };

function start(dir, port) {
  // Gemini: aponta para um servidor simulado local (nada vai ao Google; a chave de teste prevalece sobre um .env real)
  const p = spawn(process.execPath, ['server.js'], { cwd: dir, env: { ...process.env, PORT: String(port), NO_BROWSER: '1', GEMINI_API_KEY: 'CHAVE-E2E-0123456789abcdefWXYZ', GEMINI_BASE_URL: `http://127.0.0.1:${GEM_PORT}/v1beta`, GEMINI_MODEL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  p.stdout.on('data', (d) => { log += d; });
  p.stderr.on('data', (d) => { log += d; });
  return { p, log: () => log, ready: (async () => { for (let i = 0; i < 80; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await new Promise((r) => setTimeout(r, 100)); } } throw new Error('servidor não subiu: ' + log); })() };
}
const post = async (port, body) => (await fetch(`http://127.0.0.1:${port}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'regras', ...body }) })).json();
const decisions = (code) => [...String(code).matchAll(/^\s*([A-Za-z_]\w*)\s*\{"?([^"}]+)"?\}/gm)].map((m) => m[2]);
const labels = (code) => [...String(code).matchAll(/^\s*([A-Za-z_]\w*)\s*(?:\[\/|\[)"?([^"\]/]+)"?(?:\/\]|\])/gm)].map((m) => m[2]);
const OPT_Q = /^(deseja|desejar|quer|precisa|necessita|vai)\b/i;

// formas de escrever um passo OBRIGATÓRIO (nenhuma traz marca de opcional) — genéricas, de domínios diferentes
const MANDATORY = [
  ['O usuário pode selecionar o tipo de conta na lista.', /^Selecionar tipo de conta/],
  ['Você pode digitar o número do pedido no campo de busca.', /^Digitar número do pedido/],
  ['O atendente pode preencher a ficha do paciente.', /^Preencher ficha do paciente/],
  ['É possível acessar o painel pelo menu principal.', /^Acessar painel/],
  ['O cliente pode confirmar o endereço de entrega.', /^Confirmar endereço de entrega/],
  ['O operador pode avançar para a próxima tela.', /^Avançar/],
  ['O técnico deve registrar o número de série do equipamento.', /^Registrar número de série/],
  ['É necessário informar o CPF do titular.', /^Informar CPF do titular/],
];

(async () => {
  await new Promise((r) => gemMock.listen(0, '127.0.0.1', r));
  GEM_PORT = gemMock.address().port;
  const port = 3400 + Math.floor(Math.random() * 300);
  const srv = start(ROOT, port);
  await srv.ready;
  try {
    await t('obrigatória nunca vira pergunta opcional (8 formas de escrever, pelo servidor real)', async () => {
      const text = `Procedimento de atendimento\n\n${MANDATORY.map(([s], i) => `${i + 1}. ${s}`).join('\n')}\n${MANDATORY.length + 1}. O sistema registra o atendimento.`;
      const r = await post(port, { text, title: 'Atendimento', type: 'raias' });
      assert(r.code, 'sem código: ' + JSON.stringify(r).slice(0, 200));
      const opt = decisions(r.code).filter((d) => OPT_Q.test(d));
      assert(!opt.length, 'atividade obrigatória virou pergunta opcional: ' + opt.join(' | '));
      const ls = labels(r.code);
      for (const [s, re] of MANDATORY) assert(ls.some((l) => re.test(l)), `passo obrigatório ausente ("${s}") — rótulos: ${ls.join(' | ')}`);
      assert(!decisions(r.code).length, 'nenhum losango sem condição no texto: ' + decisions(r.code).join(' | '));
    });

    await t('opcional explícito continua virando escolha com Sim/Não', async () => {
      const text = 'Inscrição\n\n1. O aluno preenche a ficha.\n2. Se desejar, o aluno anexa uma carta de apresentação.\n3. O aluno envia a ficha (opcional: com foto).\n4. A secretaria confirma a inscrição.';
      const r = await post(port, { text, title: 'Inscrição', type: 'raias' });
      const ds = decisions(r.code);
      assert(ds.some((d) => /anexar carta/i.test(d)), 'escolha "se desejar" ausente: ' + ds.join(' | '));
      assert(/-->\|Sim\|/.test(r.code) && /-->\|Não\|/.test(r.code), 'saídas Sim/Não');
    });

    await t('resposta identifica versão, esquema, motor, gerador e prompt; cada geração é nova', async () => {
      const body = { text: 'Teste\n1. Abra o portal.\n2. Preencha o formulário.\n3. Envie o pedido.', title: 'T', type: 'raias' };
      const a = await post(port, body), b = await post(port, body);
      const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
      assert.strictEqual(a.engine.app, pkg.version, 'versão');
      assert(a.engine.schema >= 5 && /^[0-9a-f]{12}$/.test(a.engine.build), 'esquema/motor: ' + JSON.stringify(a.engine));
      assert(/regras/.test(a.engine.generator) && /nenhum/.test(a.engine.prompt), 'gerador/prompt: ' + JSON.stringify(a.engine));
      assert(a.engine.genId && a.engine.genId !== b.engine.genId, 'identificador próprio por geração');
      assert(/Gerado \[/.test(srv.log()), 'registro no console do servidor');
    });

    await t('diagnóstico informa versão, branch, commit, pasta servida e impressões digitais', async () => {
      const d = await (await fetch(`http://127.0.0.1:${port}/api/diagnostico`)).json();
      const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
      assert.strictEqual(d.app, pkg.version, 'versão');
      assert.strictEqual(path.resolve(d.dir), path.resolve(ROOT), 'pasta servida: ' + d.dir);
      assert(d.branch && d.branch !== '?' && d.commit && d.commit !== '?', 'branch/commit: ' + JSON.stringify(d.buildInfo));
      assert(/^[0-9a-f]{12}$/.test(d.files['public/app.js']) && /^[0-9a-f]{12}$/.test(d.files['lib/heuristic.js']), 'impressões digitais');
      const crypto = require('crypto');
      assert.strictEqual(d.files['server.js'], crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'server.js'))).digest('hex').slice(0, 12), 'impressão do server.js confere com o disco');
    });

    await t('Assistente pelo servidor real: prévia validada, tipo preservado, chave nunca vai à página', async () => {
      const text = 'Pedido\n1. O vendedor registra o pedido.\n2. O estoque separa os itens.\n3. O estoque confere a separação.\n4. A expedição envia a mercadoria.';
      const g = await post(port, { text, title: 'Pedido', type: 'raias' });
      const call = async (request, extra = {}) => (await fetch(`http://127.0.0.1:${port}/api/assistant`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: g.code, type: 'raias', text, request, useAI: false, ...extra }) })).json();
      const lbl = labels(g.code).find((l) => /separ/i.test(l));
      const a = await call(`renomeie "${lbl}" para "Separar produtos"`);
      assert(a.previewCode && /^%% tipo: raias/.test(a.previewCode) && a.validation.ok, 'prévia: ' + JSON.stringify(a).slice(0, 300));
      assert(a.previewCode.includes('Separar produtos') && g.code.includes(lbl), 'prévia não altera o original');
      const b = await call('separe os responsáveis em raias', {});
      assert(b.incompatibleRequest === undefined || b.type === 'raias', 'Funcional aceita raias');
      const c = await (await fetch(`http://127.0.0.1:${port}/api/assistant`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: g.code.replace('%% tipo: raias', '%% tipo: processo'), type: 'processo', text, request: 'separe os responsáveis em raias', useAI: false }) })).json();
      assert(c.incompatibleRequest && /não é compatível com o tipo selecionado/.test(c.message), 'incompatível com Processo');
      const q = await (await fetch(`http://127.0.0.1:${port}/api/assistant/quick`)).json();
      assert(q.raias.length === 12 && q.processo.length === 11, 'comandos rápidos por tipo');
      const cfg = await (await fetch(`http://127.0.0.1:${port}/api/config`)).json();
      assert(!/sk-|api[_-]?key"\s*:\s*"[^"]{8,}/i.test(JSON.stringify(cfg)), 'a configuração pública não expõe chaves');
      const js = await (await fetch(`http://127.0.0.1:${port}/app.js`)).text();
      assert(/\/api\/gemini\/analyze/.test(js) && !/x-api-key|Bearer /.test(js), 'a página nunca chama a IA diretamente nem usa chaves');
      assert(/Assistente tipo=raias/.test(srv.log()), 'registro do assistente no console');
    });

    await t('Gemini pelo servidor real: status, edit-flow (prévia), diff, análise, correção e reanálise; chave só no servidor', async () => {
      const st = await (await fetch(`http://127.0.0.1:${port}/api/gemini/status`)).json();
      assert(st.configured && st.key === '••••WXYZ' && !JSON.stringify(st).includes('CHAVE-E2E'), 'status mascara a chave: ' + JSON.stringify(st));
      const text = 'Pedido\n1. O vendedor registra o pedido no sistema.\n2. O estoque separa os itens.\n3. A expedição envia a mercadoria.';
      for (const type of ['processo', 'decisao', 'raias']) {
        const g = await post(port, { text, title: 'Pedido', type });
        const r = await (await fetch(`http://127.0.0.1:${port}/api/gemini/edit-flow`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: g.code, type, request: 'O primeiro texto ficou longo, encurte.', text, history: [{ role: 'user', text: 'oi' }, { role: 'bot', text: 'olá' }] }) })).json();
        assert(r.previewCode && r.previewCode.includes('Registrar pedido') && r.validation.ok && r.type === type, `${type}: ` + JSON.stringify(r).slice(0, 300));
        assert(new RegExp(`^%% tipo: ${type}`, 'm').test(r.previewCode), 'tipo preservado');
        const d = await (await fetch(`http://127.0.0.1:${port}/api/flow/diff`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: g.code, to: r.previewCode }) })).json();
        assert(d.diff.changed.length === 1, 'diff');
      }
      // revisor: análise → correção (prévia) → reanálise com comparação
      const g = await post(port, { text, title: 'Pedido', type: 'processo' });
      const call = async (u, b) => (await fetch(`http://127.0.0.1:${port}${u}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })).json();
      const an = await call('/api/gemini/analyze', { code: g.code, type: 'processo', text });
      assert(an.scores && an.classification && an.problems.some((p) => p.title === 'Texto pouco claro' && p.safe), 'análise: ' + JSON.stringify(an).slice(0, 300));
      const fx = await call('/api/gemini/fix', { code: g.code, type: 'processo', text, problems: an.problems.filter((p) => p.safe) });
      assert(fx.previewCode && fx.validation.ok && fx.fixed.length, 'correção');
      const an2 = await call('/api/gemini/analyze', { code: fx.previewCode, type: 'processo', text, previous: an, changes: 1 });
      assert(an2.comparison && an2.comparison.before === an.scores.geral && an2.comparison.resolved.length, 'reanálise com comparação');
      assert(/Gemini análise tipo=processo/.test(srv.log()) && /Gemini correção/.test(srv.log()), 'registro da análise e da correção');
      const gemReviewCalls = gemCalls.filter((c) => c.body.systemInstruction.parts[0].text.includes('atuando como REVISOR'));
      assert(gemReviewCalls.length >= 2);
      const last = [...gemCalls].reverse().find((c) => !c.body.systemInstruction.parts[0].text.includes('atuando como REVISOR') && c.body.contents.length === 3);
      assert(last.key === 'CHAVE-E2E-0123456789abcdefWXYZ', 'a chave vai do servidor para o Gemini no cabeçalho');
      assert(last.body.contents.length === 3 && last.body.contents[0].role === 'user' && last.body.contents[1].role === 'model', 'histórico da conversa');
      assert(/texto/.test(JSON.stringify(last.body.contents[2])) && /FORMATO DA RESPOSTA[\s\S]*"intent"/.test(last.body.systemInstruction.parts[0].text), 'contexto + esquema da resposta');
      const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
      assert(/Analisar com Gemini/.test(html) && /Editor manual/.test(html), 'Analisar com Gemini + Editor manual');
      assert(!/Comandos rápidos locais|Pedir ajuste|id="aiRedoAll"|Sugestões de ajustes/.test(html), 'sem Pedir ajuste, Refazer e comandos locais');
      assert(!/CHAVE-E2E/.test(html) && !/CHAVE-E2E/.test(await (await fetch(`http://127.0.0.1:${port}/app.js`)).text()), 'a chave nunca vai para a página');
      assert(/Gemini tipo=raias/.test(srv.log()), 'registro no console');
    });

    await t('arquivos da tela com "?v=" e sem cache', async () => {
      const res = await fetch(`http://127.0.0.1:${port}/`);
      const html = await res.text();
      assert(/app\.js\?v=\d+\.\d+\.\d+-[0-9a-f]+/.test(html) && /name="app-version"/.test(html), 'index.html sem versão');
      assert.strictEqual(res.headers.get('cache-control'), 'no-store');
      const js = await (await fetch(`http://127.0.0.1:${port}/app.js`)).text();
      assert(/from '\.\/[\w-]+\.mjs\?v=/.test(js), 'importações sem versão');
    });
  } finally { srv.p.kill(); }

  await t('motor recarregável: mudança em lib/ vale no pedido seguinte, sem reiniciar o servidor', async () => {
    // cópia do projeto numa pasta temporária (o repositório não é alterado)
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fluxo-e2e-'));
    for (const d of ['lib', 'public']) fs.cpSync(path.join(ROOT, d), path.join(tmp, d), { recursive: true });
    for (const f of ['server.js', 'package.json']) fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
    const p2 = 3800 + Math.floor(Math.random() * 100);
    const s2 = start(tmp, p2);
    await s2.ready;
    try {
      const body = { text: 'Teste\n1. Abra o portal.\n2. Preencha o formulário.', title: 'T', type: 'raias' };
      const a = await post(p2, body);
      // muda o motor só nesta cópia: o esquema passa a 99 e o rótulo de início passa a "Começo do teste"
      const v = path.join(tmp, 'lib', 'version.js');
      fs.writeFileSync(v, fs.readFileSync(v, 'utf8').replace(/const SCHEMA_VERSION = \d+;/, 'const SCHEMA_VERSION = 99;'));
      const pl = path.join(tmp, 'lib', 'pipeline.js');
      fs.writeFileSync(pl, fs.readFileSync(pl, 'utf8').replace('const out = toMermaid(model);', "for (const n of model.nodes.values()) if (n.type === 'start') n.label = 'Começo do teste';\n    const out = toMermaid(model);"));
      await new Promise((r) => setTimeout(r, 50));
      const b = await post(p2, body);
      assert.notStrictEqual(a.engine.build, b.engine.build, 'impressão digital do motor não mudou');
      assert.strictEqual(b.engine.schema, 99, 'esquema novo não carregado');
      assert(/Começo do teste/.test(b.code) && !/Começo do teste/.test(a.code), 'a regra nova não entrou sem reiniciar');
      assert(/Motor recarregado/.test(s2.log()), 'recarga registrada no console');
    } finally { s2.p.kill(); fs.rmSync(tmp, { recursive: true, force: true }); }
  });

  gemMock.close();
  for (const [ok, name] of results) console.log(`${ok} ${name}`);
  console.log(results.every((r) => r[0] === '✔') ? `\n✔ ${results.length} testes de ponta a ponta aprovados` : '\n✘ há testes de ponta a ponta com falha');
})();
