import jwt from "jsonwebtoken";
import { config, messages } from "../config/constants.js";
import {
  PRODUCTION_LOGIN_MESSAGE,
  productionLoginAllowed,
} from "../utils/productionLoginLock.js";
import { isActiveTestEmail } from "../services/testEmailService.js";
import { hydrateSessionUser } from "../utils/sessionAuth.js";

const getBearerToken = (req) => {
  const auth = req.headers.authorization;
  if (!auth || typeof auth !== "string") {
    return null;
  }
  const [scheme, value] = auth.split(/\s+/, 2);
  if (!scheme || !value || scheme.toLowerCase() !== "bearer") {
    return null;
  }
  return value.trim() || null;
};

/**
 * Per-request: set DEBUG_JWT_AUTH=0 or false to silence auth debug lines (e.g. production).
 * Default: log token received / verified / userId (for E2E validation).
 */
function shouldLogJwtAuthSteps() {
  const v = process.env.DEBUG_JWT_AUTH;
  return v !== "0" && v !== "false";
}

function clearAuthCookie(res) {
  res.clearCookie("token", {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
  });
}

export default async function authJWT(req, res, next) {
  let token = req.cookies?.token;
  if (!token) {
    token = getBearerToken(req);
  }

  if (!token) {
    console.log("JWT failed");
    return res.status(401).json({ error: messages.ERROR.NOT_AUTHENTICATED });
  }

  if (shouldLogJwtAuthSteps()) {
    console.log("token received");
  }

  try {
    const decoded = jwt.verify(token, config.JWT_SECRET);

    if (shouldLogJwtAuthSteps()) {
      console.log("token verified");
    }

    const sessionUser = await hydrateSessionUser(decoded);
    if (!sessionUser) {
      console.log("JWT failed");
      clearAuthCookie(res);
      return res.status(401).json({ error: messages.ERROR.NOT_AUTHENTICATED });
    }

    if (shouldLogJwtAuthSteps()) {
      console.log("userId extracted:", sessionUser.userId);
    }

    if (productionLoginAllowed(sessionUser.email)) {
      req.user = sessionUser;
      return next();
    }

    let testEmailAllowed = false;
    try {
      testEmailAllowed = await isActiveTestEmail(sessionUser.email);
    } catch {
      testEmailAllowed = false;
    }
    if (!testEmailAllowed) {
      clearAuthCookie(res);
      return res.status(401).json({ error: PRODUCTION_LOGIN_MESSAGE });
    }

    req.user = sessionUser;
    return next();
  } catch {
    console.log("JWT failed");
    return res.status(401).json({ error: messages.ERROR.NOT_AUTHENTICATED });
  }
}
