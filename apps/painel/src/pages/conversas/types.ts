import type { MsgReaction, ReplyPreview } from '../../components/MsgActions'

export type Conversa = {
  id: string
  telefone: string
  telefoneFmt?: string
  nomeExibicao?: string
  estado: string
  atendimentoHumano: boolean
  pendentePainel: boolean
  alertaJanela24h: boolean
  janela24hAberta: boolean
  online?: boolean
  composing?: boolean
  statusTexto?: string
  bloqueado?: boolean
  isLid?: boolean
  isCanal?: boolean
  isGrupo?: boolean
  isWhatsAppOficial?: boolean
  waLid?: string | null
  empresaNome?: string | null
  tipoContato?: string
  salvo?: boolean
  fotoUrl?: string | null
  tags?: string[]
  naoLidas?: number
  ultimaPreview?: string | null
  ultimaPreviewAt?: string | null
  ultimaPreviewDir?: string | null
  ultimaPreviewStatus?: string | null
  atendenteId?: string | null
  atendenteNome?: string | null
  fixada?: boolean
  ultimaMsgClienteAt: string | null
  cliente: {
    id?: string
    nome: string | null
    telefone: string
    bloqueado?: boolean
    waLid?: string | null
    empresaNome?: string | null
    tipoContato?: string
    salvo?: boolean
    fotoUrl?: string | null
  }
}

export type InboxAba = 'conversas' | 'atualizacoes' | 'comunidades'

export type InboxBucket = 'fora_hora' | 'em_atendimento' | 'em_espera' | 'historico'

export type WaComunidade = {
  id: string
  nome: string
  participantes: number
  anuncios: boolean
  fotoUrl?: string | null
}

export type Mensagem = {
  id: string
  direcao: string
  tipo: string
  texto: string | null
  status: string | null
  apagadaEm?: string | null
  createdAt: string
  mediaUrl?: string | null
  mediaMime?: string | null
  mediaNome?: string | null
  remetenteNome?: string | null
  remetenteTelefone?: string | null
  replyToId?: string | null
  replyPreview?: ReplyPreview | null
  reactions?: MsgReaction[]
  editedAt?: string | null
  encaminhada?: boolean
}

export type Nota = {
  id: string
  texto: string
  createdAt: string
  autorNome?: string
  autor?: { nome: string }
}

export type Atalho = {
  id: string
  fase: string
  pasta?: string
  titulo: string
  corpo: string
  tecla?: string | null
  usuarioId: string | null
}

export type PopsingState = {
  conversaId: string | null
  mode: 'salvar' | 'renomear' | 'novo'
  nome: string
  empresaNome: string
  telefone: string
  tipoContato: string
  isLid: boolean
}

export type WaStatus = {
  status: 'idle' | 'connecting' | 'qr' | 'open' | 'close'
  qrDataUrl: string | null
  phoneE164: string | null
  lastError: string | null
}