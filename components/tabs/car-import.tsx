"use client"

import { useState, useEffect, useRef } from "react"
import { Plus, Search, Filter, Trash2, Edit, ChevronDown, ChevronUp, Image as ImageIcon, Loader2, LayoutGrid, List, Mail, MailOpen, MessageSquare } from "lucide-react"
import { AddCarModal } from "@/components/modals/add-car-modal"
import { Button } from "@/components/ui/button"
import { CarCard } from "@/components/cards/car-card"
import { ShareCarModal } from "@/components/modals/share-car-modal"
import { SellerContactModal } from "@/components/modals/seller-contact-modal"
import { ConversationsModal } from "@/components/modals/conversations-modal"
import { ProposalsModal } from "@/components/modals/proposals-modal"
import { supabase } from "@/lib/supabase"
import { useAuth } from "@/components/auth-provider"
import { toast } from "sonner"
import { OPEN_CAR_EVENT, type OpenCarDetail } from "@/components/command-palette"
import { describeDuplicates, findDuplicateImportedCars } from "@/lib/duplicates"

interface Car {
  id: string
  user_id?: string
  shared_with?: string[]
  brand: string
  model: string
  year: number
  price: number
  currency: string
  mileage: number
  cv: number
  photo?: string
  image_url?: string
  images?: string[]
  tags: string[]
  origin?: string
  totalExpenses?: number
  url?: string
  itv_link?: string
  steering?: string
  expenses?: any[]
  vehicleType?: string
  contacted?: boolean
  seller_sold_at?: string | null
  /** Propuestas a clientes de este coche y lo que han contestado */
  proposals?: any[]
}

interface CarImportProps {
  role?: string | null
  /** La pestaña está visible: solo entonces se cargan datos y se escucha en tiempo real */
  isActive?: boolean
}

// El borrado de coches «vendidos por el vendedor» es un DELETE: basta una vez por sesión, no en cada carga
let purgedThisSession = false

// Datos que se consideran frescos al volver a la pestaña
const STALE_MS = 60_000

// Fila de la BD → coche de la lista (las propuestas se conservan aparte)
function formatCar(car: any, proposals: any[]): Car {
  return {
    ...car, // Pasar todos los campos de la BD (snake_case) para que AddCarModal los pueda leer
    id: car.id,
    user_id: car.user_id,
    shared_with: car.shared_with || [],
    brand: car.brand,
    model: car.model,
    year: car.year,
    price: Number(car.price),
    currency: "EUR",
    mileage: Number(car.mileage || 0),
    cv: Number(car.cv || 0),
    photo: car.image_url,
    image_url: car.image_url,
    // Priorizar el array de imágenes real, si no existe, usar image_url
    images: car.images && car.images.length > 0 ? car.images : (car.image_url ? [car.image_url] : []),
    tags: car.tags || [],
    origin: car.origin || "",
    totalExpenses: Number(car.total_cost) - Number(car.price),
    url: car.url || "",
    itv_link: car.itv_link || "",
    steering: car.steering,
    // Asegurar que expenses se pasa
    expenses: car.expenses || [],
    contacted: !!car.contacted,
    proposals,
  }
}

// Propuestas por coche. El hilo (jsonb) no se descarga: la tarjeta solo necesita saber quién habló el último
async function fetchProposalsByCar(): Promise<Map<string, any[]>> {
  let rows: any[] | null = null
  const light = await supabase
    .from('client_proposals')
    .select('id, imported_car_id, reaction, is_favorite, client_comment, last_from:thread->-1->>from, customers(name)')
  if (!light.error) {
    rows = (light.data ?? []).map((p: any) => {
      const { last_from, ...rest } = p
      // Hilo «resumido» con solo el último mensaje: es lo que mira la tarjeta del coche
      return { ...rest, thread: last_from ? [{ from: last_from }] : [] }
    })
  } else {
    // Si la API no acepta el índice negativo, se vuelve a la consulta de siempre (o no hay tabla)
    const full = await supabase
      .from('client_proposals')
      .select('id, imported_car_id, reaction, is_favorite, client_comment, thread, customers(name)')
    rows = full.data
  }
  const proposalsByCar = new Map<string, any[]>()
  for (const p of rows ?? []) {
    const list = proposalsByCar.get(p.imported_car_id) ?? []
    list.push(p)
    proposalsByCar.set(p.imported_car_id, list)
  }
  return proposalsByCar
}

