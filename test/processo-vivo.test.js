// PAINEL-68: a trava da orquestração (.trava) com o mesmo critério do agendador: dono de outro
// boot ou com outro início é morto e a trava é recuperada; o mesmo processo segura. /proc falso.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TravaDisco } from '../orquestrador/trava.js';
import { registroVivo, SISTEMA_PROC } from '../orquestrador/processo-vivo.js';

const BOOT = 'boot-atual';
const BOOT_EM = Date.parse('2026-11-17T12:07:19Z');

async function montar({ inicios = {}, vivos = new Set([1060]), boot = BOOT } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'trava-'));
  const sistema = { boot: async () => ({ id: boot, em: boot ? BOOT_EM : null }), inicio: async pid => inicios[pid] ?? (pid === process.pid ? '42' : null) };
  const trava = new TravaDisco(dir, { sistema, processoVivo: p => vivos.has(p) });
  const caminho = path.join(dir, '.trava');
  // Uma trava deixada para trás, com mtime velho (a recuperação só olha depois de 30 s).
  const deixar = async dono => {
    await fs.mkdir(caminho);
    await fs.writeFile(path.join(caminho, 'dono.json'), JSON.stringify(dono));
    await fs.utimes(caminho, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  };
  return { trava, caminho, deixar };
}

test('queda de energia com a trava segura: dono.json antigo (só pid) de antes do boot, pid agora de um daemon, é recuperado', async () => {
  const { trava, deixar } = await montar();
  await deixar({ pid: 1060, quando: '2026-11-15T18:44:49.387Z' });
  assert.equal(await trava.segurar(async () => 'segurou'), 'segurou');
});

test('dono.json novo: outro boot ou outro início é recuperado; o mesmo processo segura', async () => {
  const outroBoot = await montar({ inicios: { 1060: '6823' } });
  await outroBoot.deixar({ pid: 1060, quando: '2026-11-20T10:00:00Z', boot: 'boot-velho', inicio: '6823' });
  assert.equal(await outroBoot.trava.segurar(async () => 1), 1);

  const outroInicio = await montar({ inicios: { 1060: '6823' } });
  await outroInicio.deixar({ pid: 1060, quando: '2026-11-20T10:00:00Z', boot: BOOT, inicio: '100' });
  assert.equal(await outroInicio.trava.segurar(async () => 2), 2);

  const mesmo = await montar({ inicios: { 1060: '6823' } });
  await mesmo.deixar({ pid: 1060, quando: '2026-11-20T10:00:00Z', boot: BOOT, inicio: '6823' });
  assert.equal(await mesmo.trava.recuperar(), undefined);
  await assert.doesNotReject(fs.access(path.join(mesmo.caminho, 'dono.json')), 'dono vivo: a trava fica');
});

test('quem segura grava boot e início no dono.json; sem /proc, só pid e quando', async () => {
  const { trava, caminho } = await montar();
  const visto = await trava.segurar(async () => JSON.parse(await fs.readFile(path.join(caminho, 'dono.json'), 'utf8')));
  assert.deepEqual([visto.pid, visto.boot, visto.inicio], [process.pid, BOOT, '42']);
  const semProc = await montar({ boot: null, inicios: {} });
  semProc.trava.sistema = { boot: async () => ({ id: null, em: null }), inicio: async () => null };
  const sem = await semProc.trava.segurar(async () => JSON.parse(await fs.readFile(path.join(semProc.caminho, 'dono.json'), 'utf8')));
  assert.deepEqual(Object.keys(sem).sort(), ['pid', 'quando']);
});

test('sem /proc legível a trava antiga segue pelo pid: daemon vivo no número segura (falha fechada, como antes)', async () => {
  const vivo = await registroVivo({ pid: 1060 }, { gravadoEm: Date.parse('2026-11-15T18:44:49Z'),
    sistema: { boot: async () => ({ id: null, em: null }), inicio: async () => null }, processoVivo: () => true });
  assert.equal(vivo, true);
});

test('a trava real (sem injeção) usa o /proc desta máquina', () => {
  assert.equal(new TravaDisco(os.tmpdir()).sistema, SISTEMA_PROC);
});

test('marca da trava: leitura do /proc que falhou não fica guardada; a próxima trava tenta de novo', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'trava-'));
  let falhar = true;
  const sistema = { boot: async () => { if (falhar) throw new Error('EMFILE'); return { id: BOOT, em: BOOT_EM }; }, inicio: async () => '42' };
  const trava = new TravaDisco(dir, { sistema });
  const ler = () => trava.segurar(async () => JSON.parse(await fs.readFile(path.join(dir, '.trava', 'dono.json'), 'utf8')));
  assert.equal((await ler()).boot, undefined);
  falhar = false;
  assert.equal((await ler()).boot, BOOT);
});
