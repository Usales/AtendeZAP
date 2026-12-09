import { Fragment, type ReactNode } from 'react'

const URL_RE = /(https?:\/\/[^\s<>"'`]+)/gi
/** Tokens WA: ```code``` | *bold* | _italic_ | ~strike~ */
const WA_TOKEN_RE =
  /(```[\s\S]+?```|\*[^*\n]+?\*|_[^_\n]+?_|~[^~\n]+?~)/g

function isWaToken(part: string) {
  return (
    (part.startsWith('```') && part.endsWith('```') && part.length >= 6) ||
    (part.startsWith('*') && part.endsWith('*') && part.length >= 3 && !part.slice(1, -1).includes('*')) ||
    (part.startsWith('_') && part.endsWith('_') && part.length >= 3 && !part.slice(1, -1).includes('_')) ||
    (part.startsWith('~') && part.endsWith('~') && part.length >= 3 && !part.slice(1, -1).includes('~'))
  )
}

function linkifyPlain(text: string, keyPrefix: string): ReactNode[] {
  const parts = text.split(URL_RE)
  return parts.map((part, i) => {
    if (!/^https?:\/\//i.test(part)) return <Fragment key={`${keyPrefix}-${i}`}>{part}</Fragment>
    const clean = part.replace(/[),.;:!?\]>]+$/g, '')
    const trail = part.slice(clean.length)
    const insecure = /^http:\/\//i.test(clean)
    return (
      <Fragment key={`${keyPrefix}-${i}`}>
        <a
          href={clean}
          target="_blank"
          rel="noopener noreferrer"
          className={insecure ? 'msg-link insecure' : 'msg-link'}
          title={insecure ? 'HTTP — conexão não totalmente segura' : undefined}
        >
          {clean}
        </a>
        {trail}
      </Fragment>
    )
  })
}

function renderToken(token: string, key: string): ReactNode {
  if (token.startsWith('```') && token.endsWith('```') && token.length >= 6) {
    return (
      <code key={key} className="wa-fmt-mono">
        {token.slice(3, -3)}
      </code>
    )
  }
  if (token.startsWith('*') && token.endsWith('*') && token.length >= 3) {
    return (
      <strong key={key} className="wa-fmt-bold">
        {linkifyPlain(token.slice(1, -1), key)}
      </strong>
    )
  }
  if (token.startsWith('_') && token.endsWith('_') && token.length >= 3) {
    return (
      <em key={key} className="wa-fmt-italic">
        {linkifyPlain(token.slice(1, -1), key)}
      </em>
    )
  }
  if (token.startsWith('~') && token.endsWith('~') && token.length >= 3) {
    return (
      <span key={key} className="wa-fmt-strike">
        {linkifyPlain(token.slice(1, -1), key)}
      </span>
    )
  }
  return <Fragment key={key}>{linkifyPlain(token, key)}</Fragment>
}

/** Renderiza marcação do WhatsApp: *negrito* _itálico_ ~riscado~ ```mono``` + links. */
export function WaFormattedText({ text }: { text: string }) {
  if (!text) return null
  const parts = text.split(WA_TOKEN_RE)
  return (
    <span className="wa-fmt">
      {parts.map((part, i) => {
        if (!part) return null
        if (isWaToken(part)) return renderToken(part, `t${i}`)
        return <Fragment key={`p${i}`}>{linkifyPlain(part, `p${i}`)}</Fragment>
      })}
    </span>
  )
}
