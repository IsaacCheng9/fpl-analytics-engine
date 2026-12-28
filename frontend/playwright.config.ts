import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.E2E_PORT ?? "4173");
const baseURL = `http://127.0.0.1:${port}`;

// Serve the production Vercel ASGI app (frontend/dist + /api/*) on one port
// with live FPL fetchers patched to fail offline and api.datetime pinned to
// a deterministic UTC timestamp derived from the archived events snapshot.
// Patching module attributes keeps app.dependency_overrides empty so backend
// lru_cache decorators stay active.
const offlineServerScript = [
	"from datetime import UTC, datetime, timedelta",
	"import os, polars as pl, requests, uvicorn",
	"from fpl_analytics_engine import api, app as fpl_client, vercel",
	"assert (vercel.DIST / 'index.html').is_file(), 'Run bun run build before test:e2e'",
	"offline = lambda *a, **k: (_ for _ in ()).throw(requests.ConnectionError('Offline E2E mode'))",
	"fpl_client.get_fpl_bootstrap_live = fpl_client.get_entry_event_picks = fpl_client.get_entry_transfers = fpl_client.get_entry_history = offline",
	"events = api._load_events().filter(pl.col('deadline_time').is_not_null()).sort('id')",
	"fin = events.filter(pl.col('finished').fill_null(False))",
	"unfin = events.filter(~pl.col('finished').fill_null(False))",
	"t_fin = datetime.fromisoformat(fin['deadline_time'][-1]).astimezone(UTC) if not fin.is_empty() else None",
	"next_unfin = unfin.filter(pl.col('id') > fin['id'][-1]) if not fin.is_empty() else unfin",
	"t_next = datetime.fromisoformat(next_unfin['deadline_time'][0]).astimezone(UTC) if not next_unfin.is_empty() else None",
	"fixed_now = t_fin + (t_next - t_fin) / 2 if t_fin is not None and t_next is not None else (t_fin + timedelta(days=1) if t_fin is not None else (t_next - timedelta(days=1) if t_next is not None else None))",
	"assert fixed_now is not None, 'No archived event deadlines available for E2E clock'",
	"api.datetime = type('_FixedDatetime', (datetime,), {'now': classmethod(lambda cls, tz=None: fixed_now if tz is None else fixed_now.astimezone(tz))})",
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
