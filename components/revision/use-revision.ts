"use client"
// Una revisión abierta: lo que se ve en pantalla, su copia local (IndexedDB) y la cola de cambios para el servidor.
// Cada cambio: pantalla al momento → copia local → cola → envío en cuanto haya red.
import { useCallback, useEffect, useRef, useState } from "react"
import {
    REVISIONS_TABLE, REVISION_POINTS_TABLE, REVISION_SECTIONS_TABLE, cleanPointPatch, cleanThickness, revisionSummaryFields,
    type Revision, type RevisionBundle, type RevisionPoint, type RevisionSection,
} from "@/lib/revision-coche"
import { applyOutbox, isNetworkError } from "@/lib/revision-offline"
import { getSnapshot, putSnapshot } from "@/lib/revision-local"
import { photoPath, type RevisionBackend } from "@/lib/revision-api"
import { compressPhoto, shrinkToDataUrl, THUMB_SIDE } from "@/lib/revision-photos"
import { getOutbox, scheduleSync, syncNow } from "@/lib/revision-sync"

export type LoadState = "loading" | "ready" | "missing" | "error"

export function useRevision(id: string, backend: RevisionBackend) {
    const [bundle, setBundleState] = useState<RevisionBundle | null>(null)
    const [thumbs, setThumbsState] = useState<Record<string, string>>({})
    const [state, setState] = useState<LoadState>("loading")
    const [error, setError] = useState<string | null>(null)
    /** De dónde viene lo que se ve: del servidor o solo de la copia del móvil */
    const [source, setSource] = useState<"server" | "local" | null>(null)
    const bundleRef = useRef<RevisionBundle | null>(null)
    const thumbsRef = useRef<Record<string, string>>({})
    const signedRef = useRef<Record<string, string>>({})
    const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

    const setBundle = (b: RevisionBundle) => { bundleRef.current = b; setBundleState(b) }
    const setThumbs = (t: Record<string, string>) => { thumbsRef.current = t; setThumbsState(t) }

    /** Guarda la copia local (junta cambios seguidos) */
    const persist = useCallback((now = false) => {
        if (saveTimer.current) clearTimeout(saveTimer.current)
        const run = () => {
            const b = bundleRef.current
            if (b) putSnapshot({ id: b.revision.id, bundle: b, thumbs: thumbsRef.current, savedAt: new Date().toISOString() }).catch(() => { })
        }
        if (now) run()
        else saveTimer.current = setTimeout(run, 250)
    }, [])
    useEffect(() => () => { if (saveTimer.current) { clearTimeout(saveTimer.current); persist(true) } }, [persist])

    /** Miniaturas de las fotos ya subidas que aún no están en el móvil */
    const fetchThumbs = useCallback(async (b: RevisionBundle) => {
        const missing = b.puntos.flatMap(p => p.fotos).filter(p => !thumbsRef.current[p])
        if (!missing.length) return
        try {
            const urls = await backend.signedUrls(missing)
            Object.assign(signedRef.current, urls)
            const next = { ...thumbsRef.current }
            for (const path of missing) {
                if (!urls[path]) continue
                try {
                    const blob = await (await fetch(urls[path])).blob()
                    next[path] = (await shrinkToDataUrl(blob, THUMB_SIDE)).dataUrl
                } catch { /* se intentará la próxima vez */ }
            }
            setThumbs(next)
            persist()
        } catch { /* sin red */ }
    }, [backend, persist])

    const load = useCallback(async () => {
        setError(null)
        const q = getOutbox()
        const snap = await getSnapshot(id)
        if (snap) {
            setThumbs(snap.thumbs ?? {})
            setBundle(applyOutbox(snap.bundle, await q.entries(id)))
            setSource("local")
            setState("ready")
        }
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
            if (!snap) setState("missing")
            return
        }
        try {
            await syncNow()
            const server = await backend.loadBundle(id)
            const pending = await q.entries(id)
            if (server) {
                const merged = applyOutbox(server, pending)
                setBundle(merged)
                setSource("server")
                setState("ready")
                persist(true)
                fetchThumbs(merged)
            } else if (!snap) {
                setState("missing")
            } else if (!pending.some(e => e.kind === "create")) {
                // Está en el móvil pero no en el servidor (borrada desde otro sitio)
                setSource("local")
            }
        } catch (e) {
            if (!snap) { setState(isNetworkError(e) ? "missing" : "error"); setError((e as Error).message) }
        }
    }, [id, backend, persist, fetchThumbs])

    useEffect(() => { load() }, [load])

    // Al volver la red: se recarga del servidor (y se envía lo pendiente)
    useEffect(() => {
        const on = () => setTimeout(() => load(), 500)
        window.addEventListener("online", on)
        return () => window.removeEventListener("online", on)
    }, [load])

    /** Recalcula veredicto y % y, si cambian, los añade a la revisión */
    const withSummary = (b: RevisionBundle): { next: RevisionBundle; revPatch: Partial<Revision> } => {
        const s = revisionSummaryFields(b)
        const revPatch: Partial<Revision> = {}
        if (s.veredicto !== b.revision.veredicto) revPatch.veredicto = s.veredicto
        if (s.porcentaje !== b.revision.porcentaje) revPatch.porcentaje = s.porcentaje
        return { next: Object.keys(revPatch).length ? { ...b, revision: { ...b.revision, ...revPatch } } : b, revPatch }
    }

    const commit = useCallback(async (next: RevisionBundle, ops: { table: typeof REVISIONS_TABLE | typeof REVISION_SECTIONS_TABLE | typeof REVISION_POINTS_TABLE; rowId: string; patch: Record<string, unknown> }[]) => {
        setBundle(next)
        persist()
        const q = getOutbox()
        for (const op of ops) if (Object.keys(op.patch).length) await q.enqueue({ kind: "patch", revisionId: next.revision.id, ...op })
        scheduleSync()
    }, [persist])

    const updatePoint = useCallback(async (pointId: string, patch: Partial<RevisionPoint>) => {
        const b = bundleRef.current
        if (!b) return
        const clean = cleanPointPatch(patch)
        const puntos = b.puntos.map(p => (p.id === pointId ? { ...p, ...clean } : p))
        const { next, revPatch } = withSummary({ ...b, puntos })
        await commit(next, [
            { table: REVISION_POINTS_TABLE, rowId: pointId, patch: clean },
            { table: REVISIONS_TABLE, rowId: b.revision.id, patch: revPatch },
        ])
    }, [commit])

    const updateSection = useCallback(async (sectionId: string, patch: Pick<RevisionSection, "notas">) => {
        const b = bundleRef.current
        if (!b) return
        const clean = { notas: patch.notas ? patch.notas.slice(0, 4000) : null }
        await commit({ ...b, secciones: b.secciones.map(s => (s.id === sectionId ? { ...s, ...clean } : s)) }, [{ table: REVISION_SECTIONS_TABLE, rowId: sectionId, patch: clean }])
    }, [commit])

    const updateRevision = useCallback(async (patch: Partial<Pick<Revision, "km_cuadro" | "xtool_km" | "espesor" | "finalizada_en" | "nombre" | "fecha">>) => {
        const b = bundleRef.current
        if (!b) return
        const clean: Partial<Revision> = { ...patch }
        if (patch.espesor) clean.espesor = cleanThickness(patch.espesor)
        if (patch.xtool_km) clean.xtool_km = patch.xtool_km.slice(0, 40).map(l => ({ centralita: l.centralita.slice(0, 80), km: l.km }))
        if (patch.nombre !== undefined) clean.nombre = patch.nombre.trim().slice(0, 80) || "Revisión"
        const { next, revPatch } = withSummary({ ...b, revision: { ...b.revision, ...clean } })
        await commit(next, [{ table: REVISIONS_TABLE, rowId: b.revision.id, patch: { ...clean, ...revPatch } }])
    }, [commit])

    /** Cambio que ya se ha guardado en el servidor por otro camino (p. ej. el PDF): solo pantalla y copia local */
    const applyLocal = useCallback((patch: Partial<Revision>) => {
        const b = bundleRef.current
        if (!b) return
        setBundle({ ...b, revision: { ...b.revision, ...patch } })
        persist()
    }, [persist])

    const addPhotos = useCallback(async (pointId: string, files: FileList | File[]) => {
        const b = bundleRef.current
        if (!b) return
        const uid = b.revision.user_id ?? (await backend.userId())
        if (!uid) throw new Error("Inicia sesión para añadir fotos")
        const q = getOutbox()
        const added: string[] = []
        for (const file of Array.from(files)) {
            const photo = await compressPhoto(file)
            const path = photoPath(uid, b.revision.id, pointId)
            await q.enqueue({ kind: "photo", revisionId: b.revision.id, path, data: await photo.blob.arrayBuffer(), type: "image/jpeg" })
            setThumbs({ ...thumbsRef.current, [path]: photo.thumb })
            added.push(path)
        }
        const current = bundleRef.current!.puntos.find(p => p.id === pointId)
        await updatePoint(pointId, { fotos: [...(current?.fotos ?? []), ...added] })
        return added.length
    }, [backend, updatePoint])

    const removePhoto = useCallback(async (pointId: string, path: string) => {
        const b = bundleRef.current
        if (!b) return
        const current = b.puntos.find(p => p.id === pointId)
        await updatePoint(pointId, { fotos: (current?.fotos ?? []).filter(f => f !== path) })
        await getOutbox().enqueue({ kind: "remove_photo", revisionId: b.revision.id, path })
        const t = { ...thumbsRef.current }
        delete t[path]
        setThumbs(t)
        persist()
        scheduleSync()
    }, [updatePoint, persist])

    /** URL para ver una foto en grande: la del servidor si hay red, la de la cola si aún no se ha subido, o la miniatura */
    const photoUrl = useCallback(async (path: string): Promise<string> => {
        const pending = await getOutbox().photoData(path)
        if (pending) return URL.createObjectURL(new Blob([pending.data], { type: pending.type }))
        if (signedRef.current[path]) return signedRef.current[path]
        try {
            const urls = await backend.signedUrls([path])
            Object.assign(signedRef.current, urls)
            if (urls[path]) return urls[path]
        } catch { }
        return thumbsRef.current[path] ?? ""
    }, [backend])

    /** Foto original (para el PDF): de la cola si no se ha subido, si no del servidor */
    const photoBlob = useCallback(async (path: string): Promise<Blob | null> => {
        const pending = await getOutbox().photoData(path)
        if (pending) return new Blob([pending.data], { type: pending.type })
        try { return await backend.download(path) } catch { }
        const thumb = thumbsRef.current[path]
        return thumb ? await (await fetch(thumb)).blob() : null
    }, [backend])

    return { bundle, thumbs, state, error, source, reload: load, updatePoint, updateSection, updateRevision, applyLocal, addPhotos, removePhoto, photoUrl, photoBlob }
}

export type RevisionHandle = ReturnType<typeof useRevision>
