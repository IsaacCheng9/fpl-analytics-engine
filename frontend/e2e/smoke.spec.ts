import { test as base, expect } from "@playwright/test";

// Fail any test if an uncaught page error, console error, 5xx API response,
// or unexpected external network request occurs.
const test = base.extend({
	page: async ({ page, baseURL }, use) => {
		const pageErrors: string[] = [];
		const consoleErrors: string[] = [];
		const serverErrors: string[] = [];
		const externalRequests: string[] = [];
		const allowedOrigin = baseURL ? new URL(baseURL).origin : null;

		page.on("pageerror", (error) => {
			pageErrors.push(error.message);
		});
		page.on("console", (message) => {
			if (message.type() === "error") {
				consoleErrors.push(message.text());
			}
		});
		page.on("response", (response) => {
			const url = response.url();
			if (url.includes("/api/") && response.status() >= 500) {
				serverErrors.push(`${response.status()} ${url}`);
			}
		});
		page.on("request", (request) => {
			const url = request.url();
			if (
				allowedOrigin &&
				(url.startsWith("http://") || url.startsWith("https://")) &&
				new URL(url).origin !== allowedOrigin
			) {
				externalRequests.push(url);
			}
		});

		await use(page);

		expect(pageErrors, "Unexpected uncaught page errors").toEqual([]);
		expect(consoleErrors, "Unexpected console.error logs").toEqual([]);
		expect(serverErrors, "Unexpected 5xx API responses").toEqual([]);
		expect(externalRequests, "Unexpected external network requests").toEqual(
			[],
		);
	},
});

