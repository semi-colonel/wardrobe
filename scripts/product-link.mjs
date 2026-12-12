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
  let group;
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    const types = [node["@type"]].flat();
    if (types.some((type) => /(?:^|\/)Product$/i.test(type))) return node;
    if (types.some((type) => /(?:^|\/)ProductGroup$/i.test(type))) {
      group ??= node;
      const variant = [node.hasVariant].flat().find((item) => item?.image);
      if (variant) return { ...node, ...variant };
    }
    for (const child of Object.values(node).reverse()) {
      if (child && typeof child === "object") stack.push(child);
    }
  }
  return group;
}

function retailerProduct(url) {
  if (!url) return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const path = url.pathname;
  if (host === "uniqlo.com" && /\/products\/E\d{6}(?:-\d{3})?(?:\/|$)/i.test(path)) return "Uniqlo";
  if (host === "myntra.com" && /\/\d+\/buy\/?$/i.test(path)) return "Myntra";
  if (/^adidas\.(?:com|co\.in|co\.uk|de|fr|ca|com\.au|co\.jp|co\.nz|co\.za|es|it|nl|in)$/.test(host)
      && /\/[A-Z0-9]{5,8}\.html$/i.test(path)) return "Adidas";
  return null;
}

function myntraProduct($) {
  for (const element of $("script").toArray()) {
    const match = $(element).text().trim().match(/^window\.__myx\s*=\s*([\s\S]+?)\s*;?$/);
    if (!match) continue;
    try {
      const product = JSON.parse(match[1]).pdpData;
      if (!product?.name) continue;
      const image = product.media?.albums?.flatMap((album) => (album.images || []).map(
        (item) => item.imageURL || item.secureSrc?.replace(/h_\(\$height\),q_\(\$qualityPercentage\),w_\(\$width\)\/v1\//, ""),
      ));
      return {
        name: product.name,
        description: product.productDetails?.map((detail) => detail.description).filter(Boolean).join(" "),
        image,
        brand: product.brand,
        category: product.articleType?.typeName,
        sku: product.id,
        offers: { price: product.price?.discounted ?? product.price?.discountedPrice, priceCurrency: "INR" },
      };
    } catch {
      // A script with extra JavaScript is not a JSON payload.
    }
  }
}

function plainText(value, limit = 200) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return load(String(value), {}, false).text().replace(/\s+/g, " ").trim().slice(0, limit);
}

export function readProductPage(html, url) {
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
  const retailer = retailerProduct(url);
  const retailerData = retailer === "Myntra" ? myntraProduct($) : null;
  if (!data && retailerData) data = retailerData;
  if (!data && !retailer && !/^product(?:\.|$)/i.test(meta("og:type") || "") && !meta("product:price:amount")) {
    throw productUnparsed();
  }
  data ??= {};
  const textAt = (selector) => $(selector).first().text().trim();
  const productName = retailer === "Myntra" ? textAt(".pdp-name") :
    textAt('[data-auto-id="product-title"], [data-testid="product-title"], [itemprop="name"]');
  const productDescription = retailer === "Myntra" ? textAt(".pdp-product-description-content") :
    textAt('[data-auto-id="product-description"], [data-testid="product-description"], [itemprop="description"]');
  const name = plainText(data.name || retailerData?.name || productName || meta("og:title") || meta("twitter:title")
    || (!retailer && $("title").first().text()), 120);
  const description = plainText(data.description || retailerData?.description || productDescription
    || meta("og:description") || meta("twitter:description") || meta("description"), 4000);
  const images = [data.image].flat().map((image) => typeof image === "string" ? image : image?.url || image?.contentUrl);
  images.push(...(retailerData?.image || []), meta("og:image:secure_url"), meta("og:image"), meta("twitter:image"));
  if (retailer) {
    images.push(...$('[itemprop="image"], [data-auto-id="image-grid"] img, [data-testid="product-image"] img, .image-grid-image img')
      .map((_index, element) => $(element).attr("content") || $(element).attr("src")).get());
  }
  const offer = [data.offers || retailerData?.offers].flat()[0] || {};
  return {
    name,
    description,
    images: [...new Set(images.filter((image) => typeof image === "string" && image.trim()))].slice(0, 4),
    brand: plainText(data.brand?.name || data.brand || retailerData?.brand?.name || meta("product:brand") || (retailer !== "Myntra" && retailer)),
    price: plainText(offer.price ?? offer.lowPrice ?? offer.priceSpecification?.price ?? meta("product:price:amount")),
    currency: plainText(offer.priceCurrency || offer.priceSpecification?.priceCurrency || meta("product:price:currency")),
    availability: plainText(offer.availability || meta("product:availability")).split("/").pop(),
    category: plainText(data.category || meta("product:category")),
    sku: plainText(data.sku || retailerData?.sku),
  };
}

export async function normalizeArtwork(bytes) {
  const input = sharp(bytes, { limitInputPixels: 25_000_000 });
  const { format } = await input.metadata();
  if (!["jpeg", "png", "webp", "gif", "heif", "avif"].includes(format)) throw new Error("Unsupported image format");
  return input.rotate().resize(1600, 1600, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
}

export async function fetchProductLink(link, html) {
  if (typeof link !== "string" || link.length > 2048) throw productMissing();
  const candidate = link.trim();
  if (!candidate) throw productMissing();
  const url = publicUrl(/^[a-z][a-z\d+.-]*:/i.test(candidate) ? candidate : `https://${candidate}`);
  const signal = AbortSignal.timeout(18000);
  const suppliedPage = typeof html === "string" && Boolean(html);
  if (suppliedPage && !retailerProduct(url)) throw productUnparsed();
  let page;
  try {
    page = suppliedPage ? { bytes: Buffer.from(html), url } : await download(url, { limit: 3 * 1024 * 1024, accepts: "text/html,application/xhtml+xml", signal });
  } catch (error) {
    if (error.status === 404 || ["ENOTFOUND", "ENODATA", "ECONNREFUSED", "EAI_NONAME"].includes(error.code)) throw productMissing();
    throw productUnparsed();
  }

  const { name, description, images, ...details } = readProductPage(page.bytes.toString("utf8"), page.url);
  if (!name || !description) throw productUnparsed();
  for (const image of images) {
    if (signal.aborted) break;
    try {
      const imageUrl = publicUrl(image, page.url);
      const { bytes } = await download(imageUrl, { limit: 10 * 1024 * 1024, accepts: "image/*", signal });
      const artwork = await normalizeArtwork(bytes);
      return { name, description, ...details, sourceUrl: page.url.href, artwork };
    } catch {
      // Try the next advertised image when a storefront blocks one variant.
    }
  }
  throw productUnparsed();
}
