/**
 * Testes da frase do rodízio (criativo e "Somente texto"). O FrontEND não tem
 * runner configurado:
 *   npx tsx src/lib/rodizio.teste.ts
 */
import { descreverRodizio, porEnvioDe, postagensDaLista, PRODUTOS_POR_ENVIO, TEXTOS_POR_ENVIO } from "./rodizio"

let falhas = 0
const ok = (nome: string, cond: boolean, extra?: unknown) => {
  console.log(`${cond ? "ok    " : "FALHOU"} ${nome}`)
  if (!cond) { console.log("       ", extra); falhas++ }
}

// Os números têm de bater com o backend (src/disparos/rodizio.ts)
ok("criativo sai de 3 em 3", PRODUTOS_POR_ENVIO === 3 && porEnvioDe("criativo") === 3)
ok("texto sai um por postagem", TEXTOS_POR_ENVIO === 1 && porEnvioDe("texto") === 1)
ok("sem dizer o conteúdo, é criativo", porEnvioDe() === 3)

ok("10 mensagens rendem 10 postagens", postagensDaLista(10, "texto") === 10)
ok("10 produtos rendem 4 postagens", postagensDaLista(10) === 4)

// Frase do texto
const t = descreverRodizio(6, true, 2, false, "texto")
ok("texto fala em mensagens, uma por postagem", t.startsWith("6 mensagem(ns) — uma por postagem."), t)
ok("texto: 6 mensagens em 2 horários = 3 dias", t.includes("6 postagens, cerca de 3 dia(s)"), t)

const volta = descreverRodizio(6, true, 2, true, "texto")
ok("texto com volta: só a data de término encerra", volta.includes("só encerra na data de término"), volta)

ok("texto em envio único: só a contagem", descreverRodizio(6, false, 2, false, "texto") === "6 mensagem(ns)")
// Duas mensagens repetindo JÁ têm rodízio (uma por horário) — no criativo, 2 cabem numa postagem
ok("2 mensagens repetindo têm rodízio", descreverRodizio(2, true, 1, false, "texto").includes("2 postagens"))
ok("2 produtos repetindo cabem numa postagem", descreverRodizio(2, true, 1) === "2 produto(s)")

// O criativo não mudou
const c = descreverRodizio(10, true, 2)
ok("criativo continua 3 por postagem", c === "10 produto(s) — 3 por postagem. A lista rende 4 postagens, cerca de 2 dia(s) e a campanha encerra quando ela acabar (ou na data de término, o que vier primeiro)", c)

console.log(falhas ? `\n${falhas} falha(s)` : "\ntudo certo")
process.exit(falhas ? 1 : 0)
