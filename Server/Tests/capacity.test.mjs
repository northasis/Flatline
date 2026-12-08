import assert from "node:assert/strict"
import {once} from "node:events"
import {resolve} from "node:path"
import {test} from "node:test"
import {createStockfishServer} from "../server.mjs"

const fixture = resolve("Games/RoChess/Server/Tests/fixture.mjs")
const settings = {
    fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    timeMs: 250, depth: 12, multiPv: 1, threads: 8, hash: 256,
    skill: 8, limitElo: false, elo: 1320,
}

async function withServer(options, callback) {
    const server = createStockfishServer({
        enginePath: process.execPath,
        engineArgs: [fixture, "400"],
        workers: 1,
        maxQueue: 1,
        queueWaitMs: 2000,
        trustProxy: true,
        ...options,
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")

    try {
        await callback(`http://127.0.0.1:${server.address().port}`)
    } finally {
        server.closeAllConnections()
        server.close()
        await once(server, "close")
    }
}

function search(base, client, signal) {
    return fetch(`${base}/analyze`, {
        method: "POST",
        headers: {"Content-Type": "application/json", "X-Real-IP": client},
        body: JSON.stringify(settings),
        signal,
    })
}

test("shared searches are queued, limited per client, and bounded globally", async () => {
    await withServer({}, async (base) => {
        const first = search(base, "192.0.2.1")
        await new Promise((resolve) => setTimeout(resolve, 120))
        const second = search(base, "192.0.2.2")
        await new Promise((resolve) => setTimeout(resolve, 40))

        const duplicate = await search(base, "192.0.2.2")
        const full = await search(base, "192.0.2.3")
        assert.equal(duplicate.status, 429)
        assert.equal(full.status, 429)
        assert.equal(duplicate.headers.get("retry-after"), "3")
        assert.equal((await first).status, 200)
        assert.equal((await second).status, 200)
    })
})

test("queue deadlines and abandoned clients free capacity", async () => {
    await withServer({queueWaitMs: 150}, async (base) => {
        const first = search(base, "192.0.2.4")
        await new Promise((resolve) => setTimeout(resolve, 120))
        const waiting = await search(base, "192.0.2.5")
        assert.equal(waiting.status, 429)
        assert.match((await waiting.json()).error, /Queue wait/)
        assert.equal((await first).status, 200)
    })

    await withServer({}, async (base) => {
        const first = search(base, "192.0.2.6")
        await new Promise((resolve) => setTimeout(resolve, 120))
        const cancelled = new AbortController()
        const abandoned = search(base, "192.0.2.7", cancelled.signal)
        await new Promise((resolve) => setTimeout(resolve, 80))
        cancelled.abort()
        await assert.rejects(abandoned, {name: "AbortError"})
        await new Promise((resolve) => setTimeout(resolve, 50))
        assert.equal((await search(base, "192.0.2.8")).status, 200)
        assert.equal((await first).status, 200)
    })
})

test("disconnecting an active client releases its engine worker", async () => {
    await withServer({maxQueue: 0}, async (base) => {
        const cancelled = new AbortController()
        const abandoned = search(base, "192.0.2.11", cancelled.signal)
        await new Promise((resolve) => setTimeout(resolve, 120))
        cancelled.abort()
        await assert.rejects(abandoned, {name: "AbortError"})
        await new Promise((resolve) => setTimeout(resolve, 60))
        assert.equal((await search(base, "192.0.2.12")).status, 200)
    })
})

test("rate limits use the proxy-authored IP and leave cached health accessible", async () => {
    await withServer({ratePerMinute: 1}, async (base) => {
        const health = await fetch(`${base}/health`)
        assert.equal(health.status, 200)
        assert.equal((await fetch(`${base}/health`)).status, 200)
        assert.equal((await search(base, "192.0.2.9")).status, 200)
        assert.equal((await search(base, "192.0.2.9")).status, 429)
        assert.equal((await search(base, "192.0.2.10")).status, 200)
    })
})
