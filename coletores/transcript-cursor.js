// Uma sessão do agente do Cursor a partir da cauda do transcript: cwd, fim de turno e ações. Não lê prompt nem resposta.

import path from 'node:path';
import { acaoDaFerramenta, SIGLAS } from './acoes-sessao.js';

// Formato visto em 27/11/2026 (worker self-hosted no Omarchy, `~/.cursor/projects/<slug>/
// agent-transcripts/<id>/<id>.jsonl`): linhas `{role, message:{content}}` e `{type:'turn_ended'}`,
// SEM horário e SEM cwd. Quem chama carimba cada linha com `em` (cursor-arquivos.js) e passa o cwd da
// pasta-slug. As ferramentas têm nome próprio; aqui viram a equivalente do Claude Code para o
// mesmo filtro de acoes-sessao.js decidir o que pode sair (só caminho, programa e carta).
const EQUIVALENTE = {
  Read: (e) => ['Read', { file_path: e?.path }],
  Grep: (e) => ['Grep', { path: e?.path }],
  Glob: (e) => ['Glob', { path: e?.target_directory }],
  StrReplace: (e) => ['Edit', { file_path: e?.path }],
  Write: (e) => ['Write', { file_path: e?.path }],
  Shell: (e) => ['Bash', { command: e?.command }],
};

function acaoDoCursor(uso, em, siglas) {
  const entrada = uso.input;
  // MCP chega como CallDynamicTool. Nenhum `plane` foi visto ainda no Cursor; quando vier,
  // passa pelo mesmo filtro do MCP do Claude (só UUID válido sai).
  if (uso.name === 'CallDynamicTool') {
    if (entrada?.namespace !== 'plane' || typeof entrada?.toolName !== 'string') return null;
    return acaoDaFerramenta(`mcp__plane__${entrada.toolName}`, entrada.arguments, em, siglas);
  }
  const equivalente = EQUIVALENTE[uso.name]?.(entrada);
  if (!equivalente) return null;
  const acao = acaoDaFerramenta(...equivalente, em, siglas);
  if (!acao) return null;
  acao.ferramenta = uso.name;
  const dir = entrada?.working_directory;
  if (uso.name === 'Shell' && typeof dir === 'string' && path.isAbsolute(dir)) acao.caminho = path.normalize(dir);
  return acao;
}

// `linhas` = [{ o, em }] na ordem do arquivo.
export function sessaoCursor(linhas, { cwd = null, siglas = SIGLAS } = {}) {
  let fimDeTurno = false;
  const acoes = [];
  for (const { o, em } of linhas) {
    if (o?.type === 'turn_ended') { fimDeTurno = true; continue; }
    if (o?.role !== 'user' && o?.role !== 'assistant') continue;
    fimDeTurno = false;
    if (o.role !== 'assistant') continue;
    const conteudo = Array.isArray(o.message?.content) ? o.message.content : [];
    for (const b of conteudo) {
      if (b?.type !== 'tool_use' || typeof b.name !== 'string') continue;
      const acao = acaoDoCursor(b, em, siglas);
      if (acao) acoes.push(acao);
    }
  }
  return { cwd, fimDeTurno, acoes };
}

// A pasta-slug é o caminho do workspace com `/` (e o que não é letra ou dígito) virando `-`.
// Só o que o catálogo conhece volta como cwd; slug que não casa fica sem cwd e o projeto sai
// dos caminhos tocados. Espaço no nome (Mapa Khorvaire) segue a mesma regra, não conferida.
export const slugDoCaminho = (dir) => path.normalize(dir).replace(/^\/+/, '').replace(/[^A-Za-z0-9]+/g, '-');

export function cwdDoSlug(slug, dirs) {
  return dirs.find((d) => slugDoCaminho(d) === slug) ?? null;
}
