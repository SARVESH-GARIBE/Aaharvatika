/**
 * The one public demo sign-in and its mess. Both are FIXED, so the server's read-only rules apply to them whether or
 * not the demo is switched on. ".invalid" is a reserved domain: no real person can own this address. The password is
 * never in the code: it comes from DEMO_ACCOUNT_PASSWORD, and without it this account cannot sign in at all.
 */
export const DEMO_EMAIL = "messwala@demo.aaharvatika.invalid";
export const DEMO_MESS_ID = "de300000-0000-4000-8000-000000000001";
export const DEMO_MESS_NAME = "Aaharvatika Demo Mess";
