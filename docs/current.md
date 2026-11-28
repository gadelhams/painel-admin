# painel-admin — estado real (28/11/2026)

Só o que vale hoje, medido no Omarchy. Histórico em `historico/`;
mecanismos em [`arquitetura.md`](arquitetura.md) (um arquivo por mecanismo).

## No ar

- `painel-admin.service` em `127.0.0.1:7777` (`/` e `/c3po/`); do tailnet
  (menos o racknerd), `https://painel.vpn.astargne.com` com o login do dono.
  Backlog do **Plane** (Guest "painel").
- **Hangar** é a entrada: naves, droids das sessões vivas (Claude, Codex,
  Cursor e painéis do Herdr), C-3PO, Steam por
  nave, com prazo ou até o dono cancelar ([hangar](arquitetura/hangar.md)). Abas: Projetos · Backlog · Decisões ·
  Orquestração · Contas · Chaves · Docs.
- **Frota** F2–F4 feitas: play por nave, zelador, reserva
  (`scripts/reservar.mjs`), READY TO DEV pelo zelador, despacho do Hangar
  inteiro, CLIs e aceite sob bwrap ([plano](plano-frota-do-hangar.md)).
  Com `.orquestrador.json`: CAD, CKBL, EMU, PAINEL, PLAYER, SUPER. Play ligado nas
  10 naves (27/11); a unit tem `ORQ_AGENDADOR=true` (01/11) e o
  zelador teto de 100/dia (`zelador.conf`). O PRONTA tira do
  Backlog e declara "Dependências: nenhuma"; o painel veta citação de carta sem
  relação e a prosa o zelador julga (PAINEL-62, [preparo](plano-frota-preparo.md)).
  A nave diz quando o play está ligado mas nada roda e quando sai a próxima
  volta, a 1ª 2 min após o arranque (PAINEL-61).
- **Mesa de decisão** grava como Painel Admin por SSO; decisão fechada no
  chat vira cartão do C-3PO, gravado com um toque
  ([plano](plano-mesa-de-decisao.md)). **Memória L1** do C-3PO editável em
  `/c3po/#memoria`; reflexão 03:30 por timer.
- Rollback provado; tag `painel-estavel-20261101` ([operacao](operacao.md)).

## Falta só o dono (PAINEL-42)

1. Prova de voz no Windows (PAINEL-39).
2. Uma decisão real pela mesa (roteiro no plano da mesa).
3. Smoke do SSO no Windows: `node e2e/windows-sso-smoke.mjs`.
4. Confirmar que não houve jogo nativo: a frota só rodou as 2 tentativas do
   PLAYER-38; a "Steam livre" do CKBL foi ligada por você em 01/11 01:13
   até 13:13 UTC.

## Portão

`npm test` 561 e Playwright 53 (28/11), check-docs com acervo (teto 30 mil
por doc). Sem linter: o portão monta o painel real com falsos e confere
mapa, imports e tamanho. `main` no GitHub.
