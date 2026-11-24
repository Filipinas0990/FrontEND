import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Send, Users, Inbox, Search, X, ArrowRight, ArrowLeft, Clock, RefreshCw, Loader2,
  CalendarClock, CheckCircle2, AlertCircle, Ban, Link2, Copy, Store, Check,
  ChevronRight, QrCode, Smartphone, History, MapPin, PencilLine, Download,
  MessageSquareText, RotateCcw, Upload, ImagePlus, TriangleAlert, Maximize2, Trash2,
  Pause, Play, PauseCircle,
} from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { AppShell } from "@/components/AppShell";
import { EnviarGrupoWizard } from "@/components/EnviarGrupoWizard";
import { CriativoCard, type CriativoDados, type LayoutCriativo, type Paleta } from "@/components/CriativoCard";
import { EditorCriativoModal } from "@/components/EditorCriativoModal";
import { SeletorPaleta } from "@/components/SeletorPaleta";
import { pecasAjustadas, type AjustesCriativo } from "@/lib/ajustesCriativo";
import {
  exportarCriativoPng, comprimirParaEnvio, baixarCriativos, orcamentoPorCriativo,
  FotoIndisponivelError,
} from "@/lib/exportarCriativo";
import { formatarMoeda } from "@/lib/moeda";
import { desde } from "@/lib/tempo";
import { combinaComFarmacia } from "@/lib/nomeGrupo";
import { agruparPostagens } from "@/lib/timelineDisparo";
import { ehFimDeSemana, nomeDoDia } from "@/lib/diaUtil";
import { SeletorFimDeSemana } from "@/components/SeletorFimDeSemana";
import { descreverRodizio, PRODUTOS_POR_ENVIO } from "@/lib/rodizio";
import { produtosDaCampanha, resumoDaLista, type ProdutoDaCampanha } from "@/lib/pausaProduto";
import { SEM_CATEGORIA, categoriasDe, normalizarCategoria } from "@/lib/categorias";
import { CampoCategoria } from "@/components/CampoCategoria";
import { isAdmin } from "@/lib/auth";
import {
  getFarmacias, getDisparos, cancelarDisparo, getConexoesDisparo, getMeusGrupos,
  getCarteiraOfertas, conectarMeuWhatsapp, getMeuWhatsappStatus, getUltimaEscolha,
  listarCatalogoProdutos, criarDisparo, getHorariosDisparo, nomeVisivel,
  getDonosDeGrupos, getDisparoLogs, getDisparo, pausarProdutoDisparo, getModoEnvio,
  getUltimosProdutosDisparados, atualizarSolicitacao, getProdutosDoCliente, imagemDoProdutoOferta,
  type CatalogoProdutoItem,
  type Farmacia, type DisparoResumo, type DisparoDetalhe, type ClienteCarteira, type GrupoWhatsApp,
  type MidiaDisparo, type RepetirDisparo,
} from "@/lib/api";

type Aba = "disparo" | "clientes" | "historico";

/**
 * Valor do chip "Recentes" — os produtos do último disparo daquele cliente.
 * Não é categoria: convive com os slugs de lib/categorias no mesmo filtro.
 */
const RECENTES = "__recentes__";

export const Route = createFileRoute("/grupos")({
  component: GruposPage,
  // ?aba=clientes abre direto na carteira (usado pelos atalhos de Anúncios)
  validateSearch: (busca: Record<string, unknown>): { aba?: Aba } =>
    busca.aba === "clientes" ? { aba: "clientes" } : {},
  head: () => ({ meta: [{ title: "Grupos — GrupoSymbol" }] }),
});

/** Passos do disparo: farmácia → grupos → criativo → agendamento (modal). */
type Passo = 1 | 2 | 3 | 4;

/** Só o dia, em pt-BR ("14/08/2026"). O `fmtData` lá de baixo leva a hora. */
function fmtDia(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("pt-BR");
}

/**
 * Como o criativo vai ser montado. Os três primeiros são os templates do
 * sistema — produto do banco + preço. `novo` não é template: é a arte que o
 * gestor já editou fora e sobe pronta, para o produto único que não vale
 * cadastrar no banco. Ela pula a escolha de produto e de preço e vai direto
 * para o agendamento.
 */
type ModeloId = "padrao" | "abre" | "fecha" | "cliente" | "destaque" | "vermelho" | "novo";

function GruposPage() {
  const { aba: abaInicial } = Route.useSearch();
  const [aba, setAba] = useState<Aba>(abaInicial ?? "disparo");
  const queryClient = useQueryClient();

  // ── Estado do fluxo ─────────────────────────────────────────────────────────
  const [passo, setPasso] = useState<Passo>(1);
  const [farmacia, setFarmacia] = useState<Farmacia | null>(null);
  const [conexao, setConexao] = useState<string | null>(null);
  const [gruposSel, setGruposSel] = useState<Set<string>>(new Set());
  const [modelo, setModelo] = useState<ModeloId | null>(null);

  const { data: conexoes = [] } = useQuery({
    queryKey: ["disparo-conexoes"],
    queryFn: getConexoesDisparo,
    staleTime: 60_000,
  });

  // Escolhe a primeira conexão aberta assim que as conexões chegam. Mora aqui
  // no topo (e não dentro do passo 2) de propósito: com a conexão já definida
  // no passo 1, a busca dos grupos roda enquanto o gestor escolhe a farmácia —
  // quando ele chega no passo 2, a lista já está na tela.
  useEffect(() => {
    if (conexao || conexoes.length === 0) return;
    const aberta = conexoes.find((c) => c.status === "open");
    if (aberta) setConexao(aberta.instanceName);
  }, [conexoes, conexao]);

  const { data: listagem } = useGruposDaConexao(conexao);
  const grupos = useMemo(() => listagem?.grupos ?? [], [listagem]);

  /*
   * NÃO existe pré-marcação. Nenhum grupo é marcado pelo sistema.
   *
   * Já existiu: o sistema comparava o nome da farmácia com o nome do grupo e
   * marcava sozinho o que "casava". Isso causou dois incidentes —
   * 21/08 (oferta em 5 grupos quando o gestor escolheu 1) e 29/08 (oferta da
   * Farma Fátima no grupo da Mais Saúde). O padrão dos dois é o mesmo: quando
   * o palpite acerta, o gestor aprende a confiar e para de conferir; quando
   * não acha nada, a tela abre a lista inteira com a MESMA cara, e ele escolhe
   * às cegas entre grupos de clientes diferentes.
   *
   * Para disparar, o nome não serve para nada: o envio usa os jid escolhidos.
   * Adivinhar era conveniência — e a conveniência custou dois incidentes.
   * Quem marca é o gestor, sempre.
   */

  // Disparo por cliente (aba de ofertas) — continua no wizard antigo
  const [clienteDisparo, setClienteDisparo] = useState<number | null>(null);

  const { data: carteira = [] } = useQuery({
    queryKey: ["ofertas-carteira"],
    queryFn: getCarteiraOfertas,
    staleTime: 60_000,
  });
  const pendentes = carteira.filter((c) => c.respondeu).length;

  // Trava de envio (incidente 24/11/2026): o backend diz se ESTE sistema
  // manda de verdade para o WhatsApp. Backend antigo sem a rota → erro →
  // sem faixa: só avisa quando a resposta diz explicitamente que não envia.
  const { data: modoEnvio } = useQuery({
    queryKey: ["disparo-modo-envio"],
    queryFn: getModoEnvio,
    staleTime: 5 * 60_000,
    retry: false,
  });

  function escolherFarmacia(f: Farmacia) {
    setFarmacia(f);
    setGruposSel(new Set());   // troca de cliente começa sem nada marcado
    setPasso(2);
  }

  function recomecar() {
    setPasso(1);
    setFarmacia(null);
    setGruposSel(new Set());
    setModelo(null);
  }

  return (
    <AppShell
      title="Grupos"
      headerRight={
        passo > 1 && aba === "disparo" ? (
          <button
            onClick={recomecar}
            className="flex items-center gap-2 py-2 px-3 text-sm font-medium text-zinc-600 border border-zinc-200 rounded-md hover:bg-zinc-50"
          >
            <X className="size-3.5" /> Recomeçar
          </button>
        ) : null
      }
    >
      <div className="space-y-5">
        {modoEnvio?.envio_real === false && (
          // Numa cópia de teste é o esperado. No servidor de produção é alarme:
          // as campanhas aparecem como enviadas, mas não chegam em grupo nenhum.
          <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3">
            <TriangleAlert className="size-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="text-sm text-amber-900">
              <p className="font-semibold">Modo teste — nada sai para o WhatsApp</p>
              <p className="text-xs mt-0.5">
                Este sistema só registra o que enviaria. Os disparos aparecem como enviados, mas nenhuma
                mensagem chega aos grupos. Se você está no sistema de produção, avise o responsável técnico.
              </p>
            </div>
          </div>
        )}

        {/* As abas só aparecem fora do fluxo — durante o disparo, quem guia é o stepper */}
        {(aba !== "disparo" || passo === 1) && (
          <div className="flex gap-1 border-b border-zinc-200">
            <AbaBtn ativa={aba === "disparo"} onClick={() => setAba("disparo")} icone={Send}>
              Novo disparo
            </AbaBtn>
            <AbaBtn ativa={aba === "clientes"} onClick={() => setAba("clientes")} icone={Inbox} badge={pendentes}>
              Ofertas dos clientes
            </AbaBtn>
            <AbaBtn ativa={aba === "historico"} onClick={() => setAba("historico")} icone={History}>
              Histórico
            </AbaBtn>
          </div>
        )}

        {aba === "disparo" && (
          <>
            <Stepper passo={passo} farmacia={farmacia} onIr={(p) => setPasso(p)} />

            {passo === 1 && <PassoFarmacia onEscolher={escolherFarmacia} />}

            {passo === 2 && farmacia && (
              <PassoGrupos
                farmacia={farmacia}
                conexao={conexao}
                setConexao={setConexao}
                selecionados={gruposSel}
                setSelecionados={setGruposSel}
                onVoltar={() => setPasso(1)}
                onContinuar={() => setPasso(3)}
              />
            )}

            {/* O passo 4 é o modal de agendamento — o 3 segue montado por baixo
                para não perder as imagens, preços e o modelo escolhidos. */}
            {(passo === 3 || passo === 4) && farmacia && (
              <PassoCriativo
                farmacia={farmacia}
                grupos={grupos.filter((g) => gruposSel.has(g.jid))}
                conexao={conexao}
                modelo={modelo}
                setModelo={setModelo}
                onVoltar={() => setPasso(2)}
                agendando={passo === 4}
                onAgendar={() => setPasso(4)}
                onFecharAgendamento={() => setPasso(3)}
                onAgendado={() => {
                  recomecar();
                  setAba("historico");
                  queryClient.invalidateQueries({ queryKey: ["disparos"] });
                  // O pedido do cliente acabou de virar campanha: a carteira e
                  // o badge do menu precisam parar de contá-lo como pendente.
                  queryClient.invalidateQueries({ queryKey: ["ofertas-carteira"] });
                  queryClient.invalidateQueries({ queryKey: ["ofertas-pendentes"] });
                }}
              />
            )}
          </>
        )}

        {aba === "clientes" && (
          <AbaClientes carteira={carteira} onMontar={(c) => setClienteDisparo(c.farmacia_id)} />
        )}

        {aba === "historico" && <AbaHistorico onNovo={() => { setAba("disparo"); recomecar(); }} />}
      </div>

      {clienteDisparo !== null && (
        <EnviarGrupoWizard
          produtos={[]}
          clienteInicialId={clienteDisparo}
          onClose={() => {
            setClienteDisparo(null);
            queryClient.invalidateQueries({ queryKey: ["ofertas-carteira"] });
            queryClient.invalidateQueries({ queryKey: ["ofertas-pendentes"] });
            queryClient.invalidateQueries({ queryKey: ["disparos"] });
          }}
        />
      )}
    </AppShell>
  );
}

// ── Abas e stepper ────────────────────────────────────────────────────────────

