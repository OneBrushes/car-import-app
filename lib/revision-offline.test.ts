import { describe, expect, it } from "vitest"
import { MAX_ATTEMPTS, MemoryBlobStore, MemoryOutboxStore, Outbox, OUTBOX_WARN_BYTES, applyOutbox, isNetworkError, type SyncApi } from "./revision-offline"
import type { RevisionBundle } from "./revision-coche"

const bundle = (id = "r1"): RevisionBundle => ({
    revision: {
        id, coche_claude_id: "c", comprado_id: null, nombre: "Previa", fecha: "2026-12-02", titulo_coche: "Golf",
        km_cuadro: null, xtool_km: [], espesor: {}, veredicto: null, porcentaje: 0, finalizada_en: null, pdf_ruta: null, pdf_documento_id: null,
    },
    secciones: [{ id: "s1", revision_id: id, orden: 1, titulo: "A", notas: null }],
    puntos: [{ id: "p1", revision_id: id, seccion_id: "s1", orden: 1, texto: "x", ayuda: null, clave: true, estado: "pendiente", nota: null, coste_estimado: null, fotos: [] }],
})

/** Servidor falso: guarda lo que recibe y puede estar «sin red» o rechazar */
function fakeApi() {
    const log: string[] = []
    const state = { offline: false, reject: null as string | null }
    const net = () => { if (state.offline) throw new TypeError("Failed to fetch") ; if (state.reject) throw new Error(state.reject) }
    const api: SyncApi = {
        async createRevision(b) { net(); log.push(`create ${b.revision.id} ${b.puntos.map(p => p.estado).join(",")}`) },
        async patch(table, id, patch) { net(); log.push(`patch ${table} ${id} ${JSON.stringify(patch)}`) },
        async uploadPhoto(path, blob) { net(); log.push(`photo ${path} ${blob.size}`) },
        async removePhoto(path) { net(); log.push(`remove ${path}`) },
    }
    return { api, log, state }
}

