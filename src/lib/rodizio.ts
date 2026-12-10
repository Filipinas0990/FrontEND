/**
 * Rodízio de produtos no disparo repetido.
 *
 * Um disparo que se repete NÃO manda a lista inteira em cada postagem: leva um
 * lote de PRODUTOS_POR_ENVIO produtos, e o envio seguinte continua de onde
 * parou, dando a volta quando a lista acaba. Quem executa isso é o backend
 * (`fatiarRodizio`, em `src/disparos/service.ts`) — aqui é só para a tela
 * conseguir explicar ao gestor o que vai acontecer.
 *
 * O número é regra do sistema e de propósito não tem campo na tela (decisão do
 * dono, 09/09/2026). Se um dia virar configurável, ele passa a vir do disparo e
 * esta constante morre — mas tem que mudar nos DOIS repos junto.
 */
export const PRODUTOS_POR_ENVIO = 3;

/**
 * Disparo SÓ DE TEXTO: uma mensagem por postagem. Cada link ou frase já é a
 * postagem inteira — três balões de uma vez no grupo é cara de spam. Espelha
 * `TEXTOS_POR_ENVIO` em `src/disparos/rodizio.ts`: mudar nos DOIS repos.
 */
export const TEXTOS_POR_ENVIO = 1;

export type ConteudoRodizio = "criativo" | "texto";

/** Quantos itens saem por postagem, conforme o que a lista carrega. */
export function porEnvioDe(conteudo: ConteudoRodizio = "criativo"): number {
  return conteudo === "texto" ? TEXTOS_POR_ENVIO : PRODUTOS_POR_ENVIO;
}

/**
 * Quantas postagens a lista rende. Sem o toggle "Repetir os produtos", é o que
 * decide quando a campanha se encerra sozinha; com ele, é só quanto tempo a
 * lista leva para dar uma volta.
 */
export function postagensDaLista(totalProdutos: number, conteudo: ConteudoRodizio = "criativo"): number {
  return Math.ceil(totalProdutos / porEnvioDe(conteudo));
}

/**
 * Frase que descreve a distribuição dos produtos na revisão do disparo.
 *
 * Envio único manda tudo de uma vez (fatiar deixaria produto sem sair nunca), e
 * lista curta cabe inteira numa postagem — nos dois casos não há rodízio a
 * explicar e a frase sai só com a contagem.
 *
 * `horariosPorDia` faz a conta virar dias, que é como o gestor pensa. Sem ele
 * (chamador que não sabe quantos horários estão marcados), a frase fica em
 * postagens.
 *
 * `daVolta` é o toggle "Repetir os produtos": muda o FIM da campanha, então
 * muda a frase. Sem ele a lista acabar encerra a campanha; com ele a lista
 * recomeça e só a data de término encerra.
 */
export function descreverRodizio(
  totalProdutos: number,
  repete: boolean,
  horariosPorDia?: number,
  daVolta = false,
  conteudo: ConteudoRodizio = "criativo",
): string {
  const texto = conteudo === "texto";
  const porEnvio = porEnvioDe(conteudo);
  const contagem = texto ? `${totalProdutos} mensagem(ns)` : `${totalProdutos} produto(s)`;
  if (!repete || totalProdutos <= porEnvio) return contagem;

  const postagens = postagensDaLista(totalProdutos, conteudo);
  const duracao = horariosPorDia && horariosPorDia > 0
    ? `${postagens} postagens, cerca de ${Math.ceil(postagens / horariosPorDia)} dia(s)`
    : `${postagens} postagens`;

  const fim = daVolta
    ? `A lista dá a volta a cada ${duracao} e a campanha só encerra na data de término`
    : `A lista rende ${duracao} e a campanha encerra quando ela acabar (ou na data de término, o que vier primeiro)`;

  const ritmo = texto ? "uma por postagem" : `${porEnvio} por postagem`;
  return `${contagem} — ${ritmo}. ${fim}`;
}
