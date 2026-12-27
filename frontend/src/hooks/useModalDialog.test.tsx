import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import { useModalDialog } from "./useModalDialog";

function Dialog({
	onClose,
	empty = false,
}: {
	onClose: () => void;
	empty?: boolean;
}) {
	const ref = useModalDialog(onClose);
	return (
		<div ref={ref} role="dialog" tabIndex={-1}>
			{empty ? null : (
				<>
					<button type="button">First</button>
					<input aria-label="Middle" />
					<button type="button">Last</button>
					<button type="button" disabled>
						Disabled
					</button>
					<div role="option" aria-selected={false} tabIndex={-1}>
						Untabbable
					</div>
				</>
			)}
		</div>
	);
}

function Page() {
	const [open, setOpen] = useState(false);
	return (
		<>
			<button type="button" onClick={() => setOpen(true)}>
				Open
			</button>
			{open ? <Dialog onClose={() => setOpen(false)} /> : null}
		</>
	);
}

// Return whether the browser would still perform its default Tab step.
function pressTab(shiftKey = false) {
	return fireEvent.keyDown(document.activeElement ?? document.body, {
		key: "Tab",
		shiftKey,
	});
}

test("wraps Tab and Shift+Tab at the dialog edges and leaves inner steps alone", () => {
	render(<Dialog onClose={() => {}} />);
	const first = screen.getByRole("button", { name: "First" });
	const last = screen.getByRole("button", { name: "Last" });
	expect(screen.getByRole("dialog")).toHaveFocus();

	pressTab(true);
	expect(last).toHaveFocus();
	pressTab();
	expect(first).toHaveFocus();
	pressTab(true);
	expect(last).toHaveFocus();

	screen.getByLabelText("Middle").focus();
	expect(pressTab()).toBe(true);
	expect(screen.getByLabelText("Middle")).toHaveFocus();

	(document.activeElement as HTMLElement).blur();
	pressTab();
	expect(first).toHaveFocus();
});

test("keeps focus on a dialog without tabbable content", () => {
	render(<Dialog onClose={() => {}} empty />);
	expect(pressTab(true)).toBe(false);
	expect(screen.getByRole("dialog")).toHaveFocus();
});

test("closes on Escape and returns focus to the opener", () => {
	render(<Page />);
	const opener = screen.getByRole("button", { name: "Open" });
	opener.focus();
	fireEvent.click(opener);
	expect(screen.getByRole("dialog")).toHaveFocus();

	fireEvent.keyDown(document, { key: "Escape" });
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	expect(opener).toHaveFocus();
});

test("ignores Escape already handled inside the dialog", () => {
	const onClose = vi.fn();
	render(<Dialog onClose={onClose} />);
	const input = screen.getByLabelText("Middle");
	input.addEventListener("keydown", (event) => event.preventDefault());
	fireEvent.keyDown(input, { key: "Escape" });
	expect(onClose).not.toHaveBeenCalled();
});
