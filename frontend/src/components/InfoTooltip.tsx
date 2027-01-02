import { Info } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

// An info icon trigger that shows its tooltip on hover/focus and toggles it on
// click. The bubble is portalled to the body and fixed-positioned so a
// parent's overflow (e.g. the scrollable table) never clips it.
export function InfoTooltip({
	text,
	label = "Show explanation",
	maxWidthPx = 256,
}: {
	text: string;
	label?: string;
	maxWidthPx?: number;
}) {
	const [pinned, setPinned] = useState(false);
	const [hovered, setHovered] = useState(false);
	const [focused, setFocused] = useState(false);
	const buttonRef = useRef<HTMLButtonElement>(null);
	const tooltipRef = useRef<HTMLSpanElement>(null);
	const tooltipId = useId();
	const [pos, setPos] = useState({ top: 0, left: 0 });
	const open = pinned || hovered || focused;

	const close = () => {
		setPinned(false);
		setHovered(false);
		setFocused(false);
	};

	const place = () => {
		const rect = buttonRef.current?.getBoundingClientRect();
		if (rect) {
			// Clamp so a wide bubble near the right edge stays on screen.
			const left = Math.min(rect.left, window.innerWidth - (maxWidthPx + 16));
			setPos({ top: rect.bottom + 6, left: Math.max(8, left) });
		}
	};

	useEffect(() => {
		if (!open) {
			return;
		}
		function onKeyDown(event: KeyboardEvent) {
			if (event.key === "Escape") {
				// Capture-phase dismissal prevents Escape from also closing a parent dialog.
				event.preventDefault();
				event.stopPropagation();
				setPinned(false);
				setHovered(false);
				setFocused(false);
			}
		}
		function onPointerDown(event: PointerEvent) {
			const target = event.target as Node | null;
			if (
				target &&
				!buttonRef.current?.contains(target) &&
				!tooltipRef.current?.contains(target)
			) {
				setPinned(false);
				setHovered(false);
				setFocused(false);
			}
		}
		function onScroll() {
			setPinned(false);
			setHovered(false);
			setFocused(false);
		}
		document.addEventListener("keydown", onKeyDown, true);
		document.addEventListener("pointerdown", onPointerDown);
		window.addEventListener("scroll", onScroll, {
			capture: true,
			passive: true,
		});
		return () => {
			document.removeEventListener("keydown", onKeyDown, true);
			document.removeEventListener("pointerdown", onPointerDown);
			window.removeEventListener("scroll", onScroll, { capture: true });
		};
	}, [open]);

	return (
		<>
			<button
				ref={buttonRef}
				type="button"
				aria-label={label}
				aria-expanded={open}
				aria-describedby={open ? tooltipId : undefined}
				className="inline-flex shrink-0 cursor-help select-none items-center justify-center rounded-sm text-zinc-400 hover:text-zinc-600 focus-visible:outline-2 focus-visible:outline-zinc-400 dark:text-zinc-500 dark:hover:text-zinc-300 dark:focus-visible:outline-zinc-500"
				onClick={(event) => {
					event.stopPropagation();
					if (pinned) {
						close();
					} else {
						place();
						setPinned(true);
					}
				}}
				onMouseEnter={() => {
					place();
					setHovered(true);
				}}
				onMouseLeave={() => setHovered(false)}
				onFocus={() => {
					place();
					setFocused(true);
				}}
				onBlur={() => setFocused(false)}
			>
				<Info size={14} strokeWidth={1.75} aria-hidden="true" />
			</button>
			{open &&
				createPortal(
					<span
						ref={tooltipRef}
						id={tooltipId}
						role="tooltip"
						className="fixed z-50 rounded-md bg-zinc-900 px-2.5 py-1.5 font-normal text-white text-xs leading-relaxed shadow-lg dark:bg-zinc-800 dark:text-zinc-100 dark:ring-1 dark:ring-zinc-700"
						style={{
							top: pos.top,
							left: pos.left,
							maxWidth: `min(${maxWidthPx}px, calc(100vw - 16px))`,
						}}
					>
						{text}
					</span>,
					document.body,
				)}
		</>
	);
}
