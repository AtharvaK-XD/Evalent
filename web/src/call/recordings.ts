// Recordings of your spoken answers, kept only in this browser (IndexedDB), never uploaded.

const DB = "evalent-recordings"
const STORE = "answers"
const SETTING = "evalent-keep-recordings"

export interface Recording {
    key: string
    interviewId: string
    /** -1 for the introduction, then 0-based question number. */
    questionIndex: number
    blob: Blob
    createdAt: number
}

export function keepRecordings(): boolean {
    try {
        return localStorage.getItem(SETTING) !== "off"
    } catch {
        return false
    }
}

export function setKeepRecordings(on: boolean) {
    try {
        localStorage.setItem(SETTING, on ? "on" : "off")
    } catch {
        // Not remembered in private browsing.
    }
}

function open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB, 1)
        request.onupgradeneeded = () => {
            const store = request.result.createObjectStore(STORE, { keyPath: "key" })
            store.createIndex("interview", "interviewId")
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
    })
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await open()
    try {
        return await new Promise<T>((resolve, reject) => {
            const request = work(db.transaction(STORE, mode).objectStore(STORE))
            request.onsuccess = () => resolve(request.result)
            request.onerror = () => reject(request.error)
        })
    } finally {
        db.close()
    }
}

export async function saveRecording(interviewId: string, questionIndex: number, blob: Blob) {
    const createdAt = Date.now()
    const record: Recording = { key: `${interviewId}:${createdAt}`, interviewId, questionIndex, blob, createdAt }
    await run("readwrite", (store) => store.put(record))
}

export async function listRecordings(interviewId: string): Promise<Recording[]> {
    const found = await run<Recording[]>("readonly", (store) => store.index("interview").getAll(interviewId))
    return found.sort((a, b) => a.createdAt - b.createdAt)
}

export async function deleteRecordings(interviewId: string) {
    const found = await listRecordings(interviewId)
    await Promise.all(found.map((r) => run("readwrite", (store) => store.delete(r.key))))
}

/** Removes every recording kept in this browser. */
export async function deleteRecordingsEverywhere() {
    await run("readwrite", (store) => store.clear())
}

/** Records the microphone while you answer. One recorder, restarted for each answer. */
export class AnswerRecorder {
    private recorder: MediaRecorder | null = null
    private chunks: Blob[] = []
    private stream: MediaStream | null = null

    async open() {
        if (this.stream || typeof MediaRecorder === "undefined") return
        this.stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        })
    }

    start() {
        if (!this.stream || this.recorder?.state === "recording") return
        this.chunks = []
        const type = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : ""
        this.recorder = new MediaRecorder(this.stream, type ? { mimeType: type } : undefined)
        this.recorder.ondataavailable = (event) => event.data.size && this.chunks.push(event.data)
        this.recorder.start(1000)
    }

    pause() {
        if (this.recorder?.state === "recording") this.recorder.pause()
    }

    resume() {
        if (this.recorder?.state === "paused") this.recorder.resume()
    }

    /** Stops and returns what was recorded, or null if nothing was. */
    stop(): Promise<Blob | null> {
        const recorder = this.recorder
        this.recorder = null
        if (!recorder || recorder.state === "inactive") return Promise.resolve(null)
        return new Promise((resolve) => {
            recorder.onstop = () => resolve(this.chunks.length ? new Blob(this.chunks, { type: recorder.mimeType }) : null)
            recorder.stop()
        })
    }

    close() {
        if (this.recorder?.state !== "inactive") this.recorder?.stop()
        this.recorder = null
        this.stream?.getTracks().forEach((track) => track.stop())
        this.stream = null
    }
}
