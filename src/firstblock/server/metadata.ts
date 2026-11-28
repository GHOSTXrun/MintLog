import sharp from "sharp";
import { AppError, body } from "./http";
import { setting } from "./env";

export const maxImageBytes = 2_500_000;

function field(
  form: FormData,
  name: string,
  maxBytes: number,
  label: string,
  required = false,
) {
  const value = form.get(name);
  const text = typeof value === "string" ? value.trim() : "";
  if (
    (required && !text) ||
    Buffer.byteLength(text, "utf8") > maxBytes ||
    text.includes("\u0000")
  ) {
    throw new AppError(
      422,
      label +
        " must " +
        (required ? "contain 1 to " : "use at most ") +
        maxBytes +
        " UTF-8 bytes.",
    );
  }
  return text;
}

function link(form: FormData, name: string, label: string) {
  const value = field(form, name, 220, label);
  if (!value) return "";
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password)
      throw new Error("Invalid URL");
    return url.href;
  } catch {
    throw new AppError(422, "Enter an HTTPS URL for " + label + ".");
  }
}

export async function launchForm(request: Request) {
  if (!request.headers.get("content-type")?.startsWith("multipart/form-data")) {
    throw new AppError(
      415,
      "Use the launch form to submit an image and token details.",
    );
  }
  const form = await (
    await body(request, 2_600_000)
  )
    .formData()
    .catch(() => null);
  if (!form) throw new AppError(400, "The launch form could not be read.");
  const name = field(form, "name", 32, "Token name", true);
  const symbol = field(form, "symbol", 13, "Token symbol", true);
  if (/[\x00-\x1f\x7f]/.test(name + symbol))
    throw new AppError(
      422,
      "Token names and symbols must be on a single line.",
    );
  const image = form.get("image");
  if (
    !(image instanceof File) ||
    image.size < 1 ||
    image.size > maxImageBytes
  ) {
    throw new AppError(422, "Choose a PNG, JPEG, or WebP image up to 2.5 MB.");
  }
  const initialBuy = field(form, "initialBuy", 22, "Initial buy", true);
  if (!/^(0|[1-9]\d{0,8})(\.\d{1,9})?$/.test(initialBuy)) {
    throw new AppError(
      422,
      "Enter a SOL amount with up to nine decimal places.",
    );
  }
  const [whole, fraction = ""] = initialBuy.split(".");
  const lamports = (
    BigInt(whole) * 1_000_000_000n +
    BigInt(fraction.padEnd(9, "0"))
  ).toString();
  return {
    wallet: form.get("wallet"),
    mint: form.get("mint"),
    name,
    symbol,
    image,
    lamports,
    description: field(form, "description", 1200, "Description", true),
    commitment: field(form, "commitment", 1600, "Developer commitment", true),
    website: link(form, "website", "Website"),
    twitter: link(form, "x", "X"),
    telegram: link(form, "telegram", "Telegram"),
  };
}

async function pin(file: File) {
  const token = setting("PINATA_JWT");
  if (!token) throw new AppError(503, "IPFS uploads are not configured.");
  const upload = new FormData();
  upload.set("network", "public");
  upload.set("cid_version", "v1");
  upload.set("file", file);
  const response = await fetch("https://uploads.pinata.cloud/v3/files", {
    method: "POST",
    headers: { Authorization: "Bearer " + token },
    body: upload,
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok)
    throw new AppError(
      503,
      "The IPFS pinning service could not store this file.",
    );
  const result = await response.json();
  const cid = result?.data?.cid;
  if (
    typeof cid !== "string" ||
    !/^(b[a-z2-7]{58}|Qm[1-9A-HJ-NP-Za-km-z]{44})$/.test(cid)
  )
    throw new AppError(
      503,
      "The pinning service did not return a valid content ID.",
    );
  return cid;
}

function gateway() {
  const base = new URL(
    setting("FIRSTBLOCK_IPFS_GATEWAY") || "https://ipfs.io/ipfs/",
  );
  if (
    base.protocol !== "https:" ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !base.pathname.endsWith("/") ||
    base.href.length > 100
  ) {
    throw new AppError(
      503,
      "The IPFS gateway must be a short, public HTTPS base URL ending in a slash.",
    );
  }
  return base;
}

export async function pinMetadata(
  fields: Awaited<ReturnType<typeof launchForm>>,
) {
  const base = gateway();
  let converted: Buffer;
  try {
    const image = sharp(Buffer.from(await fields.image.arrayBuffer()), {
      limitInputPixels: 16_777_216,
    });
    const { format } = await image.metadata();
    if (!format || !["png", "jpeg", "webp"].includes(format))
      throw new Error("Invalid image");
    converted = await image
      .rotate()
      .resize({
        width: 1200,
        height: 1200,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 90 })
      .toBuffer();
  } catch {
    throw new AppError(
      422,
      "Use a readable PNG, JPEG, or WebP image up to 16 megapixels.",
    );
  }
  const imageCid = await pin(
    new File([new Uint8Array(converted)], "token.webp", { type: "image/webp" }),
  );
  const metadata = JSON.stringify({
    name: fields.name,
    symbol: fields.symbol,
    description: fields.description,
    image: new URL(imageCid, base).href,
    ...(fields.website && {
      website: fields.website,
      external_url: fields.website,
    }),
    ...(fields.twitter && { twitter: fields.twitter }),
    ...(fields.telegram && { telegram: fields.telegram }),
  });
  const cid = await pin(
    new File([metadata], "metadata.json", { type: "application/json" }),
  );
  // The short canonical gateway leaves room for the optional buy in the same packet.
  const uri = new URL(cid, "https://ipfs.io/ipfs/").href;
  if (Buffer.byteLength(uri, "utf8") > 200)
    throw new AppError(
      503,
      "The configured IPFS gateway creates a metadata URI that is too long for Pump.fun.",
    );
  return uri;
}
