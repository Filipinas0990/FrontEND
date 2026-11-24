/**
 * Estado de cada produto de uma campanha no acompanhamento, e se dá para
 * pausar/reativar (migration 0047 do backend).
 *
 * Espelha as regras de `disparos/pausa.ts` e do `fatiarRodizio` no backend: a
 * tela esconde o botão que o servidor recusaria, e diz a verdade sobre produto
 * que ficou atrás do cursor sem ter saído (pulado por estar pausado).
 */
import type { DisparoDetalhe } from "./api";

export type EstadoProduto =
  /** Já foi postado (nesta volta, se a lista dá a volta). */
  | "saiu"
  /** Ainda vai sair, na vez dele. */
  | "na_fila"
  /** Perdeu a vez pausado e foi reativado: sai na próxima postagem. */
  | "devendo"
  /** Pausado pelo gestor: não sai até reativar. */
  | "pausado"
  /** Campanha encerrada e este produto ficou de fora por estar pausado. */
  | "nao_saiu";

export interface ProdutoDaCampanha {
  indice: number;
  rotulo: string;
  estado: EstadoProduto;
  /** Pausado que já tinha perdido a vez — reativado, sai na próxima postagem. */
  perdeuAVez: boolean;
  podePausar: boolean;
  podeReativar: boolean;
  /** Por que não dá para pausar (vira dica no botão). null = dá, ou não se aplica. */
  bloqueio: string | null;
}

const ATIVAS = new Set(["agendado", "enviando"]);

export function produtosDaCampanha(d: DisparoDetalhe): ProdutoDaCampanha[] {
  const total = d.produtos.length;
  const pausados = new Set(d.produtos_pausados ?? []);
  const pulados = new Set(d.produtos_pulados ?? []);
  const ativa = ATIVAS.has(d.status);
  const rodizio = d.repetir !== "nunca";
  const cursor = Math.min(Math.max(0, d.cursor_midia ?? 0), total);
  // No envio único que já está saindo não há "próxima postagem" para mexer.
  const travadoSaindo = !rodizio && d.status === "enviando";
  const ativosNoEnvioUnico = total - [...pausados].filter((i) => i >= 0 && i < total).length;

  return d.produtos.map((rotulo, indice) => {
    const pausado = pausados.has(indice);
    const pulado = pulados.has(indice);

    // Quem diz o que saiu é o ENVIO (cursor + pulados), não a lista de
    // pausados: o envio lê os pausados antes de montar a postagem, então uma
    // pausa que chega no meio não impede aquele produto de sair.
    const saiu = rodizio
      ? indice < cursor && !pulado
      : d.status === "enviado" && !pulado;

    // Sem volta (e no envio único), o que já saiu não sai de novo: uma pausa
    // nele não muda nada, e a tela mostra o que aconteceu — postado.
    const saiuDeVez = saiu && (!rodizio || !d.repetir_produtos);

    let estado: EstadoProduto;
    if (saiuDeVez) estado = "saiu";
    else if (pausado && ativa) estado = "pausado";
    else if (saiu) estado = "saiu";
    else if (!ativa && (pulado || pausado)) estado = "nao_saiu";
    else if (pulado) estado = "devendo";
    else estado = "na_fila";

    let bloqueio: string | null = null;
    if (!pausado && ativa) {
      if (travadoSaindo) bloqueio = "Este envio já está saindo agora.";
      else if (saiuDeVez) bloqueio = "Já foi postado e não volta a sair nesta campanha.";
      else if (!rodizio && ativosNoEnvioUnico <= 1) {
        bloqueio = "É o único produto ativo deste envio — para não enviar nada, cancele a campanha.";
      }
    }

    return {
      indice,
      // Arte pronta sobe sem rótulo: não é produto do catálogo
      rotulo: rotulo?.trim() || `Arte pronta ${indice + 1}`,
      estado,
      perdeuAVez: pausado && pulado,
      podePausar: ativa && !pausado && bloqueio === null,
      podeReativar: ativa && pausado && !travadoSaindo && !saiuDeVez,
      bloqueio,
    };
  });
}

/** Contagem para a barra "quanto falta". */
export function resumoDaLista(produtos: ProdutoDaCampanha[]) {
  let sairam = 0;
  let faltam = 0;
  let pausados = 0;
  for (const p of produtos) {
    if (p.estado === "saiu") sairam += 1;
    else if (p.estado === "pausado") pausados += 1;
    else if (p.estado === "na_fila" || p.estado === "devendo") faltam += 1;
  }
  return { sairam, faltam, pausados, total: produtos.length };
}
