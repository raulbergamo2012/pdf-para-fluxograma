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

const SCHEMA_VERSION = 9;   // 9 = v4.2.0 (Funcional: verificação sem "se", E/S explícita, fases com nome, resultado final, 23 critérios)
                            // (v4.3.0 não muda o esquema: o Assistente não altera as regras de geração, então nada do histórico é refeito)
                            // 8 = v4.1.3 (substantivo depois de "e" não vira verbo; verbo sem objeto + ação = duas atividades)
                            // 7 = v4.1.2 (rótulos: palavras em -ar, "uma das X", duas ações, aberturas, maiúsculas)
                            // 6 = v4.1.1 (atualização geral: resultados das versões anteriores são refeitos)
                            // 5 = v4.1.0: decisões só com evidência, cobertura, 20 critérios, motor recarregável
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

/**
 * Branch/commit de onde veio o código: do git (se a pasta for um clone) ou do build.json que acompanha os arquivos
 * (quem copia a pasta sem o .git também sabe de qual commit ela veio). testTag: identificador TEMPORÁRIO mostrado na
 * tela para confirmar a atualização (vazio = não mostra).
 */
function buildInfo() {
  let info = {};
  try { info = JSON.parse(fs.readFileSync(path.join(ROOT, 'build.json'), 'utf8')); } catch { /* sem build.json */ }
  try {
    if (fs.existsSync(path.join(ROOT, '.git'))) {
      const { execSync } = require('child_process');
      const run = (c) => execSync(c, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).toString().trim();
      info = { ...info, branch: run('git rev-parse --abbrev-ref HEAD'), commit: run('git rev-parse --short HEAD'), source: 'git' };
    }
  } catch { /* git ausente */ }
  return { branch: info.branch || '?', commit: info.commit || '?', builtAt: info.builtAt || '', testTag: info.testTag || '', source: info.source || (info.commit ? 'build.json' : 'desconhecida') };
}
/** impressão digital (12 caracteres) de um arquivo do app — para comparar com o GitHub */
function fileHash(rel) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex').slice(0, 12); } catch { return 'ausente'; }
}

module.exports = { SCHEMA_VERSION, appVersion, libStamp, engineBuild, promptId, buildInfo, fileHash };
