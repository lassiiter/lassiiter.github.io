"use strict";

(() => {
  const studies = [
    { id: "spectral", name: "Spectral Signature", detail: "Italic lowercase with spectral fringing", palette: "prism", glass: "rgb", form: ["tristan", ""], projectorY: .55, separateRole: true },
    { id: "contact-print", name: "Contact Print", detail: "Dark letterforms cut into a silver light field", palette: "silver", glass: "clear", projectorY: .54 },
    { id: "misregistered", name: "Misregistered", detail: "Oblique layers drift in and out of alignment", palette: "prism", glass: "rgb", projectorY: .55, separateRole: true },
    { id: "sweep", name: "Sweep", detail: "Tall condensed lettering with a scanning highlight", palette: "furnace", glass: "clear", projectorY: .64 },
    { id: "phosphor", name: "Phosphor", detail: "Monospaced lettering on an amber dot raster", palette: "furnace", glass: "clear", projectorY: .54, separateRole: true },
    { id: "etched", name: "Etched Glass", detail: "Edge-lit lettering in a teal pane", palette: "patina", glass: "clear", projectorY: .56 },
    { id: "letterpress", name: "Letterpress", detail: "Warm serif type with a shallow relief shadow", palette: "furnace", glass: "clear", projectorY: .68 },
    { id: "wordmark", name: "Wordmark", detail: "Large, crisp type above the optical scene", palette: "silver", glass: "rgb", projectorY: .76 },
    { id: "wireframe", name: "Wireframe", detail: "Fine blue outlines with illuminated keylines", palette: "indigo", glass: "clear", projectorY: .55, separateRole: true },
    { id: "eclipse", name: "Eclipse", detail: "The name interrupts a soft, round pool of light", palette: "indigo", glass: "clear", projectorY: .58 },
    { id: "negative-space", name: "Negative Space", detail: "Boid lights reveal an invisible wordmark by casting shadows", palette: "silver", shadowMask: true },
  ];
  const picker = document.querySelector(".hero-picker");
  const layoutPicker = document.querySelector(".layout-picker:not(.hero-picker)");
  const summary = picker.querySelector("summary");
  const role = document.querySelector(".opening .role-name");
  const heading = document.querySelector(".opening h1");
  const nameParts = [...heading.querySelectorAll("span")];
  const links = new Map();
  const list = picker.querySelector("ul");

  function showStudy() {
    const requested = new URLSearchParams(location.search).get("hero");
    const aperture = document.body.dataset.layout === "aperture";
    const study = aperture && studies.find(option => option.id === requested);
    const caustic = aperture && !study && Boolean(window.createApertureCaustic);
    document.body.toggleAttribute("data-caustic-hero", caustic);
    document.body.toggleAttribute("data-shadow-mask", aperture && !caustic && (!study || Boolean(study.shadowMask)));
    if (!study && !window.radianceHeroStudy) return;
    if (!study) {
      delete document.body.dataset.hero;
      delete document.body.dataset.heroRole;
      delete window.radianceHeroStudy;
      nameParts[0].textContent = "Tristan";
      nameParts[1].textContent = "Lassiter";
      heading.removeAttribute("aria-label");
      role.textContent = "Staff Technical Artist";
      picker.open = false;
      picker.hidden = true;
      layoutPicker.hidden = false;
      window.applyRadiancePalette?.(document.body.dataset.layoutPalette);
      return;
    }

    const changed = window.radianceHeroStudy?.id !== study.id;
    window.radianceHeroStudy = { ...study, mode: studies.indexOf(study) + 1 };
    document.body.dataset.hero = study.id;
    document.body.dataset.heroRole = study.separateRole ? "plain" : "projected";
    const [first, last] = study.form ?? ["Tristan", "Lassiter"];
    nameParts[0].textContent = first;
    nameParts[1].textContent = last;
    heading.setAttribute("aria-label", "Tristan Lassiter");
    role.textContent = study.form ? "Tristan Lassiter · Staff Technical Artist" : "Staff Technical Artist";
    picker.hidden = false;
    layoutPicker.hidden = true;
    summary.textContent = `Hero demos / ${study.name}`;
    document.title = `Tristan Lassiter · ${study.name}`;
    for (const [id, link] of links) {
      if (id === study.id) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    if (changed) window.applyRadiancePalette?.(study.palette);
  }

  for (const study of studies) {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.href = `?layout=aperture&hero=${study.id}`;
    const name = document.createElement("strong");
    name.textContent = study.name;
    const detail = document.createElement("span");
    detail.textContent = study.detail;
    link.append(name, detail);
    link.addEventListener("click", event => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (document.body.dataset.hero !== study.id) {
        history.pushState(null, "", link.href);
        window.dispatchEvent(new Event("radiance-layout-change"));
        window.scrollTo({ top: 0, behavior: "instant" });
      }
      picker.open = false;
      summary.focus({ preventScroll: true });
    });
    links.set(study.id, link);
    item.append(link);
    list.append(item);
  }
  const returnItem = document.createElement("li");
  const returnLink = document.createElement("a");
  returnLink.href = "?layout=aperture";
  returnLink.textContent = "Return to Aperture";
  returnLink.addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    history.pushState(null, "", returnLink.href);
    document.title = "Tristan Lassiter · Aperture";
    window.dispatchEvent(new Event("radiance-layout-change"));
    layoutPicker.querySelector("summary").focus({ preventScroll: true });
  });
  returnItem.append(returnLink);
  list.append(returnItem);
  picker.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !picker.open) return;
    picker.open = false;
    summary.focus();
  });
  window.addEventListener("radiance-layout-change", showStudy);
  window.addEventListener("popstate", () => window.dispatchEvent(new Event("radiance-layout-change")));
  showStudy();
})();
