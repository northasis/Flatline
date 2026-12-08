import {createInterface} from "node:readline"

let skill = 20
let side = "w"
const searchDelayMs = Number(process.argv[2] || 0)
const lines = createInterface({input: process.stdin})

lines.on("line", (line) => {
    if (line === "uci") {
        process.stdout.write("id name Stockfish 17.1\n")

        for (const name of ["Threads", "Hash", "MultiPV", "Skill Level", "UCI_LimitStrength", "UCI_Elo"]) {
            process.stdout.write(`option name ${name} type spin default 1 min 0 max 9999\n`)
        }

        process.stdout.write("uciok\n")
    } else if (line === "isready") {
        process.stdout.write("readyok\n")
    } else if (line.startsWith("setoption name Skill Level value ")) {
        skill = Number(line.slice("setoption name Skill Level value ".length))
    } else if (line.startsWith("position fen ")) {
        side = line.split(" ")[3]
    } else if (line.startsWith("go ")) {
        const reply = () => {
            process.stdout.write(`info depth 12 multipv 1 score cp ${side === "b" ? -63 : 63} pv e2e4 e7e5\n`)
            process.stdout.write(`bestmove ${skill < 10 ? "d2d4" : "e2e4"}\n`)
        }

        if (searchDelayMs > 0) {
            setTimeout(reply, searchDelayMs)
        } else {
            reply()
        }
    }
})
