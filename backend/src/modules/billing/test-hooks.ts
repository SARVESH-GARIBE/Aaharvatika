/**
 * TEST SEAM ONLY: a pause hook stops a billing or meal transaction at a named point (afterL1, afterL2,
 * beforeCommit, settle…) so concurrency tests can interleave transactions deterministically, detecting "blocked"
 * by polling pg_locks — never by sleeping. Like the fixed clock, it is never passed by the application and is
 * refused outright when NODE_ENV is "production".
 */
export type PauseHook = (point: string) => Promise<void>;

export function assertTestHooksAllowed(options: { pause?: PauseHook | undefined }): void {
  if (options.pause && process.env["NODE_ENV"] === "production") {
    throw new Error("A test pause hook cannot be used in production");
  }
}
