import assert from "node:assert/strict"
import {once} from "node:events"
import {resolve} from "node:path"
import {test} from "node:test"
import {createStockfishServer} from "../server.mjs"

const fixture = resolve("Games/RoChess/Server/Tests/fixture.mjs")
const fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
const settings = {fen, timeMs: 250, depth: 12, multiPv: 1, threads: 1, hash: 64, skill: 8, limitElo: false, elo: 1320}

test("the optional server verifies UCI options and applies real Skill Level", async () => {
    const server = createStockfishServer({enginePath: process.execPath, engineArgs: [fixture], token: "secret"})
    server.listen(0, "127.0.0.1")
    await once(server, "listening")

    try {
        const base = `http://127.0.0.1:${server.address().port}`
        const unauthorized = await fetch(`${base}/health`)
        assert.equal(unauthorized.status, 401)

        const headers = {Authorization: "Bearer secret", "Content-Type": "application/json"}
        const health = await fetch(`${base}/health`, {headers})
        const checked = await health.json()
        assert.equal(health.status, 200)
        assert.equal(checked.version, "17.1")
        assert.equal(checked.options["Skill Level"], true)

        const search = await fetch(`${base}/analyze`, {method: "POST", headers, body: JSON.stringify(settings)})
        const result = await search.json()
        assert.equal(search.status, 200)
        assert.equal(result.best, "d2d4")
        assert.equal(result.lines[0].cp, 63)
        assert.deepEqual(result.lines[0].pv, ["e2e4", "e7e5"])

        const black = await fetch(`${base}/analyze`, {method: "POST", headers, body: JSON.stringify({...settings, fen: fen.replace(" w ", " b "), skill: 20})})
        assert.equal((await black.json()).lines[0].cp, 63)

        const bad = await fetch(`${base}/analyze`, {method: "POST", headers, body: JSON.stringify({...settings, fen: "startpos\nquit"})})
        assert.equal(bad.status, 400)
    } finally {
        server.close()
        await once(server, "close")
    }
})
