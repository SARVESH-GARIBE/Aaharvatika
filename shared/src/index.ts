/**
 * @aaharvatika/shared — public entry point.
 *
 * Holds only contracts used by BOTH backend and frontend:
 *   - Zod schemas and inferred types for API requests/responses (contracts/<module>/)
 *   - enums (e.g. meal slot, payment status)
 *   - permission keys
 *
 * Never put business rules, secrets, Prisma types or Node-only code here:
 * everything exported from this package ends up in the browser bundle.
 *
 * Exports are added as features are implemented.
 */
export {};
