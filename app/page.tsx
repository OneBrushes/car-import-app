"use client"

import { useState, useEffect, useRef, type ComponentType } from "react"
import { useRouter } from "next/navigation"
import { motion, AnimatePresence } from "framer-motion"
import dynamic from "next/dynamic"
import { Navigation } from "@/components/navigation"
import { OnlineUsers } from "@/components/online-users"
import { NotificationsCenter } from "@/components/notifications-center"
import { ThemeToggle } from "@/components/theme-toggle"
import { getNavGroups } from "@/components/navigation"
import { exportToExcel } from "@/lib/excel-export"
import { toast } from "sonner"
import { CommandPalette, CommandPaletteTrigger, OPEN_CAR_EVENT, type OpenCarDetail } from "@/components/command-palette"
import { ConnectionStatus } from "@/components/connection-status"
import { LiveCursors } from "@/components/live-cursors"
import { useAuth } from "@/components/auth-provider"
import { Loader2, LogOut, User as UserIcon, Shield, Menu, FileSpreadsheet, Download, Bell, BellOff, BellRing } from "lucide-react"
import { usePwa, IosInstallDialog, PushDialog, PushPrompt } from "@/components/pwa"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { cn } from "@/lib/utils"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { supabase } from "@/lib/supabase"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"

type TabType = "dashboard" | "import" | "spain" | "comparison" | "calculator" | "customers" | "fiscal" | "reminders" | "management" | "report" | "profitable" | "admin" | "checklist" | "donations" | "map" | "roadmap" | "expenses" | "blog" | "claude" | "requests"

// Cada pestaña va en su propio trozo de JS (se descarga al abrirla por primera vez), así la app
// arranca sin cargar el roadmap (@xyflow), Stripe, los informes, los gráficos… que nadie está mirando.
const tabMountListeners = new Set<(tab: TabType) => void>()

function TabLoading() {
  return (
    <div className="flex min-h-[40vh] items-center justify-center">
      <Loader2 className="h-6 w-6 animate-spin text-primary" />
    </div>
  )
}

function lazyTab<P extends object>(tab: TabType, load: () => Promise<ComponentType<P>>) {
  return dynamic<P>(async () => {
    const Component = await load()
    // Avisa cuando la pestaña ya está montada (sus efectos corren antes que este), para
    // reenviarle el "abrir coche" que llegó mientras se descargaba
    function MountedTab(props: P) {
      useEffect(() => { tabMountListeners.forEach(listener => listener(tab)) }, [])
      return <Component {...props} />
    }
    return MountedTab
  }, { ssr: false, loading: TabLoading })
}

const Dashboard = lazyTab("dashboard", () => import("@/components/dashboard").then(m => m.Dashboard))
const CarImport = lazyTab("import", () => import("@/components/tabs/car-import").then(m => m.CarImport))
const ClaudeCarsTab = lazyTab("claude", () => import("@/components/tabs/claude-cars").then(m => m.ClaudeCarsTab))
const CarsSpain = lazyTab("spain", () => import("@/components/tabs/cars-spain").then(m => m.CarsSpain))
const CarsMap = lazyTab("map", () => import("@/components/tabs/cars-map").then(m => m.CarsMap))
const ComparativeAnalysis = lazyTab("comparison", () => import("@/components/tabs/comparative-analysis").then(m => m.ComparativeAnalysis))
const ImportCalculator = lazyTab("calculator", () => import("@/components/tabs/import-calculator").then(m => m.ImportCalculator))
const RequestsTab = lazyTab("requests", () => import("@/components/tabs/requests-tab").then(m => m.RequestsTab))
const CustomersTab = lazyTab("customers", () => import("@/components/tabs/customers-tab").then(m => m.CustomersTab))
const FiscalSummary = lazyTab("fiscal", () => import("@/components/tabs/fiscal-summary").then(m => m.FiscalSummary))
const BlogTab = lazyTab("blog", () => import("@/components/tabs/blog-tab").then(m => m.BlogTab))
const RemindersTab = lazyTab("reminders", () => import("@/components/tabs/reminders-tab").then(m => m.RemindersTab))
const CarsManagement = lazyTab("management", () => import("@/components/tabs/cars-management").then(m => m.CarsManagement))
const ReportGenerator = lazyTab("report", () => import("@/components/tabs/report-generator").then(m => m.ReportGenerator))
const ProfitableCars = lazyTab("profitable", () => import("@/components/tabs/profitable-cars").then(m => m.ProfitableCars))
const ChecklistTab = lazyTab("checklist", () => import("@/components/tabs/checklist-tab").then(m => m.ChecklistTab))
const DonationsTab = lazyTab("donations", () => import("@/components/tabs/donations-tab").then(m => m.DonationsTab))
const CompanyRoadmap = lazyTab("roadmap", () => import("@/components/tabs/company-roadmap").then(m => m.CompanyRoadmap))
const GlobalExpenses = lazyTab("expenses", () => import("@/components/tabs/global-expenses").then(m => m.GlobalExpenses))
const AdminPanel = lazyTab("admin", () => import("@/components/tabs/admin-panel").then(m => m.AdminPanel))

