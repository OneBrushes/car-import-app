"use client"

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react"
import { User, Session } from "@supabase/supabase-js"
import { supabase } from "@/lib/supabase"

interface AuthContextType {
    user: User | null
    session: Session | null
    loading: boolean
    signOut: () => Promise<void>
    isGodMode: boolean
    toggleGodMode: () => void
    profile: any | null
    /** Vuelve a leer el perfil (p. ej. tras cambiar el avatar) */
    refreshProfile: () => Promise<void>
}

const AuthContext = createContext<AuthContextType>({
    user: null,
    session: null,
    loading: true,
    signOut: async () => { },
    isGodMode: false,
    toggleGodMode: () => {},
    profile: null,
    refreshProfile: async () => { }
})

// Mismo objeto si el usuario no cambia: el refresco del token (cada hora) y el SIGNED_IN al volver
// a la pestaña traen un User nuevo con el mismo id, y cambiar la referencia re-ejecutaba todos los
// efectos que dependen de `user` (recargas y canales realtime destruidos y recreados).
const sameUser = (prev: User | null, next: User | null) =>
    prev && next && prev.id === next.id && prev.email === next.email && prev.updated_at === next.updated_at ? prev : next

export function AuthProvider({ children }: { children: React.ReactNode }) {
    const [user, setUser] = useState<User | null>(null)
    const [session, setSession] = useState<Session | null>(null)
    const [loading, setLoading] = useState(true)
    const [isGodMode, setIsGodMode] = useState(false)
    const [profile, setProfile] = useState<any | null>(null)

    // Id del usuario cuyo perfil ya está cargado (para no releerlo en cada SIGNED_IN)
    const profileUserIdRef = useRef<string | null>(null)

    const toggleGodMode = () => setIsGodMode(prev => !prev)

    const refreshProfile = useCallback(async () => {
        const id = profileUserIdRef.current
        if (!id) return
        const { data } = await supabase.from('profiles').select('*').eq('id', id).single()
        if (data) setProfile(data)
    }, [])

    useEffect(() => {
        const initAuth = async () => {
            try {
                const { data: { session }, error } = await supabase.auth.getSession()
                if (error) throw error

                setSession(session)
                setUser(prev => sameUser(prev, session?.user ?? null))
                
                if (session?.user) {
                    const { data: profileData } = await supabase.from('profiles').select('*').eq('id', session.user.id).single()
                    if (profileData?.role === 'banned') {
                        await supabase.auth.signOut()
                        setSession(null)
                        setUser(null)
                        return
                    }
                    // Cuenta del área de clientes de la web: no tiene acceso a la app de gestión
                    if (profileData?.role === 'cliente') {
                        try { sessionStorage.setItem('nordrive-login-notice', 'cliente') } catch { }
                        await supabase.auth.signOut()
                        setSession(null)
                        setUser(null)
                        return
                    }
                    profileUserIdRef.current = session.user.id
                    setProfile(profileData)
                }
            } catch (error) {
                console.error("Error checking auth session:", error)
            } finally {
                setLoading(false)
            }
        }

        initAuth()

        // Escuchar cambios en la autenticación (login, logout, etc.)
        const {
            data: { subscription },
        } = supabase.auth.onAuthStateChange((event, session) => {
            // IMPORTANTE: este callback debe ser síncrono. Supabase lo ejecuta con el
            // lock de auth tomado; un `await supabase...` aquí dentro provoca un deadlock
            // al volver a la pestaña y deja colgadas todas las peticiones siguientes.
            // Por eso la consulta del perfil se difiere con setTimeout.
            const nextUser = session?.user ?? null
            setSession(prev => (prev?.access_token === session?.access_token ? prev : session))
            setUser(prev => sameUser(prev, nextUser))
            setLoading(false)

            if (!session?.user) {
                profileUserIdRef.current = null
                setProfile(null)
                setIsGodMode(false)
                return
            }

            // Un refresco de token o la vuelta a la pestaña no cambian el perfil: solo se lee
            // al entrar de verdad (otro usuario) o si cambian los datos del usuario
            if (event === 'TOKEN_REFRESHED' || event === 'INITIAL_SESSION') return
            if (event === 'SIGNED_IN' && profileUserIdRef.current === session.user.id) return

            const userId = session.user.id
            setTimeout(async () => {
                const { data: profileData } = await supabase
                    .from('profiles')
                    .select('*')
                    .eq('id', userId)
                    .single()

                if (profileData?.role === 'banned') {
                    await supabase.auth.signOut()
                    return
                }

                // Cuenta del área de clientes de la web: no tiene acceso a la app de gestión
                if (profileData?.role === 'cliente') {
                    try { sessionStorage.setItem('nordrive-login-notice', 'cliente') } catch { }
                    await supabase.auth.signOut()
                    return
                }

                profileUserIdRef.current = userId
                setProfile(profileData)
            }, 0)
        })

        return () => subscription.unsubscribe()
    }, [])

    const signOut = async () => {
        await supabase.auth.signOut()
    }

    return (
        <AuthContext.Provider value={{ user, session, loading, signOut, isGodMode, toggleGodMode, profile, refreshProfile }}>
            {children}
        </AuthContext.Provider>
    )
}

export const useAuth = () => useContext(AuthContext)
