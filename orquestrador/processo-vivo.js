// "Ainda é o mesmo processo?" para registros em disco que guardam um pid (trava da orquestração, agendador): boot do kernel e início do processo pelo /proc. Não grava nem decide quem segura o quê.
//
// PAINEL-68: depois do reinício da máquina em 17/11/2026 o pid gravado no agendador.json era o
// do tailscaled, e o zelador ficou parado seis dias contando um processo do root como "outra
// instância". O número sozinho não identifica o processo: o registro guarda o `boot_id` do
// kernel e o início (campo 22 de /proc/<pid>/stat, em ticks desde o boot). Outro boot ou outro
// início é processo morto. Sem /proc legível vale só o pid (kill 0, EPERM conta como vivo):
// falha fechada, ninguém toma o que pode estar vivo.
import fs from 'node:fs/promises';
import path from 'node:path';

// Registro antigo (só pid) com marca de tempo mais antiga que o boot morreu com o boot. A folga
// cobre o acerto do relógio pelo NTP logo depois do boot: o `btime` do kernel é relógio de parede
// menos uptime e anda junto com um salto do relógio, a marca gravada não.
const FOLGA_BOOT_MS = 10 * 60_000;

// Início do processo em ticks desde o boot (campo 22 de /proc/<pid>/stat); null = não existe ou não li.
export async function inicioDoPid(pid, raizProc = '/proc') {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  const bruto = await fs.readFile(path.join(raizProc, String(pid), 'stat'), 'utf8').catch(() => null);
  if (!bruto) return null;
  const campos = bruto.slice(bruto.lastIndexOf(')') + 2).split(' ');
  return campos[19] ?? null;
}

// { id: boot_id ou null, em: instante do boot em ms ou null }.
export async function bootDaMaquina(raizProc = '/proc') {
  const id = await fs.readFile(path.join(raizProc, 'sys', 'kernel', 'random', 'boot_id'), 'utf8').then(t => t.trim()).catch(() => '');
  const btime = await fs.readFile(path.join(raizProc, 'stat'), 'utf8').then(t => Number(/^btime (\d+)$/m.exec(t)?.[1])).catch(() => NaN);
  return { id: id || null, em: Number.isFinite(btime) && btime > 0 ? btime * 1000 : null };
}

// O boot não muda enquanto este processo vive: lido uma vez, e só o acerto fica guardado (falha
// transitória guardada viraria modo degradado pelo resto da vida do processo). Guardar também
// encurta a janela da trava entre julgar o dono e renomear a trava órfã.
let bootGuardado = null;
async function bootUmaVez() {
  if (bootGuardado) return bootGuardado;
  const b = await bootDaMaquina();
  if (b.id && b.em !== null) bootGuardado = b;
  return b;
}
export const SISTEMA_PROC = Object.freeze({ boot: bootUmaVez, inicio: pid => inicioDoPid(pid) });

export const pidVivo = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// Os campos que o registro de quem segura deve levar além do pid (vazio sem /proc).
export async function marcaDoProcesso(pid, sistema = SISTEMA_PROC, boot = null) {
  const b = boot ?? await sistema.boot();
  const inicio = await sistema.inicio(pid);
  return { ...(b.id ? { boot: b.id } : {}), ...(inicio !== null ? { inicio } : {}) };
}

// O processo que gravou `registro` ({ pid, boot?, inicio? }; `gravadoEm` em ms) ainda é este pid?
// Na dúvida, vivo.
export async function registroVivo(registro, { gravadoEm = NaN, sistema = SISTEMA_PROC, processoVivo = pidVivo, boot = null } = {}) {
  const b = boot ?? await sistema.boot();
  if (registro.boot && b.id && registro.boot !== b.id) return false;
  if (registro.inicio != null) {
    const inicio = await sistema.inicio(registro.pid);
    // null é "não existe" ou "não li": o kill(0) separa os dois.
    return inicio === null ? processoVivo(registro.pid) : inicio === registro.inicio;
  }
  if (!registro.boot && b.em !== null && Number.isFinite(gravadoEm) && gravadoEm < b.em - FOLGA_BOOT_MS) return false;
  return processoVivo(registro.pid);
}
