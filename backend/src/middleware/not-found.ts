import type { RequestHandler } from "express";
import { AppError } from "../shared/errors/app-error.js";

/** Runs after all routes: anything that reached here matched no route. */
export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(AppError.notFound("Route not found"));
};
