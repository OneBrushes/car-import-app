import { describe, expect, it } from "vitest"
import { nextReviewPrompt, reviewShard } from "./listing-check"

const ids = Array.from({ length: 300 }, (_, i) => `${i.toString(16).padStart(8, "0")}-1111-4222-8333-${(i * 7919).toString(16).padStart(12, "0")}`)

describe("reparto de la revisión entre varios chats", () => {
    it("cada coche cae siempre en el mismo chat, sin repetir ni dejar ninguno", () => {
        for (const de of [2, 3]) {
            const chats = ids.map(id => reviewShard(id, de))
            expect(ids.map(id => reviewShard(id, de))).toEqual(chats)
            for (let c = 1; c <= de; c++) {
                const n = chats.filter(x => x === c).length
                expect(n).toBeGreaterThan(300 / de * 0.7)
            }
            expect(chats.every(c => c >= 1 && c <= de)).toBe(true)
        }
    })

    it("el mensaje para seguir en un chat nuevo lleva el número de chat", () => {
        expect(nextReviewPrompt(2, 3)).toContain("chat=2 y de=3")
        expect(nextReviewPrompt()).not.toContain("chat=")
    })
})
