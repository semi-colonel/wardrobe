import sharp from "sharp";

// Only remove a nearly uniform color connected to the outside of an opaque photo.
export async function removeSolidBackground(artwork) {
  const { data, info: { width, height } } = await sharp(artwork).toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (width < 32 || height < 32) return artwork;
  for (let offset = 3; offset < data.length; offset += 4) {
    if (data[offset] !== 255) return artwork;
  }

  const side = Math.max(2, Math.min(12, Math.floor(Math.min(width, height) * 0.025)));
  const corners = [[0, 0], [width - side, 0], [0, height - side], [width - side, height - side]];
  const samples = corners.flatMap(([left, top]) => {
    const offsets = [];
    for (let y = top; y < top + side; y++) {
      for (let x = left; x < left + side; x++) offsets.push((y * width + x) * 4);
    }
    return offsets;
  });
  const background = [0, 1, 2].map((channel) =>
    samples.reduce((sum, offset) => sum + data[offset + channel], 0) / samples.length);
  const distance = (offset) => Math.max(
    Math.abs(data[offset] - background[0]),
    Math.abs(data[offset + 1] - background[1]),
    Math.abs(data[offset + 2] - background[2]),
  );
  if (samples.some((offset) => distance(offset) > 14)) return artwork;

  const pixels = width * height;
  const seen = new Uint8Array(pixels);
  const queue = new Uint32Array(pixels);
  let count = 0;
  let borderCount = 0;
  let matchingBorder = 0;

  function visit(index) {
    if (seen[index]) return;
    seen[index] = 1;
    if (distance(index * 4) <= 20) queue[count++] = index;
  }

  function visitBorder(index) {
    borderCount++;
    if (distance(index * 4) <= 20) matchingBorder++;
    visit(index);
  }
  for (let x = 0; x < width; x++) {
    visitBorder(x);
    visitBorder((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    visitBorder(y * width);
    visitBorder(y * width + width - 1);
  }
  if (matchingBorder / borderCount < 0.94) return artwork;

  for (let head = 0; head < count; head++) {
    const pixel = queue[head];
    const x = pixel % width;
    if (x > 0) visit(pixel - 1);
    if (x < width - 1) visit(pixel + 1);
    if (pixel >= width) visit(pixel - width);
    if (pixel < pixels - width) visit(pixel + width);
  }

  // Leave very tightly cropped shots and essentially blank photos alone.
  if (count < pixels * 0.15 || count > pixels * 0.97) return artwork;
  for (let index = 0; index < count; index++) data[queue[index] * 4 + 3] = 0;
  return sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
}
