export const PRELOAD_RECOVERY_STORAGE_KEY = "fpl-analytics:preload-recovery-at";
export const PRELOAD_RECOVERY_GUARD_TTL_MS = 30_000;

export interface PreloadRecoveryOptions {
	target?: EventTarget;
	storage?: Storage | null;
	reload?: () => void;
	now?: () => number;
	guardTtlMs?: number;
}

type GuardState =
	| { status: "unavailable" }
	| { status: "empty" }
	| { status: "invalid" }
	| { status: "active"; timestamp: number; remainingMs: number }
	| { status: "expired" };

function getDefaultStorage(): Storage | null {
	try {
		return window.sessionStorage;
	} catch {
		return null;
	}
}

function readGuardState(
	storage: Storage | null,
	nowMs: number,
	guardTtlMs: number,
): GuardState {
	if (!storage) {
		return { status: "unavailable" };
	}
	let raw: string | null;
	try {
		raw = storage.getItem(PRELOAD_RECOVERY_STORAGE_KEY);
	} catch {
		return { status: "unavailable" };
	}
	if (raw === null) {
		return { status: "empty" };
	}
	const timestamp = Number(raw);
	if (!Number.isFinite(timestamp)) {
		return { status: "invalid" };
	}
	const elapsed = nowMs - timestamp;
	if (elapsed < 0 || elapsed >= guardTtlMs) {
		return { status: "expired" };
	}
	return {
		status: "active",
		timestamp,
		remainingMs: guardTtlMs - elapsed,
	};
}

function clearGuard(storage: Storage | null): void {
	if (!storage) {
		return;
	}
	try {
		storage.removeItem(PRELOAD_RECOVERY_STORAGE_KEY);
	} catch {
		// Ignore restricted storage environments.
	}
}

function writeGuard(storage: Storage | null, timestamp: number): boolean {
	if (!storage) {
		return false;
	}
	try {
		storage.setItem(PRELOAD_RECOVERY_STORAGE_KEY, String(timestamp));
		return true;
	} catch {
		return false;
	}
}

/**
 * Listen for Vite's stale-chunk preload error and perform a one-shot reload.
 *
 * A timestamped sessionStorage guard prevents reload loops if the chunk still
 * fails immediately after reloading, and clears itself once the reloaded page
 * settles cleanly so a later deployment can still recover automatically.
 */
export function installPreloadRecovery(
	options: PreloadRecoveryOptions = {},
): () => void {
	const target = options.target ?? window;
	const storage =
		options.storage === undefined ? getDefaultStorage() : options.storage;
	const reload = options.reload ?? (() => window.location.reload());
	const now = options.now ?? (() => Date.now());
	const guardTtlMs = options.guardTtlMs ?? PRELOAD_RECOVERY_GUARD_TTL_MS;

	let clearTimer: ReturnType<typeof setTimeout> | null = null;
	const cancelClearTimer = () => {
		if (clearTimer !== null) {
			globalThis.clearTimeout(clearTimer);
			clearTimer = null;
		}
	};

	const initialState = readGuardState(storage, now(), guardTtlMs);
	if (initialState.status === "invalid" || initialState.status === "expired") {
		clearGuard(storage);
	} else if (initialState.status === "active") {
		// Wait until the reloaded page settles before clearing the guard so an
		// immediate broken lazy chunk on mount cannot trigger a reload loop.
		clearTimer = globalThis.setTimeout(() => {
			clearTimer = null;
			clearGuard(storage);
		}, initialState.remainingMs);
	}

	const onPreloadError = () => {
		const nowMs = now();
		const state = readGuardState(storage, nowMs, guardTtlMs);
		if (state.status === "unavailable" || state.status === "active") {
			// Let the error propagate to ErrorBoundary instead of looping.
			return;
		}
		if (!writeGuard(storage, nowMs)) {
			return;
		}
		cancelClearTimer();
		// Leave the event uncanceled so Vite rethrows the original chunk error
		// for ErrorBoundary's reload-only fallback while the reload begins.
		reload();
	};

	target.addEventListener("vite:preloadError", onPreloadError);
	return () => {
		target.removeEventListener("vite:preloadError", onPreloadError);
		cancelClearTimer();
	};
}
