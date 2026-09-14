import multer from "multer";

/**
 * Avatars are held in memory, not spooled to disk.
 *
 * They are capped at 2 MB and go straight back out to Cloudinary, so a temp
 * file would only add cleanup to get wrong. The limit is enforced here *and*
 * in the service: this one rejects the stream early, that one states the rule.
 */
export const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (file.mimetype.startsWith("image/")) {
      callback(null, true);
      return;
    }
    callback(new Error("Only image files are accepted"));
  },
}).single("avatar");
