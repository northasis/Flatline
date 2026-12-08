import {spawn} from "node:child_process"
import {createServer} from "node:http"
import {isIP} from "node:net"
import {resolve} from "node:path"
import {fileURLToPath} from "node:url"

const REQUIRED_OPTIONS = ["Threads", "Hash", "MultiPV", "Skill Level", "UCI_LimitStrength", "UCI_Elo"]
const MAX_BODY_BYTES = 4096
const RATE_WINDOW_MS = 60_000
const HEALTH_CACHE_MS = 60_000

function validMove(move) {
    return typeof move === "string" && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move)
}

function validFen(fen) {
    if (typeof fen !== "string" || fen.length > 120) {
        return false
    }

    const fields = fen.split(" ")

    if (fields.length !== 6 || !/^[wb]$/.test(fields[1]) || !/^(?:-|[KQkq]+)$/.test(fields[2]) || !/^(?:-|[a-h][36])$/.test(fields[3]) || !/^\d+$/.test(fields[4]) || !/^[1-9]\d*$/.test(fields[5])) {
        return false
    }

    const ranks = fields[0].split("/")
    return ranks.length === 8 && ranks.every((rank) => /^[prnbqkPRNBQK1-8]+$/.test(rank) && [...rank].reduce((count, piece) => count + (/\d/.test(piece) ? Number(piece) : 1), 0) === 8)
}

function boundedInteger(value, minimum, maximum) {
    return Number.isInteger(value) && value >= minimum && value <= maximum
}

function validSettings(body) {
    return body && validFen(body.fen) && boundedInteger(body.timeMs, 100, 10000) && boundedInteger(body.depth, 1, 40) && boundedInteger(body.multiPv, 1, 3) && boundedInteger(body.threads, 1, 8) && boundedInteger(body.hash, 1, 256) && boundedInteger(body.skill, 0, 20) && typeof body.limitElo === "boolean" && boundedInteger(body.elo, 1320, 3190)
}

function json(response, status, value, headers = {}) {
    if (response.destroyed) {
        return
    }

    response.writeHead(status, {"Content-Type": "application/json", "Cache-Control": "no-store", ...headers})
    response.end(JSON.stringify(value))
}

async function readBody(request) {
    let body = ""

    for await (const chunk of request) {
        body += chunk.toString("utf8")

        if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
            throw new Error("Request too large")
        }
    }

    return JSON.parse(body)
}

