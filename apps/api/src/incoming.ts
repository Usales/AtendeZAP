export type Incoming =
  | { kind: 'text'; text: string }
  | { kind: 'button'; id: string; title: string }
  | { kind: 'list'; id: string; title: string }
  | { kind: 'location'; lat: number; lng: number; name?: string; address?: string }
  | { kind: 'media' }
