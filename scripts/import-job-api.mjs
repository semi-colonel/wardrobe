import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fetchProductArtwork, fetchProductListing, normalizeArtwork, productUnparsed } from "./product-link.mjs";
import { removeSolidBackground } from "./solid-background.mjs";

const LIBRARY_ASSET_ROOT = "/api/import/library";
const PARTS = new Set(["upperbody", "wholebody_up", "lowerbody", "accessories_up", "shoes"]);
const PREVIEW_TTL = 20 * 60 * 1000;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

function json(res, status, value) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(value));
}

async function body(req, limit = 25 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error("Request body too large"), { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw Object.assign(new Error("Expected a JSON request body"), { status: 400 }); }
}

async function atomicJson(file, value) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`);
  try {
    await rename(tmp, file);
  } catch (error) {
    if (!["EBUSY", "EXDEV", "EPERM"].includes(error.code)) {
      await rm(tmp, { force: true });
      throw error;
    }
    await copyFile(tmp, file);
    await rm(tmp, { force: true });
  }
}

export function wardrobeImportApi({ env } = {}) {
  let importedFile;
  let libraryAssetDir;
  let libraryWrites = Promise.resolve();
  let activeProductImports = 0;
  let activePhotos = 0;
  let activePreviews = 0;
  const productPreviews = new Map();

  function getPreview(id) {
    const preview = productPreviews.get(id);
    if (!preview || preview.expires <= Date.now()) {
      productPreviews.delete(id);
      throw Object.assign(new Error("This photo selection expired. Load the listing again."), { status: 404 });
    }
    return preview;
  }

  function artworkFile(item) {
    const prefix = `${LIBRARY_ASSET_ROOT}/${item.id}-`;
    if (typeof item.image !== "string" || !item.image.startsWith(prefix)) return null;
    const filename = item.image.slice(LIBRARY_ASSET_ROOT.length + 1);
    return /^[\w-]+\.png$/.test(filename) ? path.join(libraryAssetDir, filename) : null;
  }

  function writeLibrary(operation) {
    const result = libraryWrites.then(operation);
    libraryWrites = result.catch(() => {});
    return result;
  }

  async function loadImported() {
    try { return JSON.parse(await readFile(importedFile, "utf8")); }
    catch (error) { if (error.code === "ENOENT") return []; throw error; }
  }

  function savePiece({ name, part, artwork, product, clothesOnly = false, itemId }) {
    return writeLibrary(async () => {
      const records = await loadImported();
      const existing = itemId ? records.find((record) => record.id === itemId) :
        product && records.find((record) => record.product?.sourceUrl === product.sourceUrl);
      if (itemId && !existing) throw Object.assign(new Error("Wardrobe item not found."), { status: 404 });
      const id = existing?.id || `import-${randomUUID()}`;
      const assetName = existing ? `${id}-photo-${randomUUID()}.png` : `${id}-garment.png`;
      const file = path.join(libraryAssetDir, assetName);
      const image = `${LIBRARY_ASSET_ROOT}/${assetName}`;
      const record = {
        ...(existing || { id, name, part, tags: [] }), image, thumbnail: image, clothesOnly,
        ...(product && !itemId && { product }),
      };
      const next = existing ? records.map((entry) => entry.id === id ? record : entry) : [...records, record];
      await writeFile(file, artwork, { flag: "wx" });
      try {
        await atomicJson(importedFile, next);
      } catch (error) {
        await rm(file, { force: true });
        throw error;
      }
      const previous = existing && artworkFile(existing);
      if (previous) await rm(previous, { force: true }).catch(console.error);
      return record;
    });
  }

  async function loadProductPreview(link, html, itemId) {
    if (activeProductImports >= 2) {
      throw Object.assign(new Error("Product importer is busy. Try again shortly."), { status: 429 });
    }
    activeProductImports++;
    try {
      if (itemId !== undefined) {
        const item = (await loadImported()).find((record) => record.id === itemId);
        if (!item?.product?.sourceUrl) {
          throw Object.assign(new Error("This item has no original listing."), { status: 404 });
        }
        link = item.product.sourceUrl;
      }
      const listing = await fetchProductListing(link, html);
      const id = randomUUID();
      if (productPreviews.size >= 64) productPreviews.delete(productPreviews.keys().next().value);
      productPreviews.set(id, { listing, itemId, expires: Date.now() + PREVIEW_TTL });
      return {
        id, name: listing.name,
        photos: listing.photos.map((_photo, index) => `/api/import/product-link/${id}/photos/${index}`),
      };
    } finally {
      activeProductImports--;
    }
  }

  async function importProduct({ previewId, photo, part, clothesOnly, removeBackground }) {
    if (!Number.isInteger(photo)) throw productUnparsed();
    const { listing, itemId } = getPreview(previewId);
    if (!itemId && !PARTS.has(part)) throw productUnparsed();
    const { photos, name, ...product } = listing;
    if (!photos[photo]) throw productUnparsed();
    if (activeProductImports >= 2) {
      throw Object.assign(new Error("Product importer is busy. Try again shortly."), { status: 429 });
    }
    activeProductImports++;
    try {
      const original = await fetchProductArtwork(photos[photo]);
      const artwork = removeBackground === false ? original :
        await removeSolidBackground(original).catch(() => original);
      return await savePiece({ name, part, artwork, product, clothesOnly: clothesOnly === true, itemId });
    } finally {
      activeProductImports--;
    }
  }

  async function importPhoto({ name, part, image, clothesOnly }) {
    if (typeof name !== "string" || !name.trim() || name.trim().length > 120 || !PARTS.has(part)) {
      throw Object.assign(new Error("Enter a name and choose a category."), { status: 400 });
    }
    if (typeof image !== "string" || !/^[a-z0-9+/]+={0,2}$/i.test(image)) {
      throw Object.assign(new Error("Choose a supported photo."), { status: 400 });
    }
    const bytes = Buffer.from(image, "base64");
    if (bytes.length > MAX_PHOTO_BYTES) {
      throw Object.assign(new Error("Photos must be 10 MB or smaller."), { status: 413 });
    }
    let artwork;
    try {
      artwork = await normalizeArtwork(bytes);
    } catch {
      throw Object.assign(new Error("Could not read the photo. Try a JPEG, PNG, or WebP."), { status: 422 });
    }
    return savePiece({ name: name.trim(), part, artwork, clothesOnly: clothesOnly === true });
  }

  async function handler(req, res, next) {
    const url = new URL(req.url, "http://localhost");
    if (!url.pathname.startsWith("/api/import/")) return next();
    try {
      if (url.pathname === "/api/import/wardrobe" && req.method === "GET") {
        return json(res, 200, await loadImported());
      }
      if (url.pathname === "/api/import/config" && req.method === "GET") {
        return json(res, 200, { ready: true });
      }
      if (req.method === "POST" && ["/api/import/photo", "/api/import/product-link", "/api/import/product-link/preview"].includes(url.pathname)
          && !/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) {
        return json(res, 415, { error: "Expected a JSON request body" });
      }
      if (url.pathname === "/api/import/photo" && req.method === "POST") {
        if (activePhotos >= 2) return json(res, 429, { error: "Photo importer is busy. Try again shortly." });
        activePhotos++;
        try {
          const photo = (await body(req, Math.ceil(MAX_PHOTO_BYTES / 3) * 4 + 4096)) || {};
          return json(res, 201, await importPhoto(photo));
        } finally {
          activePhotos--;
        }
      }
      if (url.pathname === "/api/import/product-link/preview" && req.method === "POST") {
        const { link, html, itemId } = (await body(req, 12 * 1024 * 1024)) || {};
        if (html && (typeof html !== "string" || Buffer.byteLength(html) > 6 * 1024 * 1024)) {
          return json(res, 413, { error: "Saved HTML must be under 6 MB." });
        }
        return json(res, 200, await loadProductPreview(link, html, itemId));
      }
      if (url.pathname === "/api/import/product-link" && req.method === "POST") {
        return json(res, 200, await importProduct((await body(req, 4096)) || {}));
      }
      const previewPhoto = url.pathname.match(/^\/api\/import\/product-link\/([a-f0-9-]{36})\/photos\/(\d{1,2})$/i);
      if (previewPhoto && req.method === "GET") {
        const [, id, index] = previewPhoto;
        const { listing } = getPreview(id);
        const url = listing.photos[Number(index)];
        if (!url) throw productUnparsed();
        if (activePreviews >= 16) return json(res, 429, { error: "Photo preview is busy." });
        activePreviews++;
        try {
          const bytes = await fetchProductArtwork(url, 400);
          res.setHeader("Content-Type", "image/png");
          res.setHeader("Cache-Control", "private, max-age=300");
          return res.end(bytes);
        } finally {
          activePreviews--;
        }
      }
      const wardrobeItemMatch = url.pathname.match(/^\/api\/import\/wardrobe\/(import-[a-f0-9-]{36})$/i);
      if (wardrobeItemMatch && req.method === "PATCH") {
        if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) {
          return json(res, 415, { error: "Expected a JSON request body" });
        }
        const { clothesOnly } = (await body(req, 1024)) || {};
        if (typeof clothesOnly !== "boolean") return json(res, 400, { error: "Choose whether the photo shows only clothes." });
        const id = wardrobeItemMatch[1];
        return await writeLibrary(async () => {
          const records = await loadImported();
          const index = records.findIndex((record) => record.id === id);
          if (index < 0) return json(res, 404, { error: "Wardrobe item not found" });
          records[index] = { ...records[index], clothesOnly };
          await atomicJson(importedFile, records);
          return json(res, 200, { id, clothesOnly });
        });
      }
      if (wardrobeItemMatch && req.method === "DELETE") {
        const id = wardrobeItemMatch[1];
        return await writeLibrary(async () => {
          const records = await loadImported();
          const item = records.find((record) => record.id === id);
          if (!item) return json(res, 404, { error: "Imported wardrobe item not found" });
          await atomicJson(importedFile, records.filter((record) => record.id !== id));
          await Promise.all([
            rm(artworkFile(item) || path.join(libraryAssetDir, `${id}-garment.png`), { force: true }),
            rm(path.join(libraryAssetDir, `${id}-modeled.png`), { force: true }),
          ]);
          return json(res, 200, { deleted: true, id });
        });
      }
      const libraryAssetMatch = url.pathname.match(/^\/api\/import\/library\/([\w.-]+\.png)$/i);
      if (libraryAssetMatch && req.method === "GET") {
        const file = path.join(libraryAssetDir, path.basename(libraryAssetMatch[1]));
        const bytes = await readFile(file);
        res.setHeader("Content-Type", "image/png");
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        return res.end(bytes);
      }
      return json(res, 404, { error: "Not found" });
    } catch (error) {
      const status = error.code === "ENOENT" ? 404 : error.status || 500;
      return json(res, status, { error: status === 500 ? "Internal server error" : error.message });
    }
  }

  const attach = (server) => { server.middlewares.use(handler); };
  return {
    name: "wardrobe-import-api",
    apply: "serve",
    async configResolved(config) {
      const dataDir = path.resolve(config.root, env?.WARDROBE_DATA_DIR || process.env.WARDROBE_DATA_DIR || "data");
      importedFile = path.join(dataDir, "library.json");
      libraryAssetDir = path.join(dataDir, "imported");
      await mkdir(libraryAssetDir, { recursive: true });
    },
    configureServer: attach,
    configurePreviewServer: attach,
  };
}
