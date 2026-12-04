import {
    base64ToArrayBuffer,
    deleteHostSoundAsset,
    mirrorHostSoundAsset,
    readHostSoundAssets,
    readHostSoundMeta,
    requestHostSoundAssets
} from "@whatsforge/core";

export interface SoundAsset {
    id: string;
    name: string;
    bytes: ArrayBuffer;
    duration: number;
}
export const MAX_SOUND_BYTES = 10 * 1024 * 1024;
const MAX_LIBRARY_BYTES = 50 * 1024 * 1024;
const MAX_SOUND_COUNT = 50;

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
        const existing = await new Promise<SoundAsset[]>((resolve, reject) => {
            const request = db.transaction("assets").objectStore("assets").getAll();
            request.onsuccess = () => resolve(request.result as SoundAsset[]);
            request.onerror = () => reject(Error("Could not read saved sounds."));
        });

        let hostRecords = readHostSoundAssets();
        const metaRecords = readHostSoundMeta();
        const seenIds = new Set(existing.map(item => item.id));
        const hostRecordIds = new Set(hostRecords.map(record => record.id));
        const missingFromHostAssets = metaRecords.some(
            record => !seenIds.has(record.id) && !hostRecordIds.has(record.id)
        );
        if (
            missingFromHostAssets ||
            hostRecords.some(record => !seenIds.has(record.id)) ||
            existing.length === 0
        ) {
            const hydrated = await requestHostSoundAssets(missingFromHostAssets).catch(() => hostRecords);
            if (hydrated.length > 0) hostRecords = hydrated;
        }
        const missingRecords = hostRecords.filter(record => !seenIds.has(record.id));
        if (missingRecords.length === 0) return existing;

        const restored: SoundAsset[] = [];
        let totalBytes = existing.reduce((sum, item) => sum + item.bytes.byteLength, 0);
        for (const record of missingRecords) {
            if (existing.length + restored.length >= MAX_SOUND_COUNT) break;
            try {
                const bytes = base64ToArrayBuffer(record.base64);
                if (
                    bytes.byteLength === 0 ||
                    bytes.byteLength > MAX_SOUND_BYTES ||
                    totalBytes + bytes.byteLength > MAX_LIBRARY_BYTES
                ) {
                    continue;
                }
                totalBytes += bytes.byteLength;
                seenIds.add(record.id);
                restored.push({
                    id: record.id,
                    name: record.name,
                    duration: record.duration,
                    bytes
                });
            } catch {
                // Skip malformed host base64 records without blocking valid sounds.
            }
        }
        if (restored.length === 0) return existing;

        await new Promise<void>(resolve => {
            const tx = db.transaction("assets", "readwrite");
            const store = tx.objectStore("assets");
            for (const asset of restored) store.put(asset);
            tx.oncomplete = () => resolve();
            tx.onabort = tx.onerror = () => resolve();
        });
        return [...existing, ...restored];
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
                    others.length >= MAX_SOUND_COUNT ||
                    others.reduce((sum, item) => sum + item.bytes.byteLength, asset.bytes.byteLength) >
                        MAX_LIBRARY_BYTES
                ) {
                    limit = true;
                    tx.abort();
                    return;
                }
                store.put(asset);
            };
            tx.oncomplete = () => {
                mirrorHostSoundAsset(asset);
                resolve();
            };
            tx.onabort = tx.onerror = () =>
                reject(
                    Error(
                        limit
                            ? "Sound library is full (50 sounds or 50 MB). Delete a saved sound first."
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
            tx.oncomplete = () => {
                deleteHostSoundAsset(id);
                resolve();
            };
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

function hasSupportedAudioHeader(bytes: ArrayBuffer): boolean {
    const header = new Uint8Array(bytes, 0, Math.min(12, bytes.byteLength));
    const text = String.fromCharCode(...header);
    const wav = text.startsWith("RIFF") && text.slice(8, 12) === "WAVE";
    const mp3 = text.startsWith("ID3") || (header[0] === 0xff && (header[1]! & 0xe0) === 0xe0);
    const ogg = text.startsWith("OggS");
    const flac = text.startsWith("fLaC");
    const m4a = text.slice(4, 8) === "ftyp";
    const webm =
        header.length >= 4 &&
        header[0] === 0x1a &&
        header[1] === 0x45 &&
        header[2] === 0xdf &&
        header[3] === 0xa3;
    return wav || mp3 || ogg || flac || m4a || webm;
}

export async function decodeSound(bytes: ArrayBuffer): Promise<AudioBuffer> {
    if (!bytes.byteLength || bytes.byteLength > MAX_SOUND_BYTES)
        throw Error("Choose an audio file no larger than 10 MB.");
    if (!hasSupportedAudioHeader(bytes)) throw Error("Choose an audio file (MP3, WAV, OGG, M4A, or WebM).");
    let decoded: AudioBuffer;
    try {
        decoded = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes.slice(0));
    } catch {
        throw Error("The sound could not be decoded. Try another audio file.");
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
