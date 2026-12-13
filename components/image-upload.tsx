"use client"

import type React from "react"

import { useState } from "react"
import { Upload, X, ImageIcon } from "lucide-react"
import { supabase } from "@/lib/supabase"
import { toast } from "sonner"
import { compressForUpload } from "@/lib/image-compression"

interface ImageUploadProps {
  images: string[]
  onImagesChange: (images: string[]) => void
  maxImages?: number
}

export function ImageUpload({ images, onImagesChange, maxImages = 10 }: ImageUploadProps) {
  const [isDragging, setIsDragging] = useState(false)

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(true)
  }

  const handleDragLeave = () => {
    setIsDragging(false)
  }

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
    const files = Array.from(e.dataTransfer.files)
    handleFiles(files)
  }

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    handleFiles(files)
  }



  const handleFiles = async (files: File[]) => {
    const imageFiles = files.filter((file) => file.type.startsWith("image/"))
    if (imageFiles.length === 0) return

    const toastId = toast.loading("Subiendo imágenes...")

    try {
      const uploadPromises = imageFiles.map(async (original) => {
        // Las fotos del móvil (3–5 MB) se reducen a ~1600 px en WebP antes de subir: menos espera y menos Storage
        const file = await compressForUpload(original)
        const fileExt = file.name.split('.').pop()
        const fileName = `${Date.now()}-${Math.random().toString(36).substring(2)}.${fileExt}`

        const { error } = await supabase.storage
          .from('car-images')
          .upload(fileName, file, { contentType: file.type || undefined })

        if (error) throw error

        const { data } = supabase.storage
          .from('car-images')
          .getPublicUrl(fileName)

        return data.publicUrl
      })

      const uploadedUrls = await Promise.all(uploadPromises)

      // Calcular slots disponibles
      const availableSlots = maxImages - images.length
      const imagesToAdd = uploadedUrls.slice(0, availableSlots)

      if (imagesToAdd.length > 0) {
        onImagesChange([...images, ...imagesToAdd])
        toast.success(`Se han subido ${imagesToAdd.length} imágenes`)
      }
    } catch (error) {
      console.error("Error uploading images:", error)
      toast.error("Error al subir imágenes. Asegúrate de que el bucket 'car-images' existe y es público.")
    } finally {
      toast.dismiss(toastId)
    }
  }

  const removeImage = (index: number) => {
    onImagesChange(images.filter((_, i) => i !== index))
  }

  return (
    <div className="space-y-4">
      {/* Drag & Drop Area */}
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`border-2 border-dashed rounded-lg p-6 text-center transition-colors cursor-pointer ${isDragging ? "border-primary bg-primary/10" : "border-border bg-background hover:border-primary/50"
          }`}
      >
        <input
          type="file"
          multiple
          accept="image/*"
          onChange={handleFileChange}
          className="hidden"
          id="image-input"
          disabled={images.length >= maxImages}
        />
        <label htmlFor="image-input" className="cursor-pointer">
          <div className="flex flex-col items-center gap-2">
            <Upload className="w-8 h-8 text-primary" />
            <div className="text-sm">
              <p className="font-medium">Arrastra fotos aquí o haz clic para seleccionar</p>
              <p className="text-xs text-muted-foreground mt-1">
                {images.length}/{maxImages} fotos
              </p>
            </div>
          </div>
        </label>
      </div>

      {/* Gallery Preview */}
      {images.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-medium">Fotos añadidas ({images.length})</p>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {images.map((image, index) => (
              <div
                key={index}
                className="relative group rounded-lg overflow-hidden border border-border hover:border-primary/50 transition-colors bg-black/5"
              >
                <div className="aspect-video w-full relative">
                  <img
                    src={image || "/placeholder.svg"}
                    alt={`Foto ${index + 1}`}
                    loading="lazy"
                    decoding="async"
                    className="absolute inset-0 w-full h-full object-contain"
                  />
                </div>
                <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => window.open(image, '_blank')}
                    className="p-2 bg-primary/90 text-white rounded-lg hover:bg-primary transition-colors"
                    title="Ver grande"
                  >
                    <ImageIcon className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => removeImage(index)}
                    className="p-2 bg-destructive/90 text-white rounded-lg hover:bg-destructive transition-colors"
                    title="Eliminar foto"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                {index === 0 && (
                  <div className="absolute top-1 left-1 bg-primary/90 text-primary-foreground px-2 py-1 rounded text-xs font-medium flex items-center gap-1">
                    <ImageIcon className="w-3 h-3" />
                    Principal
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
