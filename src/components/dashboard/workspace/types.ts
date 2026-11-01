export type Perform = (
  run: () => Promise<unknown>,
  /** Success message, or a function that builds one from the run's result. */
  success: string | ((result: unknown) => string)
) => Promise<void>;
