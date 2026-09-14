import { Router, type NextFunction, type Request, type Response } from "express";
import { MulterError } from "multer";

import { registerRoute } from "../../docs/registry.js";
import { errorResponse, withCommonErrors } from "../../docs/responses.js";
import { BadRequestError } from "../../lib/errors.js";
import { avatarUpload } from "../../middleware/upload.js";
import { requireAuth } from "../../middleware/require-auth.js";
import { validate } from "../../middleware/validate.js";
import * as controller from "./user.controller.js";
import { profileSchema, updateProfileSchema } from "./user.schema.js";

export const usersRouter: Router = Router();

const TAGS = ["Profile"];

/** Turns multer's own errors into the API's error envelope. */
function receiveAvatar(req: Request, res: Response, next: NextFunction): void {
  avatarUpload(req, res, (error: unknown) => {
    if (error instanceof MulterError) {
      next(
        new BadRequestError(
          error.code === "LIMIT_FILE_SIZE"
            ? "That image is larger than 2 MB"
            : "That upload could not be read",
        ),
      );
      return;
    }
    if (error) {
      next(new BadRequestError(error instanceof Error ? error.message : "Upload failed"));
      return;
    }
    next();
  });
}

registerRoute({
  method: "get",
  path: "/users/me",
  tags: TAGS,
  summary: "The signed-in account's profile",
  description:
    "`/auth/me` answers 'who is this token'; this owns the profile the account " +
    "page reads and writes, including the avatar and whether a password is set.",
  secured: true,
  responses: withCommonErrors({
    200: { description: "The profile", schema: profileSchema },
    401: errorResponse("Authentication required"),
  }),
});
usersRouter.get("/me", requireAuth, controller.me);

registerRoute({
  method: "patch",
  path: "/users/me",
  tags: TAGS,
  summary: "Change your profile",
  description: "Only the fields present are touched. `fullName: null` clears it.",
  secured: true,
  request: { body: updateProfileSchema },
  responses: withCommonErrors({
    200: { description: "The updated profile", schema: profileSchema },
    401: errorResponse("Authentication required"),
  }),
});
usersRouter.patch(
  "/me",
  requireAuth,
  validate({ body: updateProfileSchema }),
  controller.update,
);

registerRoute({
  method: "post",
  path: "/users/me/avatar",
  tags: TAGS,
  summary: "Upload a profile picture",
  description:
    "multipart/form-data with the image in an `avatar` field. JPEG, PNG, WebP " +
    "or GIF, up to 2 MB; resized to 512×512 server-side so a phone photo does " +
    "not become a 12-megapixel avatar. Answers 503 when Cloudinary is not configured.",
  secured: true,
  responses: withCommonErrors({
    200: { description: "The updated profile", schema: profileSchema },
    400: errorResponse("Missing file, wrong type, or over 2 MB"),
    401: errorResponse("Authentication required"),
    503: errorResponse("Profile pictures are not configured on this server"),
  }),
});
usersRouter.post("/me/avatar", requireAuth, receiveAvatar, controller.uploadAvatar);

registerRoute({
  method: "delete",
  path: "/users/me/avatar",
  tags: TAGS,
  summary: "Remove your profile picture",
  secured: true,
  responses: withCommonErrors({
    200: { description: "The updated profile", schema: profileSchema },
    401: errorResponse("Authentication required"),
  }),
});
usersRouter.delete("/me/avatar", requireAuth, controller.deleteAvatar);
