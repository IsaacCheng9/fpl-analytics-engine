import {
	Component,
	Fragment,
	type ReactNode,
	useEffect,
	useId,
	useRef,
} from "react";

export interface ErrorBoundaryProps {
	children: ReactNode;
	resetKey?: string | number | null;
	title?: string;
	description?: string;
	variant?: "inline" | "modal";
	onClose?: () => void;
	onReload?: () => void;
	onRetry?: () => void;
}

interface ErrorBoundaryState {
	hasError: boolean;
	isChunkLoadError: boolean;
	previousResetKey: string | number | null | undefined;
	attempt: number;
}

const DEFAULT_TITLE = "Unable to load this view";
const DEFAULT_DESCRIPTION =
	"This panel ran into an error or needs a fresh copy of the app after a recent update.";

// Cover the dynamic-import failure messages of Chromium, Safari, and Firefox,
// Vite's stylesheet preload failure, and bundler ChunkLoadError messages.
const CHUNK_LOAD_ERROR_PATTERN =
	/failed to fetch dynamically imported module|importing a module script failed|error loading dynamically imported module|unable to preload css|ChunkLoadError|loading (?:css )?chunk .+ failed/i;

function isChunkLoadError(error: unknown): boolean {
	return (
		error instanceof Error &&
		CHUNK_LOAD_ERROR_PATTERN.test(`${error.name}: ${error.message}`)
	);
}

const PRIMARY_ACTION_CLASS =
	"rounded-md bg-zinc-900 px-3 py-1.5 font-medium text-sm text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200";
const SECONDARY_ACTION_CLASS =
	"rounded-md px-3 py-1.5 font-medium text-sm text-zinc-700 ring-1 ring-zinc-300 hover:bg-zinc-50 dark:text-zinc-200 dark:ring-zinc-700 dark:hover:bg-zinc-800";

function ErrorFallback({
	title,
	description,
	variant,
	onRetry,
	onReload,
	onClose,
}: {
	title: string;
	description: string;
	variant: "inline" | "modal";
	onRetry?: () => void;
	onReload: () => void;
	onClose?: () => void;
}) {
	const titleId = useId();
	const descriptionId = useId();
	const dialogRef = useRef<HTMLDivElement>(null);
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;

	useEffect(() => {
		if (variant !== "modal") {
			return;
		}
		const previousFocus =
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
		dialogRef.current?.focus();

		function onKeyDown(event: KeyboardEvent) {
			if (event.key === "Escape" && !event.defaultPrevented) {
				onCloseRef.current?.();
			}
		}
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("keydown", onKeyDown);
			previousFocus?.focus();
		};
	}, [variant]);

	const actions = (
		<div className="mt-4 flex flex-wrap items-center gap-2">
			{onRetry ? (
				<button
					type="button"
					onClick={onRetry}
					className={PRIMARY_ACTION_CLASS}
				>
					Retry
				</button>
			) : null}
			<button
				type="button"
				onClick={onReload}
				className={onRetry ? SECONDARY_ACTION_CLASS : PRIMARY_ACTION_CLASS}
			>
				Reload page
			</button>
		</div>
	);

	if (variant === "modal") {
		return (
			<div className="fixed inset-0 z-40 overflow-y-auto p-4">
				{onClose ? (
					<button
						type="button"
						aria-label="Close error dialog"
						className="fixed inset-0 cursor-default bg-black/40 dark:bg-black/70"
						onClick={onClose}
					/>
				) : (
					<div className="fixed inset-0 bg-black/40 dark:bg-black/70" />
				)}
				<div
					ref={dialogRef}
					role="alertdialog"
					aria-modal="true"
					aria-labelledby={titleId}
					aria-describedby={descriptionId}
					tabIndex={-1}
					className="relative mx-auto mt-8 w-full max-w-lg rounded-lg border border-red-200 bg-white p-5 shadow-xl outline-none dark:border-red-900/70 dark:bg-zinc-900 dark:text-zinc-100"
				>
					<div className="flex items-start justify-between gap-4">
						<div>
							<h2
								id={titleId}
								className="font-semibold text-base text-zinc-900 dark:text-zinc-100"
							>
								{title}
							</h2>
							<p
								id={descriptionId}
								className="mt-1 text-sm text-zinc-600 dark:text-zinc-300"
							>
								{description}
							</p>
						</div>
						{onClose ? (
							<button
								type="button"
								onClick={onClose}
								className="rounded-md px-2 py-1 text-sm text-zinc-500 ring-1 ring-zinc-200 hover:bg-zinc-50 dark:text-zinc-400 dark:ring-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
							>
								Close
							</button>
						) : null}
					</div>
					{actions}
				</div>
			</div>
		);
	}

	return (
		<div
			role="alert"
			aria-labelledby={titleId}
			aria-describedby={descriptionId}
			className="rounded-lg border border-red-200 bg-white p-5 shadow-sm dark:border-red-900/70 dark:bg-zinc-900 dark:text-zinc-100"
		>
			<h2
				id={titleId}
				className="font-semibold text-base text-zinc-900 dark:text-zinc-100"
			>
				{title}
			</h2>
			<p
				id={descriptionId}
				className="mt-1 text-sm text-zinc-600 dark:text-zinc-300"
			>
				{description}
			</p>
			{actions}
		</div>
	);
}

export class ErrorBoundary extends Component<
	ErrorBoundaryProps,
	ErrorBoundaryState
> {
	constructor(props: ErrorBoundaryProps) {
		super(props);
		this.state = {
			hasError: false,
			isChunkLoadError: false,
			previousResetKey: props.resetKey,
			attempt: 0,
		};
	}

	static getDerivedStateFromError(error: unknown): Partial<ErrorBoundaryState> {
		return { hasError: true, isChunkLoadError: isChunkLoadError(error) };
	}

	static getDerivedStateFromProps(
		props: ErrorBoundaryProps,
		state: ErrorBoundaryState,
	): Partial<ErrorBoundaryState> | null {
		if (props.resetKey !== state.previousResetKey) {
			return {
				hasError: false,
				previousResetKey: props.resetKey,
			};
		}
		return null;
	}

	private handleRetry = () => {
		this.props.onRetry?.();
		this.setState((current) => ({
			hasError: false,
			attempt: current.attempt + 1,
		}));
	};

	private handleReload = () => {
		if (this.props.onReload) {
			this.props.onReload();
			return;
		}
		window.location.reload();
	};

	override render(): ReactNode {
		if (this.state.hasError) {
			return (
				<ErrorFallback
					title={this.props.title ?? DEFAULT_TITLE}
					description={this.props.description ?? DEFAULT_DESCRIPTION}
					variant={this.props.variant ?? "inline"}
					// React.lazy caches a rejected import for the page's lifetime, so
					// only a reload can recover from a failed chunk.
					onRetry={this.state.isChunkLoadError ? undefined : this.handleRetry}
					onReload={this.handleReload}
					onClose={this.props.onClose}
				/>
			);
		}
		return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
	}
}
