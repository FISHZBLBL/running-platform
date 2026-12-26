import type { Config } from "@netlify/functions";
import { isUserShoePhotoKey, shoePhotoKey, validateObjectId } from "../../shared/cosKeys";
import { requireUsername } from "./_shared/auth";
import { errorResponse, json, methodNotAllowed, requireSameOrigin } from "./_shared/responses";
import { storage } from "./_shared/storage";

const MAX_SHOE_PHOTO_BYTES = 4 * 1024 * 1024;
const ALLOWED_MIME_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif"
};
const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1"]);

function detectImageFormat(bytes: Uint8Array): { contentType: string; extension: string } | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { contentType: "image/jpeg", extension: "jpg" };
  }
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return { contentType: "image/png", extension: "png" };
  }
  const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  const webp = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
  if (riff === "RIFF" && webp === "WEBP") {
    return { contentType: "image/webp", extension: "webp" };
  }
  const ftyp = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
  if (ftyp === "ftyp") {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).toLowerCase();
    if (HEIF_BRANDS.has(brand)) {
      return { contentType: brand.startsWith("he") ? "image/heic" : "image/heif", extension: brand.startsWith("he") ? "heic" : "heif" };
    }
  }
  return null;
}

function shoePhotoUrl(key: string): string {
  return `/api/shoe-photo?key=${encodeURIComponent(key)}`;
}

export default async function shoePhoto(req: Request): Promise<Response> {
  try {
    const username = requireUsername(req);
    if (req.method === "GET") {
      const key = new URL(req.url).searchParams.get("key") ?? "";
      if (!key || !isUserShoePhotoKey(username, key)) {
        return json({ error: "Shoe photo key is invalid." }, { status: 400 });
      }
      const file = await storage().getFile(key);
      if (!file) {
        return json({ error: "Shoe photo not found." }, { status: 404 });
      }
      const rawType = file.contentType.split(";", 1)[0].trim().toLowerCase();
      const safeContentType = rawType === "image/svg+xml" || !rawType.startsWith("image/")
        ? "application/octet-stream"
        : rawType;
      return new Response(new Uint8Array(file.body), {
        headers: {
          "Content-Type": safeContentType,
          "Cache-Control": "private, max-age=3600",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; sandbox"
        }
      });
    }

    if (req.method !== "POST") return methodNotAllowed();
    requireSameOrigin(req);
    const form = await req.formData();
    const shoeId = String(form.get("shoeId") ?? "");
    const file = form.get("photo");
    if (!shoeId) {
      return json({ error: "shoeId is required before uploading a shoe photo." }, { status: 400 });
    }
    validateObjectId(shoeId, "shoeId");
    if (!(file instanceof File)) {
      return json({ error: "请上传有效的跑鞋照片。" }, { status: 400 });
    }
    const declaredType = file.type.split(";", 1)[0].trim().toLowerCase();
    if (!ALLOWED_MIME_EXTENSIONS[declaredType]) {
      return json({ error: "跑鞋照片仅支持 JPG、PNG、WebP、HEIC 或 HEIF 格式。" }, { status: 400 });
    }
    if (file.size <= 0) {
      return json({ error: "跑鞋照片内容为空。" }, { status: 400 });
    }
    if (file.size > MAX_SHOE_PHOTO_BYTES) {
      return json({ error: "跑鞋照片不能超过 4 MB。" }, { status: 413 });
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    const detected = detectImageFormat(buffer);
    if (!detected) {
      return json({ error: "文件内容不是受支持的图片格式，已拒绝上传。" }, { status: 400 });
    }
    const key = shoePhotoKey(username, shoeId, crypto.randomUUID(), detected.extension);
    await storage().putFile(key, {
      body: buffer,
      contentType: detected.contentType
    });
    return json({ key, url: shoePhotoUrl(key) }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

export const config: Config = {
  path: "/api/shoe-photo",
  rateLimit: {
    windowLimit: 12,
    windowSize: 60,
    aggregateBy: ["ip", "domain"]
  }
};
