export type Perform = (
  run: () => Promise<unknown>,
  success: string
) => Promise<void>;
