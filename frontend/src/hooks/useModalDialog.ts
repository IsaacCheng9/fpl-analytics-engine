import { type RefObject, useEffect, useRef } from "react";

const TABBABLE_SELECTOR = [
	"a[href]",
	"button:not([disabled])",
	"input:not([disabled])",
	"select:not([disabled])",
	"textarea:not([disabled])",
	"[tabindex]",
]
	.map((selector) => `${selector}:not([tabindex="-1"])`)
	.join(",");

// Move focus into an open dialog, keep Tab inside it, close it on Escape, and
// return focus to the opener afterwards. Attach the returned ref to the dialog
// element, which needs tabIndex={-1} to receive the initial focus.
export function useModalDialog(
	onClose: () => void,
): RefObject<HTMLDivElement | null> {
	const dialogRef = useRef<HTMLDivElement>(null);
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;

	useEffect(() => {
		const previousFocus =
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
		dialogRef.current?.focus();

		function trapTab(event: KeyboardEvent) {
			const dialog = dialogRef.current;
			if (dialog === null) {
				return;
			}
			const tabbable = dialog.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR);
			const first = tabbable[0] ?? dialog;
			const last = tabbable[tabbable.length - 1] ?? dialog;
			const active = document.activeElement;
			const isOutside = !dialog.contains(active);
			// Wrap at the edges only, and leave every other step to the browser.
			if (event.shiftKey) {
				if (isOutside || active === dialog || active === first) {
					event.preventDefault();
					last.focus();
				}
			} else if (isOutside || active === last) {
				event.preventDefault();
				first.focus();
			}
		}

		function onKeyDown(event: KeyboardEvent) {
			if (event.defaultPrevented) {
				return;
			}
			if (event.key === "Escape") {
				onCloseRef.current();
			} else if (event.key === "Tab") {
				trapTab(event);
			}
		}
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("keydown", onKeyDown);
			previousFocus?.focus();
		};
	}, []);

	return dialogRef;
}
