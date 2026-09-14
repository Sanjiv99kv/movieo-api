import type { Request, Response } from "express";

import {
  BadRequestError,
  ServiceUnavailableError,
  UnauthorizedError,
} from "../../lib/errors.js";
import { validatedBody } from "../../middleware/validate.js";
import { getImageStore } from "./cloudinary.provider.js";
import type { UpdateProfileBody } from "./user.schema.js";
import * as users from "./user.service.js";

function requireUserId(req: Request): string {
  if (!req.auth) throw new UnauthorizedError("Authentication required");
  return req.auth.sub;
}

export async function me(req: Request, res: Response): Promise<void> {
  res.json(await users.getProfile(requireUserId(req)));
}

export async function update(req: Request, res: Response): Promise<void> {
  const body = validatedBody<UpdateProfileBody>(req);
  res.json(await users.updateProfile(requireUserId(req), body));
}

export async function uploadAvatar(req: Request, res: Response): Promise<void> {
  const userId = requireUserId(req);

  if (!getImageStore().isConfigured()) {
    throw new ServiceUnavailableError("Profile pictures are not configured on this server");
  }

  const file = req.file;
  if (!file) throw new BadRequestError("Attach an image in the `avatar` field");

  res.json(await users.setAvatar(userId, file));
}

export async function deleteAvatar(req: Request, res: Response): Promise<void> {
  res.json(await users.removeAvatar(requireUserId(req)));
}
