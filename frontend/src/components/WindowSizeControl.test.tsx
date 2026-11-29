import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { WindowSizeControl } from "./WindowSizeControl";

describe("WindowSizeControl", () => {
	test("caps both slider and number input to the given max", () => {
		render(<WindowSizeControl value={5} max={11} onChange={() => {}} />);

		const slider = screen.getByLabelText("Window (Gameweeks)");
		const numberInput = screen.getByLabelText("Window size in gameweeks");

		expect(slider).toHaveAttribute("min", "2");
		expect(slider).toHaveAttribute("max", "11");
		expect(slider).toHaveValue("5");
		expect(numberInput).toHaveAttribute("min", "2");
		expect(numberInput).toHaveAttribute("max", "11");
		expect(numberInput).toHaveValue(5);
	});

	test("disables controls and avoids NaN track fill when max equals min", () => {
		render(<WindowSizeControl value={2} max={1} onChange={() => {}} />);

		const slider = screen.getByLabelText("Window (Gameweeks)");
		const numberInput = screen.getByLabelText("Window size in gameweeks");

		expect(slider).toBeDisabled();
		expect(numberInput).toBeDisabled();
		expect(slider).toHaveAttribute("max", "2");
		expect(slider.getAttribute("style")).not.toContain("NaN");
		expect(slider.getAttribute("style")).toContain("100%");
	});

	test("buffers pointer drags locally and commits once on pointer release", () => {
		const onChange = vi.fn();
		render(<WindowSizeControl value={5} max={11} onChange={onChange} />);

		const slider = screen.getByLabelText("Window (Gameweeks)");
		const numberInput = screen.getByLabelText("Window size in gameweeks");

		fireEvent.pointerDown(slider);
		fireEvent.change(slider, { target: { value: "6" } });
		fireEvent.change(slider, { target: { value: "7" } });
		fireEvent.change(slider, { target: { value: "9" } });

		expect(onChange).not.toHaveBeenCalled();
		expect(slider).toHaveValue("9");
		expect(numberInput).toHaveValue(9);

		fireEvent.pointerUp(window);

		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenCalledWith(9);
	});

	test("does not emit onChange when a drag finishes on the starting value", () => {
		const onChange = vi.fn();
		render(<WindowSizeControl value={5} max={11} onChange={onChange} />);

		const slider = screen.getByLabelText("Window (Gameweeks)");
		fireEvent.pointerDown(slider);
		fireEvent.change(slider, { target: { value: "8" } });
		fireEvent.change(slider, { target: { value: "5" } });
		fireEvent.pointerUp(window);

		expect(onChange).not.toHaveBeenCalled();
	});

	test("commits keyboard or non-pointer slider changes immediately", () => {
		const onChange = vi.fn();
		render(<WindowSizeControl value={5} max={11} onChange={onChange} />);

		const slider = screen.getByLabelText("Window (Gameweeks)");
		fireEvent.change(slider, { target: { value: "8" } });

		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenCalledWith(8);
	});

	test("allows typing multi-digit numbers and clamps out-of-range values on blur", () => {
		const onChange = vi.fn();
		render(<WindowSizeControl value={5} max={11} onChange={onChange} />);

		const numberInput = screen.getByLabelText("Window size in gameweeks");

		// Clearing and typing "1" should not snap to 2 before "0" is entered.
		fireEvent.change(numberInput, { target: { value: "" } });
		expect(onChange).not.toHaveBeenCalled();
		expect(numberInput).toHaveValue(null);

		fireEvent.change(numberInput, { target: { value: "1" } });
		expect(onChange).not.toHaveBeenCalled();
		expect(numberInput).toHaveValue(1);

		fireEvent.change(numberInput, { target: { value: "10" } });
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenLastCalledWith(10);

		// Out-of-range values clamp to max on blur.
		fireEvent.change(numberInput, { target: { value: "18" } });
		expect(onChange).toHaveBeenCalledTimes(1);
		fireEvent.blur(numberInput);
		expect(onChange).toHaveBeenCalledTimes(2);
		expect(onChange).toHaveBeenLastCalledWith(11);
	});

	test("reverts an empty number input on blur without emitting onChange", () => {
		const onChange = vi.fn();
		render(<WindowSizeControl value={5} max={11} onChange={onChange} />);

		const numberInput = screen.getByLabelText("Window size in gameweeks");
		fireEvent.change(numberInput, { target: { value: "" } });
		fireEvent.blur(numberInput);

		expect(onChange).not.toHaveBeenCalled();
		expect(numberInput).toHaveValue(5);
	});

	test("ignores non-primary pointer buttons so right-click does not wedge drag mode", () => {
		const onChange = vi.fn();
		render(<WindowSizeControl value={5} max={11} onChange={onChange} />);

		const slider = screen.getByLabelText("Window (Gameweeks)");
		fireEvent.pointerDown(slider, { button: 2 });
		fireEvent.change(slider, { target: { value: "7" } });

		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenCalledWith(7);
	});

	test("commits clamped values on Enter, reverts on Escape, and clamps max shrink mid-drag", () => {
		const onChange = vi.fn();
		const { rerender } = render(
			<WindowSizeControl value={5} max={11} onChange={onChange} />,
		);

		const slider = screen.getByLabelText("Window (Gameweeks)");
		const numberInput = screen.getByLabelText("Window size in gameweeks");

		fireEvent.change(numberInput, { target: { value: "-3" } });
		fireEvent.keyDown(numberInput, { key: "Enter" });
		expect(onChange).toHaveBeenLastCalledWith(2);

		fireEvent.change(numberInput, { target: { value: "1" } });
		fireEvent.keyDown(numberInput, { key: "Escape" });
		expect(numberInput).toHaveValue(5);

		fireEvent.pointerDown(slider, { button: 0 });
		fireEvent.change(slider, { target: { value: "10" } });
		rerender(<WindowSizeControl value={5} max={6} onChange={onChange} />);
		fireEvent.pointerUp(window);

		expect(onChange).toHaveBeenLastCalledWith(6);
	});
});
