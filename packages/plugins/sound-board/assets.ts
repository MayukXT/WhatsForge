export interface SoundAsset {
    id: string;
    name: string;
    bytes: ArrayBuffer;
    duration: number;
}
export const MAX_SOUND_BYTES = 2 * 1024 * 1024;
const MAX_LIBRARY_BYTES = 12 * 1024 * 1024;

/** Local audio is kept out of settings JSON and portable backups. */
export class SoundAssets {
    private opening?: Promise<IDBDatabase>;
    private closed = false;
    private db(): Promise<IDBDatabase> {
        if (this.closed) return Promise.reject(Error("Sound storage is closed."));
        if (this.opening) return this.opening;
        this.opening = new Promise((resolve, reject) => {
            const request = indexedDB.open("whatsforge.sounds", 1);
            request.onupgradeneeded = () => request.result.createObjectStore("assets", { keyPath: "id" });
            request.onerror = () => reject(Error("Could not open local sound storage."));
            request.onblocked = () => reject(Error("Sound storage is busy in another window."));
            request.onsuccess = () => {
                if (this.closed) {
                    request.result.close();
                    reject(Error("Sound storage is closed."));
                    return;
                }
                request.result.onversionchange = () => request.result.close();
                resolve(request.result);
            };
        });
        return this.opening;
    }
    async list(): Promise<SoundAsset[]> {
        const db = await this.db();
        return new Promise((resolve, reject) => {
            const request = db.transaction("assets").objectStore("assets").getAll();
            request.onsuccess = () => resolve(request.result as SoundAsset[]);
            request.onerror = () => reject(Error("Could not read saved sounds."));
        });
    }
    async put(asset: SoundAsset): Promise<void> {
        const db = await this.db();
        return new Promise((resolve, reject) => {
            const tx = db.transaction("assets", "readwrite");
            const store = tx.objectStore("assets");
            const existing = store.getAll();
            let limit = false;
            existing.onsuccess = () => {
                const others = (existing.result as SoundAsset[]).filter(item => item.id !== asset.id);
                if (
                    asset.bytes.byteLength > MAX_SOUND_BYTES ||
                    others.length >= 12 ||
                    others.reduce((sum, item) => sum + item.bytes.byteLength, asset.bytes.byteLength) >
                        MAX_LIBRARY_BYTES
                ) {
                    limit = true;
                    tx.abort();
                    return;
                }
                store.put(asset);
            };
            tx.oncomplete = () => resolve();
            tx.onabort = tx.onerror = () =>
                reject(
                    Error(
                        limit
                            ? "Sound library is full (12 sounds or 12 MB). Delete a saved sound first."
                            : "Could not save sound. Local storage may be full."
                    )
                );
        });
    }
    async remove(id: string): Promise<void> {
        const db = await this.db();
        return new Promise((resolve, reject) => {
            const tx = db.transaction("assets", "readwrite");
            tx.objectStore("assets").delete(id);
            tx.oncomplete = () => resolve();
            tx.onabort = tx.onerror = () => reject(Error("Could not delete the saved sound."));
        });
    }
    close(): void {
        this.closed = true;
        void this.opening?.then(
            db => db.close(),
            () => undefined
        );
    }
}

export async function decodeSound(bytes: ArrayBuffer): Promise<AudioBuffer> {
    if (!bytes.byteLength || bytes.byteLength > MAX_SOUND_BYTES)
        throw Error("Choose an MP3 or WAV file no larger than 2 MB.");
    const header = new Uint8Array(bytes, 0, Math.min(12, bytes.byteLength));
    const text = String.fromCharCode(...header);
    const wav = text.startsWith("RIFF") && text.slice(8, 12) === "WAVE";
    const mp3 = text.startsWith("ID3") || (header[0] === 0xff && (header[1]! & 0xe0) === 0xe0);
    if (!wav && !mp3) throw Error("This file is not an MP3 or WAV sound.");
    let decoded: AudioBuffer;
    try {
        decoded = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes.slice(0));
    } catch {
        throw Error("The sound could not be decoded. Try another MP3 or WAV file.");
    }
    if (
        !Number.isFinite(decoded.duration) ||
        decoded.duration <= 0 ||
        decoded.duration > 15 ||
        decoded.numberOfChannels > 2
    )
        throw Error("Choose a mono or stereo sound up to 15 seconds long.");
    return decoded;
}
