/**
 * Server-side limits for GPS uploads and for how long a finished trip's trail is kept. They live in the backend (not in
 * the shared contract) because no client needs them: the phone just retries after a 429, with its own backoff.
 */
export const GPS_LIMITS = {
  /** One partner's phone uploads at most this many times a minute. A catch-up after being offline is a few big batches (100 fixes each), not many small ones. */
  locationUploadsPerMinute: 60,
  /** A finished trip's GPS trail is deleted this long after the trip ended. A running trip's is never deleted. */
  locationRetentionDays: 30,
} as const;