// Pestaña que abre cada tabla con el evento "abrir coche"
const TAB_FOR_TABLE: Record<string, TabType> = { imported_cars: "import", inventory_cars: "management", spain_cars: "spain" }

export default function Home() {
  const [activeTab, setActiveTab] = useState<TabType>("dashboard")
  const [isDark, setIsDark] = useState(false)
  const [mounted, setMounted] = useState(false)
  const [donationsEnabled, setDonationsEnabled] = useState(false)
  // Solo la cuenta dueña ve "Guardados por Claude" (no depende del rol)
  const [isClaudeOwner, setIsClaudeOwner] = useState(false)
  const [cursorsVisible, setCursorsVisible] = useState(true)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const { user, loading, signOut, profile } = useAuth()
  // El rol y el avatar ya vienen en el perfil del contexto (no hace falta volver a pedirlos)
  const role: string | null = profile?.role ?? null
  const avatarUrl: string | null = profile?.avatar_url ?? null
  // Pestañas ya abiertas: se montan la primera vez que se visitan y después se quedan montadas
  // (ocultas) para conservar su estado al volver
  const [visited, setVisited] = useState<Set<TabType>>(() => new Set<TabType>(["dashboard"]))
  const mountedTabsRef = useRef<Set<TabType>>(new Set())
  const pendingOpenRef = useRef<OpenCarDetail | null>(null)
  const router = useRouter()
  // Instalar la app y notificaciones push (los avisos son de "Guardados por Claude": solo la cuenta dueña)
  const pwa = usePwa(isClaudeOwner)

  useEffect(() => {
    setMounted(true)
    const isDarkMode = document.documentElement.classList.contains("dark")
    setIsDark(isDarkMode)

    const observer = new MutationObserver(() => {
      const isDarkNow = document.documentElement.classList.contains("dark")
      setIsDark(isDarkNow)
    })
    observer.observe(document.documentElement, { attributes: true })

    const savedCursors = localStorage.getItem("showLiveCursors")
    if (savedCursors !== null) setCursorsVisible(JSON.parse(savedCursors))

    try {
      setSidebarCollapsed(localStorage.getItem("sidebarCollapsed") === "true")
    } catch { }

    return () => {
      observer.disconnect()
    }
  }, [])

  // ?tab=…&car=…&table=… (enlaces desde el garaje virtual)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const tab = params.get("tab")
    const valid: TabType[] = ["dashboard", "import", "spain", "comparison", "calculator", "customers", "fiscal", "reminders", "management", "report", "profitable", "admin", "checklist", "donations", "map", "roadmap", "expenses", "blog", "claude", "requests"]
    if (tab && (valid as string[]).includes(tab)) setActiveTab(tab as TabType)
    const car = params.get("car")
    const table = params.get("table")
    if (car && (table === "inventory_cars" || table === "imported_cars" || table === "spain_cars")) {
      pendingCarRef.current = { table, id: car }
    }
    if (tab || car) window.history.replaceState(null, "", window.location.pathname)
  }, [])

  // El coche se abre cuando las pestañas ya están montadas (tras comprobar la sesión)
  const pendingCarRef = useRef<{ table: string; id: string } | null>(null)
  useEffect(() => {
    if (loading || !user || !pendingCarRef.current) return
    const detail = pendingCarRef.current
    pendingCarRef.current = null
    const timer = setTimeout(() => window.dispatchEvent(new CustomEvent(OPEN_CAR_EVENT, { detail })), 300)
    return () => clearTimeout(timer)
  }, [loading, user])

  useEffect(() => {
    try { sessionStorage.setItem("nordrive-return-path", `/?tab=${activeTab}`) } catch { }
  }, [activeTab])

  const toggleSidebar = () => {
    setSidebarCollapsed(prev => {
      try { localStorage.setItem("sidebarCollapsed", String(!prev)) } catch { }
      return !prev
    })
  }

  const handleTabSelect = (tab: TabType) => {
    setActiveTab(tab)
    setMobileNavOpen(false)
  }

  useEffect(() => {
    if (!loading && !user) {
      router.push("/login")
    } else if (user) {
      // Cargar configuración global (donaciones)
      const loadDonationsConfig = async () => {
        const { data } = await supabase
          .from('app_settings')
          .select('value')
          .eq('key', 'donations_enabled')
          .single()

        if (data) {
          setDonationsEnabled(data.value)
        } else {
          // Si no existe, por defecto false
          setDonationsEnabled(false)
        }
      }

      loadDonationsConfig()

      supabase.rpc('is_claude_owner').then(({ data, error }) => setIsClaudeOwner(!error && data === true))

      // Subscribe to realtime changes in app_settings
      const channel = supabase
        .channel('app_settings_changes')
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'app_settings',
            filter: 'key=eq.donations_enabled'
          },
          (payload) => {
            if (payload.new && 'value' in payload.new) {
              setDonationsEnabled(payload.new.value)
            }
          }
        )
        .subscribe()

      return () => {
        channel.unsubscribe()
      }
    }
  }, [user?.id, loading, router])

  useEffect(() => {
    setVisited(prev => (prev.has(activeTab) ? prev : new Set(prev).add(activeTab)))
  }, [activeTab])

  // "Abrir coche" (búsqueda, recordatorios, enlaces…) hacia una pestaña que aún no se ha montado:
  // se monta y, en cuanto está lista, se le reenvía el evento
  useEffect(() => {
    const onOpenCar = (event: Event) => {
      const detail = (event as CustomEvent<OpenCarDetail>).detail
      const tab = detail && TAB_FOR_TABLE[detail.table]
      if (!tab || mountedTabsRef.current.has(tab)) return
      pendingOpenRef.current = detail
      setVisited(prev => (prev.has(tab) ? prev : new Set(prev).add(tab)))
    }
    const timers: ReturnType<typeof setTimeout>[] = []
    const onTabMounted = (tab: TabType) => {
      mountedTabsRef.current.add(tab)
      const detail = pendingOpenRef.current
      if (!detail || TAB_FOR_TABLE[detail.table] !== tab) return
      pendingOpenRef.current = null
      // Recién montada aún no tiene los coches: se reenvía al momento y otra vez cuando ya han cargado
      const resend = () => window.dispatchEvent(new CustomEvent<OpenCarDetail>(OPEN_CAR_EVENT, { detail }))
      timers.push(setTimeout(resend, 100), setTimeout(resend, 1500))
    }
    window.addEventListener(OPEN_CAR_EVENT, onOpenCar)
    tabMountListeners.add(onTabMounted)
    return () => {
      window.removeEventListener(OPEN_CAR_EVENT, onOpenCar)
      tabMountListeners.delete(onTabMounted)
      timers.forEach(clearTimeout)
    }
  }, [])

  // Listen for tab change events from notifications
  useEffect(() => {
    const handleTabChange = (event: CustomEvent) => {
      const { tab } = event.detail
      setActiveTab(tab as TabType)
    }

    window.addEventListener('changeTab', handleTabChange as EventListener)

    return () => {
      window.removeEventListener('changeTab', handleTabChange as EventListener)
    }
  }, [])

  if (!mounted || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    )
  }

  if (!user) return null

  // Cuenta creada sin invitación: no ve nada hasta que un admin le dé un rol
  if (role === 'pendiente') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-6">
        <div className="max-w-md space-y-4 rounded-2xl border bg-card p-8 text-center shadow-sm">
          <h1 className="text-xl font-semibold">Tu cuenta está pendiente de aprobación</h1>
          <p className="text-sm text-muted-foreground">
            Un administrador de NorDrive tiene que darte acceso. En cuanto lo haga, podrás entrar con tu correo y contraseña.
          </p>
          <button onClick={() => signOut()} className="text-sm font-medium text-primary hover:underline">Cerrar sesión</button>
        </div>
      </div>
    )
  }

  const handleToggleTheme = () => {
    setIsDark(!isDark)
  }

  const navGroups = getNavGroups(role, donationsEnabled, isClaudeOwner)
  // Solo se montan las pestañas que el rol puede ver (mismas reglas que el menú). Sin rol todavía
  // (perfil cargando) solo las de todos los usuarios.
  const allowedTabs = new Set(getNavGroups(role ?? 'usuario', donationsEnabled, isClaudeOwner).flatMap(group => group.items.map(item => item.id)))
  const shouldMount = (tab: TabType) => allowedTabs.has(tab) && (visited.has(tab) || activeTab === tab)
  const tabClass = (tab: TabType) => (activeTab === tab ? "block animate-in fade-in duration-300" : "hidden")
  const currentGroup = navGroups.find(group => group.items.some(item => item.id === activeTab))
  const currentItem = currentGroup?.items.find(item => item.id === activeTab)

  return (
    <div className="min-h-screen bg-background text-foreground flex relative w-full overflow-x-clip">
      <LiveCursors />
      <IosInstallDialog open={pwa.iosHelpOpen} onOpenChange={pwa.setIosHelpOpen} />
      <PushDialog pwa={pwa} />
      <PushPrompt pwa={pwa} enabled={isClaudeOwner} />
      <CommandPalette navGroups={navGroups} onNavigate={(tab) => handleTabSelect(tab as TabType)} />
      {/* Connection Status Indicator */}
      <ConnectionStatus />

      {/* Sidebar - Desktop */}
      <aside
        className={cn(
          "hidden md:block sticky top-0 h-screen shrink-0 border-r border-sidebar-border transition-[width] duration-200",
          sidebarCollapsed ? "w-[64px]" : "w-60"
        )}
      >
        <Navigation
          activeTab={activeTab}
          onTabChange={handleTabSelect}
          role={role}
          donationsVisible={donationsEnabled}
          claudeVisible={isClaudeOwner}
          collapsed={sidebarCollapsed}
          onToggleCollapsed={toggleSidebar}
        />
      </aside>

      {/* Sidebar - Mobile */}
      <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <SheetContent side="left" className="w-64 p-0 gap-0 [&>button]:hidden">
          <SheetTitle className="sr-only">Menú de navegación</SheetTitle>
          <Navigation
            activeTab={activeTab}
            onTabChange={handleTabSelect}
            role={role}
            donationsVisible={donationsEnabled}
            claudeVisible={isClaudeOwner}
          />
        </SheetContent>
      </Sheet>

      <div className="flex min-w-0 flex-1 flex-col">
      {/* Header */}
      <header className="sticky top-0 z-40 h-14 border-b bg-background/80 backdrop-blur-md">
        <div className="mx-auto flex h-full max-w-[1600px] items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              variant="ghost"
              size="icon-sm"
              className="md:hidden"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Abrir menú"
            >
              <Menu className="h-5 w-5" />
            </Button>
            <div className="flex min-w-0 items-center gap-1.5 text-sm">
              {currentGroup && (
                <>
                  <span className="hidden text-muted-foreground sm:inline">{currentGroup.label}</span>
                  <span className="hidden text-muted-foreground/50 sm:inline">/</span>
                </>
              )}
              <span className="truncate font-medium">{currentItem?.label ?? "NorDrive"}</span>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <CommandPaletteTrigger />
            <OnlineUsers activeTab={activeTab} />
            <NotificationsCenter />
            <ThemeToggle isDark={isDark} onToggle={handleToggleTheme} />

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className="relative h-8 w-8 rounded-full overflow-hidden border border-border hover:opacity-80 transition-opacity">
                  <Avatar className="h-full w-full">
                    <AvatarImage src={avatarUrl || ""} />
                    <AvatarFallback className="bg-primary/10 text-primary">
                      {user.email?.substring(0, 2).toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuLabel>
                  <div className="flex flex-col space-y-1">
                    <p className="text-sm font-medium leading-none">Mi Cuenta</p>
                    <p className="text-xs leading-none text-muted-foreground truncate">
                      {user.email}
                    </p>
                    {(role === 'admin' || role === 'super_admin') && (
                      <Badge variant="outline" className="mt-1 w-fit text-[10px] px-1 py-0 h-4">Admin</Badge>
                    )}
                  </div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => {
                    const promise = exportToExcel({ includeGlobalExpenses: role === 'importador' || role === 'admin' || role === 'super_admin' })
                    toast.promise(promise, { loading: "Preparando Excel…", success: "Excel descargado", error: "No se pudo exportar" })
                  }}
                >
                  <FileSpreadsheet className="mr-2 h-4 w-4" />
                  <span>Exportar a Excel</span>
                </DropdownMenuItem>
                {pwa.canInstall && (
                  <DropdownMenuItem onClick={() => pwa.install()}>
                    <Download className="mr-2 h-4 w-4" />
                    <span>{pwa.ios ? "Añadir a pantalla de inicio" : "Instalar app"}</span>
                  </DropdownMenuItem>
                )}
                {isClaudeOwner && (
                  <DropdownMenuItem onClick={() => pwa.setPushOpen(true)}>
                    {pwa.push === "activado" ? <BellRing className="mr-2 h-4 w-4" /> : pwa.push === "bloqueado" ? <BellOff className="mr-2 h-4 w-4" /> : <Bell className="mr-2 h-4 w-4" />}
                    <span>Notificaciones{pwa.push === "activado" ? " · activadas" : ""}</span>
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => router.push("/profile")}>
                  <UserIcon className="mr-2 h-4 w-4" />
                  <span>Perfil</span>
                </DropdownMenuItem>
                {(role === 'admin' || role === 'super_admin') && (
                  <DropdownMenuItem onClick={() => setActiveTab('admin')}>
                    <Shield className="mr-2 h-4 w-4" />
                    <span>Panel Admin</span>
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => signOut()}>
                  <LogOut className="mr-2 h-4 w-4" />
                  <span>Cerrar sesión</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1">
        <div className="max-w-[1600px] mx-auto w-full">
          <div className="p-4 sm:p-6 lg:p-8 relative">
            {shouldMount("dashboard") && (
              <div className={tabClass("dashboard")}>
                <Dashboard isActive={activeTab === "dashboard"} />
              </div>
            )}
            {shouldMount("import") && (
              <div className={tabClass("import")}>
                <CarImport role={role} isActive={activeTab === "import"} />
              </div>
            )}
            {shouldMount("claude") && (
              <div className={tabClass("claude")}>
                <ClaudeCarsTab isActive={activeTab === "claude"} />
              </div>
            )}
            {shouldMount("spain") && (
              <div className={tabClass("spain")}>
                <CarsSpain role={role} isActive={activeTab === "spain"} />
              </div>
            )}
            {shouldMount("map") && (
              <div className={tabClass("map")}>
                <CarsMap isActive={activeTab === "map"} />
              </div>
            )}
            {shouldMount("comparison") && (
              <div className={tabClass("comparison")}>
                <ComparativeAnalysis isActive={activeTab === "comparison"} />
              </div>
            )}
            {shouldMount("calculator") && (
              <div className={tabClass("calculator")}>
                <ImportCalculator isActive={activeTab === "calculator"} />
              </div>
            )}
            {shouldMount("requests") && (
              <div className={tabClass("requests")}>
                <RequestsTab isActive={activeTab === "requests"} />
              </div>
            )}
            {shouldMount("customers") && (
              <div className={tabClass("customers")}>
                <CustomersTab role={role} isActive={activeTab === "customers"} />
              </div>
            )}
            {shouldMount("fiscal") && (
              <div className={tabClass("fiscal")}>
                <FiscalSummary isActive={activeTab === "fiscal"} />
              </div>
            )}
            {shouldMount("blog") && (
              <div className={tabClass("blog")}>
                <BlogTab isActive={activeTab === "blog"} />
              </div>
            )}
            {shouldMount("reminders") && (
              <div className={tabClass("reminders")}>
                <RemindersTab isActive={activeTab === "reminders"} />
              </div>
            )}
            {shouldMount("management") && (
              <div className={tabClass("management")}>
                <CarsManagement isActive={activeTab === "management"} />
              </div>
            )}
            {shouldMount("report") && (
              <div className={tabClass("report")}>
                <ReportGenerator isActive={activeTab === "report"} />
              </div>
            )}
            {shouldMount("profitable") && (
              <div className={tabClass("profitable")}>
                <ProfitableCars role={role || 'usuario'} isActive={activeTab === "profitable"} />
              </div>
            )}
            {shouldMount("checklist") && (
              <div className={tabClass("checklist")}>
                <ChecklistTab isActive={activeTab === "checklist"} />
              </div>
            )}
            {shouldMount("donations") && (
              <div className={tabClass("donations")}>
                <DonationsTab isActive={activeTab === "donations"} />
              </div>
            )}
            {shouldMount("roadmap") && (
              <div className={tabClass("roadmap")}>
                <CompanyRoadmap role={role} isActive={activeTab === "roadmap"} />
              </div>
            )}
            {shouldMount("expenses") && (
              <div className={tabClass("expenses")}>
                <GlobalExpenses role={role} isActive={activeTab === "expenses"} />
              </div>
            )}
            {shouldMount("admin") && (
              <div className={tabClass("admin")}>
                <AdminPanel isActive={activeTab === "admin"} />
              </div>
            )}
          </div>
        </div>
      </main>
      </div>
    </div>
  )
}
