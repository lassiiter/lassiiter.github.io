"use strict";

(() => {
  const scheme = {
    dark: "#0d1119",
    key: "#e5e9f0",
    fill: "#8b9bd8",
    accent: "#d9d6e8",
    paper: "#f0eff4",
    lamp: "#fffaf5",
    spectrum: ["#ff534c", "#ff982d", "#ffdf55", "#50db80", "#3e8dff", "#ad6cff"],
  };
  const rgb = hex => hex.slice(1).match(/../g).map(channel => parseInt(channel, 16) / 255);
  const [red, orange, , green, blue, violet] = scheme.spectrum;
  const roles = { pearl: scheme.lamp, prism: scheme.lamp, cyan: blue, violet, rose: red, peach: orange, lime: green };

  window.radianceColorStudy = {
    palette: Object.fromEntries(Object.entries(roles).map(([name, hex]) => [name, rgb(hex)])),
    glow: roles,
    glass: [red, green, violet].map(rgb),
    base: rgb(scheme.dark),
    floor: rgb(scheme.dark).map(channel => channel + .008),
    flock: scheme.spectrum.map(rgb),
    prism: true,
  };

  const root = document.documentElement;
  root.dataset.colorStudy = "prism";
  for (const [key, color] of Object.entries({ base: scheme.dark, cold: scheme.key, warm: scheme.accent, paper: scheme.paper, "study-fill": scheme.fill })) {
    root.style.setProperty(`--${key}`, color);
  }
  for (const emitter of document.querySelectorAll(".partition > [data-emitter]")) {
    const tint = roles[emitter.dataset.emitter];
    if (tint) emitter.style.setProperty("--divider-light", tint);
  }

  const choices = { pearl: "White", cyan: "Blue", violet: "Violet", rose: "Red", peach: "Orange", lime: "Green" };
  for (const button of document.querySelectorAll("[data-light-color]")) {
    const color = button.dataset.lightColor;
    button.hidden = !Object.hasOwn(choices, color);
    if (button.hidden) continue;
    button.style.setProperty("--swatch", roles[color]);
    button.title = choices[color];
    button.setAttribute("aria-label", choices[color]);
  }
})();
