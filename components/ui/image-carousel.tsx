"use client"

import { useState, useCallback, useEffect } from 'react'
import useEmblaCarousel from 'embla-carousel-react'
import Zoom from 'react-medium-image-zoom'
import 'react-medium-image-zoom/dist/styles.css'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'

interface ImageCarouselProps {
    images: string[]
    alt?: string
    /** cover (por defecto) recorta para llenar el hueco; contain enseña la foto entera (galerías) */
    fit?: "cover" | "contain"
}

export function ImageCarousel({ images, alt = "Car image", fit = "cover" }: ImageCarouselProps) {
    const fitClass = fit === "contain" ? "object-contain" : "object-cover"
    const [emblaRef, emblaApi] = useEmblaCarousel({ loop: true })
    const [selectedIndex, setSelectedIndex] = useState(0)
    // Fotos ya pedidas: al principio solo la primera y la siguiente; las vistas se quedan (no se vuelven a bajar)
    const [loaded, setLoaded] = useState<Set<number>>(() => new Set([0, 1]))

    const scrollPrev = useCallback((e: React.MouseEvent) => {
        e.stopPropagation() // Evitar abrir el editor
        if (emblaApi) emblaApi.scrollPrev()
    }, [emblaApi])

    const scrollNext = useCallback((e: React.MouseEvent) => {
        e.stopPropagation() // Evitar abrir el editor
        if (emblaApi) emblaApi.scrollNext()
    }, [emblaApi])

    const onSelect = useCallback(() => {
        if (!emblaApi) return
        const i = emblaApi.selectedScrollSnap()
        setSelectedIndex(i)
        // La que se ve, la siguiente y la anterior (con loop, hacia atrás desde la primera sale la última)
        const n = emblaApi.scrollSnapList().length
        setLoaded(prev => {
            const want = [i, (i + 1) % n, (i - 1 + n) % n]
            if (want.every(x => prev.has(x))) return prev
            const next = new Set(prev)
            want.forEach(x => next.add(x))
            return next
        })
    }, [emblaApi])

    useEffect(() => {
        if (!emblaApi) return
        onSelect()
        emblaApi.on('select', onSelect)
        return () => {
            emblaApi.off('select', onSelect)
        }
    }, [emblaApi, onSelect])

    // Manejar click en la imagen para evitar propagación al card
    const handleImageClick = (e: React.MouseEvent) => {
        e.stopPropagation()
    }

    if (!images || images.length === 0) {
        return (
            <div className="w-full h-full bg-muted flex items-center justify-center">
                <p className="text-muted-foreground text-sm">Sin imagen</p>
            </div>
        )
    }

    if (images.length === 1) {
        return (
            <div className="relative w-full h-full overflow-hidden bg-muted" onClick={handleImageClick}>
                <Zoom>
                    <img
                        src={images[0]}
                        alt={alt}
                        loading="lazy"
                        decoding="async"
                        className={`w-full h-full ${fitClass}`}
                    />
                </Zoom>
            </div>
        )
    }

    return (
        <div className="relative w-full h-full group z-0" onClick={handleImageClick}>
            <div className="overflow-hidden w-full h-full rounded-lg" ref={emblaRef}>
                <div className="flex w-full h-full">
                    {images.map((image, index) => (
                        <div key={index} className="flex-[0_0_100%] min-w-0 w-full h-full relative">
                            <div className="w-full h-full">
                                {/* Solo se pinta la foto si toca (vista o al lado): antes cada tarjeta bajaba todas sus fotos */}
                                {loaded.has(index) ? (
                                    <Zoom>
                                        <img
                                            src={image}
                                            alt={`${alt} ${index + 1}`}
                                            loading="lazy"
                                            decoding="async"
                                            className={`w-full h-full ${fitClass} block rounded-lg`}
                                            style={{ width: '100%', height: '100%' }}
                                        />
                                    </Zoom>
                                ) : (
                                    <div className="w-full h-full bg-muted rounded-lg" />
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            </div>

            {/* Navigation Buttons - Solo visibles en hover */}
            <Button
                variant="ghost"
                size="icon"
                className="absolute left-2 top-1/2 -translate-y-1/2 bg-black/50 hover:bg-black/70 text-white rounded-full opacity-0 group-hover:opacity-100 transition-opacity z-10 h-8 w-8"
                onClick={scrollPrev}
            >
                <ChevronLeft className="w-4 h-4" />
            </Button>
            <Button
                variant="ghost"
                size="icon"
                className="absolute right-2 top-1/2 -translate-y-1/2 bg-black/50 hover:bg-black/70 text-white rounded-full opacity-0 group-hover:opacity-100 transition-opacity z-10 h-8 w-8"
                onClick={scrollNext}
            >
                <ChevronRight className="w-4 h-4" />
            </Button>

            {/* Dots Indicator */}
            <div className="absolute bottom-2 left-1/2 -translate-x-1/2 flex gap-1 z-10">
                {images.map((_, index) => (
                    <button
                        key={index}
                        className={`w-1.5 h-1.5 rounded-full transition-all shadow-sm ${index === selectedIndex
                            ? 'bg-white w-3'
                            : 'bg-white/50 hover:bg-white/80'
                            }`}
                        onClick={(e) => {
                            e.stopPropagation()
                            emblaApi?.scrollTo(index)
                        }}
                    />
                ))}
            </div>

            {/* Image Counter */}
            <div className="absolute top-2 left-2 bg-black/50 text-white px-2 py-0.5 rounded text-[10px] font-medium z-10 pointer-events-none">
                {selectedIndex + 1}/{images.length}
            </div>
        </div>
    )
}
