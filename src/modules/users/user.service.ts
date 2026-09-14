import { AppDataSource } from "../../config/data-source.js";
import { BadRequestError, NotFoundError } from "../../lib/errors.js";
import { getImageStore } from "./cloudinary.provider.js";
import { User } from "./user.entity.js";

export interface Profile {
  id: string;
  email: string;
  fullName: string | null;
  avatarUrl: string | null;
  emailVerified: boolean;
  createdAt: Date;
  lastLoginAt: Date | null;
  hasPassword: boolean;
}

/** `passwordHash` is `select: false`, so ask for it explicitly to report on it. */
async function load(userId: string): Promise<User> {
  const user = await AppDataSource.getRepository(User)
    .createQueryBuilder("user")
    .addSelect("user.passwordHash")
    .where("user.id = :userId", { userId })
    .getOne();

  if (!user) throw new NotFoundError("No such account");
  return user;
}

function toProfile(user: User): Profile {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    avatarUrl: user.avatarUrl,
    emailVerified: user.emailVerifiedAt !== null,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
    // The value itself never leaves the server — only whether one is set, so
    // the UI can offer "set a password" to code-only and Google accounts.
    hasPassword: user.passwordHash !== null,
  };
}

export async function getProfile(userId: string): Promise<Profile> {
  return toProfile(await load(userId));
}

export async function updateProfile(
  userId: string,
  input: { fullName?: string | null },
): Promise<Profile> {
  const users = AppDataSource.getRepository(User);

  if (input.fullName !== undefined) {
    await users.update({ id: userId }, { fullName: input.fullName });
  }

  return toProfile(await load(userId));
}

const MAX_BYTES = 2 * 1024 * 1024;
const ALLOWED = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

export async function setAvatar(
  userId: string,
  file: { buffer: Buffer; mimetype: string; size: number },
): Promise<Profile> {
  // Checked here as well as in multer: the limit is a rule about the product,
  // not a detail of whichever parser happens to be in front of it.
  if (file.size > MAX_BYTES) {
    throw new BadRequestError("That image is larger than 2 MB");
  }
  if (!ALLOWED.has(file.mimetype)) {
    throw new BadRequestError("Upload a JPEG, PNG, WebP or GIF");
  }

  const users = AppDataSource.getRepository(User);
  const before = await load(userId);

  const uploaded = await getImageStore().upload(file.buffer, { userId });
  await users.update(
    { id: userId },
    { avatarUrl: uploaded.url, avatarPublicId: uploaded.publicId },
  );

  // Only worth removing when the id actually changed — the usual case
  // overwrites the same public_id, so there is nothing left behind.
  if (before.avatarPublicId && before.avatarPublicId !== uploaded.publicId) {
    await getImageStore().remove(before.avatarPublicId);
  }

  return toProfile(await load(userId));
}

export async function removeAvatar(userId: string): Promise<Profile> {
  const users = AppDataSource.getRepository(User);
  const before = await load(userId);

  if (before.avatarPublicId) {
    await getImageStore().remove(before.avatarPublicId);
  }

  await users.update({ id: userId }, { avatarUrl: null, avatarPublicId: null });
  return toProfile(await load(userId));
}
