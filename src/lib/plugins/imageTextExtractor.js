import { execFile } from "node:child_process";
import sharp from "sharp";

const OCR_TIMEOUT_MS = 10000;
const OCR_MAX_DIM = 2048;

/**
 * Extracts raw buffer and mime type from an image block (OpenAI or Claude shape).
 * Supports:
 * - base64 data URLs: "data:image/png;base64,..."
 * - Claude base64 source: { type: "base64", media_type: "image/png", data: "..." }
 */
export function extractImageBuffer(block) {
  try {
    if (!block || typeof block !== "object") return null;

    // OpenAI format
    if (block.type === "image_url") {
      const url = block.image_url?.url || "";
      if (url.startsWith("data:")) {
        const match = url.match(/^data:([^;]+);base64,(.+)$/);
        if (match) {
          return {
            buffer: Buffer.from(match[2], "base64"),
            mimeType: match[1],
          };
        }
      }
    }

    // Claude format
    if (block.type === "image" && block.source?.type === "base64" && block.source.data) {
      return {
        buffer: Buffer.from(block.source.data, "base64"),
        mimeType: block.source.media_type || "image/png",
      };
    }
  } catch {
    return null;
  }
  return null;
}

function runTesseractOcr(pngBuffer) {
  return new Promise((resolve) => {
    try {
      const child = execFile(
        "tesseract",
        ["stdin", "stdout", "-l", "eng+ind", "--psm", "6"],
        { timeout: OCR_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024 },
        (err, stdout) => {
          if (err) return resolve("");
          resolve(String(stdout || "").trim());
        }
      );
      child.stdin.on("error", () => {});
      child.stdin.end(pngBuffer);
    } catch {
      resolve("");
    }
  });
}

/**
 * Automatic OCR & Text Extractor.
 * Parses dimensions/format/metadata via sharp and runs real Tesseract OCR (eng+ind)
 * on raster images so text-only models (including bridged FreePI models) can read
 * text inside screenshots and photos accurately.
 *
 * @param {Buffer} buffer - Image buffer
 * @param {string} [mimeType] - Mime type
 * @returns {Promise<string>} Extracted text transcript
 */
export async function convertImageToTextScript(buffer, mimeType = "image/png") {
  if (!buffer || !Buffer.isBuffer(buffer)) return "";

  try {
    const img = sharp(buffer);
    const meta = await img.metadata();

    const format = (meta.format || mimeType.replace("image/", "")).toUpperCase();
    const dimensions = `${meta.width || 0}x${meta.height || 0}px`;
    const space = meta.space || "srgb";

    const extractedTextParts = [];

    // 1. Extract embedded text chunks (PNG tEXt/zTXt/iTXt)
    if (meta.text && typeof meta.text === "object") {
      for (const [key, val] of Object.entries(meta.text)) {
        if (typeof val === "string" && val.trim()) {
          extractedTextParts.push(`[${key}]: ${val.trim()}`);
        }
      }
    }

    // 2. Extract SVG text nodes if SVG format
    if (format === "SVG") {
      const svgText = buffer.toString("utf8");
      const matches = svgText.matchAll(/<(?:text|tspan)[^>]*>([^<]+)<\/(?:text|tspan)>/gi);
      for (const m of matches) {
        if (m[1]?.trim()) extractedTextParts.push(m[1].trim());
      }
    }

    // 3. Extract EXIF / IPTC text descriptions
    if (meta.exif) {
      try {
        const exifStr = meta.exif.toString("latin1");
        const words = exifStr.match(/[A-Za-z0-9 ,.:;!?'"-]{4,}/g);
        if (words && words.length > 0) {
          const meaningful = words.filter((w) => !/^[0-9\s]+$/.test(w) && w.length > 5);
          if (meaningful.length > 0) {
            extractedTextParts.push(`[Metadata/Exif]: ${meaningful.slice(0, 5).join(" ")}`);
          }
        }
      } catch {
        /* fail open */
      }
    }

    // 4. Real pixel OCR via Tesseract (eng+ind) for raster images
    if (format !== "SVG" && (meta.width || 0) >= 8 && (meta.height || 0) >= 8) {
      try {
        const normalizedPng = await sharp(buffer)
          .rotate()
          .resize({ width: OCR_MAX_DIM, height: OCR_MAX_DIM, fit: "inside", withoutEnlargement: true })
          .grayscale()
          .normalize()
          .png()
          .toBuffer();
        const ocrText = await runTesseractOcr(normalizedPng);
        if (ocrText) {
          extractedTextParts.push(ocrText);
        }
      } catch {
        /* fall back to metadata only */
      }
    }

    // Build OCR / Image Transcript
    let contentSection = "";
    if (extractedTextParts.length > 0) {
      contentSection = `Extracted Text Content:\n${extractedTextParts.join("\n")}`;
    } else {
      contentSection = `Visual Specifications: ${format} Image (${dimensions}, ${space}, channels: ${meta.channels || 3}). No readable text detected by OCR.`;
    }

    return `\n\n--- [Image-to-Text OCR Bridge] ---\nFile Format: ${format} (${dimensions})\n${contentSection}\n---------------------------------\n\n`;
  } catch {
    return `\n\n[Image-to-Text: Attached image (${mimeType})]`;
  }
}
