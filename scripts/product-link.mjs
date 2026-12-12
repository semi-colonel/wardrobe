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
      if (variant) return {
        ...node, ...variant,
        image: [node.image, ...[node.hasVariant].flat().map((entry) => entry?.image)].flat(),
      };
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
  if (host === "westside.com" && /\/products\/[a-z0-9-]+\/?$/i.test(path)) return "Westside";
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
  images.push(...(retailerData?.image || []), ...$('meta[property="og:image"], meta[property="og:image:secure_url"], meta[name="twitter:image"]')
    .map((_index, element) => $(element).attr("content")).get());
  if (retailer) {
    images.push(...$('[itemprop="image"], [data-auto-id="image-grid"] img, [data-testid="product-image"] img, .image-grid-image img, .pdp-image img, media-gallery img, .product__media img, .product-gallery img')
      .map((_index, element) => $(element).attr("content") || $(element).attr("data-src") || $(element).attr("src")).get());
  }
  const offer = [data.offers || retailerData?.offers].flat()[0] || {};
  return {
    name,
    description,
    images: [...new Set(images.filter((image) => typeof image === "string" && image.trim()))],
    brand: plainText(data.brand?.name || data.brand || retailerData?.brand?.name || meta("product:brand") || (retailer !== "Myntra" && retailer)),
    price: plainText(offer.price ?? offer.lowPrice ?? offer.priceSpecification?.price ?? meta("product:price:amount")),
    currency: plainText(offer.priceCurrency || offer.priceSpecification?.priceCurrency || meta("product:price:currency")),
    availability: plainText(offer.availability || meta("product:availability")).split("/").pop(),
    category: plainText(data.category || meta("product:category")),
    sku: plainText(data.sku || retailerData?.sku),
  };
}

export async function normalizeArtwork(bytes, maxSize = 1600) {
  const input = sharp(bytes, { limitInputPixels: 25_000_000 });
  const { format } = await input.metadata();
  if (!["jpeg", "png", "webp", "gif", "heif", "avif"].includes(format)) throw new Error("Unsupported image format");
  return input.rotate().resize(maxSize, maxSize, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
}

function imageUrls(images, base) {
  const urls = new Map();
  for (const image of images) {
    if (typeof image !== "string" || !image.trim() || image.length > 2048) continue;
    try {
      const url = publicUrl(image, base);
      if (url.hostname === "cdn.shopify.com" || url.hostname === "westside.com" || url.hostname === "www.westside.com") {
        for (const key of ["width", "height", "crop"]) url.searchParams.delete(key);
      }
      urls.set(url.href, url.href);
    } catch {
      // Embedded blobs and unsupported schemes cannot be fetched as product images.
    }
  }
  return [...urls.values()].slice(0, 60);
}

function westsideProductUrl(url) {
  const [productPath] = url.pathname.match(/\/products\/[a-z0-9-]+/i);
  return new URL(productPath, url.origin);
}

async function westsideListing(source, signal) {
  const endpoint = new URL(`${source.pathname}.js`, source);
  const { bytes } = await download(endpoint, { limit: 1024 * 1024, accepts: "application/json", signal });
  const item = JSON.parse(bytes.toString("utf8"));
  const variant = item.variants?.find((entry) => entry.available) || item.variants?.[0];
  return {
    name: plainText(item.title, 120),
    description: plainText(item.description, 4000),
    images: [...(item.images || []), ...(item.media || []).filter((media) => media.media_type === "image")
      .map((media) => media.preview_image?.src)],
    brand: plainText(item.vendor || "Westside"),
    price: typeof variant?.price === "number" ? (variant.price / 100).toFixed(2) : "",
    currency: "INR",
    availability: typeof item.available === "boolean" ? item.available ? "InStock" : "OutOfStock" : "",
    category: plainText(item.type),
    sku: plainText(variant?.sku),
    sourceUrl: source.href,
  };
}

export async function fetchProductListing(link, html) {
  if (typeof link !== "string" || link.length > 2048) throw productMissing();
  const candidate = link.trim();
  if (!candidate) throw productMissing();
  const url = publicUrl(/^[a-z][a-z\d+.-]*:/i.test(candidate) ? candidate : `https://${candidate}`);
  const signal = AbortSignal.timeout(18000);
  const suppliedPage = typeof html === "string" && Boolean(html);
  const retailer = retailerProduct(url);
  if (suppliedPage && !retailer) throw productUnparsed();
  const listingUrl = retailer === "Westside" ? westsideProductUrl(url) : url;
  if (retailer === "Westside" && !suppliedPage) {
    try {
      const { images, ...listing } = await westsideListing(listingUrl, AbortSignal.timeout(5000));
      const photos = imageUrls(images, new URL(listing.sourceUrl));
      if (listing.name && listing.description && photos.length) return { ...listing, photos };
    } catch {
      // Some Westside pages only expose a gallery in the storefront HTML.
    }
  }
  let page;
  try {
    page = suppliedPage ? { bytes: Buffer.from(html), url } : await download(listingUrl, { limit: 3 * 1024 * 1024, accepts: "text/html,application/xhtml+xml", signal });
  } catch (error) {
    if (error.status === 404 || ["ENOTFOUND", "ENODATA", "ECONNREFUSED", "EAI_NONAME"].includes(error.code)) throw productMissing();
    throw productUnparsed();
  }
  const { images, ...details } = readProductPage(page.bytes.toString("utf8"), page.url);
  const photos = imageUrls(images, page.url);
  if (!details.name || !details.description || !photos.length) throw productUnparsed();
  return { ...details, sourceUrl: retailer === "Westside" ? listingUrl.href : page.url.href, photos };
}

export async function fetchProductArtwork(image, size) {
  try {
    const { bytes } = await download(publicUrl(image), {
      limit: 10 * 1024 * 1024, accepts: "image/*", signal: AbortSignal.timeout(10000),
    });
    return await normalizeArtwork(bytes, size);
  } catch {
    throw productUnparsed();
  }
}
