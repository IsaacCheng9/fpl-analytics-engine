import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.E2E_PORT ?? "4173");
const baseURL = `http://127.0.0.1:${port}`;

// Serve the production Vercel ASGI app (frontend/dist + /api/*) on one port
// with live FPL fetchers overridden to fail offline so every test stays fast
// and deterministic against the committed local Parquet snapshots.
const offlineServerScript = [
	"import os, requests, uvicorn",
	"from fpl_analytics_engine import api, vercel",
	"assert (vercel.DIST / 'index.html').is_file(), 'Run bun run build before test:e2e'",
	"offline = lambda *a, **k: (_ for _ in ()).throw(requests.ConnectionError('Offline E2E mode'))",
	"api.app.dependency_overrides.update({api.get_bootstrap_fetcher: lambda: offline, api.get_entry_picks_fetcher: lambda: offline, api.get_entry_transfers_fetcher: lambda: offline, api.get_entry_history_fetcher: lambda: offline})",
	"uvicorn.run(vercel.app, host='127.0.0.1', port=int(os.environ['E2E_PORT']), log_level='warning')",
].join("; ");

export default defineConfig({
	testDir: "./e2e",
	fullyParallel: true,
	forbidOnly: Boolean(process.env.CI),
	retries: process.env.CI ? 1 : 0,
	timeout: 20_000,
	expect: {
		timeout: 10_000,
	},
	reporter: process.env.CI ? [["github"], ["list"]] : "list",
	use: {
		baseURL,
		headless: true,
		trace: "on-first-retry",
	},
	projects: [
		{
			name: "chromium",
			use: {
				...devices["Desktop Chrome"],
				headless: true,
			},
		},
	],
	webServer: {
		command: `uv run --locked python -c "${offlineServerScript}"`,
		cwd: "..",
		env: {
			...process.env,
			E2E_PORT: String(port),
		},
		url: `${baseURL}/api/`,
		reuseExistingServer: false,
		timeout: 30_000,
	},
});
