// Os transcripts do agente do Cursor na pasta dele e o carimbo de horário de cada linha (o formato não tem). Só lê metadados de arquivo.

import fs from 'node:fs/promises';
import path from 'node:path';

// Transcripts do Cursor: <slug>/agent-transcripts/<id>/<id>.jsonl. Os subagentes
// (<id>/subagents/*.jsonl) não viram droid, mas a escrita deles diz que a sessão anda:
// enquanto um subagente trabalha, o arquivo principal fica parado.
export async function transcriptsCursor(raizCursor, desde) {
  const achados = [];
  const dirs = async (d) => (await fs.readdir(d, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name);
  for (const slug of await dirs(raizCursor)) {
    const base = path.join(raizCursor, slug, 'agent-transcripts');
    for (const id of await dirs(base)) {
      const arquivo = path.join(base, id, `${id}.jsonl`);
      const st = await fs.stat(arquivo).catch(() => null);
      if (!st?.isFile()) continue;
      let ultimoMs = st.mtimeMs;
      const sub = path.join(base, id, 'subagents');
      for (const nome of await fs.readdir(sub).catch(() => [])) {
        if (!nome.endsWith('.jsonl')) continue;
        const ss = await fs.stat(path.join(sub, nome)).catch(() => null);
        if (ss && ss.mtimeMs > ultimoMs) ultimoMs = ss.mtimeMs;
      }
      if (ultimoMs >= desde) achados.push({ arquivo, mtimeMs: st.mtimeMs, size: st.size, slug, id, ultimoMs });
    }
  }
  return achados;
}

// Sem horário por linha no Cursor, cada linha ganha o mtime da primeira leitura que a viu: a
// fronteira de bytes de cada leitura fica guardada e a linha que começa antes dela é daquela
// leitura. Carimbar tudo com o mtime atual faria o Hangar (que anda por `em` novo) refazer as
// idas de todas as ações a cada escrita. Arquivo que encolheu foi regravado: recomeça.
const carimbos = new Map();
const MAX_MARCAS = 64;
const MAX_ARQUIVOS = 256;

export function carimbar(arquivo, { size, mtimeMs }, posicoes) {
  let marcas = carimbos.get(arquivo) ?? [];
  if (marcas.length && size < marcas.at(-1).ate) marcas = [];
  if (!marcas.length || size > marcas.at(-1).ate) marcas = [...marcas, { ate: size, em: new Date(mtimeMs).toISOString() }].slice(-MAX_MARCAS);
  carimbos.delete(arquivo);
  carimbos.set(arquivo, marcas);
  if (carimbos.size > MAX_ARQUIVOS) carimbos.delete(carimbos.keys().next().value);
  return posicoes.map((p) => (marcas.find((m) => p < m.ate) ?? marcas.at(-1)).em);
}