test.describe("FPL Analytics Engine smoke suite", () => {
	test("loads Attacking Form with sticky header, sorting, and theme toggle", async ({
		page,
		request,
	}) => {
		const metaResponse = await request.get("/api/");
		expect(metaResponse.ok()).toBe(true);
		const meta = (await metaResponse.json()) as { next_gw: number | null };

		await page.goto("/");

		const table = page.locator("table").first();
		const rows = table.locator("tbody tr");
		await expect(
			table.getByRole("button", { name: "xPts", exact: true }),
		).toBeVisible();
		await expect(
			table.getByRole("button", { name: "Projected xGI", exact: true }),
		).toBeVisible();
		await expect(rows.first()).toBeVisible();
		expect(await rows.count()).toBeGreaterThan(5);

		// Confirm real archived player data renders in the first row.
		const initialFirstPlayer = await rows
			.first()
			.locator("td")
			.nth(1)
			.innerText();
		expect(initialFirstPlayer.trim().length).toBeGreaterThan(0);

		// Verify sticky header positioning on thead and its header cells.
		const stickyStyles = await table.evaluate((tableEl) => {
			const thead = tableEl.querySelector("thead");
			const firstTh = tableEl.querySelector("thead th");
			if (!thead || !firstTh) {
				return null;
			}
			const theadStyle = window.getComputedStyle(thead);
			const thStyle = window.getComputedStyle(firstTh);
			return {
				theadPosition: theadStyle.position,
				theadTop: theadStyle.top,
				thPosition: thStyle.position,
				thTop: thStyle.top,
			};
		});
		expect(stickyStyles).toEqual({
			theadPosition: "sticky",
			theadTop: "0px",
			thPosition: "sticky",
			thTop: "0px",
		});

		// Sort by xPts when an upcoming gameweek exists, falling back to
		// Projected xGI during the post-GW38 offseason when xPts is null.
		const hasUpcomingGw = meta.next_gw !== null;
		const sortLabel = hasUpcomingGw ? "xPts" : "Projected xGI";
		const sortButtonName = hasUpcomingGw
			? /^xPts(?: [v^])?$/
			: /^Projected xGI(?: [v^])?$/;
		const sortHeader = table.locator("thead th", {
			has: page.getByRole("button", { name: sortButtonName }),
		});
		await expect(sortHeader).toHaveAttribute("aria-sort", "none");
		await sortHeader.getByRole("button", { name: sortButtonName }).click();
		await expect(sortHeader).toHaveAttribute(
			"aria-sort",
			/^(ascending|descending)$/,
		);
		const sortDirection = await sortHeader.getAttribute("aria-sort");
		const sortColumnIndex = await sortHeader.evaluate((th) => {
			const row = th.parentElement;
			return row ? Array.from(row.children).indexOf(th) : -1;
		});
		expect(sortColumnIndex).toBeGreaterThanOrEqual(0);

		const rawMetricTexts = await rows.evaluateAll(
			(rowEls, colIdx) =>
				rowEls.map((rowEl) => {
					const cell = rowEl.querySelectorAll("td").item(colIdx);
					return cell?.textContent?.trim() ?? "";
				}),
			sortColumnIndex,
		);
		const numericValues: number[] = [];
		let sawNonNumeric = false;
		for (const text of rawMetricTexts) {
			const parsed = Number(text);
			if (text !== "" && Number.isFinite(parsed)) {
				expect(
					sawNonNumeric,
					`Non-numeric ${sortLabel} cells should stay sorted last`,
				).toBe(false);
				numericValues.push(parsed);
			} else {
				sawNonNumeric = true;
			}
		}
		expect(new Set(numericValues).size).toBeGreaterThanOrEqual(2);
		for (let i = 1; i < numericValues.length; i++) {
			if (sortDirection === "descending") {
				expect(numericValues[i]).toBeLessThanOrEqual(numericValues[i - 1]);
			} else {
				expect(numericValues[i]).toBeGreaterThanOrEqual(numericValues[i - 1]);
			}
		}

		// Toggle dark and light themes and verify html.dark class updates.
		const html = page.locator("html");
		await page.getByRole("button", { name: "Dark theme" }).click();
		await expect(html).toHaveClass(/\bdark\b/);
		await page.getByRole("button", { name: "Light theme" }).click();
		await expect(html).not.toHaveClass(/\bdark\b/);
	});

	test("expands FormScatter Recharts plot and opens/closes Player Detail modal", async ({
		page,
	}) => {
		await page.goto("/");

		const rows = page.locator("table").first().locator("tbody tr");
		await expect(rows.first()).toBeVisible();

		// Expand FormScatter and verify Recharts renders an SVG surface.
		await page.getByRole("button", { name: "Show Chart" }).click();
		const chartContainer = page.locator("#form-scatter-chart");
		const scatterSvg = chartContainer.locator("svg.recharts-surface").first();
		await expect(scatterSvg).toBeVisible();
		const box = await scatterSvg.boundingBox();
		expect(box).not.toBeNull();
		expect(box?.width ?? 0).toBeGreaterThan(100);
		expect(box?.height ?? 0).toBeGreaterThan(100);

		// Click the first player's name cell to open the Player Detail dialog.
		await rows.first().locator("td").nth(1).click();
		const dialog = page.getByRole("dialog");
		await expect(dialog).toBeVisible();

		// Verify rolling trend charts and gameweek table render real rows.
		await expect(
			dialog.getByRole("heading", { name: "Rolling xG Per 90" }),
		).toBeVisible();
		await expect(
			dialog.getByRole("heading", { name: "Rolling xGI Per 90" }),
		).toBeVisible();
		await expect(dialog.locator("svg.recharts-surface").first()).toBeVisible();

		const gameweekTable = dialog
			.getByRole("region", { name: /Gameweek Table/ })
			.locator("table");
		await expect(gameweekTable.locator("tbody tr").first()).toBeVisible();
		expect(await gameweekTable.locator("tbody tr").count()).toBeGreaterThan(0);

		// Close the dialog with Escape.
		await page.keyboard.press("Escape");
		await expect(dialog).toBeHidden();
	});

	test("supports Compare modal selection, swap, and tab back/forward history", async ({
		page,
	}) => {
		await page.goto("/");
		await expect(
			page.locator("table").first().locator("tbody tr").first(),
		).toBeVisible();

		// Open Compare modal and select two distinct players via the comboboxes.
		await page.getByRole("button", { name: "Compare Players" }).click();
		const dialog = page.getByRole("dialog", { name: "Compare Players" });
		await expect(dialog).toBeVisible();
		await expect
			.poll(() => new URL(page.url()).searchParams.get("compare"))
			.toBe("1");

		await dialog.locator("#compare-left-player").click();
		await expect(dialog.getByRole("option").first()).toBeVisible();
		await dialog.getByRole("option").nth(0).click();
		await expect
			.poll(() => new URL(page.url()).searchParams.get("compare_a"))
			.not.toBeNull();

		await dialog.locator("#compare-right-player").click();
		await expect(dialog.getByRole("option").nth(1)).toBeVisible();
		await dialog.getByRole("option").nth(1).click();
		await expect
			.poll(() => new URL(page.url()).searchParams.get("compare_b"))
			.not.toBeNull();

		const selectedLeft = new URL(page.url()).searchParams.get("compare_a");
		const selectedRight = new URL(page.url()).searchParams.get("compare_b");
		expect(selectedLeft).not.toBe(selectedRight);

		// Wait for comparison table to render, then swap and verify URL params swap.
		await expect(dialog.locator("table tbody tr").first()).toBeVisible();
		await dialog.getByRole("button", { name: "Swap" }).click();
		await expect
			.poll(() => new URL(page.url()).searchParams.get("compare_a"))
			.toBe(selectedRight);
		await expect
			.poll(() => new URL(page.url()).searchParams.get("compare_b"))
			.toBe(selectedLeft);

		await dialog.getByRole("button", { name: "Close", exact: true }).click();
		await expect(dialog).toBeHidden();

		// Navigate to Club Form and DefCon Form tabs and verify back/forward.
		const clubsTab = page.getByRole("tab", { name: "Club Form" });
		const defconTab = page.getByRole("tab", { name: "DefCon Form" });

		await clubsTab.click();
		await expect(clubsTab).toHaveAttribute("aria-selected", "true");
		await expect
			.poll(() => new URL(page.url()).searchParams.get("tab"))
			.toBe("clubs");
		await expect(
			page.locator("table").first().locator("tbody tr").first(),
		).toBeVisible();

		await defconTab.click();
		await expect(defconTab).toHaveAttribute("aria-selected", "true");
		await expect
			.poll(() => new URL(page.url()).searchParams.get("tab"))
			.toBe("defcon");
		await expect(
			page.locator("table").first().locator("tbody tr").first(),
		).toBeVisible();

		await page.goBack();
		await expect(clubsTab).toHaveAttribute("aria-selected", "true");
		await expect
			.poll(() => new URL(page.url()).searchParams.get("tab"))
			.toBe("clubs");

		await page.goForward();
		await expect(defconTab).toHaveAttribute("aria-selected", "true");
		await expect
			.poll(() => new URL(page.url()).searchParams.get("tab"))
			.toBe("defcon");
	});

	test("renders Research verdict strip, tabs through all models, and switches xPts horizons", async ({
		page,
	}) => {
		await page.goto("/?tab=evidence");

		const researchTab = page.getByRole("tab", { name: "Research" });
		await expect(researchTab).toHaveAttribute("aria-selected", "true");

		// Verify all four executive verdict cards render above the fold.
		const verdictStrip = page.getByRole("region", {
			name: "What works and what doesn't",
		});
		await expect(verdictStrip).toBeVisible();
		await expect(
			verdictStrip.getByRole("button", {
				name: /Expected points beat projected xGI/,
			}),
		).toBeVisible();
		await expect(
			verdictStrip.getByRole("button", {
				name: /Minutes persist, xGI swings revert/,
			}),
		).toBeVisible();
		await expect(
			verdictStrip.getByRole("button", {
				name: /DefCon is well-calibrated/,
			}),
		).toBeVisible();
		await expect(
			verdictStrip.getByRole("button", {
				name: /Recent club form does not beat the season baseline/,
			}),
		).toBeVisible();

		// Expected Points starts active while secondary model panels stay hidden.
		const modelTabs = page.getByRole("tablist", { name: "Research Models" });
		const xptsHeading = page.getByRole("heading", {
			name: "Expected Points (xPts) Model",
		});
		const formHeading = page.getByRole("heading", {
			name: "Player Form Signals",
		});
		const defconHeading = page.getByRole("heading", {
			name: "DefCon Probability Model",
		});
		const clubHeading = page.getByRole("heading", {
			name: "Recent Club Form",
		});

		await expect(xptsHeading).toBeVisible();
		await expect(formHeading).toBeHidden();
		await expect(defconHeading).toBeHidden();
		await expect(clubHeading).toBeHidden();
		await expect(
			page.getByRole("rowheader", { name: /Expected Points \(xPts\)/ }).first(),
		).toBeVisible();

		// Switch Expected Points horizon across 1 GW -> 3 GW -> 5 GW and wait for
		// each horizon's backtest response to render.
		const xptsSection = page.locator("section", { has: xptsHeading });
		const horizonGroup = xptsSection.getByRole("group", {
			name: "Expected Points Backtest Horizon",
		});
		for (const { label, topPattern } of [
			{ label: "1 GW", topPattern: /Top \d+ Next-GW Points/ },
			{ label: "3 GW", topPattern: /Top \d+ Next-3 Points/ },
			{ label: "5 GW", topPattern: /Top \d+ Next-5 Points/ },
		]) {
			const button = horizonGroup.getByRole("button", {
				name: label,
				exact: true,
			});
			await button.click();
			await expect(button).toHaveAttribute("aria-pressed", "true");
			await expect(xptsSection.getByText(topPattern).first()).toBeVisible();
		}

		// Switch to Form & Minutes via the tab bar and confirm real rows render.
		await modelTabs.getByRole("tab", { name: "Form & Minutes" }).click();
		await expect(formHeading).toBeVisible();
		await expect(xptsHeading).toBeHidden();
		await expect(
			page.getByRole("rowheader", { name: /Projected xGI \(Default Sort\)/ }),
		).toBeVisible();

		// Jump to DefCon Calibration via its verdict card and verify both the
		// reliability diagram and calibration table render.
		await verdictStrip
			.getByRole("button", { name: /DefCon is well-calibrated/ })
			.click();
		await expect(defconHeading).toBeVisible();
		const defconSection = page.locator("section", { has: defconHeading });
		await expect(defconSection.locator("table tbody tr").first()).toBeVisible();
		expect(
			await defconSection.locator("table tbody tr").count(),
		).toBeGreaterThan(1);
		const reliabilitySvg = defconSection
			.locator("svg.recharts-surface")
			.first();
		await expect(reliabilitySvg).toBeVisible();
		const chartBox = await reliabilitySvg.boundingBox();
		expect(chartBox?.width ?? 0).toBeGreaterThan(100);
		expect(chartBox?.height ?? 0).toBeGreaterThan(100);

		// Switch to Club Form via the model tablist and verify both targets render.
		await modelTabs.getByRole("tab", { name: "Club Form" }).click();
		await expect(clubHeading).toBeVisible();
		await expect(
			page.getByRole("rowheader", { name: "Future Club xG", exact: true }),
		).toBeVisible();
		await expect(
			page.getByRole("rowheader", { name: "Future Club xGC", exact: true }),
		).toBeVisible();
	});

	test("serves deep-linked built bundle routes and immutable /assets/*", async ({
		page,
		request,
	}) => {
		const assetResponses: Array<{
			url: string;
			status: number;
			cacheControl: string | undefined;
		}> = [];

		page.on("response", (response) => {
			if (new URL(response.url()).pathname.startsWith("/assets/")) {
				assetResponses.push({
					url: response.url(),
					status: response.status(),
					cacheControl: response.headers()["cache-control"],
				});
			}
		});

		const documentResponse = await page.goto("/?tab=clubs");
		expect(documentResponse).not.toBeNull();
		expect(documentResponse?.status()).toBe(200);

		await expect(page.getByRole("tab", { name: "Club Form" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(
			page.locator("table").first().locator("tbody tr").first(),
		).toBeVisible();

		// Verify built JS and CSS bundle assets served with 200 and immutable headers.
		const jsAssets = assetResponses.filter((asset) =>
			asset.url.endsWith(".js"),
		);
		const cssAssets = assetResponses.filter((asset) =>
			asset.url.endsWith(".css"),
		);
		expect(jsAssets.length).toBeGreaterThan(0);
		expect(cssAssets.length).toBeGreaterThan(0);
		for (const asset of [...jsAssets, ...cssAssets]) {
			expect(asset.status).toBe(200);
			expect(asset.cacheControl).toContain("immutable");
		}

		// Confirm SPA fallback returns 200 HTML for non-asset client paths.
		const spaResponse = await request.get("/deep-link-check?tab=clubs", {
			maxRedirects: 0,
		});
		expect(spaResponse.status()).toBe(200);
		expect(spaResponse.headers()["content-type"]).toContain("text/html");
	});
});
