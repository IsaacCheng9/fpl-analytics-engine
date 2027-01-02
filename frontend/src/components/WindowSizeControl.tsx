import { useCallback, useEffect, useRef, useState } from "react";
import { clampWindowSize, WINDOW_MAX, WINDOW_MIN } from "../state";
import { fieldClass, labelClass } from "../styles";

export function WindowSizeControl({
	value,
	max = WINDOW_MAX,
	onChange,
}: {
	value: number;
	max?: number;
	onChange: (value: number) => void;
}) {
	const maxBound = Math.min(Math.max(Math.round(max), WINDOW_MIN), WINDOW_MAX);
	const clampedValue = clampWindowSize(value, maxBound);
	const isFixed = maxBound <= WINDOW_MIN;

	// Hold slider drags locally until pointer release so moving the thumb does
	// not trigger an API refetch and layout jump on every intermediate step.
	const [dragValue, setDragValue] = useState<number | null>(null);
	const [numberDraft, setNumberDraft] = useState<string | null>(null);
	const isDraggingRef = useRef(false);
	const dragValueRef = useRef<number | null>(null);
	const latestRef = useRef({ clampedValue, maxBound, onChange });
	latestRef.current = { clampedValue, maxBound, onChange };

	const finishDrag = useCallback(() => {
		if (!isDraggingRef.current) {
			return;
		}
		isDraggingRef.current = false;
		window.removeEventListener("pointerup", finishDrag);
		window.removeEventListener("pointercancel", finishDrag);
		window.removeEventListener("blur", finishDrag);
		const pending = dragValueRef.current;
		dragValueRef.current = null;
		setDragValue(null);
		if (pending !== null) {
			const {
				clampedValue: currentValue,
				maxBound: currentMax,
				onChange: commit,
			} = latestRef.current;
			const next = clampWindowSize(pending, currentMax);
			if (next !== currentValue) {
				commit(next);
			}
		}
	}, []);

	useEffect(() => {
		return () => {
			isDraggingRef.current = false;
			window.removeEventListener("pointerup", finishDrag);
			window.removeEventListener("pointercancel", finishDrag);
			window.removeEventListener("blur", finishDrag);
		};
	}, [finishDrag]);

	const displayedValue = clampWindowSize(dragValue ?? clampedValue, maxBound);
	const span = maxBound - WINDOW_MIN;
	const fillPct =
		span <= 0 ? 100 : ((displayedValue - WINDOW_MIN) / span) * 100;

	function commitNumberDraft() {
		if (numberDraft === null) {
			return;
		}
		const trimmed = numberDraft.trim();
		setNumberDraft(null);
		if (trimmed === "") {
			return;
		}
		const next = clampWindowSize(Number(trimmed), maxBound);
		if (next !== clampedValue) {
			onChange(next);
		}
	}

	return (
		<div className={labelClass}>
			<label htmlFor="window-size">Window (Gameweeks)</label>
			<span className="mt-1 flex items-center gap-2">
				<input
					id="window-size"
					type="range"
					min={WINDOW_MIN}
					max={maxBound}
					step={1}
					disabled={isFixed}
					value={displayedValue}
					onPointerDown={(e) => {
						if (isFixed || e.button !== 0) {
							return;
						}
						isDraggingRef.current = true;
						dragValueRef.current = null;
						setNumberDraft(null);
						window.addEventListener("pointerup", finishDrag);
						window.addEventListener("pointercancel", finishDrag);
						window.addEventListener("blur", finishDrag);
					}}
					onChange={(e) => {
						const next = clampWindowSize(Number(e.target.value), maxBound);
						setNumberDraft(null);
						if (isDraggingRef.current) {
							dragValueRef.current = next;
							setDragValue(next);
							return;
						}
						if (next !== clampedValue) {
							onChange(next);
						}
					}}
					className="range-slider w-24 sm:w-28"
					style={{
						background: `linear-gradient(to right, var(--slider-fill) 0%, var(--slider-fill) ${fillPct}%, var(--slider-track) ${fillPct}%, var(--slider-track) 100%)`,
					}}
				/>
				<input
					type="number"
					min={WINDOW_MIN}
					max={maxBound}
					step={1}
					disabled={isFixed}
					aria-label="Window size in gameweeks"
					className={`${fieldClass} w-14 disabled:cursor-not-allowed disabled:opacity-50`}
					value={
						isFixed
							? String(displayedValue)
							: (numberDraft ?? String(displayedValue))
					}
					onChange={(e) => {
						const raw = e.target.value;
						if (raw.trim() === "") {
							setNumberDraft("");
							return;
						}
						const parsed = Number(raw);
						if (
							Number.isInteger(parsed) &&
							parsed >= WINDOW_MIN &&
							parsed <= maxBound
						) {
							setNumberDraft(null);
							if (parsed !== clampedValue) {
								onChange(parsed);
							}
							return;
						}
						// Allow partial or out-of-range input (such as "1" while typing
						// "10") and clamp when the user confirms or leaves the field.
						setNumberDraft(raw);
					}}
					onBlur={commitNumberDraft}
					onKeyDown={(e) => {
						if (e.key === "Enter") {
							commitNumberDraft();
						} else if (e.key === "Escape") {
							setNumberDraft(null);
						}
					}}
				/>
			</span>
		</div>
	);
}
