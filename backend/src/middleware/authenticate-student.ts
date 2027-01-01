import type { RequestHandler } from "express";
import type { StudentSessionService } from "../modules/student-access/student-session.service.js";
import { readCookie, sessionCookieOptions } from "../modules/auth/session-token.js";

/**
 * For the student routes ONLY. It reads the student cookie and nothing else, and it REPLACES whatever the staff
 * authentication put on the request: a staff or messwala cookie is never accepted here, so it can neither open a
 * student's dashboard nor be mistaken for one. The other direction is closed by the cookie name and the table: the staff
 * `authenticate` reads a different cookie and never looks in `student_sessions`.
 *
 * On success `req.auth` carries the student's user id only (no permissions exist for a student) and
 * `req.studentSession` names the ONE membership this session is bound to. Student routes never read a student or mess id
 * from the request body: the session row decides.
 */
export function authenticateStudent(service: StudentSessionService, cookieName: string): RequestHandler {
  const secure = cookieName.startsWith("__Host-");
  return async (req, res, next) => {
    delete req.auth;
    delete req.studentSession;
    const token = readCookie(req.headers.cookie, cookieName);
    const resolved = await service.resolve(token);
    if (resolved) {
      req.auth = { userId: resolved.userId, sessionId: resolved.sessionId };
      req.studentSession = { messId: resolved.messId, memberId: resolved.memberId };
      if (resolved.renewedUntil && token) res.cookie(cookieName, token, sessionCookieOptions(secure, resolved.renewedUntil.getTime() - Date.now()));
    }
    next();
  };
}