function AbaBtn({
  ativa, onClick, icone: Icone, badge, children,
}: {
  ativa: boolean;
  onClick: () => void;
  icone: typeof Send;
  badge?: number;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 -mb-px transition ${
        ativa ? "border-brand text-brand" : "border-transparent text-zinc-500 hover:text-zinc-800"
      }`}
    >
      <Icone className="size-4" />
      {children}
      {badge != null && badge > 0 && (
        <span className="min-w-5 h-5 px-1.5 rounded-full bg-amber-400 text-brand text-[11px] font-bold grid place-items-center">
          {badge}
        </span>
      )}
    </button>
  );
}

const PASSOS: { n: Passo; rotulo: string }[] = [
  { n: 1, rotulo: "Farmácia" },
  { n: 2, rotulo: "Grupos" },
  { n: 3, rotulo: "Criativo" },
  { n: 4, rotulo: "Agendamento" },
];

function Stepper({
  passo, farmacia, onIr,
}: {
  passo: Passo;
  farmacia: Farmacia | null;
  onIr: (p: Passo) => void;
}) {
  return (
    <div className="bg-white rounded-xl ring-1 ring-black/5 shadow-sm px-5 py-3.5 flex items-center gap-2 flex-wrap">
      {PASSOS.map((p, i) => {
        const feito = p.n < passo;
        const atual = p.n === passo;
        return (
          <div key={p.n} className="flex items-center gap-2">
            {i > 0 && <ChevronRight className="size-4 text-zinc-300" />}
            <button
              onClick={() => { if (feito) onIr(p.n); }}
              disabled={!feito}
              className={`flex items-center gap-2 rounded-lg px-2 py-1 transition ${
                feito ? "hover:bg-zinc-50 cursor-pointer" : "cursor-default"
              }`}
            >
              <span className={`size-6 rounded-full grid place-items-center text-[11px] font-bold ${
                atual ? "bg-brand text-white"
                : feito ? "bg-emerald-100 text-emerald-700"
                : "bg-zinc-100 text-zinc-400"
              }`}>
                {feito ? <Check className="size-3.5" /> : p.n}
              </span>
              <span className={`text-sm font-medium ${
                atual ? "text-zinc-900" : feito ? "text-zinc-600" : "text-zinc-400"
              }`}>
                {p.rotulo}
              </span>
            </button>
          </div>
        );
      })}

      {farmacia && (
        <span className="ml-auto flex items-center gap-1.5 text-xs text-zinc-500 min-w-0">
          <Store className="size-3.5 shrink-0 text-brand" />
          <span className="truncate font-medium text-zinc-700">{nomeVisivel(farmacia)}</span>
        </span>
      )}
    </div>
  );
}

// ── Passo 1: farmácias ────────────────────────────────────────────────────────

function PassoFarmacia({ onEscolher }: { onEscolher: (f: Farmacia) => void }) {
  const [busca, setBusca] = useState("");

  const { data: farmacias = [], isLoading, refetch, isFetching } = useQuery({
    // ["farmacias", ...] de propósito: quem edita uma farmácia invalida
    // `["farmacias"]`, e o react-query casa por prefixo. Com a chave antiga
    // ("farmacias-grupos") esta lista não era invalidada e o passo 1 ficava
    // até 5 min mostrando o cadastro velho — sem o nome de fachada recém-salvo.
    queryKey: ["farmacias", "grupos"],
    queryFn: () => getFarmacias(),
    staleTime: 5 * 60_000,
  });

  const rows = useMemo(() => {
    const filtro = busca.trim().toLowerCase();
    return farmacias
      .filter((f) =>
        (f.nome.toLowerCase().includes(filtro) || (f.nome_fachada ?? "").toLowerCase().includes(filtro))
        || (f.cidade ?? "").toLowerCase().includes(filtro))
      .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  }, [farmacias, busca]);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-2 px-4 py-2.5 bg-white rounded-xl ring-1 ring-black/5 shadow-sm flex-1 max-w-sm">
          <Search className="size-4 text-zinc-400 shrink-0" />
          <input
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            placeholder="Buscar farmácia..."
            className="bg-transparent outline-none text-sm flex-1"
          />
          {busca && (
            <button onClick={() => setBusca("")} className="text-zinc-400 hover:text-zinc-700">
              <X className="size-3.5" />
            </button>
          )}
        </div>
        <button
          onClick={() => refetch()}
          className="flex items-center gap-2 px-3 py-2.5 text-sm font-medium text-zinc-600 border border-zinc-200 bg-white rounded-xl hover:bg-zinc-50 transition"
        >
          <RefreshCw className={`size-4 ${isFetching ? "animate-spin" : ""}`} /> Atualizar
        </button>
      </div>

      <div className="bg-white rounded-xl ring-1 ring-black/5 shadow-sm overflow-hidden">
        <div className="px-5 py-3.5 border-b border-zinc-100">
          <p className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">
            Escolha a farmácia {rows.length > 0 && `(${rows.length})`}
          </p>
        </div>

        <div className="divide-y divide-zinc-50">
          {isLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-zinc-400 text-sm">
              <Loader2 className="size-4 animate-spin" /> Carregando farmácias...
            </div>
          ) : rows.length === 0 ? (
            <div className="text-center py-12 text-zinc-400 text-sm">
              {busca ? `Nenhuma farmácia encontrada para "${busca}".` : "Nenhuma farmácia cadastrada."}
            </div>
          ) : (
            rows.map((f) => (
              <button
                key={f.id}
                onClick={() => onEscolher(f)}
                className="w-full px-5 py-4 flex items-center gap-4 text-left hover:bg-brand/5 transition-colors group"
              >
                <div className="size-9 rounded-full bg-zinc-100 text-zinc-500 grid place-items-center text-[11px] font-bold shrink-0 group-hover:bg-brand group-hover:text-white transition-colors">
                  {nomeVisivel(f).slice(0, 2).toUpperCase()}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <p className="text-sm font-semibold text-zinc-900 truncate">{nomeVisivel(f)}</p>
                    {!f.nome_fachada && (
                      <span
                        title="Sem nome de fachada — o criativo vai sair com a razão social"
                        className="shrink-0 px-1.5 py-0.5 rounded text-[9px] font-bold bg-red-100 text-red-700 ring-1 ring-red-200"
                      >
                        SEM FACHADA
                      </span>
                    )}
                  </div>
                  {f.nome_fachada && (
                    <p className="text-[11px] text-zinc-400 truncate">{f.nome}</p>
                  )}
                  <p className="text-[11px] text-zinc-400 mt-0.5 flex items-center gap-1">
                    {f.cidade ? <><MapPin className="size-3" /> {f.cidade}</> : "sem cidade cadastrada"}
                    {f.fase === "entrada" && (
                      <span className="ml-1 px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-700 ring-1 ring-amber-200">
                        em entrada
                      </span>
                    )}
                  </p>
                </div>
                <ArrowRight className="size-4 text-zinc-300 group-hover:text-brand shrink-0 transition-colors" />
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

// ── Passo 2: grupos do WhatsApp ───────────────────────────────────────────────

/** Chave da query de grupos — o passo 1 e o passo 2 dividem o mesmo cache. */
function chaveGrupos(conexao: string | null) {
  return ["grupos-whatsapp", conexao] as const;
}

/**
 * Grupos da conexão. O servidor já responde do cache dele e se revalida
 * sozinho, então aqui o staleTime só evita refazer o request a cada ida e
 * volta entre os passos do disparo.
 */
function useGruposDaConexao(conexao: string | null) {
  return useQuery({
    queryKey: chaveGrupos(conexao),
    queryFn: () => getMeusGrupos(conexao ?? undefined),
    enabled: !!conexao,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });
}

function PassoGrupos({
  farmacia, conexao, setConexao, selecionados, setSelecionados,
  onVoltar, onContinuar,
}: {
  farmacia: Farmacia;
  conexao: string | null;
  setConexao: (c: string | null) => void;
  selecionados: Set<string>;
  setSelecionados: (s: Set<string>) => void;
  onVoltar: () => void;
  onContinuar: () => void;
}) {
  const queryClient = useQueryClient();
  const [busca, setBusca] = useState("");
  const [soDaFarmacia, setSoDaFarmacia] = useState(true);
  const [atualizando, setAtualizando] = useState(false);

  const { data: conexoes = [], isLoading: carregandoConexoes, refetch: recarregarConexoes } = useQuery({
    queryKey: ["disparo-conexoes"],
    queryFn: getConexoesDisparo,
    staleTime: 60_000,
  });

  const temConexao = conexoes.some((c) => c.status === "open");

  // Mesma query do topo da página (o passo 1 já a disparou) — o react-query
  // devolve o cache aqui em vez de bater na API de novo.
  const { data: listagem, isPending, error } = useGruposDaConexao(conexao);
  const grupos = useMemo(() => listagem?.grupos ?? [], [listagem]);
  const carregando = !!conexao && isPending;
  const erro = error instanceof Error ? error.message : null;

  const combinam = useMemo(
    () => grupos.filter((g) => combinaComFarmacia(g.nome, farmacia)),
    [grupos, farmacia],
  );

  // Nenhum grupo casou com o nome da farmácia: abre já na lista completa,
  // senão o gestor encara uma tela vazia sem saber que existe o toggle.
  useEffect(() => {
    if (grupos.length > 0 && combinam.length === 0) setSoDaFarmacia(false);
  }, [grupos, combinam]);

  // O servidor devolveu cache velho e foi atualizar por trás: daqui a pouco
  // buscamos de novo para a tela pegar a lista nova sem o gestor fazer nada.
  useEffect(() => {
    if (!listagem?.sincronizando || !conexao) return;
    const t = setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: chaveGrupos(conexao) });
    }, 15_000);
    return () => clearTimeout(t);
  }, [listagem?.sincronizando, conexao, queryClient]);

  /** Botão "Atualizar": ignora o cache do servidor e espera a Evolution. */
  async function atualizarGrupos() {
    if (!conexao || atualizando) return;
    setAtualizando(true);
    try {
      const nova = await getMeusGrupos(conexao, true);
      queryClient.setQueryData(chaveGrupos(conexao), nova);
      // Conta grande: o servidor respondeu antes de acabar; o efeito de
      // `sincronizando` acima busca de novo sozinho.
      if (nova.sincronizando) toast.info("Buscando os grupos no WhatsApp — a lista atualiza sozinha em instantes.");
      else toast.success(`${nova.grupos.length} grupo(s) sincronizado(s).`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Não foi possível atualizar os grupos.");
    } finally {
      setAtualizando(false);
    }
  }

  const visiveis = useMemo(() => {
    const base = soDaFarmacia ? combinam : grupos;
    const filtro = busca.trim().toLowerCase();
    return filtro ? base.filter((g) => g.nome.toLowerCase().includes(filtro)) : base;
  }, [soDaFarmacia, combinam, grupos, busca]);

  function alternar(jid: string) {
    const novo = new Set(selecionados);
    if (novo.has(jid)) novo.delete(jid); else novo.add(jid);
    setSelecionados(novo);
  }

  return (
    <div className="space-y-4">
      {/* Conexão usada para listar os grupos */}
      <div className="bg-white rounded-xl ring-1 ring-black/5 shadow-sm p-4 flex items-center gap-3 flex-wrap">
        <Smartphone className="size-4 text-zinc-400 shrink-0" />
        <p className="text-sm text-zinc-600 shrink-0">Grupos do WhatsApp de:</p>
        {carregandoConexoes ? (
          <span className="text-sm text-zinc-400 flex items-center gap-1.5">
            <Loader2 className="size-3.5 animate-spin" /> carregando conexões...
          </span>
        ) : conexoes.length > 0 ? (
          <select
            value={conexao ?? ""}
            onChange={(e) => setConexao(e.target.value || null)}
            className="px-3 py-1.5 rounded-lg border border-zinc-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30"
          >
            <option value="">Selecione uma conexão</option>
            {conexoes.map((c) => (
              <option key={c.instanceName} value={c.instanceName} disabled={c.status !== "open"}>
                {c.nome} {c.tipo === "gestor" ? "(sua)" : "(agência)"}
                {c.status === "open" ? "" : " — desconectado"}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-sm text-zinc-500">nenhuma conexão disponível</span>
        )}
        <div className="ml-auto flex items-center gap-2 shrink-0">
          {listagem?.atualizadoEm && (
            <span className="text-[11px] text-zinc-400">
              {listagem.sincronizando || atualizando
                ? "sincronizando..."
                : `lista de ${desde(listagem.atualizadoEm)}`}
            </span>
          )}
          <button
            onClick={atualizarGrupos}
            disabled={!conexao || carregando || atualizando}
            title="Buscar a lista atualizada no WhatsApp (pode demorar)"
            className="size-8 rounded-lg border border-zinc-200 grid place-items-center text-zinc-500 hover:bg-zinc-50 disabled:opacity-40 transition"
          >
            <RefreshCw className={`size-4 ${carregando || atualizando ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Cache antigo sendo exibido porque o último sync falhou */}
      {listagem?.aviso && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex gap-2.5 items-start">
          <AlertCircle className="size-4 text-amber-600 shrink-0 mt-0.5" />
          <p className="text-xs text-amber-800">
            Mostrando a última lista salva — a sincronização com o WhatsApp falhou: {listagem.aviso}
          </p>
        </div>
      )}

      {/* Sem WhatsApp conectado não há grupos para listar */}
      {!carregandoConexoes && !temConexao ? (
        <ConectarWhatsapp onConectado={() => recarregarConexoes()} />
      ) : (
        <div className="bg-white rounded-xl ring-1 ring-black/5 shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-zinc-100 flex items-center gap-3 flex-wrap">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-zinc-900 truncate">
                Grupos de {nomeVisivel(farmacia)}
              </p>
              <p className="text-[11px] text-zinc-500 mt-0.5">
                {soDaFarmacia
                  ? `Mostrando ${combinam.length} grupo(s) com o nome da farmácia.`
                  : `Mostrando todos os ${grupos.length} grupo(s) da conexão.`}
              </p>
            </div>
            <button
              onClick={() => setSoDaFarmacia((v) => !v)}
              className="text-sm font-medium text-brand hover:underline shrink-0"
            >
              {soDaFarmacia ? "Ver todos os grupos" : "Só os desta farmácia"}
            </button>
          </div>

          <div className="px-5 py-3 border-b border-zinc-100">
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-zinc-200 max-w-sm">
              <Search className="size-4 text-zinc-400 shrink-0" />
              <input
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                placeholder="Buscar grupo..."
                className="bg-transparent outline-none text-sm flex-1"
              />
              {busca && (
                <button onClick={() => setBusca("")} className="text-zinc-400 hover:text-zinc-700">
                  <X className="size-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="divide-y divide-zinc-50 max-h-[26rem] overflow-y-auto">
            {carregando ? (
              <div className="flex items-center justify-center gap-2 py-12 text-zinc-400 text-sm">
                <Loader2 className="size-4 animate-spin" /> Buscando os grupos...
              </div>
            ) : erro ? (
              <div className="m-4 bg-amber-50 border border-amber-200 rounded-xl p-4 flex gap-3">
                <AlertCircle className="size-5 text-amber-600 shrink-0 mt-0.5" />
                <p className="text-sm text-amber-800">{erro}</p>
              </div>
            ) : visiveis.length === 0 ? (
              <div className="py-12 px-5 text-center text-sm text-zinc-400">
                {soDaFarmacia
                  ? <>Nenhum grupo com o nome “{nomeVisivel(farmacia)}”. Use <strong className="text-zinc-600">Ver todos os grupos</strong> para escolher na mão.</>
                  : busca ? `Nenhum grupo encontrado para "${busca}".` : "Nenhum grupo nesta conexão."}
              </div>
            ) : (
              visiveis.map((g) => {
                const marcado = selecionados.has(g.jid);
                const daFarmacia = combinaComFarmacia(g.nome, farmacia);
                return (
                  <button
                    key={g.jid}
                    onClick={() => alternar(g.jid)}
                    className="w-full px-5 py-3.5 flex items-center gap-3 text-left hover:bg-zinc-50/70 transition-colors"
                  >
                    <div className={`size-5 rounded border grid place-items-center shrink-0 ${
                      marcado ? "bg-brand border-brand text-white" : "border-zinc-300"
                    }`}>
                      {marcado && <Check className="size-3.5" />}
                    </div>
                    <Users className="size-4 text-zinc-400 shrink-0" />
                    <span className="flex-1 min-w-0 truncate text-sm text-zinc-800">{g.nome}</span>
                    {/* Dica de busca, não afirmação de posse: é só o nome
                        parecido. Quem decide de quem é o grupo é o gestor. */}
                    {daFarmacia && (
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-zinc-100 text-zinc-600 ring-1 ring-zinc-200 shrink-0">
                        nome parecido
                      </span>
                    )}
                    {g.participantes !== null && (
                      <span className="text-xs text-zinc-400 shrink-0">{g.participantes} membros</span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      <Rodape
        onVoltar={onVoltar}
        info={selecionados.size > 0 ? `${selecionados.size} grupo(s) selecionado(s)` : undefined}
        acao={
          <button
            onClick={() => {
              if (selecionados.size === 0) { toast.error("Selecione ao menos um grupo."); return; }
              onContinuar();
            }}
            disabled={selecionados.size === 0}
            className="bg-brand hover:bg-brand/90 disabled:opacity-50 text-white font-semibold px-5 py-2 rounded-lg flex items-center gap-2 transition shadow-sm"
          >
            Continuar <ArrowRight className="size-4" />
          </button>
        }
      />
    </div>
  );
}

/** Conectar o WhatsApp do gestor sem sair do fluxo (QR + polling). */
function ConectarWhatsapp({ onConectado }: { onConectado: () => void }) {
  const [qr, setQr] = useState<string | null>(null);
  const [conectando, setConectando] = useState(false);

  useEffect(() => {
    if (!qr) return;
    const timer = setInterval(async () => {
      try {
        const s = await getMeuWhatsappStatus();
        if (s.status === "open") {
          setQr(null);
          toast.success("WhatsApp conectado!");
          onConectado();
        } else if (s.qr_code) {
          setQr(s.qr_code);
        }
      } catch { /* segue tentando */ }
    }, 4000);
    return () => clearInterval(timer);
  }, [qr, onConectado]);

  return (
    <div className="bg-white rounded-xl ring-1 ring-black/5 shadow-sm p-8 flex flex-col items-center gap-3 text-center">
      <Smartphone className="size-10 text-zinc-200" />
      <div>
        <p className="text-sm font-semibold text-zinc-800">Nenhum WhatsApp conectado</p>
        <p className="text-sm text-zinc-500 mt-0.5 max-w-sm">
          Conecte o seu WhatsApp para o sistema listar os grupos das farmácias.
        </p>
      </div>
      {qr ? (
        <>
          <img
            src={qr.startsWith("data:") ? qr : `data:image/png;base64,${qr}`}
            alt="QR Code do WhatsApp"
            className="size-56 rounded-lg border border-zinc-200"
          />
          <p className="text-xs text-zinc-500">
            No celular: WhatsApp → Aparelhos conectados → Conectar aparelho.
          </p>
          <span className="flex items-center gap-2 text-xs text-zinc-400">
            <Loader2 className="size-3 animate-spin" /> Aguardando leitura...
          </span>
        </>
      ) : (
        <button
          onClick={async () => {
            setConectando(true);
            try {
              const r = await conectarMeuWhatsapp();
              setQr(r.qr_code);
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Não foi possível conectar.");
            } finally { setConectando(false); }
          }}
          disabled={conectando}
          className="bg-brand hover:bg-brand/90 disabled:opacity-60 text-white font-semibold px-4 py-2 rounded-lg flex items-center gap-2 transition"
        >
          {conectando
            ? <><Loader2 className="size-4 animate-spin" /> Gerando QR...</>
            : <><QrCode className="size-4" /> Conectar meu WhatsApp</>}
        </button>
      )}
    </div>
  );
}

// ── Passo 3: criativo (banco de imagens + modelo + preço) ─────────────────────

/** Os 3 modelos do criativo. "Abre/Fecha Mês" são o banner com a faixa trocada. */
/**
 * Os templates que o sistema monta. O modelo "novo" (arte pronta) fica de fora
 * de propósito: ele não tem layout para renderizar nem copy própria, e cair
 * neste `find` faria o passo 3 tentar desenhar um CriativoCard sem produto.
 */
const MODELOS: {
  id: ModeloId;
  nome: string;
  desc: string;
  layout: LayoutCriativo;
  titulo?: string;
  /** Sugestão do campo de texto livre. Ter isto é o que faz o campo aparecer. */
  subtituloPadrao?: string;
  /** Cor obrigatória do modelo. Quase nenhum tem: a cor é da farmácia, não do
   *  template. A exceção é campanha de data — "Semana do Cliente" é laranja
   *  em toda loja, e deixar o seletor mandar aqui devolveria a faixa em azul. */
  paletaFixa?: Paleta;
  /** Como o campo se chama e onde o texto sai — muda de modelo para modelo:
   *  num é intervalo de dias na pílula, no outro é validade, no outro é o
   *  aviso da tarja preta. */
  rotuloData?: string;
  dicaData?: string;
}[] = [
  {
    id: "padrao", nome: "Padrão", layout: "azul",
    desc: "Preço no topo e a farmácia na barra de baixo.",
  },
  {
    id: "abre", nome: "Abre Mês", layout: "banner", titulo: "ABRE MÊS", subtituloPadrao: "DIAS 01 A 10",
    desc: "Faixa “ABRE MÊS”, datas e preço em destaque.",
  },
  {
    id: "fecha", nome: "Fecha Mês", layout: "banner", titulo: "FECHA MÊS", subtituloPadrao: "DIAS 25 A 31",
    desc: "Faixa “FECHA MÊS”, datas e preço em destaque.",
  },
  {
    id: "cliente", nome: "Semana do Cliente", layout: "banner",
    titulo: "SEMANA DO CLIENTE", subtituloPadrao: "SÓ ESTA SEMANA",
    paletaFixa: "laranja",
    desc: "O banner em laranja, com a faixa da Semana do Cliente.",
    rotuloData: "Datas na arte",
    dicaData: "aparece na pílula branca — cabe o intervalo da semana",
  },
  {
    id: "destaque", nome: "Destaque", layout: "destaque", subtituloPadrao: "00/00",
    desc: "Preço no canto, farmácia e validade no rodapé.",
    rotuloData: "Validade na arte",
    dicaData: "aparece no rodapé, depois de “Oferta válida até”",
  },
  {
    // "Tarja" e não "Vermelho": a cor virou um interruptor à parte, e modelo
    // com nome de cor num seletor de cor é convite a erro. O id fica como está
    // — é interno e não muda nada na tela.
    id: "vermelho", nome: "Tarja", layout: "vermelho",
    subtituloPadrao: "OFERTA VÁLIDA ATÉ 00/00",
    desc: "Farmácia no topo, preço embaixo e aviso na tarja preta.",
    rotuloData: "Aviso do rodapé",
    dicaData: "texto livre — cabe restrição de unidade e validade",
  },
];

/** Uma arte que o gestor subiu pronta — vai para o grupo exatamente assim. */
type ArquivoSubido = { id: string; nome: string; dataUrl: string };

/** Lê um arquivo do disco como data URI, do jeito que a compressão espera. */
function lerComoDataUrl(file: File): Promise<{ nome: string; dataUrl: string }> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload  = () => resolve({ nome: file.name, dataUrl: fr.result as string });
    fr.onerror = () => reject(new Error(`Não consegui ler “${file.name}”.`));
    fr.readAsDataURL(file);
  });
}

function PassoCriativo({
  farmacia, grupos, conexao, modelo, setModelo, onVoltar,
  agendando, onAgendar, onFecharAgendamento, onAgendado,
}: {
  farmacia: Farmacia;
  grupos: GrupoWhatsApp[];
  conexao: string | null;
  modelo: ModeloId | null;
  setModelo: (m: ModeloId) => void;
  onVoltar: () => void;
  /** true = está no passo 4 (modal de agendamento aberto) */
  agendando: boolean;
  onAgendar: () => void;
  onFecharAgendamento: () => void;
  onAgendado: () => void;
}) {
  const [busca, setBusca] = useState("");
  const [escolhidos, setEscolhidos] = useState<Set<number>>(new Set());
  const [precos, setPrecos] = useState<Record<number, string>>({});
  // Produtos com oferta "de/por" e o preço antigo (riscado) de cada um
  const [dePor, setDePor] = useState<Set<number>>(new Set());
  const [precosDe, setPrecosDe] = useState<Record<number, string>>({});
  const [subtitulo, setSubtitulo] = useState("");
  // Cor da marca da arte. Vale para TODOS os modelos ao mesmo tempo: é a cor da
  // farmácia, não do template — e é por isso que ela mora aqui e não no MODELOS.
  const [paleta, setPaleta] = useState<Paleta>("azul");
  // Ajuste fino da arte, por produto — o que a tela de edição ampliada devolve.
  const [ajustes, setAjustes] = useState<Record<number, AjustesCriativo>>({});
  // Produto com a tela de edição aberta; null = fechada.
  const [editando, setEditando] = useState<number | null>(null);
  // null = não está baixando; número = quantos PNGs já saíram
  const [baixando, setBaixando] = useState<number | null>(null);

  // Artes prontas do modelo "Novo". Ficam aqui, e não dentro do bloco de
  // upload, para sobreviverem a uma ida e volta no modelo — o gestor que sobe
  // 4 artes e clica sem querer em "Padrão" não perde o upload.
  const [arquivos, setArquivos] = useState<ArquivoSubido[]>([]);
  const proximoId = useRef(0);

  // Ver o banco inteiro em vez de só o que o cliente pediu
  const [verTodos, setVerTodos] = useState(false);
  // Filtro do passo 3 — categoria ou "Recentes". Só faz sentido no modo "banco
  // inteiro"; a lista do pedido do cliente tem poucos itens e já cabe na tela.
  // "" = nenhum filtro. Não existe chip "Todas": ele nunca era clicado, porque
  // já era o estado inicial. No lugar dele, os chips funcionam como interruptor
  // — clicar no que está aceso apaga e devolve a grade inteira.
  const [filtroCat, setFiltroCat] = useState<string>("");

  const { data, isLoading } = useQuery({
    queryKey: ["catalogo-produtos"],
    queryFn: listarCatalogoProdutos,
    staleTime: 5 * 60_000,
  });

  // O que este cliente escolheu no link dele — é a base do criativo
  const { data: ultima, isLoading: carregandoEscolha } = useQuery({
    queryKey: ["ultima-escolha", farmacia.id],
    queryFn: () => getUltimaEscolha(farmacia.id),
    staleTime: 60_000,
  });

  // Produtos anunciados na última campanha deste cliente. Volta vazio para quem
  // ainda não foi disparado depois da migration 0029 — o dado não existia.
  const { data: ultimoDisparo } = useQuery({
    queryKey: ["ultimos-produtos", farmacia.id],
    queryFn: () => getUltimosProdutosDisparados(farmacia.id),
    staleTime: 60_000,
  });

  // Produtos que este cliente mandou pelo link (foto + nome). Entram na grade
  // com o id NEGATIVO, do mesmo jeito que chegam na lista dele.
  const { data: doEspaco, isLoading: carregandoEspaco } = useQuery({
    queryKey: ["produtos-do-cliente", farmacia.id],
    queryFn: () => getProdutosDoCliente(farmacia.id),
    staleTime: 60_000,
  });

  // Só o que está ligado no Banco de Imagens entra no criativo — mais os
  // produtos do próprio cliente, que vêm primeiro.
  const ativos = useMemo<CatalogoProdutoItem[]>(
    () => [
      ...(doEspaco?.itens ?? []).map((p) => ({
        id: -p.id, nome: p.nome, ativo: true, categoria: null, criadoEm: p.criado_em,
      })),
      ...(data?.produtos ?? []).filter((p) => p.ativo),
    ],
    [data, doEspaco],
  );

  const pedidos = useMemo(
    () => new Set((ultima?.produtos ?? []).map((p) => p.id)),
    [ultima],
  );

  const doCliente = useMemo(
    () => ativos.filter((p) => pedidos.has(p.id)),
    [ativos, pedidos],
  );

  /**
   * Ids do último disparo que AINDA existem e estão ligados no banco de
   * imagens. Produto apagado ou desligado depois da campanha não pode voltar
   * como sugestão — o criativo não teria imagem.
   */
  const recentes = useMemo(() => {
    const ids = new Set((ultimoDisparo?.produtos ?? []).map((p) => p.id));
    return new Set(ativos.filter((p) => ids.has(p.id)).map((p) => p.id));
  }, [ultimoDisparo, ativos]);

  // Sem escolha do cliente não há o que filtrar: cai no banco inteiro.
  const soDoCliente = pedidos.size > 0 && !verTodos;
  const imagens = soDoCliente ? doCliente : ativos;

  // Produtos que o dono pediu mas saíram do banco de imagens (ou foram
  // desativados) — some da grade sem avisar se a gente não contar.
  const sumiram = pedidos.size - doCliente.length;

  /** Preços que o próprio cliente informou no link dele, por produto. */
  const precosDoCliente = useMemo(() => {
    const mapa: Record<number, string> = {};
    for (const p of ultima?.produtos ?? []) {
      if (p.preco) mapa[p.id] = p.preco;
    }
    return mapa;
  }, [ultima]);

  /**
   * Preço antigo dos produtos em que o cliente ligou o "de/por" no link dele.
   * Só entra com os dois preços: um riscado sem preço de oferta não é arte.
   */
  const dePorDoCliente = useMemo(() => {
    const mapa: Record<number, string> = {};
    for (const p of ultima?.produtos ?? []) {
      if (p.preco_de && p.preco) mapa[p.id] = p.preco_de;
    }
    return mapa;
  }, [ultima]);

  // Já vêm marcados os produtos do pedido, com o preço que o cliente mandou.
  // Uma vez por pedido, para não desfazer o que o gestor mexeu.
  const preMarcado = useRef<string | null>(null);
  useEffect(() => {
    // Espera o espaço do cliente: sem isso os produtos dele chegam depois da
    // pré-marcação, e ela só roda uma vez por pedido.
    if (!ultima || carregandoEspaco || doCliente.length === 0) return;
    const chave = `${farmacia.id}|${ultima.id}`;
    if (preMarcado.current === chave) return;
    preMarcado.current = chave;
    setEscolhidos(new Set(doCliente.map((p) => p.id)));
    // Só os do pedido: preço digitado à mão para outro produto fica de pé.
    setPrecos((atual) => ({ ...atual, ...precosDoCliente }));
    // O de/por que o cliente pediu já chega ligado — o gestor só confere.
    setPrecosDe((atual) => ({ ...atual, ...dePorDoCliente }));
    setDePor((atual) => {
      const novo = new Set(atual);
      for (const id of Object.keys(dePorDoCliente)) novo.add(Number(id));
      return novo;
    });
  }, [ultima, carregandoEspaco, doCliente, farmacia.id, precosDoCliente, dePorDoCliente]);

  /**
   * Opções do campo de filtro. "Recentes" vem sempre primeiro — repetir a
   * campanha anterior é o começo mais provável — e some quando não há o que
   * mostrar, que é o caso de todo cliente ainda não disparado depois da
   * migration 0029. As categorias seguem, tiradas do próprio acervo: com texto
   * livre não existe lista fixa para percorrer.
   */
  const opcoesFiltro = useMemo(() => {
    const lista: { valor: string; rotulo: string }[] = [];
    if (recentes.size > 0) lista.push({ valor: RECENTES, rotulo: "Recentes — última campanha" });

    const { nomes, temSemCategoria } = categoriasDe(imagens);
    for (const nome of nomes) lista.push({ valor: nome, rotulo: nome });
    if (temSemCategoria) lista.push({ valor: SEM_CATEGORIA, rotulo: "Sem categoria" });
    return lista;
  }, [imagens, recentes]);

  const visiveis = useMemo(() => {
    const filtro = busca.trim().toLowerCase();
    return imagens.filter((p) => {
      if (filtro && !p.nome.toLowerCase().includes(filtro)) return false;
      if (!filtroCat) return true;                       // nenhum chip aceso
      if (filtroCat === RECENTES) return recentes.has(p.id);
      // Produto do cliente (id negativo) não tem categoria, mas também não é "sem categoria" do banco.
      if (filtroCat === SEM_CATEGORIA) return p.id > 0 && !p.categoria?.trim();
      // "contém" e não igualdade: o campo aceita texto digitado, e meia palavra
      // ("hig") tem de estreitar a grade em vez de zerá-la.
      return normalizarCategoria(p.categoria ?? "").includes(normalizarCategoria(filtroCat));
    });
  }, [imagens, busca, filtroCat, recentes]);

  /**
   * Quando o cliente não mandou pedido, a tela já abre no banco inteiro e o
   * gestor está partindo do zero — aí "Recentes" entra aceso, porque a última
   * campanha dele é o melhor ponto de partida. Se o gestor chegou aqui
   * clicando em "Ver todo o banco", não: ele pediu para ver tudo.
   * Uma vez por cliente, para não reacender o chip que ele apagou.
   */
  const recentesAplicado = useRef<number | null>(null);
  useEffect(() => {
    if (recentesAplicado.current === farmacia.id) return;
    if (pedidos.size > 0 || recentes.size === 0) return;
    recentesAplicado.current = farmacia.id;
    setFiltroCat(RECENTES);
  }, [farmacia.id, pedidos.size, recentes.size]);

  const modeloAtual = MODELOS.find((m) => m.id === modelo);
  /** Arte pronta: sem banco de imagens, sem preço, sem prévia de template. */
  const ehNovo = modelo === "novo";
  /** A cor que vai sair na arte: a do modelo, quando ele tem uma, senão a do
   *  seletor. Vale para a prévia, para o PNG e para o disparo. */
  const paletaEfetiva = modeloAtual?.paletaFixa ?? paleta;

  function adicionarArquivos(novos: { nome: string; dataUrl: string }[]) {
    setArquivos((atual) => [
      ...atual,
      ...novos.map((a) => ({ ...a, id: `arq-${proximoId.current++}` })),
    ]);
  }

  function removerArquivo(id: string) {
    setArquivos((atual) => atual.filter((a) => a.id !== id));
  }

  // Ao trocar de modelo, sugere as datas daquele modelo (o gestor pode editar)
  useEffect(() => {
    if (modeloAtual?.subtituloPadrao && !subtitulo) setSubtitulo(modeloAtual.subtituloPadrao);
    // Cada modelo põe as peças em lugares diferentes: o deslocamento que
    // ajeitava o preço do Vermelho joga o do Banner para fora da arte.
    setAjustes({});
    setEditando(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelo]);

  // Sai de `ativos`, não de `imagens`: alternar "ver todo o banco" não pode
  // derrubar do criativo um produto que o gestor já tinha marcado.
  const selecionados = useMemo(
    () => ativos.filter((p) => escolhidos.has(p.id)),
    [ativos, escolhidos],
  );

  function alternar(id: number) {
    setEscolhidos((atual) => {
      const novo = new Set(atual);
      if (novo.has(id)) novo.delete(id); else novo.add(id);
      return novo;
    });
  }

  function alternarDePor(id: number) {
    setDePor((atual) => {
      const novo = new Set(atual);
      if (novo.has(id)) novo.delete(id); else novo.add(id);
      return novo;
    });
  }

  /** Dados de render de um produto no modelo escolhido. */
  function dadosCriativo(produto: { id: number; nome: string }) {
    return {
      layout:        modeloAtual?.layout ?? "azul",
      enquadramento: "4:5" as const,
      nome:          produto.nome,
      preco:         precos[produto.id] ?? "",
      precoDe:       dePor.has(produto.id) ? precosDe[produto.id] : undefined,
      imagem:        imagemDoProdutoOferta(farmacia.id, produto.id),
      localizacao:   nomeVisivel(farmacia),
      titulo:        modeloAtual?.titulo,
      subtitulo,
      paleta:        paletaEfetiva,
      // Vai junto para o PNG e para o disparo: quem exporta renderiza este
      // mesmo componente, então o ajuste não precisa ser aplicado duas vezes.
      ajustes:       ajustes[produto.id],
    };
  }

  /**
   * O que vai virar mídia do disparo. Os dois caminhos do passo 3 desembocam
   * aqui — arte pronta ou template montado —, e é só isso que o passo 4
   * conhece: ele não precisa saber de qual dos dois veio.
   */
  const pecas: PecaEnvio[] = ehNovo
    ? arquivos.map((a) => ({ tipo: "arquivo", nome: a.nome, dataUrl: a.dataUrl }))
    : selecionados.map((p) => ({ tipo: "criativo", dados: dadosCriativo(p) }));

  /**
   * Baixa um PNG por criativo, do jeito que vai para o grupo.
   *
   * Rasteriza na hora em vez de reaproveitar algo pronto: o PNG do disparo só
   * é gerado no agendamento, e ainda passa por compressão para caber no limite
   * da Evolution. Aqui o gestor quer o arquivo em qualidade cheia.
   */
  async function baixarTodos() {
    if (selecionados.length === 0) return;
    setBaixando(0);
    try {
      await baixarCriativos(
        selecionados.map((p) => ({ dados: dadosCriativo(p), nome: p.nome })),
        (feitos) => setBaixando(feitos),
      );
      toast.success(`${selecionados.length} imagem(ns) baixada(s).`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Erro ao gerar as imagens.");
    } finally {
      setBaixando(null);
    }
  }

  function abrirAgendamento() {
    if (!modelo)                 { toast.error("Escolha o modelo do criativo.");   return; }
    // Arte pronta não passa por produto nem preço — só precisa ter arquivo.
    if (ehNovo) {
      if (arquivos.length === 0) { toast.error("Suba ao menos uma arte.");        return; }
      onAgendar();
      return;
    }
    if (selecionados.length === 0) { toast.error("Escolha ao menos uma imagem."); return; }
    // Preço é OPCIONAL: oferta sem valor ("consulte", brinde, leve-3-pague-2)
    // é caso normal, e o CriativoCard sai sem a caixa de preço.
    // O preço "DE" continua exigido: quem liga o DE/POR está prometendo os dois.
    const semPrecoDe = selecionados.filter((p) => dePor.has(p.id) && !(precosDe[p.id] ?? "").trim());
    if (semPrecoDe.length > 0)   { toast.error(`Falta o preço "de" de ${semPrecoDe.length} produto(s).`); return; }
    onAgendar();
  }

  return (
    <div className="space-y-4">
      {/* Modelo */}
      <div className="bg-white rounded-xl ring-1 ring-black/5 shadow-sm p-5">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <p className="text-sm font-semibold text-zinc-900">Modelo do criativo</p>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              Vai para {grupos.length} grupo(s) de {nomeVisivel(farmacia)}.
            </p>
          </div>

          {/* Cor da arte. Fica aqui em cima, e não dentro de cada card, porque
              é uma escolha só: ela vale para o modelo que o gestor acabar
              escolhendo, e as miniaturas já mostram o resultado. */}
          <SeletorPaleta paleta={paleta} onEscolher={setPaleta} travada={modeloAtual?.paletaFixa} />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 mt-5">
          {/* Arte pronta vem primeiro: quem já editou a peça fora não tem o que
              procurar nos templates, e assim não precisa varrer a fileira. */}
          <button
            onClick={() => setModelo("novo")}
            className={`rounded-2xl p-4 text-center transition border-2 border-dashed ${
              ehNovo
                ? "border-brand ring-2 ring-brand/20 bg-brand/5"
                : "border-zinc-300 hover:border-zinc-400 hover:bg-zinc-50"
            }`}
          >
            <div className="max-w-[190px] mx-auto aspect-[4/5] rounded-xl bg-zinc-50 border border-zinc-200 grid place-items-center">
              <div className="flex flex-col items-center gap-2 text-zinc-400 px-3">
                <Upload className="size-7" />
                <span className="text-[11px] leading-tight">
                  {arquivos.length > 0
                    ? `${arquivos.length} arte(s) prontas`
                    : "Sua arte já editada"}
                </span>
              </div>
            </div>
            <div className="flex items-center justify-center gap-1.5 mt-4">
              {ehNovo && <Check className="size-4 text-brand" />}
              <span className={`text-sm font-semibold ${ehNovo ? "text-brand" : "text-zinc-700"}`}>
                Novo
              </span>
            </div>
            <p className="text-xs text-zinc-500 mt-1">
              Suba a imagem pronta — sem template, sem preço.
            </p>
          </button>

          {MODELOS.map((m) => {
            const escolhido = modelo === m.id;
            return (
              <button
                key={m.id}
                onClick={() => setModelo(m.id)}
                className={`rounded-2xl p-4 border-2 text-center transition ${
                  escolhido ? "border-brand ring-2 ring-brand/20 bg-brand/5" : "border-zinc-200 hover:border-zinc-300"
                }`}
              >
                <div className="max-w-[190px] mx-auto pointer-events-none" style={{ containerType: "inline-size" }}>
                  <CriativoCard
                    layout={m.layout}
                    enquadramento="4:5"
                    nome="Produto exemplo"
                    preco="9,90"
                    imagem={null}
                    localizacao={nomeVisivel(farmacia)}
                    titulo={m.titulo}
                    subtitulo={m.subtituloPadrao}
                    paleta={m.paletaFixa ?? paleta}
                  />
                </div>
                <div className="flex items-center justify-center gap-1.5 mt-4">
                  {escolhido && <Check className="size-4 text-brand" />}
                  <span className={`text-sm font-semibold ${escolhido ? "text-brand" : "text-zinc-700"}`}>
                    {m.nome}
                  </span>
                </div>
                <p className="text-xs text-zinc-500 mt-1">{m.desc}</p>
              </button>
            );
          })}
        </div>

        {/* Data na arte — Abre/Fecha Mês (faixa) e Destaque (validade do rodapé) */}
        {modeloAtual?.subtituloPadrao && (
          <div className="mt-5 flex items-center gap-3 flex-wrap">
            <label className="text-sm font-medium text-zinc-700">
              {modeloAtual.rotuloData ?? "Datas na arte"}
            </label>
            <input
              value={subtitulo}
              onChange={(e) => setSubtitulo(e.target.value)}
              placeholder={modeloAtual.subtituloPadrao}
              className="px-3 py-1.5 rounded-lg border border-zinc-200 text-sm w-52 focus:outline-none focus:ring-2 focus:ring-brand/30"
            />
            <span className="text-xs text-zinc-400">
              {modeloAtual.dicaData ?? "aparece na pílula branca embaixo da faixa"}
            </span>
          </div>
        )}
      </div>

      {/* Modelo "Novo": o upload toma o lugar do banco de imagens e dos preços */}
      {ehNovo && (
        <UploadCriativos
          arquivos={arquivos}
          onAdicionar={adicionarArquivos}
          onRemover={removerArquivo}
        />
      )}

      {/* Banco de imagens */}
      {!ehNovo && (
      <div className="bg-white rounded-xl ring-1 ring-black/5 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-zinc-100 flex items-center gap-3 flex-wrap">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-zinc-900">
              {soDoCliente ? `Produtos que ${nomeVisivel(farmacia)} pediu` : "Imagens do banco"}
            </p>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              {ultima && soDoCliente
                ? <>
                    Produtos escolhidos no dia <strong className="text-zinc-700">{fmtDia(ultima.criado_em)}</strong>
                    {ultima.enviado_por ? ` por ${ultima.enviado_por}` : ""}
                    {Object.keys(precosDoCliente).length > 0
                      ? " — os preços vieram no pedido, confira antes de disparar."
                      : " — o cliente não informou preço, preencha aqui."}
                  </>
                : "Escolha os produtos e informe o preço de cada um."}
            </p>
          </div>
          {pedidos.size > 0 && (
            <button
              onClick={() => { setVerTodos((v) => !v); setFiltroCat(""); }}
              className="text-sm font-medium text-brand hover:underline shrink-0"
            >
              {verTodos ? "Só o que o cliente pediu" : "Ver todo o banco de imagens"}
            </button>
          )}
          <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-zinc-200 w-full sm:w-64">
            <Search className="size-4 text-zinc-400 shrink-0" />
            <input
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              placeholder="Buscar produto..."
              className="bg-transparent outline-none text-sm flex-1 min-w-0"
            />
            {busca && (
              <button onClick={() => setBusca("")} className="text-zinc-400 hover:text-zinc-700">
                <X className="size-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Filtro por categoria — aparece só quando a grade mostra o banco
            inteiro. Campo digitável em vez de fileira de chips: a fileira não
            escala quando as categorias passam de meia dúzia. */}
        {!soDoCliente && opcoesFiltro.length > 0 && (
          <div className="px-5 pt-3 flex items-center gap-2 flex-wrap">
            <CampoCategoria
              valor={filtroCat}
              onChange={setFiltroCat}
              opcoes={opcoesFiltro}
              rotuloVazio="Todas as categorias"
              placeholder="Filtrar por categoria"
              className="w-full sm:w-72"
            />
            {filtroCat === RECENTES && ultimoDisparo?.disparado_em && (
              <span className="text-[11px] text-zinc-500 flex items-center gap-1">
                <History className="size-3" />
                anunciados em {fmtDia(ultimoDisparo.disparado_em)}
              </span>
            )}
          </div>
        )}

        <div className="p-5">
          {/* Recados sobre o pedido do cliente */}
          {!isLoading && !carregandoEscolha && (
            <div className="space-y-2 mb-4 empty:mb-0">
              {!farmacia.nome_fachada && (
                <div className="bg-red-50 border border-red-200 rounded-xl p-3 flex gap-2.5 items-start">
                  <AlertCircle className="size-4 text-red-600 shrink-0 mt-0.5" />
                  <p className="text-xs text-red-800">
                    <strong>{farmacia.nome}</strong> está sem <strong>nome de fachada</strong> — o
                    criativo e a mensagem do grupo vão sair com a razão social, que é o nome jurídico.
                    Preencha em Farmácias → editar o cliente.
                  </p>
                </div>
              )}
              {pedidos.size === 0 && (
                <div className="bg-zinc-50 border border-zinc-200 rounded-xl p-3 flex gap-2.5 items-start">
                  <Inbox className="size-4 text-zinc-400 shrink-0 mt-0.5" />
                  <p className="text-xs text-zinc-600">
                    {nomeVisivel(farmacia)} ainda não escolheu os produtos pelo link dela — mostrando o banco
                    inteiro. O link fica na aba <strong>Ofertas dos clientes</strong>, botão “Copiar link”.
                  </p>
                </div>
              )}

              {sumiram > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex gap-2.5 items-start">
                  <AlertCircle className="size-4 text-amber-600 shrink-0 mt-0.5" />
                  <p className="text-xs text-amber-800">
                    {sumiram} produto(s) que o cliente pediu não estão mais ativos no banco de imagens.
                  </p>
                </div>
              )}
            </div>
          )}

          {isLoading || carregandoEscolha || carregandoEspaco ? (
            <div className="flex items-center justify-center gap-2 py-12 text-zinc-400 text-sm">
              <Loader2 className="size-4 animate-spin" /> Carregando o banco de imagens...
            </div>
          ) : visiveis.length === 0 ? (
            <div className="py-12 text-center text-sm text-zinc-400">
              {busca
                ? `Nenhum produto encontrado para "${busca}".`
                : filtroCat
                  // Com filtro aplicado a grade vazia é do filtro, não do banco —
                  // sem isso o gestor lê "banco vazio" e vai cadastrar imagem à toa.
                  ? "Nenhum produto neste filtro. Limpe o campo de categoria para ver a grade inteira."
                  : soDoCliente
                    ? "Nenhum dos produtos escolhidos pelo cliente está ativo no banco de imagens."
                    : "Nenhuma imagem ativa no banco. Cadastre em Configurações → Banco de Imagens."}
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 max-h-[28rem] overflow-y-auto">
              {visiveis.map((p) => {
                const marcado = escolhidos.has(p.id);
                return (
                  <div
                    key={p.id}
                    className={`rounded-xl border p-2 transition ${
                      marcado ? "border-brand bg-brand/5" : "border-zinc-200 hover:border-zinc-300"
                    }`}
                  >
                    <button onClick={() => alternar(p.id)} className="w-full text-left">
                      <div className="relative">
                        <img
                          src={imagemDoProdutoOferta(farmacia.id, p.id)}
                          alt={p.nome}
                          loading="lazy"
                          className="w-full aspect-square object-contain rounded-lg bg-zinc-50"
                        />
                        {p.id < 0 && (
                          <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-white/90 text-[10px] font-semibold text-brand shadow-sm">
                            Foto do cliente
                          </span>
                        )}
                        <span className={`absolute top-1.5 left-1.5 size-5 rounded border grid place-items-center ${
                          marcado ? "bg-brand border-brand text-white" : "bg-white/90 border-zinc-300"
                        }`}>
                          {marcado && <Check className="size-3.5" />}
                        </span>
                      </div>
                      <p className="text-[11px] text-zinc-700 mt-1.5 line-clamp-2 min-h-[2rem]">{p.nome}</p>
                    </button>

                    {marcado && (
                      <div className="mt-1.5 space-y-1.5">
                        {/* Liga o "de/por": um preço riscado antes do preço da oferta */}
                        <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                          <span className="text-[10px] font-semibold text-zinc-500 uppercase tracking-wide">
                            De / Por
                          </span>
                          <Toggle
                            ligado={dePor.has(p.id)}
                            onChange={() => alternarDePor(p.id)}
                          />
                        </label>

                        {dePor.has(p.id) && (
                          <CampoPreco
                            rotulo="De"
                            valor={precosDe[p.id] ?? ""}
                            onChange={(v) => setPrecosDe((atual) => ({ ...atual, [p.id]: v }))}
                            riscado
                          />
                        )}
                        <CampoPreco
                          rotulo={dePor.has(p.id) ? "Por" : undefined}
                          valor={precos[p.id] ?? ""}
                          onChange={(v) => setPrecos((atual) => ({ ...atual, [p.id]: v }))}
                        />
                        {/* Deixa claro o que veio do cliente e o que o gestor mudou */}
                        {precosDoCliente[p.id] && (
                          <p className="text-[10px] text-zinc-400 text-right">
                            {precos[p.id] === precosDoCliente[p.id]
                              ? "preço enviado pelo cliente"
                              : `cliente enviou R$ ${precosDoCliente[p.id]}`}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
      )}

      {/* Prévia dos criativos escolhidos */}
      {modelo && !ehNovo && selecionados.length > 0 && (
        <div className="bg-white rounded-xl ring-1 ring-black/5 shadow-sm p-5">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div>
              <p className="text-sm font-semibold text-zinc-900">Prévia</p>
              <p className="text-[11px] text-zinc-500 mt-0.5">
                {selecionados.length} criativo(s) — é assim que vai chegar no grupo.
                Clique em <strong>Ajustar</strong> para mexer nas peças da arte.
              </p>
            </div>

            {/* Baixar sai daqui, e não do rodapé, porque só faz sentido depois
                que os preços estão preenchidos e a prévia está do jeito certo. */}
            <button
              type="button"
              onClick={baixarTodos}
              disabled={baixando !== null}
              className="flex items-center gap-2 px-3 py-2 text-xs font-semibold rounded-lg ring-1 ring-zinc-200 text-zinc-700 bg-white hover:bg-zinc-50 disabled:opacity-60 transition"
              title="Salva um arquivo PNG por criativo, em qualidade cheia"
            >
              {baixando !== null ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" />
                  Gerando {baixando}/{selecionados.length}...
                </>
              ) : (
                <>
                  <Download className="size-3.5" />
                  Baixar {selecionados.length > 1 ? "todas as imagens" : "a imagem"}
                </>
              )}
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-3 mt-4">
            {selecionados.map((p) => {
              const mexido = pecasAjustadas(ajustes[p.id]) > 0;
              return (
                <div key={p.id} className="relative group" style={{ containerType: "inline-size" }}>
                  <CriativoCard {...dadosCriativo(p)} />

                  {/* Abrir a arte em tela grande: nesta miniatura de 200px não
                      dá para acertar posição de nada no olho. */}
                  <button
                    type="button"
                    onClick={() => setEditando(p.id)}
                    className="absolute top-1.5 right-1.5 flex items-center gap-1 px-2 py-1.5 rounded-lg bg-white/95 text-zinc-700 text-[11px] font-semibold shadow-sm ring-1 ring-black/5 hover:bg-white transition"
                    title="Abrir em tela cheia para mover e redimensionar as peças"
                  >
                    <Maximize2 className="size-3.5" /> Ajustar
                  </button>

                  {mexido && (
                    <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded-md bg-black/60 text-white text-[10px] font-semibold">
                      arte ajustada
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <Rodape
        onVoltar={onVoltar}
        info={pecas.length > 0 ? `${pecas.length} criativo(s)` : undefined}
        acao={
          <button
            onClick={abrirAgendamento}
            disabled={!modelo || pecas.length === 0}
            className="bg-brand hover:bg-brand/90 disabled:opacity-50 text-white font-semibold px-5 py-2 rounded-lg flex items-center gap-2 transition shadow-sm"
          >
            Continuar <ArrowRight className="size-4" />
          </button>
        }
      />

      {editando !== null && (() => {
        const produto = selecionados.find((p) => p.id === editando);
        if (!produto) return null;
        return (
          <EditorCriativoModal
            dados={dadosCriativo(produto)}
            titulo={produto.nome}
            onFechar={() => setEditando(null)}
            onSalvar={(novos) => {
              setAjustes((atual) => ({ ...atual, [produto.id]: novos }));
              setEditando(null);
              toast.success("Arte ajustada.");
            }}
          />
        );
      })()}

      {agendando && (
        <ModalAgendamento
          farmacia={farmacia}
          grupos={grupos}
          conexaoInicial={conexao}
          modelo={modelo}
          datas={subtitulo}
          pecas={pecas}
          // Arte pronta não sai do catálogo: sem id de produto para registrar,
          // e por isso ela não alimenta o chip "Recentes" da próxima campanha.
          produtos={ehNovo ? [] : selecionados.map((p) => ({ id: p.id, nome: p.nome }))}
          // Qual pedido esta campanha está atendendo. É o que faz o cliente
          // sair do "aguardando" na carteira assim que a campanha é criada.
          solicitacaoId={ultima?.id ?? null}
          onFechar={onFecharAgendamento}
          onPronto={onAgendado}
        />
      )}
    </div>
  );
}

/**
 * Upload das artes prontas — é o que o modelo "Novo" mostra no lugar do banco
 * de imagens.
 *
 * Existe porque nem toda oferta cabe no catálogo: produto único, arte que o
 * próprio cliente mandou pronta, encarte de fornecedor. Cadastrar isso no
 * banco de imagens para disparar uma vez só suja o acervo de todas as
 * farmácias — aqui a imagem vai direto para o disparo, sem passar pelo banco.
 */
function UploadCriativos({
  arquivos, onAdicionar, onRemover,
}: {
  arquivos: ArquivoSubido[];
  onAdicionar: (novos: { nome: string; dataUrl: string }[]) => void;
  onRemover: (id: string) => void;
}) {
  const [arrastando, setArrastando] = useState(false);
  const campo = useRef<HTMLInputElement>(null);

  async function receber(lista: FileList | null) {
    const todos = Array.from(lista ?? []);
    // PDF e vídeo não viram foto de grupo: barrar aqui evita o disparo sair
    // com uma mídia que o WhatsApp recusa lá na ponta, sem ninguém ver.
    const fotos = todos.filter((f) => f.type.startsWith("image/"));
    if (fotos.length < todos.length) {
      toast.error(`${todos.length - fotos.length} arquivo(s) ignorado(s) — só imagem vai para o grupo.`);
    }
    if (fotos.length === 0) return;

    try {
      onAdicionar(await Promise.all(fotos.map(lerComoDataUrl)));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Erro ao ler as imagens.");
    }
  }

  return (
    <div className="bg-white rounded-xl ring-1 ring-black/5 shadow-sm p-5">
      <p className="text-sm font-semibold text-zinc-900">Artes prontas</p>
      <p className="text-[11px] text-zinc-500 mt-0.5">
        Sobe a imagem já editada e segue para o agendamento — sem escolher produto nem preço.
      </p>

      <input
        ref={campo}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          void receber(e.target.files);
          // Zera o campo: sem isso, subir o MESMO arquivo depois de removê-lo
          // não dispara `change` de novo e a imagem simplesmente não volta.
          e.target.value = "";
        }}
      />

      <button
        type="button"
        onClick={() => campo.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setArrastando(true); }}
        onDragLeave={() => setArrastando(false)}
        onDrop={(e) => {
          e.preventDefault();
          setArrastando(false);
          void receber(e.dataTransfer.files);
        }}
        className={`mt-4 w-full rounded-xl border-2 border-dashed py-8 px-4 flex flex-col items-center gap-2 transition ${
          arrastando ? "border-brand bg-brand/5" : "border-zinc-300 hover:border-zinc-400 hover:bg-zinc-50"
        }`}
      >
        <ImagePlus className={`size-8 ${arrastando ? "text-brand" : "text-zinc-400"}`} />
        <span className="text-sm font-medium text-zinc-700">
          Arraste as imagens aqui ou clique para escolher
        </span>
        <span className="text-[11px] text-zinc-400">
          JPG, PNG ou WebP — pode subir várias de uma vez
        </span>
      </button>

      {arquivos.length > 0 && (
        <>
          <p className="text-[11px] text-zinc-500 mt-4">
            {arquivos.length} arte(s) — vão para o grupo nesta ordem, exatamente como estão.
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3 mt-2">
            {arquivos.map((a) => (
              <div key={a.id} className="rounded-xl border border-zinc-200 p-2 group relative">
                <img
                  src={a.dataUrl}
                  alt={a.nome}
                  className="w-full aspect-[4/5] object-contain rounded-lg bg-zinc-50"
                />
                <p className="text-[10px] text-zinc-500 mt-1.5 truncate" title={a.nome}>{a.nome}</p>
                <button
                  type="button"
                  onClick={() => onRemover(a.id)}
                  title="Tirar esta arte do disparo"
                  className="absolute top-3 right-3 size-6 rounded-full bg-white/90 ring-1 ring-zinc-200 grid place-items-center text-zinc-500 hover:bg-red-50 hover:text-red-600 transition"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** Chavinha de ligar/desligar (usada no "de/por"). */
function Toggle({ ligado, onChange }: { ligado: boolean; onChange: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={ligado}
      onClick={onChange}
      className={`relative h-5 w-9 rounded-full transition-colors shrink-0 ${
        ligado ? "bg-brand" : "bg-zinc-300"
      }`}
    >
      <span
        className={`absolute top-0.5 size-4 rounded-full bg-white shadow transition-all ${
          ligado ? "left-[1.125rem]" : "left-0.5"
        }`}
      />
    </button>
  );
}

/** Campo de preço com prefixo R$, máscara de dinheiro e rótulo opcional. */
function CampoPreco({
  rotulo, valor, onChange, riscado,
}: {
  rotulo?: string;
  valor: string;
  onChange: (v: string) => void;
  riscado?: boolean;
}) {
  return (
    <div className="relative">
      <span className="absolute left-2 top-1/2 -translate-y-1/2 flex items-center gap-1 pointer-events-none">
        {rotulo && (
          <span className="text-[10px] font-semibold text-zinc-400 uppercase">{rotulo}</span>
        )}
        <span className="text-sm text-zinc-400">R$</span>
      </span>
      <input
        value={valor}
        onChange={(e) => onChange(formatarMoeda(e.target.value))}
        inputMode="numeric"
        placeholder="0,00"
        className={`w-full ${rotulo ? "pl-16" : "pl-8"} pr-2 py-1.5 rounded-lg border border-zinc-200 text-sm text-right focus:outline-none focus:ring-2 focus:ring-brand/30 ${
          riscado ? "text-zinc-500 line-through" : ""
        }`}
      />
    </div>
  );
}

// ── Passo 4: modal de agendamento ─────────────────────────────────────────────

/** yyyy-mm-dd de hoje, no fuso do navegador (o input date espera esse formato). */
function hojeISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Daqui a um mês, em yyyy-mm-dd — sugestão de término da repetição. */
function emUmMes(): string {
  const d = new Date();
  d.setMonth(d.getMonth() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Próxima hora cheia, no formato do input datetime-local (yyyy-mm-ddThh:mm). */
function proximaHoraISO(): string {
  const d = new Date();
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  const data = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return `${data}T${String(d.getHours()).padStart(2, "0")}:00`;
}

/**
 * Repetição é sempre DIÁRIA (regra do dono, 10/09/2026): os horários que o
 * gestor marcar são os horários de postagem, e saem todos os dias até a lista
 * de produtos acabar ou chegar a data de término — o que vier primeiro.
 *
 * Era "semanal" até 10/09, e o medo de então ("diário enche o grupo e queima o
 * número") deixou de valer com o rodízio: a campanha diária não repete a lista,
 * ela a distribui — cada dia leva produtos que ainda não saíram, e quando eles
 * terminam a campanha se encerra sozinha.
 * O seletor diário/semanal/mensal continua fora da tela: uma cadência só.
 */
const FREQUENCIA: RepetirDisparo = "diario";

/**
 * Legenda de UM criativo: o nome do produto com o preço. É o que o WhatsApp
 * mostra embaixo daquela foto.
 *
 * Vive fora do modal porque a prévia da mensagem precisa dela na hora de
 * digitar, e o envio precisa dela na hora de montar as mídias — as duas têm de
 * dizer a mesma coisa, senão a prévia mente.
 */
function rotuloDoCriativo(dados: CriativoDados): string {
  if (dados.precoDe && dados.preco) return `${dados.nome} — de R$${dados.precoDe} por R$${dados.preco}`;
  if (dados.preco) return `${dados.nome} — R$${dados.preco}`;
  return dados.nome;
}

/**
 * Uma foto do disparo. Ou um criativo de template — que só vira imagem no
 * momento do envio, rasterizado — ou uma arte que o gestor subiu pronta.
 */
type PecaEnvio =
  | { tipo: "criativo"; dados: CriativoDados }
  | { tipo: "arquivo";  nome: string; dataUrl: string };

/**
 * Legenda daquela foto. Arte pronta não tem produto nem preço para anunciar —
 * e o nome do arquivo ("IMG_2934.jpg") não é legenda —, então ela sai sem
 * rótulo e chega no grupo só com a mensagem que o gestor escreveu.
 */
function rotuloDaPeca(peca: PecaEnvio): string {
  return peca.tipo === "criativo" ? rotuloDoCriativo(peca.dados) : "";
}

/**
 * A imagem da peça como data URI, do jeito que a compressão espera receber.
 * Criativo sem a foto do produto não sai: iria para o grupo com o quadro vazio.
 */
function imagemDaPeca(peca: PecaEnvio): Promise<string> {
  return peca.tipo === "criativo"
    ? exportarCriativoPng(peca.dados, { exigirFoto: true })
    : Promise.resolve(peca.dataUrl);
}

/**
 * Texto que acompanha a oferta, por modelo de criativo.
 *
 * Abre Mês, Fecha Mês e Semana do Cliente têm copy própria, definida pelo
 * dono — cada campanha fala de uma coisa, e reescrever isso à mão a cada
 * disparo é onde entra erro. O modelo Padrão segue com o cabeçalho genérico de
 * sempre.
 *
 * `datas` é o subtítulo do criativo (ex.: "DIAS 01 A 10"). Vem do que o gestor
 * editou na tela anterior, então o texto e a arte nunca divergem. Pode chegar
 * vazio — daí a linha da validade simplesmente não sai.
 */
function mensagemDoModelo(
  modelo: ModeloId | null,
  farmacia: Farmacia,
  datas: string,
): string {
  const nome = nomeVisivel(farmacia);
  const validade = datas.trim();

  if (modelo === "abre")       return TEXTO_ABRE_MES(nome, validade);
  if (modelo === "fecha")      return TEXTO_FECHA_MES(nome, validade);
  if (modelo === "cliente") return TEXTO_CLIENTE(nome, validade);
  return `🔥 *OFERTAS* — ${nome} 🔥`;
}

// ── Copy fixa das campanhas de mês ───────────────────────────────────────────
// É o texto que o dono padronizou; mexer aqui muda o que TODO gestor manda.
// O gestor ainda pode ajustar no campo antes de agendar — isto é o ponto de
// partida, não uma trava. No WhatsApp, *texto* fica em negrito.

const TEXTO_ABRE_MES = (nome: string, datas: string): string =>
  [`🔥 *OFERTAS* — ${nome} 🔥`, datas && `Válidas ${datas.toLowerCase()}.`]
    .filter(Boolean)
    .join("\n\n");

const TEXTO_FECHA_MES = (nome: string, datas: string): string =>
  [`🔥 *OFERTAS* — ${nome} 🔥`, datas && `Válidas ${datas.toLowerCase()}.`]
    .filter(Boolean)
    .join("\n\n");

const TEXTO_CLIENTE = (nome: string, datas: string): string =>
  [`🧡 *SEMANA DO CLIENTE* — ${nome} 🧡`, datas && `Ofertas válidas ${datas.toLowerCase()}.`]
    .filter(Boolean)
    .join("\n\n");

/** Teto da legenda de mídia no WhatsApp. Acima disso a Evolution corta. */
const MAX_LEGENDA = 1024;

function ModalAgendamento({
  farmacia, grupos, conexaoInicial, modelo, datas, pecas, produtos, solicitacaoId,
  onFechar, onPronto,
}: {
  farmacia: Farmacia;
  grupos: GrupoWhatsApp[];
  conexaoInicial: string | null;
  /** Modelo do criativo — é ele que decide a copy que vem preenchida. */
  modelo: ModeloId | null;
  /** Subtítulo do criativo (ex.: "DIAS 01 A 10"), para a linha de validade. */
  datas: string;
  /** As fotos do disparo, na ordem em que vão sair. */
  pecas: PecaEnvio[];
  /** Os produtos que geraram os criativos, com id — o PNG rasterizado o perde. */
  produtos: { id: number; nome: string }[];
  /**
   * O pedido do cliente que esta campanha atende. A API o marca como atendido
   * ao criar o disparo — é assim que o cliente sai da fila da carteira.
   * Null = campanha montada do banco de imagens, sem pedido por trás.
   */
  solicitacaoId: number | null;
  onFechar: () => void;
  onPronto: () => void;
}) {
  // Texto que vai embaixo da foto. Nasce com o padrão e o gestor edita à
  // vontade. NÃO é lembrado entre campanhas de propósito: o padrão carrega o
  // nome da farmácia, e reaproveitar o texto da campanha anterior mandaria o
  // nome do cliente errado para o grupo.
  const [mensagem, setMensagem] = useState(() => mensagemDoModelo(modelo, farmacia, datas));
  const [repete, setRepete] = useState(false);
  // Envio único: um campo só (data + hora). Repetido: janela com início e fim.
  const [envioEm, setEnvioEm] = useState(proximaHoraISO());
  const [dataInicio, setDataInicio] = useState(hojeISO());
  // Toda repetição tem fim: a data de término é obrigatória, para nenhuma
  // campanha ficar disparando esquecida.
  const [dataFim, setDataFim] = useState(emUmMes());
  // Toggle "Repetir os produtos": a lista dá a volta ao acabar, e a data de
  // término vira a ÚNICA condição de parada da campanha.
  const [repetirProdutos, setRepetirProdutos] = useState(false);
  // Interruptor "Permitir disparos no fim de semana": desligado (padrão) mantém
  // a regra do dono; ligado libera sábado e domingo só para esta campanha.
  const [permitirFimDeSemana, setPermitirFimDeSemana] = useState(false);
  const [horaInicio, setHoraInicio] = useState("08:00");
  // Marcado = a hora sai da lista pré-definida, e os campos de hora somem
  const [usarPreset, setUsarPreset] = useState(false);
  // Pode marcar mais de um: o disparo sai em todos, em cada ocorrência
  const [horariosSel, setHorariosSel] = useState<Set<string>>(new Set());
  const [conexao, setConexao] = useState<string | null>(conexaoInicial);
  const [enviando, setEnviando] = useState(false);
  const [progresso, setProgresso] = useState(0);

  const { data: conexoes = [] } = useQuery({
    queryKey: ["disparo-conexoes"],
    queryFn: getConexoesDisparo,
    staleTime: 60_000,
  });

  // Horários pré-definidos (Configurações → Horários de Disparo)
  const { data: horarios = [] } = useQuery({
    queryKey: ["horarios-disparo"],
    queryFn: getHorariosDisparo,
    staleTime: 5 * 60_000,
  });

  // Sem lista configurada não há o que oferecer — cai nos campos de hora.
  const preset = usarPreset && horarios.length > 0;

  /*
   * Grupos que já foram usados por OUTRA farmácia.
   *
   * INCIDENTE 2026-08-29: a Farma Fátima está cadastrada como "M.R CARDOSO
   * DROGARIA" e sem nome de fachada, então não casa por nome com o grupo dela.
   * A lista abre inteira, e o gestor marcou o grupo da Mais Saúde em 8
   * disparos seguidos — a oferta de um cliente caiu no grupo do outro.
   *
   * Listar o nome do grupo não bastou: ele confirmou assim mesmo, porque o
   * nome certo nunca esteve ao lado do errado. O que ele não tinha era o
   * histórico — e esse grupo já tinha recebido 4 disparos da Mais Saúde.
   */
  const jidsSel = useMemo(() => grupos.map((g) => g.jid).sort(), [grupos]);

  const { data: donos = [] } = useQuery({
    queryKey: ["donos-grupos", jidsSel],
    queryFn: () => getDonosDeGrupos(jidsSel),
    enabled: jidsSel.length > 0,
    staleTime: 60_000,
  });

  /** Grupo escolhido que pertence ao histórico de outra farmácia. */
  const estranhos = useMemo(() => {
    const porJid = new Map<string, Set<string>>();
    for (const d of donos) {
      if (d.farmacia_id === farmacia.id) continue;   // é do próprio cliente: ok
      if (!porJid.has(d.jid)) porJid.set(d.jid, new Set());
      porJid.get(d.jid)!.add(d.farmacia);
    }
    return grupos
      .filter((g) => porJid.has(g.jid))
      .map((g) => ({ nome: g.nome, donos: [...porJid.get(g.jid)!] }));
  }, [donos, grupos, farmacia.id]);

  // Trava: com grupo de outro cliente na lista, agendar exige marcar a ciência.
  const [cienteEstranhos, setCienteEstranhos] = useState(false);
  const bloqueado = estranhos.length > 0 && !cienteEstranhos;

  const horariosOrdenados = useMemo(() => [...horariosSel].sort(), [horariosSel]);

  /**
   * A legenda exatamente como o backend vai montá-la: a mensagem do gestor,
   * linha em branco, e o rótulo do primeiro criativo (`montarEnvio`, em
   * src/disparos/service.ts). Se mudar lá, mude aqui — a prévia só vale se as
   * duas montarem igual.
   */
  const legendaPrevia = useMemo(() => {
    const texto = mensagem.trim();
    const rotulo = pecas[0] ? rotuloDaPeca(pecas[0]) : "";
    return [texto, rotulo].filter(Boolean).join("\n\n");
  }, [mensagem, pecas]);

  /**
   * Nas fotos seguintes muda só a última linha — o produto e o preço. Arte
   * pronta não tem rótulo nenhum, e aí não há o que avisar: some da lista.
   */
  const outrosRotulos = pecas.slice(1).map(rotuloDaPeca).filter(Boolean);

  // Só os criativos de template levam produto e preço embaixo da foto. Com
  // arte pronta a legenda é a mensagem e nada mais — prometer a linha do preço
  // aqui faria o gestor deixar de escrever o preço achando que ele vem sozinho.
  const temRotulo = pecas.some((p) => rotuloDaPeca(p));

  /**
   * Primeiro horário marcado que ainda não passou naquela data — é ele que
   * vira o `agendado_para`. Marcar 08:00 e 18:00 às 10h da manhã tem que
   * começar às 18:00 de hoje, não disparar o 08:00 atrasado na hora.
   */
  function primeiraHoraDe(data: string): string {
    const futura = horariosOrdenados.find((h) => new Date(`${data}T${h}`).getTime() > Date.now());
    return futura ?? horariosOrdenados[0] ?? "";
  }

  // Quando o primeiro disparo vai sair, nos dois modos
  const dataEnvio = envioEm.slice(0, 10);
  const quandoISO = repete
    ? `${dataInicio}T${preset ? primeiraHoraDe(dataInicio) : horaInicio}`
    : (preset ? `${dataEnvio}T${primeiraHoraDe(dataEnvio)}` : envioEm);
  const jaPassou = Boolean(quandoISO) && new Date(quandoISO).getTime() < Date.now();

  /** Liga/desliga os horários pré-definidos. */
  function alternarPreset(marcado: boolean) {
    setUsarPreset(marcado);
    // Marcou e não tinha nada marcado: já assume o primeiro da lista, senão o
    // gestor responde "sim" e fica sem horário nenhum.
    if (marcado && horariosSel.size === 0 && horarios.length > 0) {
      setHorariosSel(new Set([horarios[0].horario]));
    }
  }

  function alternarHorario(hora: string) {
    setHorariosSel((atual) => {
      const novo = new Set(atual);
      if (novo.has(hora)) novo.delete(hora); else novo.add(hora);
      return novo;
    });
  }

  async function confirmar() {
    if (!conexao) { toast.error("Escolha a conexão que vai disparar."); return; }
    if (preset && horariosSel.size === 0) {
      toast.error("Marque ao menos um horário pré-definido."); return;
    }
    if (!quandoISO) {
      toast.error(repete ? "Informe a data e a hora de início." : "Informe o horário do envio.");
      return;
    }
    if (repete && !dataFim) {
      toast.error("Informe a data de término da repetição."); return;
    }
    // O primeiro envio é a data que o gestor escolheu — o backend recusa fim de
    // semana (a menos que o gestor tenha ligado o interruptor), e avisar aqui
    // evita montar a campanha toda para errar no fim.
    if (!permitirFimDeSemana && ehFimDeSemana(quandoISO)) {
      toast.error(`O primeiro envio cairia num ${nomeDoDia(quandoISO)}. Disparos só saem em dia útil.`);
      return;
    }
    if (repete && dataFim < dataInicio) {
      toast.error("A data de término é anterior à de início."); return;
    }

    // Cinto e suspensório: o botão já fica desabilitado, mas a checagem também
    // mora aqui — é a última linha antes de a oferta sair para o grupo.
    if (bloqueado) {
      toast.error("Há grupo de outro cliente na lista. Confirme a ciência ou troque o grupo.");
      return;
    }

    setEnviando(true);
    setProgresso(0);
    try {
      // Uma imagem por peça, comprimida para caber no limite da Evolution. O
      // criativo de template é rasterizado agora; a arte pronta já é imagem e
      // só passa pela compressão — o nginx da Evolution corta em 1 MB, e foto
      // tirada no celular passa fácil disso.
      // O teto é por ENVIO, não por imagem: o proxy da Vercel recusa o POST
      // inteiro acima de ~4,2 MB, e com o rodízio um disparo leva a lista toda.
      const teto = orcamentoPorCriativo(pecas.length);
      const midias: MidiaDisparo[] = [];
      for (const peca of pecas) {
        const imagem = await imagemDaPeca(peca);
        const comprimido = await comprimirParaEnvio(imagem, teto);
        midias.push({
          b64:    comprimido.b64,
          mime:   comprimido.mime,
          rotulo: rotuloDaPeca(peca) || undefined,
        });
        setProgresso(midias.length);
      }

      await criarDisparo({
        titulo:        `Ofertas — ${nomeVisivel(farmacia)}`,
        // O que o gestor escreveu. Vira a legenda da 1ª imagem no backend
        // (montarEnvio, em src/disparos/service.ts) — não sai como balão solto.
        mensagem:      mensagem.trim(),
        midias,
        // Sem isto o disparo não deixa rastro de QUAIS produtos saíram — é o
        // que alimenta o chip "Recentes" na próxima campanha deste cliente.
        produtos,
        grupos:        grupos.map((g) => ({ jid: g.jid, nome: g.nome })),
        quando:        "agendado",
        agendado_para: new Date(quandoISO).toISOString(),
        repetir:       repete ? FREQUENCIA : "nunca",
        // Com 2+ o backend passa por todos antes de avançar a repetição
        horarios:      preset ? horariosOrdenados : undefined,
        // Fim do dia escolhido: o disparo daquele último dia ainda acontece
        repetir_ate:   repete
          ? new Date(`${dataFim}T23:59:59`).toISOString()
          : null,
        // Com isto ligado a lista dá a volta e só a data acima encerra
        repetir_produtos: repete && repetirProdutos,
        // Só `true` libera; desligado a API mantém a trava de sábado e domingo
        permitir_fim_de_semana: permitirFimDeSemana,
        timezone:      "America/Sao_Paulo",
        farmacia_id:   farmacia.id,
        // Fecha o pedido do cliente: sem isto ele continua "aguardando" na
        // carteira mesmo com a campanha já programada.
        solicitacao_id: solicitacaoId,
        instance:      conexao,
        // A API repete a checagem do lado dela e recusa com 409 sem isto.
        confirmar_grupo_de_outro_cliente: cienteEstranhos,
      });

      toast.success("Campanha agendada!");
      onPronto();
    } catch (err) {
      if (err instanceof FotoIndisponivelError) {
        toast.error(`Campanha não agendada — ${err.message}. Troque a foto desse produto ou tire-o da lista e tente de novo.`);
      } else {
        toast.error(err instanceof Error ? err.message : "Erro ao agendar a campanha.");
      }
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={onFechar}>
      <div
        className="bg-white rounded-2xl shadow-xl w-full max-w-xl max-h-[90vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between px-6 py-4 border-b border-zinc-100">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-zinc-900 leading-tight">Agendamento</h2>
            <p className="text-sm text-zinc-500">
              {pecas.length} criativo(s) de {nomeVisivel(farmacia)}.
            </p>
          </div>
          <button
            onClick={onFechar}
            className="size-8 rounded-lg grid place-items-center text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 transition shrink-0"
          >
            <X className="size-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {/* Onde vai cair. Confirmar por um número já mandou oferta para o
              grupo de outra farmácia — aqui os nomes ficam à vista. */}
          <div className="rounded-xl border border-zinc-200 bg-zinc-50/60 p-3">
            <p className="text-sm font-medium text-zinc-700">
              Vai ser postado em {grupos.length} grupo(s):
            </p>
            <ul className="mt-2 space-y-1 max-h-40 overflow-y-auto">
              {grupos.map((g) => (
                <li key={g.jid} className="flex items-center gap-2 text-sm text-zinc-600">
                  <Users className="size-3.5 text-zinc-400 shrink-0" />
                  <span className="truncate">{g.nome}</span>
                </li>
              ))}
            </ul>
            <p className="text-[11px] text-zinc-400 mt-2">
              Confira antes de agendar — a oferta cai no grupo de clientes dessas farmácias.
            </p>
          </div>

          {/* Grupo com campanha de outro cliente ainda rodando. Encerrada não
              conta (ver DisparoRepository.donosDeGrupos). */}
          {estranhos.length > 0 && (
            <div className="rounded-xl border-2 border-red-300 bg-red-50 p-3">
              <p className="text-sm font-bold text-red-800 flex items-center gap-1.5">
                <TriangleAlert className="size-4 shrink-0" />
                Este grupo é de outro cliente
              </p>
              <ul className="mt-2 space-y-1.5">
                {estranhos.map((e) => (
                  <li key={e.nome} className="text-sm text-red-800">
                    <span className="font-medium">{e.nome}</span>
                    <span className="block text-[12px] text-red-700">
                      tem campanha rodando de {e.donos.join(", ")} — e agora vai
                      receber uma oferta de {nomeVisivel(farmacia)}.
                    </span>
                  </li>
                ))}
              </ul>
              <label className="mt-3 flex items-start gap-2 text-[12px] text-red-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cienteEstranhos}
                  onChange={(e) => setCienteEstranhos(e.target.checked)}
                  className="mt-0.5 size-4 accent-red-600 shrink-0"
                />
                <span>
                  Confirmo que é para postar mesmo assim. Se foi engano, volte ao
                  passo 2 e troque o grupo.
                </span>
              </label>
            </div>
          )}

          {/* Mensagem que acompanha a foto. Fica aqui em cima, antes de data e
              hora: é conteúdo, e é a última chance de revisar o que o cliente
              vai ler. */}
          <div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="mensagem-grupo" className="text-sm font-medium text-zinc-700 flex items-center gap-1.5">
                <MessageSquareText className="size-4 text-zinc-400" />
                Mensagem que vai com a oferta
              </label>
              {mensagem !== mensagemDoModelo(modelo, farmacia, datas) && (
                <button
                  type="button"
                  onClick={() => setMensagem(mensagemDoModelo(modelo, farmacia, datas))}
                  className="text-[11px] text-zinc-400 hover:text-zinc-700 flex items-center gap-1 transition"
                >
                  <RotateCcw className="size-3" /> Voltar ao padrão
                </button>
              )}
            </div>

            <textarea
              id="mensagem-grupo"
              value={mensagem}
              onChange={(e) => setMensagem(e.target.value)}
              rows={3}
              maxLength={MAX_LEGENDA - 200}
              placeholder="Ex.: 🔥 *OFERTAS DA SEMANA* 🔥 Válidas enquanto durar o estoque!"
              className="w-full mt-2 p-3 rounded-lg border border-zinc-200 text-sm resize-y focus:outline-none focus:ring-2 focus:ring-brand/30"
            />

            <p className="text-[11px] text-zinc-400 mt-1.5">
              Vai <strong className="font-medium text-zinc-500">embaixo da foto</strong>
              {temRotulo ? ", com o produto e o preço logo abaixo." : " — é a legenda inteira."}
              {" "}No WhatsApp, *texto* fica em negrito.
              {pecas.length > 1 && ` Repete embaixo das ${pecas.length} fotos — cada uma pode ser encaminhada sozinha.`}
            </p>

            {/* Prévia da legenda montada. O gestor digita só a primeira parte;
                a segunda o sistema acrescenta, e sem ver isso junto é fácil
                repetir o preço que já vai sair sozinho. */}
            {pecas.length > 0 && (
              <div className="mt-2 rounded-xl bg-[#e5ddd5] p-2.5">
                <p className="text-[10px] font-medium text-zinc-500 uppercase tracking-wide mb-1.5">
                  {pecas.length > 1 ? "Embaixo de cada foto vai aparecer" : "Embaixo da foto vai aparecer"}
                </p>
                <div className="bg-white rounded-lg px-3 py-2 shadow-sm">
                  <p className="text-xs text-zinc-800 whitespace-pre-wrap break-words">
                    {legendaPrevia || (
                      <span className="text-zinc-400 italic">Sem legenda — a foto vai sozinha.</span>
                    )}
                  </p>
                </div>
                {outrosRotulos.length > 0 && (
                  <p className="text-[10px] text-zinc-500 mt-1.5">
                    Nas outras {outrosRotulos.length} foto(s) muda só a última linha:{" "}
                    {outrosRotulos.slice(0, 2).join("; ")}
                    {outrosRotulos.length > 2 && "…"}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Repetição */}
          <div>
            <p className="text-sm font-medium text-zinc-700">Essa campanha vai se repetir?</p>
            <div className="grid grid-cols-2 gap-3 mt-2">
              <button
                onClick={() => setRepete(false)}
                className={`p-3 rounded-xl border text-left transition ${
                  !repete ? "border-brand bg-brand/5" : "border-zinc-200 hover:border-zinc-300"
                }`}
              >
                <p className="font-semibold text-zinc-900 text-sm">Não, envio único</p>
                <p className="text-xs text-zinc-500 mt-0.5">Dispara uma vez na data marcada.</p>
              </button>
              <button
                onClick={() => setRepete(true)}
                className={`p-3 rounded-xl border text-left transition ${
                  repete ? "border-brand bg-brand/5" : "border-zinc-200 hover:border-zinc-300"
                }`}
              >
                <p className="font-semibold text-zinc-900 text-sm">Sim, repetir</p>
                <p className="text-xs text-zinc-500 mt-0.5">Todo dia, nos horários marcados.</p>
              </button>
            </div>

            {/* Repetindo, o disparo não manda a lista toda de uma vez — o gestor
                precisa saber disso aqui, senão estranha "só saíram 3". */}
            {repete && pecas.length > PRODUTOS_POR_ENVIO && (
              <p className="text-xs text-zinc-500 mt-2">
                {descreverRodizio(
                  pecas.length, true, preset ? horariosOrdenados.length : 1, repetirProdutos,
                )}.
              </p>
            )}
          </div>

          {/* Pergunta antes de mostrar a lista — marcando, os campos de hora somem */}
          {horarios.length > 0 && (
            <div>
              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={usarPreset}
                  onChange={(e) => alternarPreset(e.target.checked)}
                  className="mt-0.5 size-4 accent-[var(--brand)] cursor-pointer"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-zinc-700">
                    Enviar em horários pré-definidos?
                  </span>
                  <span className="block text-xs text-zinc-500 mt-0.5">
                    Marque um ou mais horários da lista — o disparo sai em todos eles.
                  </span>
                </span>
              </label>

              {preset && (
                <>
                  <div className="flex flex-wrap gap-2 mt-3">
                    {horarios.map((h) => {
                      const ativo = horariosSel.has(h.horario);
                      return (
                        <button
                          key={h.id}
                          onClick={() => alternarHorario(h.horario)}
                          title={h.rotulo ?? undefined}
                          className={`px-3 py-1.5 rounded-lg border text-sm font-medium transition flex items-center gap-1.5 ${
                            ativo
                              ? "border-brand bg-brand/5 text-brand"
                              : "border-zinc-200 text-zinc-600 hover:border-zinc-300"
                          }`}
                        >
                          <span className={`size-4 rounded border grid place-items-center shrink-0 ${
                            ativo ? "bg-brand border-brand text-white" : "border-zinc-300"
                          }`}>
                            {ativo && <Check className="size-3" />}
                          </span>
                          {h.horario}
                          {h.rotulo && (
                            <span className="text-[11px] font-normal text-zinc-400">{h.rotulo}</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-[11px] text-zinc-400 mt-1.5">
                    {horariosSel.size === 0
                      ? "Marque ao menos um horário."
                      : horariosSel.size === 1
                        ? `Sai 1x por ocorrência, às ${horariosOrdenados[0]}.`
                        : `Sai ${horariosSel.size}x por ocorrência: ${horariosOrdenados.join(", ")}.`}
                    {" "}Configure a lista em Configurações → Horários de Disparo.
                  </p>
                </>
              )}
            </div>
          )}

          {/* Com horário pré-definido, o campo de hora sai — quem manda é o chip. */}
          {!repete ? (
            preset ? (
              <Campo rotulo="Data do envio">
                <input
                  type="date"
                  value={dataEnvio}
                  // A hora vem dos chips; aqui só troca o dia.
                  onChange={(e) => setEnvioEm(`${e.target.value}T${envioEm.slice(11, 16) || "08:00"}`)}
                  className="w-full px-3 py-2 rounded-lg border border-zinc-200 text-sm bg-zinc-50/60 focus:outline-none focus:ring-2 focus:ring-brand/30"
                />
              </Campo>
            ) : (
              <Campo rotulo="Horário do envio">
                <input
                  type="datetime-local"
                  value={envioEm}
                  onChange={(e) => setEnvioEm(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-zinc-200 text-sm bg-zinc-50/60 focus:outline-none focus:ring-2 focus:ring-brand/30"
                />
              </Campo>
            )
          ) : (
            <div className="space-y-4">
              <div className="grid sm:grid-cols-2 gap-4">
                <Campo rotulo="Começa em">
                  <input
                    type="date"
                    value={dataInicio}
                    onChange={(e) => setDataInicio(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-zinc-200 text-sm bg-zinc-50/60 focus:outline-none focus:ring-2 focus:ring-brand/30"
                  />
                </Campo>
                {!preset && (
                  <Campo rotulo="Horário">
                    <input
                      type="time"
                      value={horaInicio}
                      onChange={(e) => setHoraInicio(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-zinc-200 text-sm bg-zinc-50/60 focus:outline-none focus:ring-2 focus:ring-brand/30"
                    />
                  </Campo>
                )}
              </div>

              {/* Fim da repetição: obrigatório — não existe campanha sem fim. */}
              <div>
                <Campo rotulo="Termina em">
                  <input
                    type="date"
                    value={dataFim}
                    min={dataInicio}
                    onChange={(e) => setDataFim(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-zinc-200 text-sm bg-zinc-50/60 focus:outline-none focus:ring-2 focus:ring-brand/30"
                  />
                </Campo>
                <p className="text-[11px] text-zinc-400 mt-1.5">
                  {repetirProdutos
                    ? "É o único fim desta campanha: a lista recomeça quantas vezes precisar até esta data."
                    : "No último dia a campanha ainda sai, e depois é finalizada sozinha."}
                </p>
              </div>

              {/* Troca a condição de parada da campanha */}
              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={repetirProdutos}
                  onChange={(e) => setRepetirProdutos(e.target.checked)}
                  className="mt-0.5 size-4 accent-[var(--brand)] cursor-pointer"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-zinc-700">
                    Repetir os produtos?
                  </span>
                  <span className="block text-xs text-zinc-500 mt-0.5">
                    {repetirProdutos
                      ? "Ligado: quando os produtos acabarem, a lista recomeça do início. Só a data de término encerra a campanha."
                      : "Desligado: a campanha termina quando os produtos acabarem, ou na data de término — o que vier primeiro."}
                  </span>
                </span>
              </label>
            </div>
          )}

          {/* Fim de semana: bloqueado por padrão, o gestor libera por campanha */}
          <SeletorFimDeSemana
            permitido={permitirFimDeSemana}
            onChange={setPermitirFimDeSemana}
            quandoISO={quandoISO}
          />

          {jaPassou && (
            <p className="text-[11px] text-amber-600">
              Esse horário já passou — o disparo sai no próximo ciclo do agendador (até 1 minuto).
            </p>
          )}

          {/* Conexões */}
          <Campo rotulo="Conexões">
            <select
              value={conexao ?? ""}
              onChange={(e) => setConexao(e.target.value || null)}
              className="w-full px-3 py-2 rounded-lg border border-zinc-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand/30"
            >
              <option value="">Selecione a conexão</option>
              {conexoes.map((c) => (
                <option key={c.instanceName} value={c.instanceName} disabled={c.status !== "open"}>
                  {c.nome} {c.tipo === "gestor" ? "(sua)" : "(agência)"}
                  {c.status === "open" ? "" : " — desconectado"}
                </option>
              ))}
            </select>
          </Campo>

          <p className="text-[11px] text-zinc-400">Horário de Brasília.</p>
        </div>

        <div className="flex items-center justify-between gap-3 px-6 py-4 border-t border-zinc-100 bg-zinc-50/50">
          <button
            onClick={onFechar}
            disabled={enviando}
            className="px-4 py-2 text-sm text-zinc-600 hover:text-zinc-900 disabled:opacity-50 transition"
          >
            Cancelar
          </button>
          <button
            onClick={confirmar}
            disabled={enviando || bloqueado}
            title={bloqueado ? "Confirme a ciência sobre o grupo de outro cliente" : undefined}
            className="bg-brand hover:bg-brand/90 disabled:opacity-60 text-white font-semibold px-5 py-2 rounded-lg flex items-center gap-2 transition shadow-sm"
          >
            {enviando
              ? <><Loader2 className="size-4 animate-spin" /> Preparando imagens ({progresso}/{pecas.length})...</>
              : <><CalendarClock className="size-4" /> Agendar campanha</>}
          </button>
        </div>
      </div>
    </div>
  );
}

function Campo({ rotulo, children }: { rotulo: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label className="text-sm font-medium text-zinc-700">{rotulo}</label>
      {children}
    </div>
  );
}

/** Barra de navegação do passo: voltar à esquerda, ação à direita. */
function Rodape({
  onVoltar, info, acao,
}: {
  onVoltar: () => void;
  info?: string;
  acao: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 flex-wrap">
      <button
        onClick={onVoltar}
        className="px-4 py-2 text-sm text-zinc-600 hover:text-zinc-900 flex items-center gap-1.5 transition"
      >
        <ArrowLeft className="size-4" /> Voltar
      </button>
      <div className="flex items-center gap-3">
        {info && <span className="text-sm text-zinc-500">{info}</span>}
        {acao}
      </div>
    </div>
  );
}

// ── Aba: histórico de disparos ────────────────────────────────────────────────

const STATUS_CHIP: Record<string, { rotulo: string; classe: string; icone: typeof Send }> = {
  agendado:  { rotulo: "Agendado",  classe: "bg-blue-50 text-blue-700 ring-blue-200",          icone: CalendarClock },
  enviando:  { rotulo: "Enviando",  classe: "bg-amber-50 text-amber-700 ring-amber-200",       icone: Loader2 },
  enviado:   { rotulo: "Enviado",   classe: "bg-emerald-50 text-emerald-700 ring-emerald-200", icone: CheckCircle2 },
  erro:      { rotulo: "Erro",      classe: "bg-red-50 text-red-700 ring-red-200",             icone: AlertCircle },
  cancelado: { rotulo: "Cancelado", classe: "bg-zinc-100 text-zinc-500 ring-zinc-200",         icone: Ban },
};

const REPETICAO_ROTULO: Record<string, string> = {
  nunca: "", diario: "todo dia", semanal: "toda semana", mensal: "todo mês",
};

function fmtData(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

function AbaHistorico({ onNovo }: { onNovo: () => void }) {
  const queryClient = useQueryClient();
  // Disparo aberto no modal de acompanhamento (null = nenhum).
  const [detalheId, setDetalheId] = useState<number | null>(null);
  const { data: disparos = [], isLoading, refetch, isFetching } = useQuery({
    queryKey: ["disparos"],
    queryFn: getDisparos,
    staleTime: 30_000,
  });

  // Disparo aguardando confirmação de cancelamento (null = nenhum).
  // Cancelar é a única ação irreversível desta tela; até 14/09/2026 ela saía
  // num clique só e sete campanhas foram canceladas em doze segundos — a linha
  // cancelada pula de "Agendados" para "Histórico" e a próxima sobe para
  // debaixo do cursor. Uma delas tinha 42 criativos e ninguém quis cancelar.
  const [confirmando, setConfirmando] = useState<DisparoResumo | null>(null);

  const cancelar = useMutation({
    mutationFn: cancelarDisparo,
    onSuccess: () => {
      toast.success("Disparo cancelado.");
      queryClient.invalidateQueries({ queryKey: ["disparos"] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Não foi possível cancelar."),
    onSettled: () => setConfirmando(null),
  });

  // Admin recebe os disparos de TODOS os gestores e pode filtrar por um.
  const admin = isAdmin();
  const [gestorFiltro, setGestorFiltro] = useState<string>("todos");
  const gestoresDosDisparos = useMemo(
    () => [...new Set(disparos.map((d) => d.gestor).filter((g): g is string => !!g))]
      .sort((a, b) => a.localeCompare(b, "pt-BR")),
    [disparos],
  );

  // Agendados primeiro — é o que ainda dá para mexer; depois o histórico.
  const { agendados, historico } = useMemo(() => {
    const visiveis = gestorFiltro === "todos" ? disparos : disparos.filter((d) => d.gestor === gestorFiltro);
    return {
      agendados: visiveis.filter((d) => d.status === "agendado"),
      historico: visiveis.filter((d) => d.status !== "agendado"),
    };
  }, [disparos, gestorFiltro]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-zinc-400 text-sm">
        <Loader2 className="size-4 animate-spin" /> Carregando disparos...
      </div>
    );
  }

  if (disparos.length === 0) {
    return (
      <div className="bg-white rounded-xl ring-1 ring-black/5 shadow-sm py-16 flex flex-col items-center gap-3 text-center">
        <Users className="size-10 text-zinc-200" />
        <div>
          <p className="text-sm font-semibold text-zinc-800">Nenhum disparo ainda</p>
          <p className="text-sm text-zinc-500 mt-0.5">
            Escolha uma farmácia e envie as ofertas para os grupos dela.
          </p>
        </div>
        <button
          onClick={onNovo}
          className="mt-1 flex items-center gap-2 px-4 py-2 text-sm font-semibold bg-brand text-white rounded-lg hover:bg-brand/90 transition"
        >
          <Send className="size-4" /> Novo disparo
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-end gap-2">
        {admin && gestoresDosDisparos.length > 0 && (
          <select
            value={gestorFiltro}
            onChange={(e) => setGestorFiltro(e.target.value)}
            className="px-3 py-2 text-sm text-zinc-700 border border-zinc-200 rounded-lg bg-white"
            aria-label="Filtrar por gestor"
          >
            <option value="todos">Todos os gestores</option>
            {gestoresDosDisparos.map((g) => <option key={g} value={g}>{g}</option>)}
          </select>
        )}
        <button
          onClick={() => refetch()}
          className="flex items-center gap-2 px-3 py-2 text-sm font-medium text-zinc-600 border border-zinc-200 rounded-lg hover:bg-zinc-50 transition"
        >
          <RefreshCw className={`size-4 ${isFetching ? "animate-spin" : ""}`} /> Atualizar
        </button>
      </div>

      {agendados.length > 0 && (
        <Secao titulo="Agendados" contagem={agendados.length}>
          {agendados.map((d) => (
            <LinhaDisparo
              key={d.id}
              disparo={d}
              mostrarGestor={admin}
              onCancelar={() => setConfirmando(d)}
              cancelando={cancelar.isPending && cancelar.variables === d.id}
              onAbrir={() => setDetalheId(d.id)}
            />
          ))}
        </Secao>
      )}

      {historico.length > 0 && (
        <Secao titulo="Histórico" contagem={historico.length}>
          {historico.map((d) => (
            <LinhaDisparo key={d.id} disparo={d} mostrarGestor={admin} onAbrir={() => setDetalheId(d.id)} />
          ))}
        </Secao>
      )}

      {detalheId !== null && (
        <ModalDisparo disparoId={detalheId} onFechar={() => setDetalheId(null)} />
      )}

      {confirmando && (
        <ModalConfirmarCancelamento
          disparo={confirmando}
          cancelando={cancelar.isPending}
          onFechar={() => setConfirmando(null)}
          onConfirmar={() => cancelar.mutate(confirmando.id)}
          onPausarProduto={() => {
            setDetalheId(confirmando.id);
            setConfirmando(null);
          }}
        />
      )}
    </div>
  );
}

function Secao({ titulo, contagem, children }: { titulo: string; contagem: number; children: React.ReactNode }) {
  return (
    <div className="bg-white rounded-xl ring-1 ring-black/5 shadow-sm overflow-hidden">
      <div className="px-5 py-3.5 border-b border-zinc-100 flex items-center gap-2">
        <p className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">{titulo}</p>
        <span className="text-[11px] font-semibold text-zinc-400">({contagem})</span>
      </div>
      <div className="divide-y divide-zinc-50">{children}</div>
    </div>
  );
}

/**
 * Linha do tempo do que REALMENTE saiu: cada postagem, com hora e o resultado
 * por grupo. É a resposta para "será que foi postado no grupo do meu cliente?"
 * sem o gestor ter que abrir o WhatsApp.
 */
function TimelineDisparo({ disparo }: { disparo: DisparoDetalhe }) {
  const { data: logs = [], isPending, error } = useQuery({
    queryKey: ["disparo-logs", disparo.id],
    queryFn: () => getDisparoLogs(disparo.id),
    staleTime: 15_000,
  });

  const postagens = useMemo(() => agruparPostagens(logs), [logs]);

  if (isPending) {
    return (
      <div className="flex items-center gap-2 text-xs text-zinc-400">
        <Loader2 className="size-3.5 animate-spin" /> Carregando o que já foi postado...
      </div>
    );
  }

  if (error) {
    return (
      <div className="text-xs text-amber-700">
        Não consegui carregar o histórico deste disparo: {error instanceof Error ? error.message : "erro"}
      </div>
    );
  }

  if (postagens.length === 0) {
    return (
      <div className="text-xs text-zinc-500">
        {disparo.status === "agendado"
          ? `Ainda não saiu nenhuma postagem. A primeira está marcada para ${fmtData(disparo.proximo_envio ?? disparo.agendado_para)}.`
          : "Nenhuma postagem registrada para este disparo."}
      </div>
    );
  }

  return (
    <div>
      <p className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider mb-3">
        {postagens.length} postagem(ns) registrada(s)
      </p>

      <ol className="relative pl-5 border-l border-zinc-200 space-y-4">
        {postagens.map((postagem, i) => {
          const ok = postagem.filter((l) => l.status === "ok").length;
          const falhas = postagem.length - ok;
          const quando = postagem[0]?.enviadoEm ?? null;

          return (
            <li key={`${quando}-${i}`} className="relative">
              {/* Bolinha na linha do tempo: verde só quando tudo chegou */}
              <span
                className={`absolute -left-[1.4rem] top-1 size-2.5 rounded-full ring-2 ring-white ${
                  falhas === 0 ? "bg-emerald-500" : ok > 0 ? "bg-amber-500" : "bg-red-500"
                }`}
              />
              <div className="flex items-baseline gap-2 flex-wrap">
                <p className="text-sm font-semibold text-zinc-900">{fmtData(quando)}</p>
                <span className="text-[11px] text-zinc-500">
                  {ok} de {postagem.length} grupo(s)
                  {falhas > 0 && <span className="text-red-600 font-medium"> · {falhas} falha(s)</span>}
                </span>
              </div>

              <ul className="mt-1.5 space-y-1">
                {postagem.map((l) => (
                  <li key={l.id} className="flex items-start gap-2 text-xs">
                    {l.status === "ok" ? (
                      <CheckCircle2 className="size-3.5 text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="size-3.5 text-red-500 shrink-0 mt-0.5" />
                    )}
                    <span className="min-w-0">
                      <span className="text-zinc-700">{l.grupoNome || l.grupoJid}</span>
                      {l.erro && (
                        // O erro cru da Evolution: é o que diz se foi número
                        // fora do ar, imagem recusada ou grupo inexistente.
                        <span className="block text-[11px] text-red-600 break-words">{l.erro}</span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** Um dado do resumo do disparo. */
function Dado({ rotulo, children }: { rotulo: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wider">{rotulo}</p>
      <div className="text-sm text-zinc-800 mt-0.5">{children}</div>
    </div>
  );
}

/**
 * Acompanhamento de um disparo: quando termina, quanto falta da lista, quais
 * produtos vão sair e o que já foi postado em cada grupo.
 *
 * Existe para o gestor não precisar abrir o WhatsApp para responder "será que
 * caiu no grupo do meu cliente?".
 */
function ModalDisparo({ disparoId, onFechar }: { disparoId: number; onFechar: () => void }) {
  const queryClient = useQueryClient();
  const { data: d, isPending, error } = useQuery({
    queryKey: ["disparo", disparoId],
    queryFn: () => getDisparo(disparoId),
    staleTime: 15_000,
  });

  /*
   * Pausar UM produto sem cancelar a campanha (pedido do dono, 23/11/2026):
   * acabou o estoque ou mudou o preço — que está impresso na arte. Antes o
   * gestor cancelava tudo e montava de novo sem aquele produto.
   *
   * Sem modal de confirmação: é reversível. O aviso diz o NOME do produto e
   * traz "Desfazer" — clicou no produto errado, volta na hora.
   */
  const pausa = useMutation({
    mutationFn: (v: { indice: number; pausado: boolean }) =>
      pausarProdutoDisparo(disparoId, v.indice, v.pausado),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ["disparo", disparoId] });
      queryClient.invalidateQueries({ queryKey: ["disparos"] });
      const nome = r.rotulo ?? `Arte pronta ${r.indice + 1}`;
      toast.success(
        r.pausado ? `"${nome}" pausado — não sai até você reativar.` : `"${nome}" reativado — voltou para a fila.`,
        {
          action: {
            label: "Desfazer",
            onClick: () => pausa.mutate({ indice: r.indice, pausado: !r.pausado }),
          },
        },
      );
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Não foi possível mudar o produto."),
  });

  const chip = d ? (STATUS_CHIP[d.status] ?? {
    rotulo: d.status, classe: "bg-zinc-100 text-zinc-600 ring-zinc-200", icone: Send,
  }) : null;
  const Icone = chip?.icone ?? Send;

  const produtos = useMemo(() => (d ? produtosDaCampanha(d) : []), [d]);
  const { sairam: jaSairam, faltam, pausados, total } = resumoDaLista(produtos);
  // Envio único manda a lista inteira de uma vez: não há fila a acompanhar.
  const temRodizio = !!d && d.repetir !== "nunca" && total > 0;
  const ativa = d?.status === "agendado" || d?.status === "enviando";
  const algumPausavel = produtos.some((p) => p.podePausar || p.podeReativar);

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/50 flex items-center justify-center p-4"
      onClick={onFechar}
    >
      <div
        className="bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-[88vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 px-6 py-4 border-b border-zinc-100">
          <div className="min-w-0">
            <h3 className="font-bold text-zinc-900 truncate">{d?.titulo ?? "Disparo"}</h3>
            <p className="text-sm text-zinc-500">Acompanhamento da campanha</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {chip && (
              <span className={`flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full ring-1 ${chip.classe}`}>
                <Icone className={`size-3.5 ${d?.status === "enviando" ? "animate-spin" : ""}`} />
                {chip.rotulo}
              </span>
            )}
            <button
              onClick={onFechar}
              className="size-8 rounded-lg grid place-items-center text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 transition"
            >
              <X className="size-5" />
            </button>
          </div>
        </div>

        <div className="px-6 py-5 overflow-y-auto space-y-6">
          {isPending ? (
            <div className="flex items-center justify-center gap-2 py-10 text-zinc-400 text-sm">
              <Loader2 className="size-4 animate-spin" /> Carregando o disparo...
            </div>
          ) : error || !d ? (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800">
              Não consegui carregar este disparo: {error instanceof Error ? error.message : "erro"}
            </div>
          ) : (
            <>
              {/* ── Resumo ── */}
              {/* Na ordem em que a campanha acontece: nasceu, vai sair, acaba. */}
              <div className="grid sm:grid-cols-2 gap-4">
                {d.gestor && (
                  <Dado rotulo="Programada por">
                    {d.gestor}
                  </Dado>
                )}

                <Dado rotulo="Criada em">
                  {fmtData(d.criado_em)}
                </Dado>

                <Dado rotulo={d.status === "agendado" ? "Próximo envio" : "Último envio"}>
                  {fmtData(d.status === "agendado" ? (d.proximo_envio ?? d.agendado_para) : d.ultimo_envio)}
                </Dado>

                <Dado rotulo="Termina em">
                  {d.repetir === "nunca" ? (
                    <span className="text-zinc-500">Envio único — não se repete.</span>
                  ) : d.repetir_ate ? (
                    <>
                      {new Date(d.repetir_ate).toLocaleDateString("pt-BR")}
                      {d.repetir_produtos && (
                        <span className="block text-[11px] text-zinc-500">
                          É o único fim: a lista recomeça até lá.
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="text-zinc-500">
                      Sem data — termina quando os produtos acabarem.
                    </span>
                  )}
                </Dado>

                <Dado rotulo="Repetição">
                  {REPETICAO_ROTULO[d.repetir] ?? "Não repete"}
                  {d.horarios.length > 1 && (
                    <span className="block text-[11px] text-zinc-500">
                      nos horários {d.horarios.join(", ")}
                    </span>
                  )}
                </Dado>

                <Dado rotulo="Grupos">
                  {d.grupos.length} grupo(s)
                  <span className="block text-[11px] text-zinc-500 truncate">
                    {d.grupos.map((g) => g.nome || g.jid).join(", ")}
                  </span>
                </Dado>
              </div>

              {/* ── Quanto falta da lista ── */}
              {temRodizio && (
                <div>
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wider">
                      Produtos da lista
                    </p>
                    <p className="text-xs text-zinc-500">
                      <strong className="text-zinc-800">{jaSairam}</strong> de {total} já postado(s)
                      {faltam > 0 && ` · faltam ${faltam}`}
                      {pausados > 0 && <span className="text-amber-700 font-medium"> · {pausados} pausado(s)</span>}
                    </p>
                  </div>
                  <div className="mt-1.5 h-2 rounded-full bg-zinc-100 overflow-hidden">
                    <div
                      className="h-full bg-emerald-500 transition-all"
                      style={{ width: `${total ? (jaSairam / total) * 100 : 0}%` }}
                    />
                  </div>
                  <p className="text-[11px] text-zinc-400 mt-1.5">
                    {d.repetir_produtos
                      ? `Ao chegar no fim a lista recomeça — quem encerra a campanha é a data de término.`
                      : faltam > 0
                        ? `Quando os ${faltam} que faltam saírem, a campanha se encerra sozinha.`
                        : pausados > 0 && ativa
                          ? `Só restam produtos pausados: nada sai até você reativar um deles (ou cancelar a campanha).`
                          : `A lista acabou — a campanha está encerrada.`}
                  </p>
                </div>
              )}

              {/* ── Quais produtos ── */}
              {total > 0 && (
                <div>
                  <p className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wider mb-1">
                    {temRodizio ? "O que já saiu e o que falta" : "O que vai no disparo"}
                  </p>
                  {ativa && algumPausavel && (
                    <p className="text-[11px] text-zinc-500 mb-2">
                      Produto sem estoque ou com preço mudado? Pause só ele — a campanha continua com os outros.
                      {d.status === "enviando" && temRodizio && " A postagem que está saindo agora já foi montada; a pausa vale a partir da próxima."}
                    </p>
                  )}
                  <ul className="space-y-1 max-h-72 overflow-y-auto pr-1">
                    {produtos.map((p) => (
                      <LinhaProdutoCampanha
                        key={p.indice}
                        produto={p}
                        mudando={pausa.isPending && pausa.variables?.indice === p.indice}
                        bloqueado={pausa.isPending}
                        onPausar={(pausado) => pausa.mutate({ indice: p.indice, pausado })}
                      />
                    ))}
                  </ul>
                </div>
              )}

              {/* ── O que realmente foi postado ── */}
              <TimelineDisparo disparo={d} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** O que cada estado diz embaixo do nome do produto. */
const ESTADO_PRODUTO: Record<ProdutoDaCampanha["estado"], string> = {
  saiu:     "",
  na_fila:  "",
  devendo:  "Perdeu a vez enquanto estava pausado — sai na próxima postagem.",
  pausado:  "Pausado — não sai até você reativar.",
  nao_saiu: "Não saiu: estava pausado.",
};

/**
 * Um produto no acompanhamento da campanha, com o botão de pausar/reativar.
 *
 * O botão só aparece quando faz sentido (campanha ativa, produto que ainda vai
 * sair). Quando o servidor recusaria, o motivo aparece no lugar do botão — em
 * vez de um botão que dá erro.
 */
function LinhaProdutoCampanha({
  produto, mudando, bloqueado, onPausar,
}: {
  produto:   ProdutoDaCampanha;
  /** Esta linha está esperando o servidor. */
  mudando:   boolean;
  /** Alguma linha está esperando — evita dois cliques cruzados. */
  bloqueado: boolean;
  onPausar:  (pausado: boolean) => void;
}) {
  const p = produto;
  const pausado = p.estado === "pausado";

  const icone =
    p.estado === "saiu"     ? <CheckCircle2 className="size-3.5 text-emerald-600 shrink-0 mt-0.5" /> :
    p.estado === "pausado"  ? <PauseCircle className="size-3.5 text-amber-600 shrink-0 mt-0.5" /> :
    p.estado === "devendo"  ? <Clock className="size-3.5 text-amber-500 shrink-0 mt-0.5" /> :
    p.estado === "nao_saiu" ? <Ban className="size-3.5 text-zinc-400 shrink-0 mt-0.5" /> :
                              <Clock className="size-3.5 text-zinc-300 shrink-0 mt-0.5" />;

  const corNome =
    p.estado === "saiu"    ? "text-zinc-700" :
    p.estado === "pausado" ? "text-amber-900" :
                             "text-zinc-500";

  // Pausado que já tinha perdido a vez: reativar faz ele sair logo.
  const legenda = pausado && p.perdeuAVez
    ? "Pausado — perdeu a vez; reativado, sai na próxima postagem."
    : ESTADO_PRODUTO[p.estado];

  return (
    <li
      className={`flex items-center gap-2 text-xs rounded-lg px-2 py-1.5 ${
        pausado ? "bg-amber-50 ring-1 ring-amber-200" : "hover:bg-zinc-50"
      }`}
    >
      {icone}
      <span className="min-w-0 flex-1">
        <span className={`block break-words ${corNome}`}>{p.rotulo}</span>
        {legenda && <span className="block text-[11px] text-amber-700">{legenda}</span>}
      </span>

      {p.podePausar && (
        <button
          onClick={() => onPausar(true)}
          disabled={bloqueado}
          title="Não sai mais até você reativar. A campanha continua com os outros."
          className="shrink-0 flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-zinc-600 border border-zinc-200 rounded-md hover:border-amber-300 hover:text-amber-700 hover:bg-white disabled:opacity-50 transition"
        >
          {mudando ? <Loader2 className="size-3 animate-spin" /> : <Pause className="size-3" />}
          Pausar
        </button>
      )}

      {p.podeReativar && (
        <button
          onClick={() => onPausar(false)}
          disabled={bloqueado}
          title="Volta para a fila da campanha."
          className="shrink-0 flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-emerald-700 border border-emerald-200 bg-white rounded-md hover:bg-emerald-50 disabled:opacity-50 transition"
        >
          {mudando ? <Loader2 className="size-3 animate-spin" /> : <Play className="size-3" />}
          Reativar
        </button>
      )}

      {/* Último ativo de um envio único, envio já saindo: diz por quê, em vez de um botão que daria erro */}
      {!p.podePausar && !p.podeReativar && p.bloqueio && p.estado !== "saiu" && (
        <span className="shrink-0 max-w-[45%] text-right text-[10px] text-zinc-400 leading-tight">{p.bloqueio}</span>
      )}
    </li>
  );
}

/**
 * Confirmação de cancelamento, NOMEANDO a campanha.
 *
 * Em 14/09/2026 sete campanhas foram canceladas em doze segundos, com
 * intervalos de 0,5s a 4s — o botão saía num clique e, a cada cancelamento, a
 * linha some de "Agendados" e a seguinte sobe para debaixo do cursor. Entre as
 * sete foi uma campanha de 42 criativos que ninguém pretendia cancelar.
 *
 * Por isso a confirmação diz NOME, criativos e repetição, e não só "tem
 * certeza?" — é a mesma lição do incidente de 21/08, quando confirmar por
 * contagem escondeu a oferta indo para o grupo do cliente errado: o que é
 * irreversível se confirma por nome.
 *
 * O botão que confirma fica no rodapé do modal, longe de onde o cursor estava
 * na lista: quem está clicando em rajada não acerta o próximo por inércia.
 */
function ModalConfirmarCancelamento({
  disparo, cancelando, onFechar, onConfirmar, onPausarProduto,
}: {
  disparo:    DisparoResumo;
  cancelando: boolean;
  onFechar:   () => void;
  onConfirmar: () => void;
  /**
   * Abre o acompanhamento para pausar só um produto. Até 23/11/2026 o gestor
   * cancelava a campanha inteira quando UM produto acabava o estoque ou mudava
   * de preço — é aqui que ele chega quando está prestes a fazer isso.
   */
  onPausarProduto?: () => void;
}) {
  const repeticao = REPETICAO_ROTULO[disparo.repetir] ?? "";

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/50 flex items-center justify-center p-4"
      onClick={onFechar}
    >
      <div
        className="bg-white rounded-2xl shadow-xl w-full max-w-md overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-5 flex gap-3.5">
          <span className="shrink-0 size-10 rounded-full bg-red-50 grid place-items-center">
            <TriangleAlert className="size-5 text-red-600" />
          </span>
          <div className="min-w-0">
            <h3 className="font-bold text-zinc-900">Cancelar esta campanha?</h3>
            <p className="text-sm text-zinc-500 mt-0.5">
              O cancelamento não tem volta — para disparar de novo é preciso montar tudo outra vez.
            </p>
          </div>
        </div>

        {/* O que exatamente vai ser cancelado. É este bloco que faltava. */}
        <div className="mx-6 mb-5 rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-3">
          <p className="text-sm font-semibold text-zinc-900 break-words">{disparo.titulo}</p>
          <p className="text-xs text-zinc-600 mt-1">
            {disparo.total_grupos} grupo(s) · {disparo.total_midias} criativo(s)
            {repeticao && ` · repete ${repeticao}`}
          </p>
          {disparo.proximo_envio && (
            <p className="text-xs text-zinc-500 mt-0.5">
              Próximo envio em {fmtData(disparo.proximo_envio)}
            </p>
          )}
        </div>

        {onPausarProduto && disparo.total_midias > 1 && (
          <div className="mx-6 mb-5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 flex items-center gap-3">
            <PauseCircle className="size-5 text-amber-600 shrink-0" />
            <p className="text-xs text-amber-900 flex-1">
              É só um produto que acabou o estoque ou mudou de preço? Pause só ele — a campanha continua com os outros.
            </p>
            <button
              onClick={onPausarProduto}
              disabled={cancelando}
              className="shrink-0 px-3 py-1.5 text-xs font-semibold text-amber-800 bg-white border border-amber-300 rounded-lg hover:bg-amber-100 disabled:opacity-50 transition"
            >
              Pausar um produto
            </button>
          </div>
        )}

        <div className="px-6 py-4 border-t border-zinc-100 flex justify-end gap-2">
          <button
            onClick={onFechar}
            disabled={cancelando}
            className="px-4 py-2 text-sm font-medium text-zinc-700 border border-zinc-200 rounded-lg hover:bg-zinc-50 disabled:opacity-50 transition"
          >
            Manter campanha
          </button>
          <button
            onClick={onConfirmar}
            disabled={cancelando}
            className="flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-red-600 rounded-lg hover:bg-red-700 disabled:opacity-50 transition"
          >
            {cancelando ? <Loader2 className="size-4 animate-spin" /> : <Ban className="size-4" />}
            Sim, cancelar
          </button>
        </div>
      </div>
    </div>
  );
}

function LinhaDisparo({
  disparo, onCancelar, cancelando, onAbrir, mostrarGestor,
}: {
  disparo: DisparoResumo;
  /** Admin: diz qual gestor programou. */
  mostrarGestor?: boolean;
  onCancelar?: () => void;
  cancelando?: boolean;
  onAbrir: () => void;
}) {
  const chip = STATUS_CHIP[disparo.status] ?? {
    rotulo: disparo.status, classe: "bg-zinc-100 text-zinc-600 ring-zinc-200", icone: Send,
  };
  const Icone = chip.icone;
  const repeticao = REPETICAO_ROTULO[disparo.repetir] ?? "";

  return (
    <div>
      <div className="px-5 py-4 flex items-center gap-4">
        {/* A linha inteira abre o acompanhamento — o gestor clica no nome do
            cliente, que é onde a mão vai naturalmente. */}
        <button
          onClick={onAbrir}
          className="min-w-0 flex-1 flex items-center gap-2 text-left group"
        >
          <ChevronRight className="size-4 text-zinc-400 shrink-0 group-hover:text-zinc-600 transition-colors" />
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-zinc-900 truncate group-hover:text-brand transition-colors">
              {disparo.titulo}
            </span>
            <span className="block text-[11px] text-zinc-500 mt-0.5">
              {disparo.total_grupos} grupo(s) · {disparo.total_midias} criativo(s)
              {!!disparo.total_pausados && (disparo.status === "agendado" || disparo.status === "enviando") && (
                <span className="text-amber-700 font-medium"> · {disparo.total_pausados} pausado(s)</span>
              )}
              {disparo.status === "agendado"
                ? ` · próximo envio ${fmtData(disparo.proximo_envio ?? disparo.agendado_para)}`
                : ` · ${fmtData(disparo.ultimo_envio ?? disparo.criado_em)}`}
              {repeticao && ` · repete ${repeticao}`}
              {mostrarGestor && disparo.gestor && (
                <> · por <strong className="font-semibold text-zinc-700">{disparo.gestor}</strong></>
              )}
            </span>
          </span>
        </button>

        <span className={`shrink-0 flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full ring-1 ${chip.classe}`}>
          <Icone className={`size-3.5 ${disparo.status === "enviando" ? "animate-spin" : ""}`} />
          {chip.rotulo}
        </span>

        {onCancelar && (
          <button
            onClick={onCancelar}
            disabled={cancelando}
            className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-zinc-600 border border-zinc-200 rounded-lg hover:border-red-300 hover:text-red-600 disabled:opacity-50 transition"
          >
            {cancelando ? <Loader2 className="size-3.5 animate-spin" /> : <Ban className="size-3.5" />}
            Cancelar
          </button>
        )}
      </div>
    </div>
  );
}

// ── Aba: ofertas dos clientes ─────────────────────────────────────────────────
/**
 * O que aconteceu com a lista deste cliente depois que ela saiu da fila.
 *
 * O gestor não precisa do estado interno da campanha — ele precisa saber se
 * ainda vai sair (e quando) ou se já saiu (e quando). Por isso a frase é
 * sempre uma data: é a pergunta que ele faz olhando a linha.
 */
function estadoDaCampanha(c: ClienteCarteira): string {
  const campanha = c.campanha;

  if (campanha) {
    // Campanha que repete continua com próximo envio marcado mesmo depois de
    // já ter saído uma vez — o que vem primeiro é o que está por vir.
    const futuro = campanha.proximo_envio ?? campanha.agendado_para;
    if (campanha.status === "agendado" && futuro && new Date(futuro).getTime() > Date.now()) {
      return `Campanha agendada para ${fmtData(futuro)}`;
    }
    if (campanha.status === "enviando") return "Campanha saindo agora...";
    if (campanha.status === "erro")     return `Campanha com erro em ${fmtData(campanha.criado_em)}`;

    const saiu = campanha.ultimo_envio ?? campanha.agendado_para ?? campanha.criado_em;
    return `Último envio em ${fmtData(saiu)}`;
  }

  // Sem campanha no histórico: a lista foi fechada na mão (ou por um disparo
  // que acabou cancelado). A data que existe é a de quando foi atendida.
  const quando = c.ultima_solicitacao?.atendida_em ?? c.ultima_solicitacao?.criado_em ?? null;
  return `Lista montada em ${fmtData(quando)}`;
}

/**
 * Automação rodando: a campanha do cliente ainda vai sair (agendada para o
 * futuro, ou repetindo) ou está saindo agora.
 */
function automacaoRodando(c: ClienteCarteira): boolean {
  const campanha = c.campanha;
  if (!campanha) return false;
  if (campanha.status === "enviando") return true;
  const futuro = campanha.proximo_envio ?? campanha.agendado_para;
  return campanha.status === "agendado" && !!futuro && new Date(futuro).getTime() > Date.now();
}

type FiltroCarteira = "geral" | "link" | "automacao";

/** Ordem da carteira: esperando > já montado > nunca enviou. */
function prioridade(c: ClienteCarteira): number {
  if (c.respondeu) return 2;
  return c.ultima_solicitacao ? 1 : 0;
}

function AbaClientes({
  carteira, onMontar,
}: {
  carteira: ClienteCarteira[];
  onMontar: (c: ClienteCarteira) => void;
}) {
  const queryClient = useQueryClient();
  // Admin vê a carteira de todos os gestores: cada linha diz de quem é.
  const admin = isAdmin();
  const [busca, setBusca] = useState("");
  const [filtro, setFiltro] = useState<FiltroCarteira>("geral");
  const [copiado, setCopiado] = useState<number | null>(null);
  // Cliente com a confirmação de excluir aberta; null = nenhuma.
  const [excluindo, setExcluindo] = useState<ClienteCarteira | null>(null);

  /**
   * Tira a lista daquele cliente da carteira. Não apaga o histórico: a
   * solicitação vira 'descartada' e some da tela, e o cliente volta para
   * "aguardando" até mandar a lista nova. Campanha já disparada não é tocada.
   */
  const excluirMut = useMutation({
    mutationFn: (id: number) => atualizarSolicitacao(id, "descartada"),
    onSuccess: () => {
      toast.success("Lista excluída da carteira.");
      queryClient.invalidateQueries({ queryKey: ["ofertas-carteira"] });
      queryClient.invalidateQueries({ queryKey: ["ofertas-pendentes"] });
      // O passo 3 pré-marca a lista do cliente: sem isto ele continuaria
      // montando em cima de uma lista que o gestor acabou de excluir.
      queryClient.invalidateQueries({ queryKey: ["ultima-escolha"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Não consegui excluir a lista.");
    },
  });

  const responderam = carteira.filter((c) => c.respondeu);
  // Já montados: a lista chegou e virou campanha. Saem do verde, mas continuam
  // na tela com a data — sem isso o gestor não sabe se o pedido foi atendido
  // ou se o cliente nunca respondeu.
  const montados = carteira.filter((c) => !c.respondeu && c.ultima_solicitacao);
  const rodando = carteira.filter(automacaoRodando);

  /** Copia o link daquele cliente. Cada farmácia tem o seu. */
  function copiarLink(c: ClienteCarteira) {
    if (!c.link) return;
    navigator.clipboard.writeText(c.link)
      .then(() => {
        setCopiado(c.farmacia_id);
        toast.success(`Link da ${c.farmacia_visivel ?? c.farmacia} copiado!`);
        setTimeout(() => setCopiado((atual) => (atual === c.farmacia_id ? null : atual)), 2000);
      })
      .catch(() => toast.error("Não consegui copiar."));
  }

  const rows = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    return carteira
      .filter((c) =>
        filtro === "link" ? c.respondeu
        : filtro === "automacao" ? automacaoRodando(c)
        : true)
      .filter((c) =>
        (c.farmacia_visivel ?? c.farmacia).toLowerCase().includes(termo)
        || c.farmacia.toLowerCase().includes(termo))
      // Quem respondeu primeiro — é onde o gestor consegue agir. Depois vêm
      // os já montados (só de consulta), e por último quem nunca enviou nada.
      .sort((a, b) => prioridade(b) - prioridade(a)
        || a.farmacia.localeCompare(b.farmacia, "pt-BR"));
  }, [carteira, busca, filtro]);

  return (
    <div className="space-y-4">
      {/* Placar */}
      <div className="bg-white rounded-xl ring-1 ring-black/5 shadow-sm p-5">
        <div className="flex items-center justify-between gap-4">
          <div className="flex-1">
            <p className="text-sm text-zinc-700">
              <strong className="text-zinc-900 text-lg">{responderam.length}</strong>
              {" "}de <strong className="text-zinc-900">{carteira.length}</strong> clientes com lista esperando você
            </p>
            {montados.length > 0 && (
              <p className="text-xs text-zinc-500 mt-0.5">
                {montados.length} já com campanha montada — saem daqui até o cliente mandar a lista nova.
              </p>
            )}
            <div className="mt-2 h-2 rounded-full bg-zinc-100 overflow-hidden max-w-md">
              <div
                className="h-full bg-emerald-500 transition-all"
                style={{ width: `${carteira.length ? (responderam.length / carteira.length) * 100 : 0}%` }}
              />
            </div>
          </div>
          <button
            onClick={() => queryClient.invalidateQueries({ queryKey: ["ofertas-carteira"] })}
            className="flex items-center gap-2 px-3 py-2 text-sm font-medium text-zinc-600 border border-zinc-200 rounded-lg hover:bg-zinc-50 transition shrink-0"
          >
            <RefreshCw className="size-4" /> Atualizar
          </button>
        </div>
      </div>

      {/* Abas da carteira — mesmo visual das abas de Reuniões */}
      <div className="flex items-center gap-1 bg-zinc-100 p-1 rounded-xl overflow-x-auto">
        {([
          { v: "geral",     icon: <Users className="size-3.5" />,          l: `Clientes gerais · ${carteira.length}` },
          { v: "link",      icon: <Link2 className="size-3.5" />,          l: `Lojas que enviaram pelo link · ${responderam.length}` },
          { v: "automacao", icon: <CalendarClock className="size-3.5" />,  l: `Automação rodando · ${rodando.length}` },
        ] as const).map((a) => (
          <button
            key={a.v}
            onClick={() => setFiltro(a.v)}
            className={[
              "flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg whitespace-nowrap transition-all",
              filtro === a.v ? "bg-white text-zinc-900 shadow-sm" : "text-zinc-500 hover:text-zinc-800",
            ].join(" ")}
          >
            {a.icon}{a.l}
          </button>
        ))}
      </div>

      {/* Busca */}
      <div className="flex items-center gap-2 px-4 py-2.5 bg-white rounded-xl ring-1 ring-black/5 shadow-sm max-w-xs">
        <Search className="size-4 text-zinc-400 shrink-0" />
        <input
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          placeholder="Filtrar cliente..."
          className="bg-transparent outline-none text-sm flex-1"
        />
        {busca && (
          <button onClick={() => setBusca("")} className="text-zinc-400 hover:text-zinc-700">
            <X className="size-3.5" />
          </button>
        )}
      </div>

      {/* Tabela */}
      <div className="bg-white rounded-xl ring-1 ring-black/5 shadow-sm overflow-hidden">
        <div className="px-5 py-3.5 border-b border-zinc-100 grid grid-cols-[1fr_auto_auto] items-center gap-6">
          <p className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider">Farmácia</p>
          <p className="text-[11px] font-semibold text-zinc-400 uppercase tracking-wider text-center w-28">Produtos</p>
          <div className="w-72" />
        </div>

        <div className="divide-y divide-zinc-50">
          {rows.length === 0 ? (
            <div className="text-center py-12 text-zinc-400 text-sm">
              {busca ? `Nenhuma farmácia encontrada para "${busca}".`
                : filtro === "link" ? "Nenhuma loja mandou lista pelo link ainda."
                : filtro === "automacao" ? "Nenhuma automação rodando agora."
                : "Nenhuma farmácia na carteira."}
            </div>
          ) : (
            rows.map((c) => {
              // Lista já montada em campanha: some do verde, mas fica na tela
              // com a data. `ultima_solicitacao` sobrevive ao "atendida".
              const montado = !c.respondeu && c.ultima_solicitacao;
              const lista = c.respondeu ? c.solicitacao : c.ultima_solicitacao;

              return (
              <div
                key={c.farmacia_id}
                onClick={() => { if (lista) onMontar(c); }}
                className={`px-5 py-4 grid grid-cols-[1fr_auto_auto] items-center gap-6 transition-colors ${
                  c.respondeu
                    ? "hover:bg-emerald-50/40 cursor-pointer"
                    : montado ? "hover:bg-zinc-50 cursor-pointer" : ""
                }`}
              >
                {/* Nome + estado */}
                <div className="flex items-center gap-3 min-w-0">
                  <div className={`size-8 rounded-full grid place-items-center text-[11px] font-bold shrink-0 ${
                    c.respondeu ? "bg-emerald-100 text-emerald-700" : "bg-zinc-100 text-zinc-400"
                  }`}>
                    {(c.farmacia_visivel ?? c.farmacia).slice(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-zinc-900 truncate">{c.farmacia_visivel ?? c.farmacia}</p>
                    {c.nome_fachada && (
                      <p className="text-[11px] text-zinc-400 truncate">{c.farmacia}</p>
                    )}
                    {c.respondeu && c.solicitacao ? (
                      <p className="text-[11px] text-emerald-700 mt-0.5">
                        {c.solicitacao.enviado_por ? `Enviado por ${c.solicitacao.enviado_por}` : "Lista enviada"}
                        {admin && c.solicitacao.gestor && ` · link de ${c.solicitacao.gestor}`}
                      </p>
                    ) : montado ? (
                      <p className="text-[11px] text-zinc-500 mt-0.5 flex items-center gap-1">
                        <CheckCircle2 className="size-3 text-zinc-400" />
                        {estadoDaCampanha(c)}
                        {admin && (c.campanha?.gestor ?? c.ultima_solicitacao?.gestor) &&
                          ` · ${c.campanha?.gestor ?? c.ultima_solicitacao?.gestor}`}
                      </p>
                    ) : (
                      <p className="text-[11px] text-zinc-400 mt-0.5 italic flex items-center gap-1">
                        <Clock className="size-3" /> aguardando o cliente enviar
                      </p>
                    )}
                  </div>
                </div>

                {/* Produtos enviados */}
                <div className="text-center w-28">
                  {lista ? (
                    <p className={`text-sm font-bold ${c.respondeu ? "text-emerald-600" : "text-zinc-400"}`}>
                      {lista.produtos.length}
                    </p>
                  ) : (
                    <p className="text-sm text-zinc-300">—</p>
                  )}
                </div>

                {/* Ações */}
                <div className="w-72 flex justify-end items-center gap-2">
                  <button
                    onClick={(e) => { e.stopPropagation(); copiarLink(c); }}
                    disabled={!c.link}
                    title={c.link ?? "Link indisponível"}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-zinc-600 border border-zinc-200 rounded-lg hover:bg-zinc-50 disabled:opacity-40 shrink-0 transition"
                  >
                    {copiado === c.farmacia_id
                      ? <><Check className="size-3.5 text-emerald-600" /> Copiado</>
                      : <><Copy className="size-3.5" /> Copiar link</>}
                  </button>
                  {c.respondeu ? (
                    <button
                      onClick={(e) => { e.stopPropagation(); onMontar(c); }}
                      className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-brand text-white rounded-lg hover:bg-brand/90 shrink-0"
                    >
                      Montar <ArrowRight className="size-3.5" />
                    </button>
                  ) : montado ? (
                    // A lista continua de pé: dá para montar outra campanha em
                    // cima dela sem esperar o cliente mandar tudo de novo.
                    <button
                      onClick={(e) => { e.stopPropagation(); onMontar(c); }}
                      className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-zinc-600 border border-zinc-200 rounded-lg hover:bg-zinc-50 shrink-0 transition"
                    >
                      Montar de novo <ArrowRight className="size-3.5" />
                    </button>
                  ) : null}

                  {/* Tira a lista da carteira — para o cliente que já foi
                      atendido e não deve mais aparecer esperando. */}
                  {lista && (
                    <button
                      onClick={(e) => { e.stopPropagation(); setExcluindo(c); }}
                      title="Excluir a lista deste cliente"
                      aria-label={`Excluir a lista de ${c.farmacia_visivel ?? c.farmacia}`}
                      className="size-7 rounded-lg grid place-items-center text-zinc-400 hover:bg-red-50 hover:text-red-500 shrink-0 transition"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  )}
                </div>
              </div>
              );
            })
          )}
        </div>
      </div>

      <AlertDialog open={!!excluindo} onOpenChange={(aberto) => !aberto && setExcluindo(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Excluir a lista da {excluindo?.farmacia_visivel ?? excluindo?.farmacia}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              A lista sai da carteira e o cliente volta para “aguardando”, até ele mandar a
              próxima pelo link dele. As campanhas que já foram montadas continuam do jeito
              que estão — isto não cancela nem apaga disparo nenhum.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const id = excluindo?.solicitacao?.id ?? excluindo?.ultima_solicitacao?.id;
                if (id) excluirMut.mutate(id);
                setExcluindo(null);
              }}
              className="bg-red-500 text-white hover:bg-red-600"
            >
              Excluir
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
