/** The synchronous QuickJS engine in an instance of its own; its facade is typed in the worker. */
export function loadQuickJS(engine: WebAssembly.Module): Promise<{ newRuntime(): unknown }>;
