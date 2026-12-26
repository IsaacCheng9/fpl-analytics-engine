import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ErrorBoundary } from "./ErrorBoundary";

function Boom({ shouldThrow, label }: { shouldThrow: boolean; label: string }) {
	if (shouldThrow) {
		throw new Error("Simulated panel failure");
	}
	return <p>{label}</p>;
}

describe("ErrorBoundary", () => {
	let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
	});

	afterEach(() => {
		consoleErrorSpy.mockRestore();
	});

	test("renders an inline fallback card with Retry and Reload page actions", () => {
		let shouldThrow = true;
		const onReload = vi.fn();
		const onRetry = vi.fn();

		function RecoverableChild() {
			return <Boom shouldThrow={shouldThrow} label="Loaded content" />;
		}

		render(
			<ErrorBoundary
				title="Unable to load Model Evidence"
				onReload={onReload}
				onRetry={onRetry}
			>
				<RecoverableChild />
			</ErrorBoundary>,
		);

		const alert = screen.getByRole("alert");
		expect(alert).toHaveTextContent("Unable to load Model Evidence");

		fireEvent.click(screen.getByRole("button", { name: "Reload page" }));
		expect(onReload).toHaveBeenCalledTimes(1);

		shouldThrow = false;
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(onRetry).toHaveBeenCalledTimes(1);
		expect(screen.getByText("Loaded content")).toBeInTheDocument();
	});

	test("resets automatically when resetKey changes", () => {
		const view = render(
			<ErrorBoundary resetKey="player-1" title="Unable to load Player Detail">
				<Boom shouldThrow={true} label="Player 1" />
			</ErrorBoundary>,
		);

		expect(screen.getByRole("alert")).toHaveTextContent(
			"Unable to load Player Detail",
		);

		view.rerender(
			<ErrorBoundary resetKey="player-2" title="Unable to load Player Detail">
				<Boom shouldThrow={false} label="Player 2" />
			</ErrorBoundary>,
		);

		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(screen.getByText("Player 2")).toBeInTheDocument();
	});

	test("exposes alertdialog semantics and closes on Escape in modal variant", () => {
		const onClose = vi.fn();
		render(
			<ErrorBoundary
				variant="modal"
				title="Unable to load Compare Players"
				onClose={onClose}
			>
				<Boom shouldThrow={true} label="Compare" />
			</ErrorBoundary>,
		);

		const dialog = screen.getByRole("alertdialog", {
			name: "Unable to load Compare Players",
		});
		expect(dialog).toHaveAttribute("aria-modal", "true");

		fireEvent.keyDown(document, { key: "Escape" });
		expect(onClose).toHaveBeenCalledTimes(1);

		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		expect(onClose).toHaveBeenCalledTimes(2);
	});
});
