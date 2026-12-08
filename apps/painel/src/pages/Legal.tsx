import { Link } from 'react-router-dom'

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="legal-page">
      <div className="legal-card">
        <p className="muted" style={{ marginTop: 0 }}>
          <Link to="/login">← Voltar ao login</Link>
        </p>
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  )
}

export function TermosPage() {
  return (
    <Shell title="Termos de Uso — AtendeZap (serviço gerenciado)">
      <p>
        Este serviço é prestado em modelo <strong>gerenciado</strong>: a operação da infraestrutura (servidor,
        túnel, backups) fica a cargo do prestador. O cliente recebe acesso ao painel para atender conversas,
        pedidos e configurações da própria empresa.
      </p>
      <h3>1. Conta e acesso</h3>
      <p>
        Credenciais são pessoais. O cliente é responsável por usuários e atendentes que criar. Não compartilhe
        senhas. Solicite reset ao suporte.
      </p>
      <h3>2. Disponibilidade (SLA realista)</h3>
      <p>
        O ambiente pode rodar em máquina dedicada única. Não há garantia de 99,9% de uptime. Metas: melhor
        esforço, monitoramento de saúde e restauração a partir de backup diário quando possível.
      </p>
      <h3>3. WhatsApp</h3>
      <p>
        A conexão padrão usa protocolo não oficial (Baileys). Há risco de limitação pela Meta. Detalhes em{' '}
        <Link to="/aviso-whatsapp">Aviso WhatsApp</Link>.
      </p>
      <h3>4. Cobrança</h3>
      <p>
        Planos são cobrados via Pix/boleto conforme acordo comercial. A liberação de envio pode depender do
        status de pagamento (`pagoAte` / situação da empresa).
      </p>
      <h3>5. Dados</h3>
      <p>
        Tratamos dados conforme a <Link to="/privacidade">Política de Privacidade</Link> e o{' '}
        <Link to="/dpa">DPA</Link>.
      </p>
      <p className="muted">Documento modelo — ajuste com seu advogado antes de clientes pagantes.</p>
    </Shell>
  )
}

export function PrivacidadePage() {
  return (
    <Shell title="Política de Privacidade">
      <p>
        Tratamos dados de clientes finais (telefone, nome, mensagens, pedidos) e de usuários do painel para
        prestar o atendimento via WhatsApp e operação do SaaS gerenciado.
      </p>
      <h3>Bases e finalidades</h3>
      <ul>
        <li>Execução do contrato de prestação de serviço</li>
        <li>Operação do atendimento e histórico de conversas/pedidos</li>
        <li>Segurança, auditoria e prevenção a abuso</li>
      </ul>
      <h3>Compartilhamento</h3>
      <p>
        Dados podem trafegar pela infraestrutura WhatsApp utilizada (sessão Baileys / APIs). Não vendemos
        bases de contatos.
      </p>
      <h3>Direitos do titular (LGPD)</h3>
      <p>
        Exportação e exclusão sob demanda via suporte. O operador pode gerar export JSON da empresa no painel
        (`/api/lgpd/export`).
      </p>
      <p className="muted">Documento modelo — personalize com CNPJ, DPO e canais oficiais.</p>
    </Shell>
  )
}

export function DpaPage() {
  return (
    <Shell title="DPA — Acordo de Processamento de Dados (modelo)">
      <p>
        O Prestador atua como <strong>operador</strong> dos dados inseridos pelo Cliente (controlador) no
        painel AtendeZap, para as finalidades de atendimento WhatsApp e gestão de pedidos.
      </p>
      <h3>Obrigações do Prestador</h3>
      <ul>
        <li>Processar apenas conforme instruções do Cliente e destes termos</li>
        <li>Aplicar medidas técnicas razoáveis (HTTPS, cookie httpOnly, backups)</li>
        <li>Avisar incidentes relevantes em prazo razoável</li>
      </ul>
      <h3>Obrigações do Cliente</h3>
      <ul>
        <li>Base legal adequada perante seus consumidores</li>
        <li>Não carregar dados desnecessários / sensíveis sem necessidade</li>
        <li>Gerir acessos de atendentes</li>
      </ul>
      <p className="muted">Substitua por DPA revisado juridicamente.</p>
    </Shell>
  )
}

export function AvisoWhatsappPage() {
  return (
    <Shell title="Aviso — WhatsApp não oficial (Baileys)">
      <p>
        O AtendeZap, no modo atual, conecta o WhatsApp escaneando um QR (biblioteca Baileys). Isso{' '}
        <strong>não</strong> é a WhatsApp Cloud API oficial da Meta.
      </p>
      <ul>
        <li>Risco de banimento, limitação ou desconexão do número</li>
        <li>Sem SLA da Meta para este modo</li>
        <li>Recomendado usar número dedicado ao atendimento, não o pessoal principal</li>
        <li>Migração futura para Cloud API oficial pode ser contratada à parte</li>
      </ul>
      <p>
        Ao marcar o aceite no painel, você declara ciência destes riscos para operar o serviço gerenciado.
      </p>
    </Shell>
  )
}

export function SuportePage() {
  return (
    <Shell title="Suporte">
      <p>
        Depois de entrar no painel, use o item <strong>Suporte</strong> (ícone de fones) no menu para
        conversar direto com o operador — dúvidas, orientação e envio de comprovantes.
      </p>
      <p>
        Documentos: <Link to="/termos">Termos</Link> · <Link to="/privacidade">Privacidade</Link> ·{' '}
        <Link to="/dpa">DPA</Link> · <Link to="/aviso-whatsapp">Aviso WhatsApp</Link>
      </p>
      <p>
        <Link to="/login">← Ir para o login</Link>
      </p>
    </Shell>
  )
}
