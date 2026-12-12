import { Resolver } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { load } from "cheerio";
import ipaddr from "ipaddr.js";
import sharp from "sharp";

export const productMissing = () => Object.assign(new Error("Doesn't Exist"), { status: 404 });
export const productUnparsed = () => Object.assign(new Error("Failed to Parse"), { status: 422 });

function publicUrl(value, base) {
  try {
    const url = new URL(value, base);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) {
      throw productMissing();
    }
    url.hash = "";
    return url;
  } catch {
    throw productMissing();
  }
}

async function publicAddress(host) {
  const resolver = new Resolver({ timeout: 1500, tries: 2 });
  const addresses = isIP(host) ? [host] : await resolver.resolve4(host);
  // Require public IPv4 and pin the connection to the checked address, including on redirects.
  if (!addresses.length || addresses.some((address) => {
    const ip = ipaddr.parse(address);
    return ip.kind() !== "ipv4" || ip.range() !== "unicast";
  })) throw productMissing();
  return addresses[0];
}

async function download(url, { limit, accepts, signal }, redirects = 0) {
  signal.throwIfAborted();
  const address = await publicAddress(url.hostname.replace(/^\[|\]$/g, ""));
  const client = url.protocol === "https:" ? https : http;
  const result = await new Promise((resolve, reject) => {
    const request = client.get(url, {
      agent: false,
      family: 4,
      autoSelectFamily: false,
      lookup: (_host, _options, callback) => callback(null, address, 4),
      signal,
      headers: { Accept: accepts, "User-Agent": "Wardrobe product importer" },
    }, (response) => {
      response.on("error", reject);
      const { statusCode, headers } = response;
      if ([301, 302, 303, 307, 308].includes(statusCode) && headers.location) {
        resolve({ location: headers.location });
        response.destroy();
        return;
      }
      if ([404, 410].includes(statusCode)) {
        reject(productMissing());
        response.destroy();
        return;
      }
      if (statusCode !== 200 || Number(headers["content-length"]) > limit) {
        reject(productUnparsed());
        response.destroy();
        return;
      }
      const chunks = [];
      let length = 0;
      response.on("data", (chunk) => {
        length += chunk.length;
        if (length > limit) {
          reject(productUnparsed());
          response.destroy();
        } else {
          chunks.push(chunk);
        }
      });
      response.on("end", () => resolve({ bytes: Buffer.concat(chunks), url }));
    });
    request.on("error", reject);
  });

  if (!result.location) return result;
  if (redirects >= 5) throw productUnparsed();
  return download(publicUrl(result.location, url), { limit, accepts, signal }, redirects + 1);
}

function findProduct(value) {
  const stack = [value];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    if ([node["@type"]].flat().some((type) => /(?:^|\/)Product$/i.test(type))) return node;
    for (const child of Object.values(node).reverse()) {
      if (child && typeof child === "object") stack.push(child);
    }
  }
}

function plainText(value, limit = 200) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return load(String(value), {}, false).text().replace(/\s+/g, " ").trim().slice(0, limit);
}

export function readProductPage(html) {
  const $ = load(html);
  const meta = (key) => $(`meta[property="${key}"],meta[name="${key}"]`).first().attr("content");
  let data;
  $('script[type="application/ld+json"]').each((_index, element) => {
    try {
      data = findProduct(JSON.parse($(element).text()));
      if (data) return false;
    } catch {
      // Some storefronts include malformed blocks alongside valid product data.
    }
  });
  if (!data && !/^product(?:\.|$)/i.test(meta("og:type") || "") && !meta("product:price:amount")) {
    throw productUnparsed();
  }
  data ??= {};
  const name = plainText(data.name || meta("og:title") || meta("twitter:title") || $("title").first().text(), 120);
  const description = plainText(data.description || meta("og:description") || meta("twitter:description") || meta("description"), 4000);
  const images = [data.image].flat().map((image) => typeof image === "string" ? image : image?.url || image?.contentUrl);
  images.push(meta("og:image:secure_url"), meta("og:image"), meta("twitter:image"));
  const offer = [data.offers].flat()[0] || {};
  return {
    name,
    description,
    images: [...new Set(images.filter((image) => typeof image === "string" && image.trim()))].slice(0, 4),
    brand: plainText(data.brand?.name || data.brand || meta("product:brand")),
    price: plainText(offer.price ?? offer.lowPrice ?? offer.priceSpecification?.price ?? meta("product:price:amount")),
    currency: plainText(offer.priceCurrency || offer.priceSpecification?.priceCurrency || meta("product:price:currency")),
    availability: plainText(offer.availability || meta("product:availability")).split("/").pop(),
    category: plainText(data.category || meta("product:category")),
    sku: plainText(data.sku),
  };
}

export async function fetchProductLink(link) {
  if (typeof link !== "string" || link.length > 2048) throw productMissing();
  const candidate = link.trim();
  if (!candidate) throw productMissing();
  const url = publicUrl(/^[a-z][a-z\d+.-]*:/i.test(candidate) ? candidate : `https://${candidate}`);
  const signal = AbortSignal.timeout(18000);
  let page;
  try {
    page = await download(url, { limit: 3 * 1024 * 1024, accepts: "text/html,application/xhtml+xml", signal });
  } catch (error) {
    if (error.status === 404 || ["ENOTFOUND", "ENODATA", "ECONNREFUSED", "EAI_NONAME"].includes(error.code)) throw productMissing();
    throw productUnparsed();
  }

  const { name, description, images, ...details } = readProductPage(page.bytes.toString("utf8"));
  if (!name || !description) throw productUnparsed();
  for (const image of images) {
    if (signal.aborted) break;
    try {
      const imageUrl = publicUrl(image, page.url);
      const { bytes } = await download(imageUrl, { limit: 10 * 1024 * 1024, accepts: "image/*", signal });
      const input = sharp(bytes, { limitInputPixels: 20_000_000 });
      const { format } = await input.metadata();
      if (!["jpeg", "png", "webp", "gif", "heif", "avif"].includes(format)) continue;
      const artwork = await input.rotate().resize(1600, 1600, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
      return { name, description, ...details, sourceUrl: page.url.href, artwork };
    } catch {
      // Try the next advertised image when a storefront blocks one variant.
    }
  }
  throw productUnparsed();
}
