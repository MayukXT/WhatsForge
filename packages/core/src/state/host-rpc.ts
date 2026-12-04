const RPC_RESOLVE_SYMBOL = Symbol.for("whatsforge.rpc.resolve");

type PendingResolver = (result: Record<string, unknown>) => void;
const pending = new Map<number, PendingResolver>();
let nextReqId = 1;
let rpcInstalled = false;

function ensureRpcReceiver(): void {
    if (rpcInstalled) return;
    rpcInstalled = true;
    (globalThis as Record<PropertyKey, unknown>)[RPC_RESOLVE_SYMBOL] = (
        id: number,
        response: Record<string, unknown>
    ) => {
        const resolve = pending.get(id);
        if (!resolve) return;
        pending.delete(id);
        resolve(response ?? { ok: false, error: "Empty response" });
    };
}

export function requestHost(
    send: (payload: string) => void,
    body: Record<string, unknown>,
    timeoutMs: number,
    timeoutMessage: string
): Promise<Record<string, unknown>> {
    ensureRpcReceiver();
    const reqId = nextReqId++;
    return new Promise(resolve => {
        const timer = setTimeout(() => {
            if (pending.delete(reqId)) {
                resolve({ ok: false, error: timeoutMessage });
            }
        }, timeoutMs);
        pending.set(reqId, res => {
            clearTimeout(timer);
            resolve(res);
        });
        try {
            send(JSON.stringify({ reqId, ...body }));
        } catch (err) {
            pending.delete(reqId);
            clearTimeout(timer);
            resolve({ ok: false, error: err instanceof Error ? err.message : String(err) });
        }
    });
}
