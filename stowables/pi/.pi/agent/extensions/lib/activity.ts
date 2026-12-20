import { isDeepStrictEqual } from "node:util";
import type { EventBus } from "@earendil-works/pi-coding-agent";

/**
 * Event-bus channel observers emit on to register for background-work activity.
 * Providers listen from their extension factory; observers register from
 * `session_start` or later, so every provider is already listening.
 */
export const ACTIVITY_OBSERVE_CHANNEL = "pi.activity.observe";

export interface ActivityTask {
    id: string;
    label: string;
    startedAt: number;
}

/** One provider's aggregate state: `active` while it has outstanding finite work. */
export interface ActivityUpdate {
    source: string;
    sessionId: string;
    active: boolean;
    /** Complete replacement, independent of busy state. Omission means no tasks. */
    tasks?: ActivityTask[];
}

/**
 * Payload an observer emits on {@link ACTIVITY_OBSERVE_CHANNEL}. Each provider calls
 * `onActivity` with its current state immediately, then on every transition, until
 * `signal` aborts. Observers should drop updates whose `sessionId` is not their own.
 */
export interface ActivityObserveRequest {
    onActivity(update: ActivityUpdate): void;
    signal: AbortSignal;
}

export interface ActivityProvider {
    /** Binds a freshly initialized session and reports it inactive. */
    start(sessionId: string): void;
    /** Reports the bound session's state; updates for any other session are ignored. */
    set(sessionId: string, active: boolean): void;
    /** Removes the bus subscription and every observer; safe to call more than once. */
    dispose(): void;
}

function parseRequest(value: unknown): ActivityObserveRequest | undefined {
    if (!value || typeof value !== "object") return undefined;
    const request = value as Partial<ActivityObserveRequest>;
    if (typeof request.onActivity !== "function") return undefined;
    const signal = request.signal;
    if (
        !signal ||
        typeof signal.aborted !== "boolean" ||
        typeof signal.addEventListener !== "function"
    )
        return undefined;
    return request as ActivityObserveRequest;
}

/**
 * Exposes one source's activity to whichever observers register. Must be created in
 * the extension factory so the observe listener exists before any `session_start`.
 * Observers own their interpretation; the provider never knows who is listening.
 */
export function createActivityProvider(
    bus: EventBus,
    source: string,
    snapshot?: () => ActivityTask[],
): ActivityProvider {
    const observers = new Set<ActivityObserveRequest>();
    let current: ActivityUpdate | undefined;
    let disposed = false;

    const notify = (observer: ActivityObserveRequest): void => {
        if (!current) return;
        // An observer's failure must never break the provider's job lifecycle.
        try {
            observer.onActivity(structuredClone(current));
        } catch {
            /* Ignored. */
        }
    };

    const unsubscribe = bus.on(ACTIVITY_OBSERVE_CHANNEL, (value: unknown) => {
        const request = parseRequest(value);
        if (disposed || !request || request.signal.aborted) return;
        if (observers.size === 0 && current) current = read(current.sessionId, current.active);
        observers.add(request);
        request.signal.addEventListener(
            "abort",
            () => {
                observers.delete(request);
                if (!observers.size && current) delete current.tasks;
            },
            { once: true },
        );
        notify(request);
    });

    function read(sessionId: string, active: boolean): ActivityUpdate {
        const tasks = snapshot?.();
        return tasks?.length ? { sessionId, source, active, tasks } : { sessionId, source, active };
    }
    const publish = (next: ActivityUpdate): void => {
        current = next;
        observers.forEach(notify);
    };

    return {
        start(sessionId) {
            if (disposed) return;
            publish({ source, sessionId, active: false });
        },
        set(sessionId, active) {
            if (disposed || current?.sessionId !== sessionId) return;
            if (!observers.size) {
                current.active = active;
                return;
            }
            const next = read(sessionId, active);
            if (!isDeepStrictEqual(current, next)) publish(next);
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            unsubscribe();
            observers.clear();
            current = undefined;
        },
    };
}
