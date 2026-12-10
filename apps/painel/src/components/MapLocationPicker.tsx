import { FormEvent, useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'

type LatLng = { lat: number; lng: number }

type Props = {
  open: boolean
  initial: LatLng | null
  addressHint?: string
  onClose: () => void
  onConfirm: (pos: LatLng & { address: string }) => void
}

const DEFAULT: LatLng = { lat: -16.6869, lng: -49.2648 } // Goiânia

function pinIcon() {
  return L.divIcon({
    className: 'map-pin',
    html: '<span class="map-pin-dot"></span>',
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  })
}

async function reverseGeocode(pos: LatLng): Promise<string> {
  try {
    const url =
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${pos.lat}&lon=${pos.lng}` +
      `&accept-language=pt-BR`
    const res = await fetch(url, { headers: { Accept: 'application/json' } })
    if (!res.ok) return ''
    const data = (await res.json()) as { display_name?: string }
    return (data.display_name || '').trim()
  } catch {
    return ''
  }
}

async function searchAddress(q: string): Promise<(LatLng & { label: string })[]> {
  const query = q.trim()
  if (query.length < 3) return []
  try {
    const url =
      `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(query)}` +
      `&accept-language=pt-BR&countrycodes=br`
    const res = await fetch(url, { headers: { Accept: 'application/json' } })
    if (!res.ok) return []
    const data = (await res.json()) as Array<{ lat: string; lon: string; display_name: string }>
    return data
      .map((r) => ({
        lat: Number(r.lat),
        lng: Number(r.lon),
        label: r.display_name,
      }))
      .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng))
  } catch {
    return []
  }
}

export function MapLocationPicker({ open, initial, addressHint, onClose, onConfirm }: Props) {
  const mapEl = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const markerRef = useRef<L.Marker | null>(null)
  const [pos, setPos] = useState<LatLng>(initial ?? DEFAULT)
  const [address, setAddress] = useState(addressHint || '')
  const [busca, setBusca] = useState(addressHint || '')
  const [hits, setHits] = useState<(LatLng & { label: string })[]>([])
  const [busy, setBusy] = useState(false)
  const [erro, setErro] = useState('')
  const [ready, setReady] = useState(false)

  useEffect(() => {
    if (!open || !mapEl.current) return
    setPos(initial ?? DEFAULT)
    setAddress(addressHint || '')
    setBusca(addressHint || '')
    setHits([])
    setErro('')
    setReady(false)

    const start = initial ?? DEFAULT
    const map = L.map(mapEl.current, { scrollWheelZoom: true }).setView([start.lat, start.lng], 16)
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap',
      maxZoom: 19,
    }).addTo(map)
    const marker = L.marker([start.lat, start.lng], { icon: pinIcon() }).addTo(map)
    map.on('click', (e: L.LeafletMouseEvent) => {
      const next = { lat: e.latlng.lat, lng: e.latlng.lng }
      setPos(next)
      marker.setLatLng([next.lat, next.lng])
      void reverseGeocode(next).then((label) => {
        if (label) {
          setAddress(label)
          setBusca(label)
        }
      })
    })
    mapRef.current = map
    markerRef.current = marker
    const t = window.setTimeout(() => {
      map.invalidateSize()
      setReady(true)
    }, 60)

    if (!initial) {
      void reverseGeocode(start).then((label) => {
        if (label) {
          setAddress(label)
          setBusca(label)
        }
      })
    }

    return () => {
      window.clearTimeout(t)
      marker.remove()
      map.remove()
      markerRef.current = null
      mapRef.current = null
    }
  }, [open, initial, addressHint])

  function goTo(next: LatLng, label?: string) {
    setPos(next)
    mapRef.current?.setView([next.lat, next.lng], 17)
    markerRef.current?.setLatLng([next.lat, next.lng])
    if (label) {
      setAddress(label)
      setBusca(label)
    } else {
      void reverseGeocode(next).then((a) => {
        if (a) {
          setAddress(a)
          setBusca(a)
        }
      })
    }
  }

  async function onSearch(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setErro('')
    try {
      const found = await searchAddress(busca)
      setHits(found)
      if (found[0]) goTo(found[0], found[0].label)
      else setErro('Nenhum resultado. Tente outro endereço.')
    } finally {
      setBusy(false)
    }
  }

  function useMyLocation() {
    if (!navigator.geolocation) {
      setErro('Geolocalização não disponível neste navegador.')
      return
    }
    setBusy(true)
    setErro('')
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setBusy(false)
        goTo({ lat: p.coords.latitude, lng: p.coords.longitude })
      },
      () => {
        setBusy(false)
        setErro('Não foi possível obter sua localização.')
      },
      { enableHighAccuracy: true, timeout: 12_000 },
    )
  }

  if (!open) return null

  return (
    <div className="popsing-backdrop" role="presentation" onClick={onClose}>
      <div
        className="popsing map-picker-pop"
        role="dialog"
        aria-modal="true"
        aria-label="Definir localização no mapa"
        onClick={(e) => e.stopPropagation()}
      >
        <h3>Localização da loja</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          Clique no mapa, busque um endereço ou use sua posição atual.
        </p>

        <form className="map-picker-search" onSubmit={onSearch}>
          <input
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            placeholder="Buscar endereço…"
            aria-label="Buscar endereço"
          />
          <button type="submit" className="btn secondary" disabled={busy}>
            Buscar
          </button>
          <button type="button" className="btn-ghost" disabled={busy} onClick={useMyLocation}>
            Minha posição
          </button>
        </form>

        {hits.length > 1 && (
          <ul className="map-picker-hits">
            {hits.map((h) => (
              <li key={`${h.lat},${h.lng},${h.label}`}>
                <button
                  type="button"
                  onClick={() => {
                    goTo(h, h.label)
                    setHits([])
                  }}
                >
                  {h.label}
                </button>
              </li>
            ))}
          </ul>
        )}

        <div ref={mapEl} className="map-picker-canvas" aria-busy={!ready} />

        <p className="muted map-picker-meta">
          {pos.lat.toFixed(5)}, {pos.lng.toFixed(5)}
          {address ? ` · ${address}` : ''}
        </p>
        {erro && <p className="error">{erro}</p>}

        <div className="popsing-actions">
          <button type="button" className="btn-ghost" onClick={onClose}>
            Cancelar
          </button>
          <button
            type="button"
            className="btn"
            disabled={!ready}
            onClick={() =>
              onConfirm({
                lat: pos.lat,
                lng: pos.lng,
                address: address.trim() || `${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)}`,
              })
            }
          >
            Usar este local
          </button>
        </div>
      </div>
    </div>
  )
}
