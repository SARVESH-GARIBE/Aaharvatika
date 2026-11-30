import express, { type Express } from "express";

/**
 * Builds the Express application without starting a network listener,
 * so tests can exercise the app directly.
 * Routes and middleware are registered here as modules are implemented.
 */
export function createApp(): Express {
  const app = express();

  // Do not advertise the framework in response headers.
  app.disable("x-powered-by");

  return app;
}
