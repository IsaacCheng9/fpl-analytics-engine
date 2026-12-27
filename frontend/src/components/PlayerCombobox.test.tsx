import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { PlayerCombobox, type PlayerOption } from "./PlayerCombobox";

const options: PlayerOption[] = [
	{ element: 1, web_name: "Saka", team_name: "Arsenal", position: "MID" },
	{ element: 2, web_name: "Salah", team_name: "Liverpool", position: "MID" },
	{ element: 3, web_name: "Haaland", team_name: "Man City", position: "FWD" },
];

describe("PlayerCombobox", () => {
	test("filters by partial text and selects the active option on Enter", () => {
		const onChange = vi.fn();
		render(
			<PlayerCombobox
				id="player-a"
				label="First Player"
				options={options}
				value={null}
				onChange={onChange}
			/>,
		);

		const input = screen.getByRole("combobox", { name: "First Player" });
		expect(input).not.toHaveAttribute("aria-controls");
		fireEvent.change(input, { target: { value: "Sa" } });
		expect(screen.getByRole("listbox")).toBeInTheDocument();
		expect(input).toHaveAttribute("aria-controls", "player-a-listbox");
		expect(screen.getAllByRole("option")).toHaveLength(2);

		fireEvent.keyDown(input, { key: "ArrowDown" });
		fireEvent.keyDown(input, { key: "Enter" });

		expect(onChange).toHaveBeenCalledWith(2);
		expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
	});

	test("opens at index 0 on ArrowDown when closed, stays open when cleared, and reopens on click", () => {
		const onChange = vi.fn();
		render(
			<PlayerCombobox
				id="player-c"
				label="First Player"
				options={options}
				value={1}
				onChange={onChange}
			/>,
		);

		const input = screen.getByRole("combobox", { name: "First Player" });
		fireEvent.keyDown(input, { key: "ArrowDown" });
		expect(screen.getByRole("listbox")).toBeInTheDocument();
		expect(input).toHaveAttribute("aria-activedescendant", "player-c-option-1");

		fireEvent.change(input, { target: { value: "" } });
		expect(onChange).toHaveBeenCalledWith(null);
		expect(screen.getByRole("listbox")).toBeInTheDocument();

		fireEvent.keyDown(input, { key: "Escape" });
		expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

		fireEvent.click(input);
		expect(screen.getByRole("listbox")).toBeInTheDocument();
	});

	test("shows truncation notice when matches exceed 50 players", () => {
		const manyOptions: PlayerOption[] = Array.from({ length: 60 }, (_, i) => ({
			element: i + 1,
			web_name: `Player ${i + 1}`,
			team_name: "Arsenal",
			position: "MID",
		}));
		render(
			<PlayerCombobox
				id="player-many"
				label="First Player"
				options={manyOptions}
				value={null}
				onChange={() => {}}
			/>,
		);

		fireEvent.focus(screen.getByRole("combobox", { name: "First Player" }));
		expect(screen.getAllByRole("option")).toHaveLength(50);
		expect(
			screen.getByText("Showing 50 of 60 players - type to filter"),
		).toBeInTheDocument();
	});

	test("scrolls the active option into view for arrow keys but not hover", () => {
		const scrolled: Array<string | null> = [];
		const original = HTMLElement.prototype.scrollIntoView;
		HTMLElement.prototype.scrollIntoView = vi.fn(function (this: HTMLElement) {
			scrolled.push(this.textContent);
		});
		try {
			render(
				<PlayerCombobox
					id="player-a"
					label="First Player"
					options={options}
					value={null}
					onChange={() => {}}
				/>,
			);
			const input = screen.getByRole("combobox", { name: "First Player" });
			fireEvent.focus(input);
			fireEvent.mouseEnter(screen.getAllByRole("option")[1]);
			expect(scrolled).toEqual([]);

			fireEvent.keyDown(input, { key: "ArrowUp" });
			fireEvent.keyDown(input, { key: "ArrowUp" });
			const labels = screen
				.getAllByRole("option")
				.map((option) => option.textContent);
			expect(scrolled).toEqual([labels[0], labels[labels.length - 1]]);
			expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledWith({
				block: "nearest",
			});
		} finally {
			HTMLElement.prototype.scrollIntoView = original;
		}
	});

	test("does not leave scroll armed when arrow-keying with one or no matches", () => {
		const scrolled: Array<string | null> = [];
		const original = HTMLElement.prototype.scrollIntoView;
		HTMLElement.prototype.scrollIntoView = vi.fn(function (this: HTMLElement) {
			scrolled.push(this.textContent);
		});
		try {
			render(
				<PlayerCombobox
					id="player-single"
					label="First Player"
					options={options}
					value={null}
					onChange={() => {}}
				/>,
			);
			const input = screen.getByRole("combobox", { name: "First Player" });
			fireEvent.change(input, { target: { value: "Haa" } });
			expect(screen.getAllByRole("option")).toHaveLength(1);
			fireEvent.keyDown(input, { key: "ArrowDown" });
			fireEvent.blur(input);
			fireEvent.focus(input);
			expect(scrolled).toEqual([]);

			fireEvent.change(input, { target: { value: "NoSuchPlayer" } });
			fireEvent.keyDown(input, { key: "ArrowDown" });
			fireEvent.change(input, { target: { value: "" } });
			fireEvent.mouseEnter(screen.getAllByRole("option")[1]);
			expect(scrolled).toEqual([]);
		} finally {
			HTMLElement.prototype.scrollIntoView = original;
		}
	});

	test("closes open dropdown on Escape without propagating to parent dialogs", () => {
		const onDialogEscape = vi.fn();
		render(
			<div
				role="dialog"
				onKeyDown={(event) => {
					if (event.key === "Escape" && !event.defaultPrevented) {
						onDialogEscape();
					}
				}}
			>
				<PlayerCombobox
					id="player-b"
					label="Second Player"
					options={options}
					value={1}
					onChange={() => {}}
				/>
			</div>,
		);

		const input = screen.getByRole("combobox", { name: "Second Player" });
		fireEvent.change(input, { target: { value: "Haa" } });
		expect(screen.getByRole("listbox")).toBeInTheDocument();

		fireEvent.keyDown(input, { key: "Escape" });
		expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
		expect(input).toHaveValue("Saka - Arsenal - MID");
		expect(onDialogEscape).not.toHaveBeenCalled();

		fireEvent.keyDown(input, { key: "Escape" });
		expect(onDialogEscape).toHaveBeenCalledTimes(1);
	});
});
