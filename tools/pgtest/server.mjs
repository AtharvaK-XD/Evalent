// Throwaway in-memory Postgres for tests. Nothing is written to disk.
// Usage: node server.mjs <port>
import { PGlite } from "@electric-sql/pglite"
import { vector } from "@electric-sql/pglite-pgvector"
import { PGLiteSocketServer } from "@electric-sql/pglite-socket"

const port = Number(process.argv[2])
const db = await PGlite.create({ extensions: { vector } })
const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1", maxConnections: 4 })
await server.start()
console.log("READY")

// Exit when the test process closes our stdin, so no server is left behind.
process.stdin.resume()
process.stdin.on("end", async () => {
    await server.stop()
    await db.close()
    process.exit(0)
})