describe("cola sin conexión", () => {
    it("junta los cambios del mismo punto: el último valor gana", async () => {
        const store = new MemoryOutboxStore()
        const q = new Outbox(store)
        await q.enqueue({ kind: "patch", revisionId: "r1", table: "revision_puntos", rowId: "p1", patch: { estado: "ok" } })
        await q.enqueue({ kind: "patch", revisionId: "r1", table: "revision_puntos", rowId: "p1", patch: { estado: "fallo", nota: "golpe" } })
        await q.enqueue({ kind: "patch", revisionId: "r1", table: "revision_puntos", rowId: "p2", patch: { estado: "ok" } })
        const entries = await q.entries()
        expect(entries).toHaveLength(2)
        expect(entries[0]).toMatchObject({ rowId: "p1", patch: { estado: "fallo", nota: "golpe" } })
        expect(q.status.pending).toBe(2)
    })

    it("un cambio de una revisión aún sin crear en el servidor va dentro de su creación", async () => {
        const q = new Outbox(new MemoryOutboxStore())
        await q.enqueue({ kind: "create", revisionId: "r1", bundle: bundle() })
        await q.enqueue({ kind: "patch", revisionId: "r1", table: "revision_puntos", rowId: "p1", patch: { estado: "ok" } })
        await q.enqueue({ kind: "patch", revisionId: "r1", table: "revisiones_coche", rowId: "r1", patch: { km_cuadro: 95000 } })
        const entries = await q.entries()
        expect(entries).toHaveLength(1)
        const create = entries[0] as any
        expect(create.bundle.puntos[0].estado).toBe("ok")
        expect(create.bundle.revision.km_cuadro).toBe(95000)
    })

    it("sin red no pierde nada y al volver la red lo envía en orden: fotos, creación, cambios", async () => {
        const q = new Outbox(new MemoryOutboxStore())
        const { api, log, state } = fakeApi()
        await q.enqueue({ kind: "create", revisionId: "r1", bundle: bundle() })
        await q.enqueue({ kind: "patch", revisionId: "r0", table: "revision_puntos", rowId: "pX", patch: { nota: "n" } })
        await q.enqueue({ kind: "photo", revisionId: "r1", path: "u/r1/p1.jpg", data: new ArrayBuffer(1000), type: "image/jpeg" })

        state.offline = true
        const r1 = await q.sync(api)
        expect(r1.offline).toBe(true)
        expect(log).toEqual([])
        expect(q.status.pending).toBe(3)

        state.offline = false
        const r2 = await q.sync(api)
        expect(r2).toEqual({ sent: 3, failed: 0, offline: false })
        expect(log).toEqual([
            "photo u/r1/p1.jpg 1000",
            "create r1 pendiente",
            'patch revision_puntos pX {"nota":"n"}',
        ])
        expect(q.status.pending).toBe(0)
    })

    it("si se corta a mitad, lo enviado se borra y lo demás se queda", async () => {
        const q = new Outbox(new MemoryOutboxStore())
        const { log, state } = fakeApi()
        let calls = 0
        const flaky: SyncApi = {
            createRevision: async () => { },
            removePhoto: async () => { },
            uploadPhoto: async () => { },
            async patch(table, id, patch) { if (++calls > 1) throw new TypeError("Failed to fetch"); log.push(`patch ${id}`) },
        }
        await q.enqueue({ kind: "patch", revisionId: "r", table: "revision_puntos", rowId: "a", patch: { estado: "ok" } })
        await q.enqueue({ kind: "patch", revisionId: "r", table: "revision_puntos", rowId: "b", patch: { estado: "ok" } })
        const res = await q.sync(flaky)
        expect(res).toMatchObject({ sent: 1, offline: true })
        expect((await q.entries()).map(e => (e as any).rowId)).toEqual(["b"])
        expect(state.offline).toBe(false)
    })

    it("un error del servidor (no de red) se reintenta hasta 5 veces y después se marca como fallido", async () => {
        const q = new Outbox(new MemoryOutboxStore())
        const { api, state } = fakeApi()
        state.reject = "new row violates row-level security policy"
        await q.enqueue({ kind: "patch", revisionId: "r", table: "revision_puntos", rowId: "a", patch: { estado: "ok" } })
        for (let i = 0; i < MAX_ATTEMPTS + 2; i++) await q.sync(api)
        expect(q.status.failed).toBe(1)
        expect(q.status.lastError).toMatch(/row-level security/)
        state.reject = null
        await q.retryFailed()
        await q.sync(api)
        expect(q.status.pending).toBe(0)
    })

    it("un cambio hecho mientras se envía no se pierde", async () => {
        const q = new Outbox(new MemoryOutboxStore())
        let first = true
        const api: SyncApi = {
            createRevision: async () => { }, uploadPhoto: async () => { }, removePhoto: async () => { },
            async patch() {
                if (first) { first = false; await q.enqueue({ kind: "patch", revisionId: "r", table: "revision_puntos", rowId: "a", patch: { nota: "nueva" } }) }
            },
        }
        await q.enqueue({ kind: "patch", revisionId: "r", table: "revision_puntos", rowId: "a", patch: { estado: "ok" } })
        await q.sync(api)
        const left = await q.entries()
        expect(left).toHaveLength(1)
        expect((left[0] as any).patch).toEqual({ estado: "ok", nota: "nueva" })
    })

    it("las fotos se guardan aparte de la cola y se borran del móvil al subirlas", async () => {
        const store = new MemoryOutboxStore()
        const blobs = new MemoryBlobStore()
        const q = new Outbox(store, blobs)
        await q.enqueue({ kind: "photo", revisionId: "r", path: "u/r/a.jpg", data: new ArrayBuffer(500), type: "image/jpeg" })
        const entry = [...store.map.values()][0] as any
        expect(entry.data).toBeUndefined()
        expect(entry.size).toBe(500)
        expect((await q.photoData("u/r/a.jpg"))?.data.byteLength).toBe(500)
        const { api, log } = fakeApi()
        await q.sync(api)
        expect(log).toEqual(["photo u/r/a.jpg 500"])
        expect(blobs.map.size).toBe(0)
        expect(await q.photoData("u/r/a.jpg")).toBeNull()
    })

    it("la cola sobrevive a cerrar la app (se vuelve a leer del almacén)", async () => {
        const store = new MemoryOutboxStore()
        const blobs = new MemoryBlobStore()
        const q1 = new Outbox(store, blobs)
        await q1.enqueue({ kind: "patch", revisionId: "r", table: "revision_puntos", rowId: "a", patch: { estado: "ok" } })
        await q1.enqueue({ kind: "photo", revisionId: "r", path: "f.jpg", data: new ArrayBuffer(10), type: "image/jpeg" })
        const q2 = new Outbox(store, blobs)
        expect((await q2.entries()).map(e => e.kind)).toEqual(["patch", "photo"])
        await q2.enqueue({ kind: "patch", revisionId: "r", table: "revision_puntos", rowId: "b", patch: { estado: "ok" } })
        expect((await q2.entries()).map(e => e.seq)).toEqual([1, 2, 3])
    })

    it("borrar una foto que aún no se había subido la quita de la cola", async () => {
        const q = new Outbox(new MemoryOutboxStore())
        await q.enqueue({ kind: "photo", revisionId: "r", path: "u/r/a.jpg", data: new ArrayBuffer(10), type: "image/jpeg" })
        await q.enqueue({ kind: "remove_photo", revisionId: "r", path: "u/r/a.jpg" })
        expect(await q.entries()).toHaveLength(0)
    })

    it("cuenta el peso de las fotos sin subir (aviso a partir de ~50 MB)", async () => {
        const q = new Outbox(new MemoryOutboxStore())
        for (let i = 0; i < 3; i++) await q.enqueue({ kind: "photo", revisionId: "r", path: `f${i}`, data: new ArrayBuffer(20 * 1024 * 1024), type: "image/jpeg" })
        expect(q.status.bytes).toBe(60 * 1024 * 1024)
        expect(q.status.bytes > OUTBOX_WARN_BYTES).toBe(true)
    })

    it("aplica los cambios pendientes encima de la revisión del servidor", async () => {
        const q = new Outbox(new MemoryOutboxStore())
        await q.enqueue({ kind: "patch", revisionId: "r1", table: "revision_puntos", rowId: "p1", patch: { estado: "fallo", nota: "óxido" } })
        await q.enqueue({ kind: "patch", revisionId: "r1", table: "revision_secciones", rowId: "s1", patch: { notas: "ojo" } })
        await q.enqueue({ kind: "patch", revisionId: "otra", table: "revision_puntos", rowId: "p9", patch: { estado: "ok" } })
        const out = applyOutbox(bundle(), await q.entries())
        expect(out.puntos[0]).toMatchObject({ estado: "fallo", nota: "óxido" })
        expect(out.secciones[0].notas).toBe("ojo")
    })

    it("distingue errores de red de errores del servidor", () => {
        expect(isNetworkError(new TypeError("Failed to fetch"))).toBe(true)
        expect(isNetworkError({ message: "TypeError: Load failed" })).toBe(true)
        expect(isNetworkError(new Error("Request timeout"))).toBe(true)
        expect(isNetworkError(new Error("duplicate key value"))).toBe(false)
    })
})
