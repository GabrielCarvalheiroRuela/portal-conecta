import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { ApiError, apiGet, apiPatch, ehAdmin, temPerfil } from '../services/api'
import {
  SITUACOES,
  SITUACOES_RESTRITAS,
  type DadosEdicaoIntegracao,
  type DadosSituacaoIntegracao,
  type DadosWebserviceIntegracao,
  type IntegracaoEdicao,
  type IntegracaoResumo,
  type SituacaoIntegracao,
} from '../types/integracao'
import { BotaoSituacao } from './BotaoSituacao'
import { Alerta } from './ui/Alerta'
import { Botao } from './ui/Botao'
import { Campo } from './ui/Campo'
import { IconeEngrenagem, IconeX } from './ui/Icones'
import { Textarea } from './ui/Textarea'

interface Props {
  /** A linha da lista em que a engrenagem foi clicada: identidade, situação e webservice. O resto, só o ADM, vem da API. */
  integracao: IntegracaoResumo
  aoFechar: () => void
  /** Chamado depois de salvar, com a linha da lista e os rótulos do que mudou. */
  aoSalvar: (integracao: IntegracaoResumo, camposAlterados: string[]) => void
}

interface Formulario {
  urlWebservice: string
  urlApi: string
  chavePrivada: string
}

type Erros = Partial<Record<keyof Formulario, string>>

const ROTULOS: Record<keyof Formulario, string> = {
  urlWebservice: 'URL do webservice',
  urlApi: 'URL da API da plataforma',
  chavePrivada: 'chave privada',
}

const CAMPOS: (keyof Formulario)[] = ['urlWebservice', 'urlApi', 'chavePrivada']

/** O textarea entrega as quebras de linha como \n mesmo que o PEM do banco tenha \r\n. */
function semCr(texto: string): string {
  return texto.replace(/\r\n/g, '\n')
}

/** Valores originais já no formato em que os campos do formulário os devolvem. */
function formularioDe(dados: IntegracaoEdicao): Formulario {
  return {
    urlWebservice: dados.urlWebservice ?? '',
    urlApi: dados.urlApi ?? '',
    chavePrivada: semCr(dados.chavePrivada ?? ''),
  }
}

/** Para quem não é ADM: só o webservice, que a linha da lista já traz. URL da API e chave nem são carregadas. */
function formularioDoResumo(integracao: IntegracaoResumo): Formulario {
  return { urlWebservice: integracao.urlWebservice ?? '', urlApi: '', chavePrivada: '' }
}

/** Quais campos o usuário realmente mexeu. URLs ignoram espaços nas pontas, como o servidor faz. */
function camposAlterados(original: Formulario, atual: Formulario): (keyof Formulario)[] {
  return CAMPOS.filter((campo) =>
    campo === 'chavePrivada'
      ? atual.chavePrivada !== original.chavePrivada
      : atual[campo].trim() !== original[campo].trim(),
  )
}

function validar(original: Formulario, atual: Formulario): Erros {
  const erros: Erros = {}
  const alterados = camposAlterados(original, atual)

  // A API recusa campo vazio: os três são necessários para a integração funcionar.
  if (!atual.urlWebservice.trim()) {
    erros.urlWebservice = 'Informe a URL do webservice do ERP'
  }

  if (alterados.includes('urlApi') && !atual.urlApi.trim()) {
    erros.urlApi = 'Não dá para apagar a URL da API. Informe a nova URL, ou desfaça a alteração.'
  }

  if (alterados.includes('chavePrivada')) {
    if (!atual.chavePrivada.trim()) {
      erros.chavePrivada = 'Não dá para apagar a chave. Cole a nova chave, ou desfaça a alteração.'
    } else if (!atual.chavePrivada.startsWith('-----BEGIN')) {
      erros.chavePrivada = 'A chave deve estar em formato PEM e começar com -----BEGIN'
    }
  }

  return erros
}

const ROTULO_RESUMO_SITUACAO = 'situação'

