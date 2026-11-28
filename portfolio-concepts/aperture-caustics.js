"use strict";

window.createApertureCaustic = ({ mask, width = 460, height = 152, dispersion = 1, exposure = 1.54 }) => {
  const focusDistance = 3.9;
  const indices = [1.516 - .015 * dispersion, 1.516, 1.516 + .018 * dispersion];
  const targetWidth = 3.65;
  const targetHeight = targetWidth * mask.height / mask.width;
  const spanX = 4.86;
  const spanY = spanX * height / width;
  const surface = document.createElement("canvas");
  surface.width = width;
  surface.height = height;
  const context = surface.getContext("2d");
  const image = context.createImageData(width, height);
  const flux = new Float32Array(width * height * 3);
  const sections = [];
  let facets;
  let lastFocus;

  function weights(values) {
    let sum = 0;
    return values.map(value => (sum += value));
  }

  function weightedPosition(cumulative, quantile) {
    const goal = cumulative[cumulative.length - 1] * quantile;
    let low = 0, high = cumulative.length - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (cumulative[mid] > goal) high = mid;
      else low = mid + 1;
    }
    const previous = cumulative[low - 1] ?? 0;
    return low + (goal - previous) / Math.max(cumulative[low] - previous, 1e-8);
  }

  function refract([nx, ny, nz], index) {
    // Rays enter a flat face head-on and leave glass through an exit facet.
    const transmitted = 1 - index * index * (1 - nz * nz);
    if (transmitted <= 0) return null;
    const scale = Math.sqrt(transmitted) - index * nz;
    const z = index + scale * nz;
    return [scale * nx / z, scale * ny / z];
  }

  function makeLens() {
    const columns = Array.from({ length: mask.width }, (_, x) => weights(Array.from({ length: mask.height }, (_, y) =>
      mask.data[(y * mask.width + x) * 4 + 3] / 255)));
    const totals = weights(columns.map(column => column[column.length - 1]));
    const result = [];
    const nx = 216, ny = 52;
    const strips = 6, stripWidth = nx / strips;
    for (let i = 0; i < nx; i++) {
      const u = (i + .5) / nx;
      // Interleave the target samples across strips so they align at focus.
      const targetStrip = i % stripWidth * strips + Math.floor(i / stripWidth);
      for (let j = 0; j < ny; j++) {
        const v = (j + .5) / ny;
        const x = (u - .5) * 1.24;
        const y = (v - .5) * .48;
        // Stagger the ray landings across each quantile to avoid striping at focus.
        const targetU = (targetStrip + ((j * 31) % ny + .5) / ny) / nx;
        const targetColumn = weightedPosition(totals, targetU);
        const column = columns[Math.floor(targetColumn)];
        const targetV = (j % 13 * 4 + Math.floor(j / 13) + ((i * 53) % nx + .5) / nx) / ny;
        const targetRow = weightedPosition(column, targetV);
        const dx = (targetColumn / mask.width - .5) * targetWidth - x;
        const dy = (targetRow / mask.height - .5) * targetHeight - y;
        const distance = Math.hypot(dx, dy, focusDistance);
        // The difference in optical momentum gives the needed exit normal.
        const normalZ = indices[1] - focusDistance / distance;
        const length = Math.hypot(dx / distance, dy / distance, normalZ);
        const normal = [-dx / (distance * length), -dy / (distance * length), normalZ / length];
        const facet = { x, y, directions: indices.map(index => refract(normal, index)) };
        result.push(facet);
        if (i % 11 === 10 && j === (i * 21) % ny) sections.push(facet);
      }
    }
    return result;
  }

  function render(focus) {
    if (focus === lastFocus) return surface;
    lastFocus = focus;
    facets ??= makeLens();
    const depth = focus * focusDistance;
    flux.fill(0);
    for (const { x, y, directions } of facets) {
      for (let channel = 0; channel < directions.length; channel++) {
        const ray = directions[channel];
        if (!ray) continue;
        const px = ((x + ray[0] * depth) / spanX + .5) * width;
        const py = ((y + ray[1] * depth) / spanY + .5) * height;
        const left = Math.floor(px), top = Math.floor(py);
        if (left < 0 || left >= width - 1 || top < 0 || top >= height - 1) continue;
        const index = (top * width + left) * 3 + channel;
        const u = px - left, v = py - top;
        flux[index] += (1 - u) * (1 - v);
        flux[index + 3] += u * (1 - v);
        flux[index + width * 3] += (1 - u) * v;
        flux[index + width * 3 + 3] += u * v;
      }
    }
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const index = (y * width + x) * 3;
        const pixel = (y * width + x) * 4;
        for (let channel = 0; channel < 3; channel++) {
          const i = index + channel;
          const energy = flux[i] * .52 + .12 * (flux[i - 3] + flux[i + 3] + flux[i - width * 3] + flux[i + width * 3]);
          image.data[pixel + channel] = energy > 0 ? 255 * (1 - Math.exp(-energy * exposure)) : 0;
        }
        image.data[pixel + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
    return surface;
  }

  return { render, focusDistance, sections };
};