export function runStockfish(enginePath, engineArgs, settings, signal) {
    return new Promise((resolveResult, rejectResult) => {
        if (signal?.aborted) {
            rejectResult(new Error("Search cancelled"))
            return
        }

        const child = spawn(enginePath, engineArgs, {stdio: ["pipe", "pipe", "ignore"], windowsHide: true})
        const options = {}
        const lines = new Map()
        const perspective = settings && settings.fen.split(" ")[1] === "b" ? -1 : 1
        let name
        let stage = "uci"
        let buffer = ""
        let finished = false
        const timeout = setTimeout(() => finish(new Error("Stockfish timed out")), settings ? settings.timeMs + 7000 : 5000)
        const abort = () => finish(new Error("Search cancelled"))
        signal?.addEventListener("abort", abort, {once: true})

        function finish(error, result) {
            if (finished) {
                return
            }

            finished = true
            clearTimeout(timeout)
            signal?.removeEventListener("abort", abort)
            child.kill()

            if (error) {
                rejectResult(error)
            } else {
                resolveResult(result)
            }
        }

        function identity() {
            const version = name && name.match(/^Stockfish\s+(\d+(?:\.\d+)?)(?:\s|$)/)?.[1]

            if (!version || REQUIRED_OPTIONS.some((option) => !options[option])) {
                throw new Error("Stockfish UCI options or version missing")
            }

            return {engine: name, version, options}
        }

        function handle(line) {
            if (line.startsWith("id name ")) {
                name = line.slice(8).trim()
            } else if (line.startsWith("option name ")) {
                const option = line.match(/^option name (.+?) type /)?.[1]

                if (option) {
                    options[option] = true
                }
            }

            if (line === "uciok" && stage === "uci") {
                try {
                    identity()
                } catch (error) {
                    finish(error)
                    return
                }

                if (settings) {
                    child.stdin.write(`setoption name Threads value ${settings.threads}\n`)
                    child.stdin.write(`setoption name Hash value ${settings.hash}\n`)
                    child.stdin.write(`setoption name MultiPV value ${settings.multiPv}\n`)
                    child.stdin.write(`setoption name Skill Level value ${settings.skill}\n`)
                    child.stdin.write(`setoption name UCI_LimitStrength value ${settings.limitElo}\n`)

                    if (settings.limitElo) {
                        child.stdin.write(`setoption name UCI_Elo value ${settings.elo}\n`)
                    }
                }

                stage = "ready"
                child.stdin.write("isready\n")
            } else if (line === "readyok" && stage === "ready") {
                if (!settings) {
                    finish(null, {ready: true, ...identity()})
                    return
                }

                stage = "search"
                child.stdin.write(`position fen ${settings.fen}\n`)
                child.stdin.write(`go depth ${settings.depth} movetime ${settings.timeMs}\n`)
            } else if (stage === "search" && line.startsWith("info ")) {
                const score = line.match(/\bscore (cp|mate) (-?\d+)/)
                const pv = line.match(/\bpv ((?:[a-h][1-8][a-h][1-8][qrbn]?\s*)+)/)
                const index = Number(line.match(/\bmultipv (\d+)/)?.[1] ?? 1)

                if (score && pv && index >= 1 && index <= settings.multiPv) {
                    const moves = pv[1].trim().split(/\s+/).filter(validMove)

                    if (moves.length > 0) {
                        const value = Number(score[2]) * perspective
                        lines.set(index, {pv: moves, [score[1] === "cp" ? "cp" : "mate"]: value})
                    }
                }
            } else if (stage === "search" && line.startsWith("bestmove ")) {
                const best = line.split(/\s+/)[1]

                if (!validMove(best)) {
                    finish(new Error("Stockfish returned no move"))
                    return
                }

                const variations = [...lines].sort((a, b) => a[0] - b[0]).map((entry) => entry[1])
                finish(null, {...identity(), best, lines: variations.length > 0 ? variations : [{pv: [best]}]})
            }
        }

        child.on("error", (error) => finish(error))
        child.on("close", (code) => finish(new Error(`Stockfish exited before finishing (${code})`)))
        child.stdin.on("error", () => {})
        child.stdout.on("data", (chunk) => {
            buffer += chunk.toString("utf8")

            if (buffer.length > 65536) {
                finish(new Error("Stockfish output exceeded limit"))
                return
            }

            while (!finished) {
                const newline = buffer.indexOf("\n")

                if (newline < 0) {
                    break
                }

                const line = buffer.slice(0, newline).trim()
                buffer = buffer.slice(newline + 1)

                try {
                    handle(line)
                } catch (error) {
                    finish(error)
                }
            }
        })
        child.stdin.write("uci\n")
    })
}

