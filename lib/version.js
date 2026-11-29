'use strict';
/**
 * Versão do gerador — o que identifica um fluxograma gerado:
 *   APP_VERSION     versão do projeto (package.json), lida do DISCO a cada chamada (não da memória do processo)
 *   SCHEMA_VERSION  versão do esquema dos fluxogramas: sobe quando as regras de interpretação/estrutura mudam de forma
 *                   que um resultado antigo não vale mais. Itens do histórico com esquema menor são reanalisados.
 *   ENGINE_BUILD    impressão digital do CONTEÚDO de lib/*.js (12 caracteres): muda a cada alteração do motor, mesmo
 *                   sem trocar a versão — é o que prova qual código gerou um resultado.
 *   PROMPT_ID       identificação do prompt enviado à IA (tipo + hash do texto do prompt de sistema).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SCHEMA_VERSION = 5;   // 5 = v4.1.0: decisões só com evidência, cobertura, 20 critérios, motor recarregável
const LIB = __dirname;
const ROOT = path.join(__dirname, '..');

function appVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; } catch { return '?'; }
}
/** assinatura barata (nome + tamanho + data) — detecta quando lib/ mudou no disco */
function libStamp() {
  return fs.readdirSync(LIB).filter((f) => f.endsWith('.js')).sort()
    .map((f) => { const st = fs.statSync(path.join(LIB, f)); return `${f}:${st.size}:${st.mtimeMs}`; }).join('|');
}
/** impressão digital do conteúdo do motor */
function engineBuild() {
  const h = crypto.createHash('sha256');
  for (const f of fs.readdirSync(LIB).filter((x) => x.endsWith('.js')).sort()) h.update(f).update(fs.readFileSync(path.join(LIB, f)));
  return h.digest('hex').slice(0, 12);
}
const promptId = (type, systemPrompt) => `${type}-${crypto.createHash('sha256').update(String(systemPrompt)).digest('hex').slice(0, 10)}`;

module.exports = { SCHEMA_VERSION, appVersion, libStamp, engineBuild, promptId };
