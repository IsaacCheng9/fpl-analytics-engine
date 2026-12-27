import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
	installPreloadRecovery,
	PRELOAD_RECOVERY_GUARD_TTL_MS,
	PRELOAD_RECOVERY_STORAGE_KEY,
} from "./preloadRecovery";

function dispatchPreloadError(target: EventTarget): Event {
	const event = new Event("vite:preloadError", { cancelable: true });
	target.dispatchEvent(event);
	return event;
}

describe("installPreloadRecovery", () => {
	beforeEach(() => {
		window.sessionStorage.clear();
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-04-01T12:00:00Z"));
	});

	afterEach(() => {
		window.sessionStorage.clear();
		vi.useRealTimers();
	});

	test("reloads once on vite:preloadError and suppresses repeat reloads within the cooldown", () => {
		const target = new EventTarget();
		const reload = vi.fn();
		const uninstall = installPreloadRecovery({
			target,
			storage: window.sessionStorage,
			reload,
		});

		// Leave the event uncanceled so Vite rethrows the original chunk error
		// instead of resolving undefined before the reload completes.
		const first = dispatchPreloadError(target);
		expect(first.defaultPrevented).toBe(false);
		expect(reload).toHaveBeenCalledTimes(1);
		expect(
			window.sessionStorage.getItem(PRELOAD_RECOVERY_STORAGE_KEY),
		).not.toBeNull();

		// A second error right after reload must not trigger a reload loop.
		const second = dispatchPreloadError(target);
		expect(second.defaultPrevented).toBe(false);
		expect(reload).toHaveBeenCalledTimes(1);

		uninstall();
	});

	test("clears the guard after a reloaded page settles cleanly so a later deploy can recover", () => {
		const target = new EventTarget();
		const reload = vi.fn();
		window.sessionStorage.setItem(
			PRELOAD_RECOVERY_STORAGE_KEY,
			String(Date.now()),
		);

		const uninstall = installPreloadRecovery({
			target,
			storage: window.sessionStorage,
			reload,
		});

		// Immediate failure during mount stays guarded against loops.
		const early = dispatchPreloadError(target);
		expect(early.defaultPrevented).toBe(false);
		expect(reload).not.toHaveBeenCalled();

		// Once the page settles past the TTL, the guard is cleared.
		vi.advanceTimersByTime(PRELOAD_RECOVERY_GUARD_TTL_MS);
		expect(
			window.sessionStorage.getItem(PRELOAD_RECOVERY_STORAGE_KEY),
		).toBeNull();

		const later = dispatchPreloadError(target);
		expect(later.defaultPrevented).toBe(false);
		expect(reload).toHaveBeenCalledTimes(1);

		uninstall();
	});

	test("clears expired or malformed guards on startup", () => {
		const target = new EventTarget();
		const reload = vi.fn();
		window.sessionStorage.setItem(PRELOAD_RECOVERY_STORAGE_KEY, "not-a-number");

		const uninstall = installPreloadRecovery({
			target,
			storage: window.sessionStorage,
			reload,
		});
		expect(
			window.sessionStorage.getItem(PRELOAD_RECOVERY_STORAGE_KEY),
		).toBeNull();

		const event = dispatchPreloadError(target);
		expect(event.defaultPrevented).toBe(false);
		expect(reload).toHaveBeenCalledTimes(1);

		uninstall();
	});

	test("does not reload when sessionStorage is unavailable or throws", () => {
		const target = new EventTarget();
		const reload = vi.fn();
		const brokenStorage = {
			getItem: () => {
				throw new Error("SecurityError");
			},
			setItem: () => {
				throw new Error("SecurityError");
			},
			removeItem: () => {
				throw new Error("SecurityError");
			},
		} as unknown as Storage;

		const uninstallNull = installPreloadRecovery({
			target,
			storage: null,
			reload,
		});
		const first = dispatchPreloadError(target);
		expect(first.defaultPrevented).toBe(false);
		expect(reload).not.toHaveBeenCalled();
		uninstallNull();

		const uninstallBroken = installPreloadRecovery({
			target,
			storage: brokenStorage,
			reload,
		});
		const second = dispatchPreloadError(target);
		expect(second.defaultPrevented).toBe(false);
		expect(reload).not.toHaveBeenCalled();
		uninstallBroken();
	});

	test("does not reload when the guard cannot be written", () => {
		const target = new EventTarget();
		const reload = vi.fn();
		const setItem = vi.fn(() => {
			throw new DOMException("Storage is full", "QuotaExceededError");
		});
		const fullStorage = {
			getItem: () => null,
			setItem,
			removeItem: () => {},
		} as unknown as Storage;

		const uninstall = installPreloadRecovery({
			target,
			storage: fullStorage,
			reload,
		});
		const event = dispatchPreloadError(target);
		expect(setItem).toHaveBeenCalledTimes(1);
		expect(event.defaultPrevented).toBe(false);
		expect(reload).not.toHaveBeenCalled();

		uninstall();
	});
});