export function createStockfishServer({
    enginePath,
    engineArgs = [],
    token = "",
    workers = 2,
    maxQueue = 8,
    queueWaitMs = 3000,
    ratePerMinute = 12,
    maxTimeMs = 5000,
    maxThreads = 1,
    maxHash = 64,
    trustProxy = false,
}) {
    if (typeof enginePath !== "string" || enginePath.length === 0) {
        throw new Error("Set STOCKFISH_PATH to the Stockfish executable")
    }

    for (const [name, value, minimum, maximum] of [
        ["workers", workers, 1, 64], ["maxQueue", maxQueue, 0, 256],
        ["queueWaitMs", queueWaitMs, 100, 7000], ["ratePerMinute", ratePerMinute, 1, 600],
        ["maxTimeMs", maxTimeMs, 100, 10000], ["maxThreads", maxThreads, 1, 8],
        ["maxHash", maxHash, 1, 256],
    ]) {
        if (!boundedInteger(value, minimum, maximum)) {
            throw new Error(`Invalid ${name}`)
        }
    }

    const pending = []
    const clientJobs = new Map()
    const rate = new Map()
    let active = 0
    let healthExpires = 0
    let healthResult
    let healthJob

    function clientAddress(request) {
        const forwarded = request.headers["x-real-ip"]
        return trustProxy && typeof forwarded === "string" && isIP(forwarded) ? forwarded : request.socket.remoteAddress
    }

    function withinRate(client) {
        const now = Date.now()
        let entry = rate.get(client)

        if (!entry || entry.expires <= now) {
            entry = {count: 0, expires: now + RATE_WINDOW_MS}
            rate.set(client, entry)
        }

        entry.count += 1

        if (rate.size > 10_000) {
            for (const [address, item] of rate) {
                if (item.expires <= now || rate.size > 10_000) {
                    rate.delete(address)
                }
            }
        }

        return entry.count <= ratePerMinute
    }

    function release(job) {
        clearTimeout(job.timer)
        job.response.off("close", job.onClose)

        if (clientJobs.get(job.client) === job) {
            clientJobs.delete(job.client)
        }
    }

    function removeQueued(job) {
        const index = pending.indexOf(job)

        if (index >= 0) {
            pending.splice(index, 1)
            release(job)
        }
    }

    function pump() {
        while (active < workers && pending.length > 0) {
            const job = pending.shift()
            clearTimeout(job.timer)

            if (job.controller.signal.aborted) {
                release(job)
                continue
            }

            job.running = true
            active += 1
            runStockfish(enginePath, engineArgs, job.settings, job.controller.signal)
                .then((result) => json(job.response, 200, result))
                .catch((error) => {
                    if (!job.controller.signal.aborted) {
                        json(job.response, 503, {error: error.message})
                    }
                })
                .finally(() => {
                    active -= 1
                    release(job)
                    pump()
                })
        }
    }

    return createServer(async (request, response) => {
        if (token && request.headers.authorization !== `Bearer ${token}`) {
            json(response, 401, {error: "Unauthorized"})
            return
        }

        if (request.method === "GET" && request.url === "/health") {
            if (!healthJob && Date.now() >= healthExpires) {
                healthJob = runStockfish(enginePath, engineArgs)
                    .then((result) => {
                        healthResult = {status: 200, body: result}
                        healthExpires = Date.now() + HEALTH_CACHE_MS
                    })
                    .catch((error) => {
                        healthResult = {status: 503, body: {ready: false, error: error.message}}
                        healthExpires = Date.now() + 5000
                    })
                    .finally(() => {
                        healthJob = null
                    })
            }

            if (healthJob) {
                await healthJob
            }

            json(response, healthResult.status, healthResult.body)
            return
        }

        if (request.method !== "POST" || request.url !== "/analyze") {
            json(response, 404, {error: "Route not found"})
            return
        }

        const client = clientAddress(request)

        if (!withinRate(client) || clientJobs.has(client) || active >= workers && pending.length >= maxQueue) {
            json(response, 429, {error: "Search capacity reached"}, {"Retry-After": "3"})
            return
        }

        let settings

        try {
            settings = await readBody(request)
        } catch {
            json(response, 400, {error: "Invalid JSON request"})
            return
        }

        if (!validSettings(settings)) {
            json(response, 400, {error: "Invalid FEN or search settings"})
            return
        }

        if (response.destroyed || clientJobs.has(client) || active >= workers && pending.length >= maxQueue) {
            json(response, 429, {error: "Search capacity reached"}, {"Retry-After": "3"})
            return
        }

        settings.timeMs = Math.min(settings.timeMs, maxTimeMs)
        settings.threads = Math.min(settings.threads, maxThreads)
        settings.hash = Math.min(settings.hash, maxHash)
        const controller = new AbortController()
        const job = {settings, client, response, controller, running: false}
        job.onClose = () => {
            if (!response.writableFinished) {
                controller.abort()

                if (!job.running) {
                    removeQueued(job)
                }
            }
        }
        response.once("close", job.onClose)
        clientJobs.set(client, job)
        job.timer = setTimeout(() => {
            if (!job.running) {
                removeQueued(job)
                json(response, 429, {error: "Queue wait exceeded"}, {"Retry-After": "3"})
            }
        }, queueWaitMs)
        pending.push(job)
        pump()
    })
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
    const server = createStockfishServer({
        enginePath: process.env.STOCKFISH_PATH,
        token: process.env.ROCHESS_STOCKFISH_TOKEN,
        workers: Number(process.env.ROCHESS_WORKERS || 2),
        maxQueue: Number(process.env.ROCHESS_QUEUE || 8),
        ratePerMinute: Number(process.env.ROCHESS_RATE_PER_MINUTE || 12),
        trustProxy: process.env.ROCHESS_TRUST_PROXY === "1",
    })
    const port = Number(process.env.PORT || process.env.ROCHESS_STOCKFISH_PORT || 8765)
    const bind = process.env.ROCHESS_BIND || "127.0.0.1"

    if (!boundedInteger(port, 1, 65535)) {
        throw new Error("Invalid ROCHESS_STOCKFISH_PORT")
    }

    server.requestTimeout = 10_000
    server.listen(port, bind, () => console.log(`Stockfish API listening on ${bind}:${port}`))
}
