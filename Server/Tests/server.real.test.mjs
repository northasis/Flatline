import assert from "node:assert/strict"
import {once} from "node:events"
import {test} from "node:test"
import {createStockfishServer} from "../server.mjs"

test("official Stockfish binary answers health and skill-limited analysis", {skip: !process.env.STOCKFISH_PATH}, async () => {
    const server = createStockfishServer({enginePath: process.env.STOCKFISH_PATH})
    server.listen(0, "127.0.0.1")
    await once(server, "listening")

    try {
        const base = `http://127.0.0.1:${server.address().port}`
        const healthResponse = await fetch(`${base}/health`)
        const health = await healthResponse.json()
        assert.equal(healthResponse.status, 200)
        assert.equal(health.ready, true)
        assert.equal(health.options["Skill Level"], true)

        const options = {
            fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            timeMs: 300, depth: 8, multiPv: 2, threads: 1, hash: 64,
            skill: 5, limitElo: false, elo: 1320,
        }
        const response = await fetch(`${base}/analyze`, {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify(options),
        })
        const analysis = await response.json()
        assert.equal(response.status, 200, analysis.error)
        assert.equal(analysis.version, health.version)
        assert.match(analysis.best, /^[a-h][1-8][a-h][1-8][qrbn]?$/)
        assert.ok(analysis.lines.length > 0)
    } finally {
        server.close()
        await once(server, "close")
    }
})
