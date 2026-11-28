"use strict";

(() => {
  const schemes = {
    patina: { name: "Patina", dark: "#081418", key: "#25c4bb", fill: "#187d8d", accent: "#f0a74b", paper: "#f7e8d2", lamp: "#fff3e0" },
    indigo: { name: "Indigo", dark: "#0d1022", key: "#4d82eb", fill: "#4956b8", accent: "#ad9df1", paper: "#eef0ff", lamp: "#e9efff" },
    furnace: { name: "Furnace", dark: "#160e0c", key: "#e7a043", fill: "#995042", accent: "#ee6442", paper: "#fff0d6", lamp: "#ffedcb" },
    silver: { name: "Silver", dark: "#11161b", key: "#abbfc8", fill: "#53646e", accent: "#e0ebee", paper: "#ecf0ee", lamp: "#f1f5f4" },
    prism: { name: "Light prism", dark: "#0d1119", key: "#e5e9f0", fill: "#8b9bd8", accent: "#d9d6e8", paper: "#f0eff4", lamp: "#fffaf5", spectrum: ["#ff534c", "#ff982d", "#ffdf55", "#50db80", "#3e8dff", "#ad6cff"] },
  };
  const layoutPalette = document.body.dataset.layoutPalette;
  const selected = layoutPalette ?? new URLSearchParams(location.search).get("palette");
  if (!Object.hasOwn(schemes, selected)) return;
  function applyPalette(id) {
    const scheme = schemes[id];
    const rgb = hex => hex.slice(1).match(/../g).map(channel => parseInt(channel, 16) / 255);
    const roles = {
      pearl: scheme.lamp, cyan: scheme.key, violet: scheme.fill,
      rose: scheme.accent, peach: scheme.accent, lime: scheme.key,
    };
    if (scheme.spectrum) {
      const [red, orange, , green, blue, violet] = scheme.spectrum;
      Object.assign(roles, { cyan: blue, violet, rose: red, peach: orange, lime: green });
    }
    window.radianceColorStudy = {
      palette: Object.fromEntries(Object.entries(roles).map(([name, hex]) => [name, rgb(hex)])),
      glow: roles,
      glass: (scheme.spectrum ? [scheme.spectrum[0], scheme.spectrum[3], scheme.spectrum[5]] : [scheme.key, scheme.fill, scheme.accent]).map(rgb),
      projector: rgb(scheme.lamp),
      floor: rgb(scheme.dark).map(channel => channel + .008),
      flock: (scheme.spectrum ?? [scheme.key, scheme.accent, scheme.key, scheme.fill, scheme.key]).map(rgb),
      prism: Boolean(scheme.spectrum),
    };
    const root = document.documentElement;
    root.dataset.colorStudy = id;
    for (const [key, color] of Object.entries({ base: scheme.dark, cold: scheme.key, warm: scheme.accent, paper: scheme.paper, "study-fill": scheme.fill })) {
      root.style.setProperty(`--${key}`, color);
    }

    const choices = scheme.spectrum
      ? { pearl: "White", cyan: "Blue", violet: "Violet", rose: "Red", peach: "Orange", lime: "Green" }
      : { pearl: "Projector white", cyan: "Primary color", violet: "Muted color", peach: "Accent color" };
    for (const button of document.querySelectorAll("[data-light-color]")) {
      const color = button.dataset.lightColor;
      button.hidden = !Object.hasOwn(choices, color);
      if (button.hidden) continue;
      button.style.setProperty("--swatch", roles[color]);
      button.title = choices[color];
      button.setAttribute("aria-label", choices[color]);
    }
  }

  if (layoutPalette) window.applyRadiancePalette = applyPalette;
  applyPalette(selected);

  if (!layoutPalette) {
    const bar = document.createElement("nav");
    bar.className = "color-study";
    bar.setAttribute("aria-label", "Compare color palettes");
    for (const [id, option] of Object.entries(schemes)) {
      if (option.spectrum) continue;
      const link = document.createElement("a");
      link.href = `?palette=${id}`;
      link.textContent = option.name;
      link.style.setProperty("--sample-main", option.key);
      link.style.setProperty("--sample-accent", option.accent);
      if (id === selected) link.setAttribute("aria-current", "page");
      bar.append(link);
    }
    const reset = document.createElement("a");
    reset.href = "radiance-portfolio.html";
    reset.textContent = "Current colors";
    bar.append(reset);
    document.querySelector(".mast").before(bar);
  }
})();