export function CarImport({ role, isActive = true }: CarImportProps) {
  const { user, isGodMode } = useAuth()
  const [cars, setCars] = useState<Car[]>([])
  const [loading, setLoading] = useState(true)
  const [viewMode, setViewMode] = useState<'grid' | 'table' | 'gallery'>('grid')
  const [editingCar, setEditingCar] = useState<Car | null>(null)
  // Share State
  const [isShareModalOpen, setIsShareModalOpen] = useState(false)
  const [carToShare, setCarToShare] = useState<any>(null)

  const handleShareClick = (car: any) => {
    setCarToShare(car)
    setIsShareModalOpen(true)
  }
  // Escribir al vendedor / conversaciones
  const [sellerCar, setSellerCar] = useState<Car | null>(null)
  const [sellerConversationId, setSellerConversationId] = useState<string | undefined>(undefined)
  const [isSellerOpen, setIsSellerOpen] = useState(false)
  const [isConversationsOpen, setIsConversationsOpen] = useState(false)
  const [proposeCar, setProposeCar] = useState<Car | null>(null)
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [searchTerm, setSearchTerm] = useState("")
  const [sortBy, setSortBy] = useState("date")

  // Última carga (usuario + modo dios + hora) para no repetirla al volver a la pestaña
  const lastFetchRef = useRef<{ key: string; at: number } | null>(null)

  // Cargar datos desde Supabase: solo con la pestaña visible y si lo que hay es viejo (> 60 s)
  useEffect(() => {
    if (!user?.id || !isActive) return
    const key = `${user.id}|${isGodMode}`
    const last = lastFetchRef.current
    if (last && last.key === key && Date.now() - last.at < STALE_MS) return
    // Con datos ya en pantalla se recarga en segundo plano (sin spinner)
    fetchCars({ background: !!last && last.key === key })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, isGodMode, isActive])

  // Tiempo real: se aplica el cambio recibido a la lista (sin volver a descargarla), agrupando ~1 s
  useEffect(() => {
    if (!user?.id || !isActive) return
    const userId = user.id
    const visible = (row: any) =>
      isGodMode || row.user_id === userId || (Array.isArray(row.shared_with) && row.shared_with.includes(userId))

    let queue: any[] = []
    let timer: ReturnType<typeof setTimeout> | null = null
    const flush = () => {
      timer = null
      const batch = queue
      queue = []
      if (batch.length === 0) return
      setCars(prev => {
        let next = prev
        for (const payload of batch) {
          if (payload.eventType === 'DELETE') {
            const id = payload.old?.id
            if (id) next = next.filter(c => c.id !== id)
            continue
          }
          const row = payload.new
          if (!row?.id) continue
          const existing = next.find(c => c.id === row.id)
          if (!visible(row)) {
            if (existing) next = next.filter(c => c.id !== row.id)
            continue
          }
          if (existing) {
            // Se mezcla con lo que ya había por si el aviso no trae alguna columna grande
            const merged = formatCar({ ...existing, ...row }, existing.proposals ?? [])
            next = next.map(c => (c.id === row.id ? merged : c))
          } else {
            // Nuevo: arriba del todo, como en la carga (ordenada por fecha de creación)
            next = [formatCar(row, []), ...next]
          }
        }
        return next
      })
    }

    // Nombre único por montaje: dos pestañas/montajes no comparten (ni cierran) el mismo canal
    const channel = supabase
      .channel(`imported_cars_user_changes_${crypto.randomUUID()}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'imported_cars' },
        (payload: any) => {
          queue.push(payload)
          if (!timer) timer = setTimeout(flush, 1000)
        }
      )
      .subscribe()

    return () => {
      if (timer) clearTimeout(timer)
      flush()
      supabase.removeChannel(channel)
    }
  }, [user?.id, isGodMode, isActive])

  // Abrir un coche concreto desde la búsqueda global (Ctrl+K). Si la lista aún no ha cargado, se abre al llegar
  const pendingOpenRef = useRef<string | null>(null)
  useEffect(() => {
    const id = pendingOpenRef.current
    if (!id) return
    const car = cars.find(c => c.id === id)
    if (!car) return
    pendingOpenRef.current = null
    handleEdit(car)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cars])
  useEffect(() => {
    const onOpenCar = (event: Event) => {
      const { table, id } = (event as CustomEvent<OpenCarDetail>).detail
      if (table !== "imported_cars") return
      const car = cars.find(c => c.id === id)
      if (car) { pendingOpenRef.current = null; handleEdit(car) } else pendingOpenRef.current = id
    }
    window.addEventListener(OPEN_CAR_EVENT, onOpenCar)
    return () => window.removeEventListener(OPEN_CAR_EVENT, onOpenCar)
  }, [cars])

  const fetchCars = async ({ background = false }: { background?: boolean } = {}) => {
    if (!user?.id) return
    lastFetchRef.current = { key: `${user.id}|${isGodMode}`, at: Date.now() }
    try {
      // Spinner solo en la primera carga; las recargas en segundo plano no parpadean
      if (!background) setLoading(true)

      // Coches marcados "vendido por el vendedor" hace más de 30 días: se borran (la conversación se queda).
      // Si aún no se ha ejecutado supabase/2026-10_conversaciones_vendedor.sql la función no existe: se ignora.
      if (!purgedThisSession) {
        purgedThisSession = true
        await supabase.rpc('purge_seller_sold_cars').then(() => undefined, () => undefined)
      }

      // Coches y propuestas a la vez
      const [{ data, error }, proposalsByCar] = await Promise.all([
        supabase
          .from('imported_cars')
          .select('*')
          .order('created_at', { ascending: false }),
        fetchProposalsByCar(),
      ])

      if (error) throw error

      // Filter cars: show only user's cars OR cars shared with user (unless God Mode is active)
      const filteredData = isGodMode ? (data ?? []) : (data ?? []).filter((car: any) =>
        car.user_id === user?.id ||
        (car.shared_with && car.shared_with.includes(user?.id))
      )

      setCars(filteredData.map((car: any) => formatCar(car, proposalsByCar.get(car.id) ?? [])))
    } catch (error) {
      console.error("Error fetching imported cars:", error)
      toast.error("Error al cargar coches importados")
      // Se permite reintentar al volver a la pestaña
      lastFetchRef.current = null
    } finally {
      setLoading(false)
    }
  }

  // Recarga explícita tras una acción del usuario (sin spinner)
  const refreshCars = () => fetchCars({ background: true })

  const addCar = async (newCar: any): Promise<boolean> => {
    if (!user) {
      toast.error("Tu sesión ha caducado. Por favor, recarga la página e inténtalo de nuevo.");
      return false;
    }

    try {
      // Datos completos del coche
      const baseCarData = {
        // Básicos
        brand: newCar.brand,
        model: newCar.model,
        year: newCar.year,
        month: newCar.month,
        vehicle_type: newCar.vehicleType,

        // Ubicación y origen
        url: newCar.url || null,
        location: newCar.location || null,
        origin: newCar.origin || null,
        platform: newCar.platform || null,

        // Apariencia
        color: newCar.color || null,
        doors: newCar.doors || null,

        // Especificaciones técnicas
        price: Number(newCar.price),
        mileage: newCar.mileage,
        cv: newCar.cv,
        motor_type: newCar.motorType || null,
        displacement: newCar.displacement || null,
        co2: newCar.co2 || null,
        fuel_type: newCar.fuelType || null,
        transmission: newCar.transmission || null,
        traction: newCar.traction || null,
        steering: newCar.steering,

        // ITV/Inspección
        inspection_name: newCar.inspectionName || null,
        inspection_status: newCar.inspectionStatus || null,
        inspection_expiry: newCar.inspectionExpiry || null,
        itv_link: newCar.itv_link || null,

        // Costes
        transfer_cost: newCar.transferCost ? Number(newCar.transferCost) : null,
        total_cost: Number(newCar.finalPrice) || (Number(newCar.price) + Number(newCar.totalExpenses || 0)),
        expenses: newCar.expenses || null,

        // Desglose de costes (mapeo desde expenses)
        import_tax: newCar.expenses?.find((e: any) => e.type === 'Impuestos Aduana' || e.type === 'IVA' || e.type === 'Aranceles')?.amount || 0,
        shipping_cost: newCar.expenses?.find((e: any) => e.type === 'Transporte' || e.type === 'Grúa')?.amount || 0,
        registration_tax: newCar.expenses?.find((e: any) => e.type === 'Matriculación' || e.type === 'Impuesto Matriculación')?.amount || 0,
        other_costs: newCar.expenses?.reduce((sum: number, e: any) => {
          const mainTypes = ['Impuestos Aduana', 'IVA', 'Aranceles', 'Transporte', 'Grúa', 'Matriculación', 'Impuesto Matriculación'];
          if (!mainTypes.includes(e.type)) {
            return sum + (Number(e.amount) || 0);
          }
          return sum;
        }, 0) || 0,

        // Multimedia y notas
        image_url: newCar.images && newCar.images.length > 0 ? newCar.images[0] : null,
        images: newCar.images || [],
        defects: newCar.defects || null,
        notes: newCar.notes || null,
        tags: newCar.tags || [],
        equipment: newCar.equipment || [],
        contacted: editingCar ? !!editingCar.contacted : false
      }

      if (editingCar) {
        // Actualizar (SIN user_id, no se puede cambiar el propietario)
        const { error } = await supabase
          .from('imported_cars')
          .update(baseCarData)
          .eq('id', editingCar.id)

        if (error) throw error
        toast.success("Coche actualizado")

        await supabase.from('activity_logs').insert({
          user_id: user.id,
          action: 'UPDATE_CAR',
          details: `Actualizado coche: ${newCar.brand} ${newCar.model}`
        })

        // Notificar a usuarios con quienes está compartido
        if (editingCar.shared_with && editingCar.shared_with.length > 0) {
          // Obtener datos del propietario
          const { data: ownerData } = await supabase
            .from('profiles')
            .select('first_name, last_name, email')
            .eq('id', user.id)
            .single()

          const ownerName = ownerData?.first_name && ownerData?.last_name
            ? `${ownerData.first_name} ${ownerData.last_name}`
            : ownerData?.email || 'Alguien'

          // Crear notificación para cada usuario compartido
          const notifications = editingCar.shared_with.map((userId: string) => ({
            user_id: userId,
            type: 'car_updated',
            title: 'Coche compartido modificado',
            message: `El coche compartido por ${ownerName} ha sido modificado`,
            link: '/car-import',
            metadata: {
              car_id: editingCar.id,
              car_name: `${newCar.brand} ${newCar.model} (${newCar.year})`,
              updated_by: user.id,
              owner_name: ownerName
            }
          }))

          await supabase.from('notifications').insert(notifications)
        }
      } else {
        // Avisar si el coche ya está guardado (mismo anuncio o mismos datos)
        const duplicates = await findDuplicateImportedCars({
          url: newCar.url, brand: newCar.brand, model: newCar.model, year: Number(newCar.year), mileage: Number(newCar.mileage),
        })
        if (duplicates.length > 0 && !window.confirm(`${describeDuplicates(duplicates)}

¿Guardarlo de todas formas?`)) {
          return false
        }

        // Crear (CON user_id)
        const { error } = await supabase
          .from('imported_cars')
          .insert({
            ...baseCarData,
            user_id: user.id // Solo al crear
          })

        if (error) throw error
        toast.success("Coche añadido")

        await supabase.from('activity_logs').insert({
          user_id: user.id,
          action: 'ADD_CAR',
          details: `Añadido coche: ${newCar.brand} ${newCar.model} (${newCar.year})`
        })
      }

      setIsModalOpen(false)
      setEditingCar(null)
      // Una sola recarga (en segundo plano): trae también las propuestas
      refreshCars()
      return true
    } catch (error: any) {
      toast.error("Error al guardar coche: " + error.message)
      return false
    }
  }

  const deleteCar = async (id: string) => {
    // Eliminado confirmación nativa a petición del usuario
    try {
      const carToDelete = cars.find(c => c.id === id)

      // Eliminar imágenes del storage de Supabase
      if (carToDelete && carToDelete.images && carToDelete.images.length > 0) {
        const imagePaths = carToDelete.images.map(imageUrl => {
          // Extraer el path de la URL de Supabase
          // Formato: https://[project].supabase.co/storage/v1/object/public/car-images/[path]
          const urlParts = imageUrl.split('/car-images/')
          return urlParts.length > 1 ? urlParts[1] : null
        }).filter(Boolean) as string[]

        if (imagePaths.length > 0) {
          const { error: storageError } = await supabase.storage
            .from('car-images')
            .remove(imagePaths)

          if (storageError) {
            console.error('Error deleting images from storage:', storageError)
            // No lanzar error, continuar con eliminación del coche
          }
        }
      }

      const { error } = await supabase
        .from('imported_cars')
        .delete()
        .eq('id', id)

      if (error) throw error
      toast.success("Coche eliminado correctamente")

      if (user && carToDelete) {
        await supabase.from('activity_logs').insert({
          user_id: user.id,
          action: 'DELETE_CAR',
          details: `Eliminado coche: ${carToDelete.brand} ${carToDelete.model}`
        })
      }

      // Se quita de la lista directamente, sin volver a descargarla
      setCars(prev => prev.filter(c => c.id !== id))
    } catch (error) {
      toast.error("Error al eliminar coche")
    }
  }

  const toggleContacted = async (carId: string, currentStatus: boolean) => {
    try {
      const newStatus = !currentStatus
      const { error } = await supabase
        .from('imported_cars')
        .update({ contacted: newStatus })
        .eq('id', carId)

      if (error) throw error

      setCars(prevCars => prevCars.map(c => c.id === carId ? { ...c, contacted: newStatus } : c))
      toast.success(newStatus ? "Marcado como contactado" : "Marcado como no contactado")
    } catch (error: any) {
      console.error("Error toggling contacted status:", error)
      toast.error("Error al actualizar estado de contacto")
    }
  }

  const toggleSellerSold = async (car: Car) => {
    const next = car.seller_sold_at ? null : new Date().toISOString()
    const { error } = await supabase.from('imported_cars').update({ seller_sold_at: next }).eq('id', car.id)
    if (error) {
      console.error("Error marking seller sold:", error)
      toast.error(/seller_sold_at/.test(error.message)
        ? "Falta ejecutar supabase/2026-10_conversaciones_vendedor.sql en Supabase"
        : "No se pudo actualizar el coche")
      return
    }
    setCars(prev => prev.map(c => c.id === car.id ? { ...c, seller_sold_at: next } : c))
    toast.success(next
      ? "Marcado como vendido por el vendedor. Los datos del coche se borrarán en 30 días; la conversación se conserva."
      : "Desmarcado: el coche ya no se borrará")
  }

  const openSeller = (car: Car | null, conversationId?: string) => {
    setSellerCar(car)
    setSellerConversationId(conversationId)
    setIsSellerOpen(true)
  }

  const markContactedAfterSend = (carId: string) => {
    const car = cars.find(c => c.id === carId)
    if (car && !car.contacted) toggleContacted(carId, false)
  }

  const handleEdit = (car: Car) => {
    setEditingCar(car)
    setIsModalOpen(true)
  }

  const handleCloseModal = () => {
    setIsModalOpen(false)
    setEditingCar(null)
  }

  // Filtrar y buscar
  const filteredCars = cars.filter((car) => {
    return (
      car.brand.toLowerCase().includes(searchTerm.toLowerCase()) ||
      car.model.toLowerCase().includes(searchTerm.toLowerCase())
    )
  })

  // Ordenar
  const sortedCars = [...filteredCars].sort((a, b) => {
    switch (sortBy) {
      case "price":
        return a.price - b.price
      case "mileage":
        return a.mileage - b.mileage
      default:
        return 0
    }
  })

  if (loading) {
    return <div className="flex justify-center p-12"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
  }

  return (
    <div className="space-y-6 animate-in">
      {/* Header */}
      <div className="flex justify-between items-center mb-6">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight">Importación de Coches</h2>
          <p className="text-muted-foreground">Gestiona y calcula costes de importación</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setIsConversationsOpen(true)}>
            <MessageSquare className="w-4 h-4 mr-2" />
            Conversaciones
          </Button>
          {role !== 'usuario' && (
            <Button onClick={() => setIsModalOpen(true)}>
              <Plus className="w-4 h-4 mr-2" />
              Añadir Coche
            </Button>
          )}
        </div>
      </div>

      {/* Búsqueda y Filtros */}
      <div className="flex flex-col gap-4 bg-card border border-border rounded-lg p-4">
        <input
          type="text"
          placeholder="Buscar por marca o modelo..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="w-full px-4 py-2 rounded-lg bg-background border border-border focus:outline-none focus:ring-2 focus:ring-primary/50"
        />

        <div className="flex gap-2 items-center">
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
            className="px-3 py-2 rounded-lg bg-background border border-border text-sm focus:outline-none focus:ring-2 focus:ring-primary/50"
          >
            <option value="date">Más reciente</option>
            <option value="price">Precio menor</option>
            <option value="mileage">Menor km</option>
          </select>

          <div className="flex bg-muted rounded-lg p-1 ml-auto gap-1">
            <button
              onClick={() => setViewMode('grid')}
              className={`p-2 rounded-md transition-all ${viewMode === 'grid' ? 'bg-background shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
              title="Vista Cuadrícula"
            >
              <LayoutGrid className="w-4 h-4" />
            </button>
            <button
              onClick={() => setViewMode('table')}
              className={`p-2 rounded-md transition-all ${viewMode === 'table' ? 'bg-background shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
              title="Vista Tabla"
            >
              <List className="w-4 h-4" />
            </button>
            <button
              onClick={() => setViewMode('gallery')}
              className={`p-2 rounded-md transition-all ${viewMode === 'gallery' ? 'bg-background shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
              title="Vista Galería"
            >
              <ImageIcon className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Lista de Coches */}
      {sortedCars.length === 0 ? (
        <div className="bg-card border border-border rounded-lg p-12 text-center">
          <p className="text-muted-foreground mb-4">No hay coches registrados aún</p>
          <button onClick={() => setIsModalOpen(true)} className="text-primary hover:underline font-medium">
            Añade tu primer coche
          </button>
        </div>
      ) : (
        <>
          {viewMode === 'grid' && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {sortedCars.map((car) => (
                <CarCard
                  key={car.id}
                  car={car}
                  onDelete={() => deleteCar(car.id)}
                  onEdit={() => handleEdit(car)}
                  onShare={() => handleShareClick(car)}
                  currentUserId={user?.id}
                  isGodMode={isGodMode}
                  onToggleContacted={(carId, currentStatus) => toggleContacted(carId, currentStatus)}
                  onWriteSeller={() => openSeller(car)}
                  onToggleSellerSold={() => toggleSellerSold(car)}
                  onPropose={() => setProposeCar(car)}
                />
              ))}
            </div>
          )}

          {viewMode === 'table' && (
            <div className="rounded-lg border border-border bg-card overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-muted/50 text-muted-foreground font-medium border-b border-border">
                    <tr>
                      <th className="p-4">Coche</th>
                      <th className="p-4">Precio</th>
                      <th className="p-4">Km</th>
                      <th className="p-4">Año</th>
                      <th className="p-4">Ubicación</th>
                      <th className="p-4 text-center">Contactado</th>
                      <th className="p-4 text-right">Acciones</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {sortedCars.map(car => (
                      <tr key={car.id} className={`hover:bg-muted/50 transition-colors ${car.contacted ? 'bg-emerald-500/5 hover:bg-emerald-500/10' : ''}`}>
                        <td className="p-4">
                          <div className="flex items-center gap-3">
                            <div className="w-12 h-12 rounded-md bg-muted overflow-hidden relative flex-shrink-0">
                              {car.image_url ? (
                                <img src={car.image_url} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center text-muted-foreground">
                                  <ImageIcon className="w-5 h-5" />
                                </div>
                              )}
                            </div>
                            <div>
                              <div className="font-medium text-foreground">{car.brand} {car.model}</div>
                              <div className="text-xs text-muted-foreground">{car.vehicleType}</div>
                            </div>
                          </div>
                        </td>
                        <td className="p-4 font-medium">{car.price.toLocaleString()} {car.currency}</td>
                        <td className="p-4">{car.mileage.toLocaleString()} km</td>
                        <td className="p-4">{car.year}</td>
                        <td className="p-4 text-muted-foreground">{car.origin || "-"}</td>
                        <td className="p-4 text-center">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleContacted(car.id, !!car.contacted);
                            }}
                            className={`p-2 rounded-full transition-colors ${
                              car.contacted
                                ? "text-emerald-500 hover:bg-emerald-500/10"
                                : "text-muted-foreground hover:bg-muted"
                            }`}
                            title={car.contacted ? "Contactado (Click para desmarcar)" : "Marcar como contactado"}
                          >
                            {car.contacted ? <MailOpen className="w-4 h-4" /> : <Mail className="w-4 h-4" />}
                          </button>
                        </td>
                        <td className="p-4 text-right">
                          <div className="flex justify-end gap-1">
                            <Button variant="ghost" size="icon" onClick={() => handleEdit(car)}>
                              <Edit className="w-4 h-4" />
                            </Button>
                            <Button variant="ghost" size="icon" className="text-destructive hover:text-destructive hover:bg-destructive/10" onClick={() => deleteCar(car.id)}>
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {viewMode === 'gallery' && (
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
              {sortedCars.map(car => (
                <div key={car.id} className="group relative aspect-square bg-muted rounded-lg overflow-hidden cursor-pointer shadow-sm hover:shadow-md transition-all" onClick={() => handleEdit(car)}>
                  {car.image_url ? (
                    <img src={car.image_url} alt={car.model} loading="lazy" decoding="async" className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-110" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-muted-foreground bg-muted">
                      <ImageIcon className="w-10 h-10 opacity-50" />
                    </div>
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 flex flex-col justify-end p-4">
                    <p className="text-white font-bold truncate text-sm">{car.brand} {car.model}</p>
                    <div className="flex justify-between items-center mt-1">
                      <p className="text-white/90 text-xs font-medium">{car.price.toLocaleString()} {car.currency}</p>
                      <span className="text-[10px] bg-white/20 text-white px-1.5 py-0.5 rounded backdrop-blur-sm">{car.year}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {/* Modal */}
      <AddCarModal
        key={editingCar ? editingCar.id : `new-${Date.now()}`}
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false)
          setEditingCar(null)
        }}
        onSubmit={addCar}
        initialData={editingCar}
      />

      <SellerContactModal
        isOpen={isSellerOpen}
        onClose={() => setIsSellerOpen(false)}
        car={sellerCar ?? undefined}
        conversationId={sellerConversationId}
        onSent={markContactedAfterSend}
      />

      {proposeCar && (
        <ProposalsModal
          isOpen
          onClose={() => setProposeCar(null)}
          car={proposeCar}
          onSaved={refreshCars}
        />
      )}

      <ConversationsModal
        isOpen={isConversationsOpen}
        onClose={() => setIsConversationsOpen(false)}
        onOpen={(conversation) => {
          setIsConversationsOpen(false)
          const car = conversation.car_id ? cars.find(c => c.id === conversation.car_id) ?? null : null
          openSeller(car, car ? undefined : conversation.id)
        }}
      />

      {carToShare && (
        <ShareCarModal
          isOpen={isShareModalOpen}
          onClose={() => {
            setIsShareModalOpen(false)
            setCarToShare(null)
          }}
          carId={carToShare.id}
          currentSharedWith={carToShare.shared_with || []}
          onShare={refreshCars}
        />
      )}
    </div>
  )
}
