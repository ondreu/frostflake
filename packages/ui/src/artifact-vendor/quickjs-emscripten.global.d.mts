/** The runner uses the synchronous QuickJS module; its facade is typed in the worker. */
export const QJS: {
  newQuickJSWASMModule(): Promise<{ newRuntime(): unknown }>;
};
