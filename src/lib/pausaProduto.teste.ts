/**
 * Testes do estado de cada produto no acompanhamento da campanha (pausar
 * produto, migration 0047). O FrontEND não tem runner configurado:
 *   npx tsx src/lib/pausaProduto.teste.ts
 */
import type { DisparoDetalhe } from "./api"
import { produtosDaCampanha, resumoDaLista } from "./pausaProduto"

let falhas = 0
const ok = (nome: string, cond: boolean, extra?: unknown) => {
  console.log(`${cond ? "ok    " : "FALHOU"} ${nome}`)
  if (!cond) { console.log("       ", extra); falhas++ }
}

const disparo = (c: Partial<DisparoDetalhe>): DisparoDetalhe => ({
  id: 1, titulo: "Ofertas", mensagem: "", farmacia_id: null, quando: "agendado",
  status: "agendado", repetir: "diario", repetir_ate: null, repetir_produtos: false,
  permitir_fim_de_semana: false, agendado_para: null, proximo_envio: null,
  ultimo_envio: null, criado_em: "2026-11-23T10:00:00Z", horarios: [], grupos: [],
  cursor_midia: 0, produtos: ["p0", "p1", "p2", "p3", "p4", "p5"],
  produtos_pausados: [], produtos_pulados: [],
  ...c,
})

const estados = (d: DisparoDetalhe) => produtosDaCampanha(d).map((p) => p.estado)

// ── Rodízio sem volta ──────────────────────────────────────────────────────
{
  const d = disparo({ cursor_midia: 4, produtos_pausados: [1], produtos_pulados: [1] })
  ok("pulado pausado NÃO aparece como já postado",
     JSON.stringify(estados(d)) === JSON.stringify(["saiu", "pausado", "saiu", "saiu", "na_fila", "na_fila"]),
     estados(d))
  const p1 = produtosDaCampanha(d)[1]
  ok("pausado que perdeu a vez avisa que sai logo ao reativar", p1.perdeuAVez && p1.podeReativar)
  ok("já postado não tem botão de pausar (não volta a sair)", !produtosDaCampanha(d)[0].podePausar)
  ok("o que ainda vai sair pode ser pausado", produtosDaCampanha(d)[4].podePausar)

  const r = resumoDaLista(produtosDaCampanha(d))
  ok("resumo conta 3 postados, 2 faltando e 1 pausado",
     r.sairam === 3 && r.faltam === 2 && r.pausados === 1, r)
}
{
  // Reativado depois de perder a vez: continua pulado no banco até sair
  const d = disparo({ cursor_midia: 4, produtos_pausados: [], produtos_pulados: [1] })
  ok("reativado que perdeu a vez aparece como 'sai na próxima'", estados(d)[1] === "devendo")
}

// ── Rodízio com volta ──────────────────────────────────────────────────────
{
  const d = disparo({ cursor_midia: 3, repetir_produtos: true })
  ok("com volta, o que já saiu ainda pode ser pausado (sai de novo na próxima volta)",
     produtosDaCampanha(d)[0].podePausar)
}

// ── Envio único ────────────────────────────────────────────────────────────
{
  const d = disparo({ repetir: "nunca", produtos: ["a", "b"], produtos_pausados: [0] })
  const [a, b] = produtosDaCampanha(d)
  ok("envio único: o último ativo não pode ser pausado", !b.podePausar && !!b.bloqueio, b)
  ok("envio único: o pausado pode ser reativado", a.podeReativar)
}
{
  const d = disparo({ repetir: "nunca", status: "enviado", produtos_pulados: [2] })
  ok("envio único encerrado: o pausado aparece como 'não saiu'", estados(d)[2] === "nao_saiu")
  ok("envio único encerrado: o resto aparece como postado", estados(d)[0] === "saiu")
  ok("campanha encerrada não oferece botão nenhum",
     produtosDaCampanha(d).every((p) => !p.podePausar && !p.podeReativar))
}
{
  const d = disparo({ repetir: "nunca", status: "enviando" })
  ok("envio único saindo agora: não mexe mais",
     produtosDaCampanha(d).every((p) => !p.podePausar && !p.podeReativar))
}

// ── Cancelada ─────────────────────────────────────────────────────────────
{
  const d = disparo({ status: "cancelado", cursor_midia: 2, produtos_pausados: [4] })
  ok("cancelada: o pausado que nunca saiu aparece como 'não saiu'", estados(d)[4] === "nao_saiu")
  ok("cancelada: nenhum botão", produtosDaCampanha(d).every((p) => !p.podePausar && !p.podeReativar))
}

// ── Pausa que chegou tarde (o produto já estava saindo) ───────────────────
// O envio lê a lista de pausados ANTES de montar a postagem. Se o gestor pausa
// no meio, o produto sai mesmo assim — e a tela não pode dizer que ele está
// pausado/não saiu. Quem diz o que saiu é o envio (cursor + pulados).
{
  const d = disparo({ cursor_midia: 3, produtos_pausados: [1], produtos_pulados: [] })
  const p1 = produtosDaCampanha(d)[1]
  ok("sem volta: pausa tardia num produto que já saiu aparece como postado", p1.estado === "saiu", p1)
  ok("sem volta: e sem botão de reativar (não há o que reativar)", !p1.podeReativar, p1)
}
{
  const d = disparo({ repetir: "nunca", status: "enviado", produtos_pausados: [0], produtos_pulados: [] })
  ok("envio único: saiu mesmo com a pausa tardia — aparece como postado", estados(d)[0] === "saiu", estados(d))
}
{
  // Com volta a pausa vale para a PRÓXIMA volta: continua aparecendo pausado
  const d = disparo({ cursor_midia: 3, repetir_produtos: true, produtos_pausados: [1] })
  ok("com volta: produto que já saiu e foi pausado aparece pausado (vale para a próxima volta)",
     estados(d)[1] === "pausado")
}

// ── Arte pronta e dados antigos ───────────────────────────────────────────
{
  const d = disparo({ produtos: [null, "x"], produtos_pausados: undefined, produtos_pulados: undefined })
  ok("arte pronta ganha nome", produtosDaCampanha(d)[0].rotulo === "Arte pronta 1")
  ok("resposta sem os campos novos (API antiga) não quebra", estados(d).every((e) => e === "na_fila"))
}

console.log(falhas ? `\n${falhas} falha(s)` : "\ntudo certo")
process.exit(falhas ? 1 : 0)
