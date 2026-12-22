import crypto from 'crypto'

const MAX_TIMER_MS = 2_147_483_647

const toTimestampMs = value => {
    if (value instanceof Date) return value.getTime()
    const n = Number(value)
    if (!Number.isFinite(n) || n <= 0) throw new TypeError('scheduledTimestamp invalido: use Date, segundos Unix ou milissegundos')
    return n < 10_000_000_000 ? n * 1000 : n
}

const publicEntry = entry => entry && ({
    id: entry.id, jid: entry.jid, content: entry.content, options: entry.options,
    scheduledAt: entry.scheduledAt, status: entry.status,
    createdAt: entry.createdAt, sentAt: entry.sentAt, cancelledAt: entry.cancelledAt,
    error: entry.error, messageKey: entry.messageKey
})

export function createScheduledMessageManager({ send, store, onUpdate } = {}) {
    if (typeof send !== 'function') throw new TypeError('scheduledMessages: send e obrigatorio')
    const entries = new Map()
    const timers = new Map()

    const persist = async () => {
        if (!store?.save) return
        await store.save([...entries.values()].map(publicEntry))
    }
    const notify = entry => { try { onUpdate?.(publicEntry(entry)) } catch {} }
    const clearTimer = id => { const t = timers.get(id); if (t) clearTimeout(t); timers.delete(id) }

    const arm = entry => {
        clearTimer(entry.id)
        if (entry.status !== 'scheduled') return
        const delay = entry.scheduledAt - Date.now()
        const timer = setTimeout(() => { void run(entry.id) }, Math.min(Math.max(delay, 0), MAX_TIMER_MS))
        timer.unref?.()
        timers.set(entry.id, timer)
    }

    async function run(id) {
        const entry = entries.get(id)
        if (!entry || entry.status !== 'scheduled') return
        if (entry.scheduledAt > Date.now() + 1000) return arm(entry)
        entry.status = 'sending'; notify(entry)
        try {
            const sent = await send(entry.jid, entry.content, entry.options || {})
            entry.status = 'sent'; entry.sentAt = Date.now(); entry.messageKey = sent?.key
        } catch (error) {
            entry.status = 'failed'; entry.error = String(error?.message || error)
        }
        clearTimer(id); notify(entry); await persist().catch(() => {})
    }

    const manager = {
        async schedule(jid, content, scheduledTimestamp, options = {}) {
            if (!jid || !content || typeof content !== 'object') throw new TypeError('scheduleMessage(jid, content, scheduledTimestamp)')
            const entry = {
                id: crypto.randomUUID(), jid, content, options,
                scheduledAt: toTimestampMs(scheduledTimestamp),
                status: 'scheduled', createdAt: Date.now()
            }
            entries.set(entry.id, entry); arm(entry); notify(entry); await persist()
            return publicEntry(entry)
        },
        async cancel(id) {
            const entry = entries.get(id)
            if (!entry || entry.status !== 'scheduled') return false
            entry.status = 'cancelled'; entry.cancelledAt = Date.now()
            clearTimer(id); notify(entry); await persist()
            return true
        },
        get(id) { return publicEntry(entries.get(id)) },
        list(status) {
            return [...entries.values()]
                .filter(e => !status || e.status === status)
                .sort((a, b) => a.scheduledAt - b.scheduledAt)
                .map(publicEntry)
        },
        async restore() {
            if (!store?.load) return manager.list()
            const saved = await store.load()
            for (const raw of Array.isArray(saved) ? saved : []) {
                if (!raw?.id || !raw?.jid || raw.status !== 'scheduled') continue
                const entry = { ...raw }
                entries.set(entry.id, entry); arm(entry)
            }
            return manager.list()
        },
        stop() { for (const id of [...timers.keys()]) clearTimer(id) }
    }
    return manager
}
