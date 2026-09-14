import { v2 as cloudinary } from "cloudinary";

import { env } from "../../config/env.js";
import { ServiceUnavailableError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";

export interface UploadedImage {
  url: string;
  publicId: string;
}

export interface ImageStore {
  isConfigured(): boolean;
  /** Uploads bytes and returns where they landed. */
  upload(file: Buffer, params: { userId: string }): Promise<UploadedImage>;
  /** Best-effort removal of a replaced file. Never throws. */
  remove(publicId: string): Promise<void>;
}

function configure(): void {
  if (!env.CLOUDINARY_CLOUD_NAME || !env.CLOUDINARY_API_KEY || !env.CLOUDINARY_API_SECRET) {
    throw new ServiceUnavailableError("Profile pictures are not configured on this server");
  }
  cloudinary.config({
    cloud_name: env.CLOUDINARY_CLOUD_NAME,
    api_key: env.CLOUDINARY_API_KEY,
    api_secret: env.CLOUDINARY_API_SECRET,
    secure: true,
  });
}

class CloudinaryStore implements ImageStore {
  isConfigured(): boolean {
    return Boolean(
      env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET,
    );
  }

  /**
   * Bytes go through this server rather than straight from the browser.
   *
   * A signed direct-to-Cloudinary upload saves a hop, but then the browser
   * reports back which URL to save — and a client that can name its own avatar
   * URL can point it anywhere. Avatars are small and rate-limited, so the
   * simpler path that cannot be lied to is the better trade.
   */
  upload(file: Buffer, params: { userId: string }): Promise<UploadedImage> {
    configure();

    return new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          folder: env.CLOUDINARY_FOLDER,
          // One asset per user: re-uploading overwrites rather than piling up.
          public_id: params.userId,
          overwrite: true,
          resource_type: "image",
          // Normalised server-side, so a 12MP phone photo does not become a
          // 12MP avatar. Cropped to a square around the face where there is one.
          transformation: [
            { width: 512, height: 512, crop: "fill", gravity: "face" },
            { quality: "auto", fetch_format: "auto" },
          ],
        },
        (error, result) => {
          if (error || !result) {
            reject(error instanceof Error ? error : new Error("Cloudinary upload failed"));
            return;
          }
          resolve({ url: result.secure_url, publicId: result.public_id });
        },
      );

      stream.end(file);
    });
  }

  async remove(publicId: string): Promise<void> {
    try {
      configure();
      await cloudinary.uploader.destroy(publicId, { resource_type: "image" });
    } catch (error) {
      // A stale file costs storage, not correctness — never fail the request
      // the user actually made because cleanup of the old one did not work.
      logger.warn({ err: error, publicId }, "Could not remove the previous avatar");
    }
  }
}

let store: ImageStore = new CloudinaryStore();

export const getImageStore = (): ImageStore => store;

/** Test seam — the endpoint's rules are the point, not Cloudinary's SDK. */
export const setImageStore = (next: ImageStore): void => {
  store = next;
};
