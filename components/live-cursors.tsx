"use client";

import { useEffect, useState, useRef } from "react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/components/auth-provider";
import { motion, AnimatePresence } from "framer-motion";

interface Cursor {
    id: string;
    x: number;
    y: number;
    name: string;
    color: string;
    /** Último movimiento recibido (para quitar los cursores parados) */
    seen?: number;
}

// Los cursores solo los ve el super_admin. OnlineUsers (presencia) avisa aquí de si hay otro
// usuario conectado mirándolos; solo entonces el resto envía su ratón (antes: ~20 mensajes/s de
// cada usuario a todas horas aunque nadie mirase).
let cursorWatchersOnline = false;
const watcherListeners = new Set<(online: boolean) => void>();
export function setCursorWatchersOnline(online: boolean) {
    if (online === cursorWatchersOnline) return;
    cursorWatchersOnline = online;
    watcherListeners.forEach((listener) => listener(online));
}

const CURSOR_IDLE_MS = 30_000;
const SEND_EVERY_MS = 250;

export const stringToColor = (str: string) => {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        hash = str.charCodeAt(i) + ((hash << 5) - hash);
    }
    const c = (hash & 0x00FFFFFF)
        .toString(16)
        .toUpperCase();
    return '#' + '00000'.substring(0, 6 - c.length) + c;
}

export function LiveCursors() {
    const { user, profile } = useAuth();
    const userId = user?.id;
    const [cursors, setCursors] = useState<{ [key: string]: Cursor }>({});
    const [showLiveCursors, setShowLiveCursors] = useState(true);
    const [watchersOnline, setWatchersOnline] = useState(cursorWatchersOnline);
    const channelRef = useRef<any>(null);

    // Solo el super_admin con los radares activados recibe y pinta cursores
    const isViewer = profile?.role === 'super_admin' && showLiveCursors;
    // Los demás solo envían si hay alguien mirando
    const shouldSend = !!userId && watchersOnline;

    useEffect(() => {
        // Read local preference
        const saved = localStorage.getItem("showLiveCursors");
        if (saved !== null) {
            setShowLiveCursors(JSON.parse(saved));
        }

        const handleStorage = () => {
            const current = localStorage.getItem("showLiveCursors");
            if (current !== null) setShowLiveCursors(JSON.parse(current));
        };

        window.addEventListener("storage", handleStorage);
        // Custom event for internal toggles without full reload
        window.addEventListener("live-cursors-toggled", handleStorage);
        watcherListeners.add(setWatchersOnline);
        setWatchersOnline(cursorWatchersOnline);

        return () => {
            window.removeEventListener("storage", handleStorage);
            window.removeEventListener("live-cursors-toggled", handleStorage);
            watcherListeners.delete(setWatchersOnline);
        };
    }, []);

    useEffect(() => {
        if (!userId || (!isViewer && !shouldSend)) return;

        const channel = supabase.channel("live_cursors", {
            config: { broadcast: { self: false } },
        });
        if (isViewer) {
            channel.on("broadcast", { event: "cursor_move" }, (payload: any) => {
                const cursor = payload.payload as Cursor;
                setCursors((prev) => ({ ...prev, [cursor.id]: { ...cursor, seen: Date.now() } }));
            });
        }
        channel.subscribe();
        channelRef.current = channel;

        // Quitar los cursores que llevan más de 30 s sin moverse (o de quien se fue)
        const interval = isViewer
            ? setInterval(() => {
                const now = Date.now();
                setCursors((prev) => {
                    const ids = Object.keys(prev).filter((id) => now - (prev[id].seen ?? 0) > CURSOR_IDLE_MS);
                    if (ids.length === 0) return prev;
                    const next = { ...prev };
                    ids.forEach((id) => delete next[id]);
                    return next;
                });
            }, 5000)
            : null;

        return () => {
            if (interval) clearInterval(interval);
            channelRef.current = null;
            // removeChannel (no solo unsubscribe) para que al volver a crearlo no se reutilice
            // un canal que se está cerrando y se quede sin recibir nada
            supabase.removeChannel(channel);
            if (!isViewer) return;
            setCursors({});
        };
    }, [userId, isViewer, shouldSend]);

    useEffect(() => {
        if (!user || !shouldSend) return;

        let lastSend = 0;
        const name = profile?.first_name
            ? `${profile.first_name} ${profile.last_name ? profile.last_name[0] + '.' : ''}`
            : (user.email?.split('@')[0] || "User");
        const color = stringToColor(user.id);

        const handleMouseMove = (e: MouseEvent) => {
            const now = Date.now();
            // Como mucho 4 mensajes por segundo
            if (now - lastSend < SEND_EVERY_MS || !channelRef.current) return;
            lastSend = now;
            // Coordenadas en porcentaje para que funcione con pantallas de distinto tamaño
            channelRef.current.send({
                type: "broadcast",
                event: "cursor_move",
                payload: {
                    id: user.id,
                    x: (e.clientX / window.innerWidth) * 100,
                    y: (e.clientY / window.innerHeight) * 100,
                    name,
                    color,
                },
            });
        };

        window.addEventListener("mousemove", handleMouseMove);
        return () => window.removeEventListener("mousemove", handleMouseMove);
    }, [user, profile?.first_name, profile?.last_name, shouldSend]);

    if (!isViewer) return null;

    return (
        <div className="pointer-events-none fixed inset-0 z-[9999] overflow-hidden">
            <AnimatePresence>
                {Object.values(cursors).map((cursor) => (
                    <motion.div
                        key={cursor.id}
                        initial={{ opacity: 0 }}
                        animate={{
                            opacity: 1,
                            x: `${cursor.x}vw`,
                            y: `${cursor.y}vh`,
                        }}
                        exit={{ opacity: 0 }}
                        transition={{
                            type: "spring",
                            damping: 40,
                            stiffness: 400,
                            mass: 0.8,
                        }}
                        className="absolute top-0 left-0 flex flex-col"
                        style={{
                            translateX: "-3px",
                            translateY: "-3px"
                        }}
                    >
                        {/* Cursor SVG */}
                        <svg
                            width="24"
                            height="24"
                            viewBox="0 0 24 24"
                            fill={cursor.color}
                            className="drop-shadow-md"
                            xmlns="http://www.w3.org/2000/svg"
                        >
                            <path
                                d="M5.5 3.5L18 12.5L13 14.5L16.5 20.5L13.5 22L10 16L6 20.5V3.5Z"
                                stroke="white"
                                strokeWidth="2"
                                strokeLinejoin="round"
                            />
                        </svg>

                        {/* Name Tag */}
                        <div
                            className="bg-white/90 text-neutral-900 border font-bold text-[10px] px-2 py-0.5 rounded-full shadow-lg ml-3 mt-1 pointer-events-none uppercase tracking-widest whitespace-nowrap"
                            style={{ 
                                borderColor: cursor.color,
                                color: cursor.color
                            }}
                        >
                            {cursor.name}
                        </div>
                    </motion.div>
                ))}
            </AnimatePresence>
        </div>
    );
}