const FOCAVEIS =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Popup de configuração de uma integração, aberto pela engrenagem da lista, para qualquer usuário.
 *
 * Todos alteram a situação pelo botão colorido do cabeçalho (ATIVO, INATIVO, EM DESENVOLVIMENTO, BETA). O USR só alterna
 * entre ATIVO e INATIVO; DEV e ADM também usam EM DESENVOLVIMENTO e BETA. Todos alteram o webservice do ERP: quem não é ADM
 * edita o valor da linha da lista e grava pelo PATCH .../webservice, que não devolve segredo. URL da API e chave privada
 * são só do ADM: para os demais perfis esses campos nem aparecem, e a chave privada nem é carregada. A API confere o
 * perfil de novo (403) e registra cada alteração no LOGINT. Só o que mudou vai para a API.
 */
export function ModalEditarIntegracao({ integracao, aoFechar, aoSalvar }: Props) {
  // Esconder o que não é do perfil é conforto: a API responde 403 a quem tentar a rota por fora.
  const admin = ehAdmin()
  const podeSituacaoRestrita = temPerfil('DEV')

  const [erroCarga, setErroCarga] = useState<string | null>(null)
  /** O que está gravado, no formato do formulário. O ADM espera a API; os demais partem da linha da lista. */
  const [original, setOriginal] = useState<Formulario | null>(() => (admin ? null : formularioDoResumo(integracao)))
  const [form, setForm] = useState<Formulario | null>(original)
  const [erros, setErros] = useState<Erros>({})
  const [erroApi, setErroApi] = useState<string | null>(null)
  const [enviando, setEnviando] = useState(false)
  const [situacao, setSituacao] = useState<SituacaoIntegracao>(integracao.situacao)
  /** A situação que está gravada: muda quando o PATCH dela passa. */
  const [situacaoGravada, setSituacaoGravada] = useState<SituacaoIntegracao>(integracao.situacao)

  const dialogo = useRef<HTMLDivElement>(null)

  const alterados = useMemo(() => (original && form ? camposAlterados(original, form) : []), [original, form])
  // O USR só alterna entre ATIVO e INATIVO: não vê EM DESENVOLVIMENTO nem BETA e, se a integração já está numa delas, o botão só exibe.
  const situacaoTravada = !podeSituacaoRestrita && SITUACOES_RESTRITAS.includes(situacaoGravada)
  const opcoesSituacao = SITUACOES.filter((codigo) => podeSituacaoRestrita || !SITUACOES_RESTRITAS.includes(codigo))
  const mudouSituacao = situacao !== situacaoGravada
  const temAlteracao = alterados.length > 0 || mudouSituacao
  const rotulosAlterados = [
    ...(mudouSituacao ? [ROTULO_RESUMO_SITUACAO] : []),
    ...alterados.map((campo) => ROTULOS[campo]),
  ]

  // Só o ADM carrega os dados de edição, com a chave privada, pela rota de admin.
  useEffect(() => {
    if (!admin) {
      return
    }
    let cancelado = false
    apiGet<IntegracaoEdicao>(`/integracoes/${encodeURIComponent(integracao.codigoIntegracao)}/${integracao.codigoCliente}`)
      .then((resposta) => {
        if (cancelado) {
          return
        }
        setOriginal(formularioDe(resposta))
        setForm(formularioDe(resposta))
        setSituacao(resposta.situacao)
        setSituacaoGravada(resposta.situacao)
      })
      .catch((e: unknown) => {
        if (!cancelado) {
          setErroCarga(e instanceof ApiError ? e.message : 'Não foi possível carregar a integração.')
        }
      })
    return () => {
      cancelado = true
    }
  }, [admin, integracao.codigoIntegracao, integracao.codigoCliente])

  // Trava a rolagem da página por baixo e devolve o foco ao botão que abriu o popup.
  useEffect(() => {
    const anterior = document.activeElement as HTMLElement | null
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    dialogo.current?.focus()
    return () => {
      document.body.style.overflow = overflow
      anterior?.focus()
    }
  }, [])

  // Quando os dados chegam, o cursor vai para o primeiro campo editável: o webservice, que todo perfil altera.
  const carregado = form !== null
  useEffect(() => {
    if (carregado) {
      document.getElementById('editUrlWebservice')?.focus()
    }
  }, [carregado])

  /** Esc e clique no fundo só fecham se nada foi digitado: uma chave colada não se perde sem querer. */
  function fecharSeLimpo() {
    if (!enviando && !temAlteracao) {
      aoFechar()
    }
  }

  function aoTeclar(evento: KeyboardEvent) {
    if (evento.key === 'Escape') {
      evento.stopPropagation()
      fecharSeLimpo()
      return
    }

    // Mantém o Tab dentro do popup.
    if (evento.key === 'Tab' && dialogo.current) {
      const itens = Array.from(dialogo.current.querySelectorAll<HTMLElement>(FOCAVEIS))
      if (itens.length === 0) {
        return
      }
      const primeiro = itens[0]
      const ultimo = itens[itens.length - 1]
      if (evento.shiftKey && document.activeElement === primeiro) {
        evento.preventDefault()
        ultimo.focus()
      } else if (!evento.shiftKey && document.activeElement === ultimo) {
        evento.preventDefault()
        primeiro.focus()
      }
    }
  }

  function alterar(campo: keyof Formulario, valor: string) {
    setForm((atual) => (atual ? { ...atual, [campo]: valor } : atual))
    setErros((atuais) => ({ ...atuais, [campo]: undefined }))
    setErroApi(null)
  }

  async function salvar(evento: FormEvent) {
    evento.preventDefault()
    if (!temAlteracao || enviando) {
      return
    }

    if (original && form) {
      const encontrados = validar(original, form)
      if (Object.keys(encontrados).length > 0) {
        setErros(encontrados)
        return
      }
    }

    const caminho = `/integracoes/${encodeURIComponent(integracao.codigoIntegracao)}/${integracao.codigoCliente}`
    const resumo = rotulosAlterados

    setEnviando(true)
    setErroApi(null)
    try {
      // Só o que mudou: o que ficar de fora o servidor preserva, e nada de log para o que não mudou.
      if (form && alterados.length > 0) {
        let gravado: Formulario
        if (admin) {
          const corpo: DadosEdicaoIntegracao = {}
          for (const campo of alterados) {
            corpo[campo] = campo === 'chavePrivada' ? form[campo] : form[campo].trim()
          }
          gravado = formularioDe(await apiPatch<IntegracaoEdicao>(caminho, corpo))
        } else {
          // Quem não é ADM só tem o webservice no formulário, e a rota dele só aceita esse campo.
          const corpo: DadosWebserviceIntegracao = { urlWebservice: form.urlWebservice.trim() }
          gravado = formularioDoResumo(await apiPatch<IntegracaoResumo>(`${caminho}/webservice`, corpo))
        }
        // Se a situação falhar logo a seguir, estes campos já estão gravados e não voltam a contar como alterados.
        setOriginal(gravado)
        setForm(gravado)
      }

      if (mudouSituacao) {
        const corpo: DadosSituacaoIntegracao = { situacao }
        await apiPatch<IntegracaoResumo>(`${caminho}/situacao`, corpo)
        setSituacaoGravada(situacao)
      }

      aoSalvar(integracao, resumo)
    } catch (e) {
      setErroApi(e instanceof ApiError ? e.message : 'Não foi possível salvar. Tente novamente.')
      setEnviando(false)
    }
  }

  const titulo = `Editar configuração da integração ${integracao.codigoIntegracao}`

  // No <body>, por um portal: as páginas animam a entrada com transform, e um fixed dentro delas
  // ficaria preso ao container em vez de cobrir a tela.
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink-950/60 p-4 backdrop-blur-sm"
      onMouseDown={(evento) => {
        if (evento.target === evento.currentTarget) {
          fecharSeLimpo()
        }
      }}
    >
      <div
        ref={dialogo}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tituloEdicao"
        tabIndex={-1}
        onKeyDown={aoTeclar}
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-slate-200/80 bg-surface shadow-card-hover outline-none animate-fade-in"
      >
        <header className="flex items-center justify-between gap-4 border-b border-slate-100 px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-600 ring-1 ring-inset ring-brand-600/10">
              <span className="h-[18px] w-[18px]">
                <IconeEngrenagem />
              </span>
            </div>
            <div>
              <h2 id="tituloEdicao" className="text-[15px] font-semibold tracking-tight text-slate-900">
                {titulo}
              </h2>
              <p className="text-[13px] text-slate-500">
                {integracao.nomeCliente} · {integracao.plataforma}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {/* Só depois da carga: para o ADM a situação gravada vem junto com os dados de edição. */}            {carregado && !erroCarga && (
              <BotaoSituacao
                situacao={situacao}
                opcoes={opcoesSituacao}
                travado={situacaoTravada}
                desabilitado={enviando}
                alterada={mudouSituacao}
                aoEscolher={(nova) => {
                  setSituacao(nova)
                  setErroApi(null)
                }}
              />
            )}
            <button
              type="button"
              onClick={aoFechar}
              disabled={enviando}
              aria-label="Fechar"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="h-4 w-4">
                <IconeX />
              </span>
            </button>
          </div>
        </header>

        {erroCarga ? (
          <div className="p-5">
            <Alerta tom="erro" titulo="Não foi possível carregar">
              {erroCarga}
            </Alerta>
            <div className="mt-4 flex justify-end">
              <Botao type="button" variante="secundario" onClick={aoFechar}>
                Fechar
              </Botao>
            </div>
          </div>
        ) : !form ? (
          <div className="flex items-center gap-2 px-5 py-10 text-[13px] font-medium text-slate-500" aria-busy="true">
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-200 border-t-brand-500" />
            Carregando integração…
          </div>
        ) : (
          <form onSubmit={salvar} noValidate className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5">
              <section aria-labelledby="secaoLeitura">
                <h3 id="secaoLeitura" className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">
                  Dados da integração
                  <span className="ml-2 font-medium normal-case tracking-normal text-slate-400">
                    somente leitura
                  </span>
                </h3>
                <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Campo id="editLojista" label="Lojista" value={`${integracao.nomeCliente} (#${integracao.codigoCliente})`} disabled readOnly />
                  <Campo id="editCodigo" label="Código da integração" value={integracao.codigoIntegracao} disabled readOnly />
                  <Campo id="editPlataforma" label="Plataforma" value={integracao.plataforma} disabled readOnly />
                  <Campo id="editSlug" label="Slug" value={integracao.slug} disabled readOnly />
                </div>
              </section>

              {/* A situação não está aqui: é o botão colorido do cabeçalho. O webservice é de todos; o resto, só do ADM. */}
              {form && (
                <section aria-labelledby="secaoEdicao" className="space-y-4">
                  <h3 id="secaoEdicao" className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">
                    Pode ser alterado
                  </h3>
                  <Campo
                    id="editUrlWebservice"
                    label="URL do webservice do ERP"
                    value={form.urlWebservice}
                    onChange={(e) => alterar('urlWebservice', e.target.value)}
                    erro={erros.urlWebservice}
                    disabled={enviando}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  {admin && (
                    <>
                  <Campo
                    id="editUrlApi"
                    label="URL da API da plataforma"
                    value={form.urlApi}
                    onChange={(e) => alterar('urlApi', e.target.value)}
                    erro={erros.urlApi}
                    disabled={enviando}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <Textarea
                    id="editChavePrivada"
                    label="Chave privada (PEM)"
                    rows={8}
                    value={form.chavePrivada}
                    onChange={(e) => alterar('chavePrivada', e.target.value)}
                    erro={erros.chavePrivada}
                    ajuda="Cole exatamente como está no arquivo .pem, sem reformatar."
                    disabled={enviando}
                    autoComplete="off"
                    spellCheck={false}
                  />
                    </>
                  )}
                </section>
              )}
            </div>

            {/* Fora da área rolável: com o popup alto, um erro no fim dela ficaria abaixo da dobra. */}
            {erroApi && (
              <div className="border-t border-slate-100 px-5 py-3">
                <Alerta tom="erro" titulo="Não foi possível salvar">
                  {erroApi}
                </Alerta>
              </div>
            )}

            <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 bg-slate-50/60 px-5 py-3">
              <p className="text-[13px] text-slate-500" aria-live="polite">
                {temAlteracao
                  ? `Vai alterar: ${rotulosAlterados.join(', ')}.`
                  : 'Nenhuma alteração ainda.'}
              </p>
              <div className="flex gap-2">
                <Botao type="button" variante="secundario" onClick={aoFechar} disabled={enviando}>
                  Cancelar
                </Botao>
                <Botao type="submit" disabled={!temAlteracao || enviando}>
                  {enviando ? 'Salvando…' : 'Salvar alterações'}
                </Botao>
              </div>
            </footer>
          </form>
        )}
      </div>
    </div>,
    document.body,
  )
}
