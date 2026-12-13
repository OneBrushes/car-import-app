"use client"

// Visor de fotos a pantalla completa (yet-another-react-lightbox): deslizar con el dedo, flechas ← → y teclado, contador
// «3/15», zoom con doble clic o pellizco y cerrar con Esc, la X o deslizando hacia abajo.
// Para gastar poca transferencia de Supabase Storage: sin tira de miniaturas (cargaba todas las fotos en grande) y solo se
// bajan la foto que se ve y la siguiente; la anterior solo si ya se ha visto (entonces está en la caché del navegador).
import { useEffect, useMemo, useRef, useState } from "react"
import Lightbox from "yet-another-react-lightbox"
import Zoom from "yet-another-react-lightbox/plugins/zoom"
import Counter from "yet-another-react-lightbox/plugins/counter"
import "yet-another-react-lightbox/styles.css"
import "yet-another-react-lightbox/plugins/counter.css"
import { Loader2, Star } from "lucide-react"

interface PhotoViewerProps {
  photos: string[]
  open: boolean
  index: number
  onClose: () => void
  /** Foto que sale en la tarjeta */
  mainPhoto?: string | null
  /** "Fijar como principal": si no se da, no aparece el botón */
  onSetMain?: (src: string) => Promise<void> | void
  title?: string
}

export function PhotoViewer({ photos, open, index, onClose, mainPhoto, onSetMain, title }: PhotoViewerProps) {
  const [current, setCurrent] = useState(index)
  const [saving, setSaving] = useState(false)
  // Fotos ya vistas en esta apertura del visor (la anterior solo se pinta si está aquí)
  const seen = useRef(new Set<number>())
  useEffect(() => { if (open) { setCurrent(index); seen.current = new Set([index]) } }, [open, index])

  // IMPORTANTE: la librería vuelve a la foto `index` cada vez que recibe un array `slides` nuevo. Cambiar de foto
  // vuelve a pintar este componente; si `slides` se creara en cada render, el visor saltaría siempre a la primera
  // (el bug de "no avanza de la 1/15"). Por eso solo cambia cuando cambian de verdad las fotos.
  const photosKey = photos.join("\n")
  const slides = useMemo(
    () => photosKey.split("\n").filter(Boolean).map(src => ({ src, alt: title })),
    [photosKey, title],
  )

  const currentSrc = photos[current]
  const isMain = !!currentSrc && currentSrc === (mainPhoto ?? photos[0])

  const setMainButton = onSetMain ? (
    <button
      key="set-main"
      type="button"
      className="yarl__button"
      title={isMain ? "Es la foto principal" : "Fijar como principal"}
      aria-label={isMain ? "Es la foto principal" : "Fijar como principal"}
      disabled={isMain || saving}
      onClick={async () => {
        if (!currentSrc) return
        setSaving(true)
        try { await onSetMain(currentSrc) } finally { setSaving(false) }
      }}
    >
      <span className="flex items-center gap-1.5 px-1 text-sm font-medium">
        {saving ? <Loader2 className="h-5 w-5 animate-spin" /> : <Star className={isMain ? "h-5 w-5 fill-current" : "h-5 w-5"} />}
        <span className="hidden sm:inline">{isMain ? "Principal" : "Fijar como principal"}</span>
      </span>
    </button>
  ) : null

  return (
    <Lightbox
      open={open}
      close={onClose}
      index={index}
      slides={slides}
      plugins={[Zoom, Counter]}
      on={{ view: ({ index: i }) => { seen.current.add(i); setCurrent(i) } }}
      // La librería siempre prepara la anterior y la siguiente: la anterior se deja vacía si aún no se ha visto
      render={{ slide: ({ offset }) => (offset < 0 && !seen.current.has((current + offset + photos.length) % photos.length) ? <div /> : undefined) }}
      carousel={{ preload: 1, finite: photos.length <= 1 }}
      controller={{ closeOnPullDown: true, closeOnBackdropClick: true }}
      zoom={{ maxZoomPixelRatio: 3, doubleClickMaxStops: 2, scrollToZoom: true }}
      counter={{ container: { style: { top: "unset", bottom: 0 } } }}
      toolbar={{ buttons: [setMainButton, "zoom", "close"].filter(Boolean) as React.ReactNode[] }}
      labels={{ Close: "Cerrar", Next: "Siguiente", Previous: "Anterior", "Zoom in": "Acercar", "Zoom out": "Alejar" }}
      styles={{ container: { backgroundColor: "#000" } }}
    />
  )
}
