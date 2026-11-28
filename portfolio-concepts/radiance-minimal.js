"use strict";

(() => {
  const layouts = [
    { id: "folio", name: "Folio", detail: "Serif masthead and editorial columns", palette: "silver" },
    { id: "index", name: "Index", detail: "Monospaced directory with thumbnails", palette: "patina" },
    { id: "poster", name: "Poster", detail: "Stacked display type over the beam", palette: "prism" },
    { id: "margin", name: "Margin", detail: "Side navigation and a continuous reading column", palette: "silver" },
    { id: "spread", name: "Spread", detail: "Split opening and alternating image placement", palette: "furnace" },
    { id: "exhibit", name: "Exhibit", detail: "Centered title and full-width photographs", palette: "prism" },
    { id: "contact-sheet", name: "Contact Sheet", detail: "Picture grid with compact captions", palette: "indigo" },
    { id: "ledger", name: "Ledger", detail: "Aligned project rows and a career table", palette: "silver" },
    { id: "aperture", name: "Aperture", detail: "Projection first, then the portfolio", palette: "prism" },
    { id: "colophon", name: "Colophon", detail: "Quiet serif type and a narrow reading measure", palette: "furnace" },
  ];
  const picker = document.querySelector(".layout-picker:not(.hero-picker)");
  const summary = picker.querySelector("summary");
  const list = picker.querySelector("ul");
  const links = new Map();
  const opening = document.querySelector(".opening");
  const intro = opening.querySelector(".intro");
  const stage = opening.querySelector(".optics-stage");
  const navContact = document.querySelector(".mast [data-contact-label]");
  const footerContact = document.querySelector(".foot [data-contact-label]");
  const apertureLights = document.querySelectorAll("[data-aperture-light]");

  function layoutFromURL() {
    const requested = new URLSearchParams(location.search).get("layout");
    return layouts.find(layout => layout.id === requested) ?? layouts[0];
  }

  function showLayout(layout) {
    const nextPalette = document.body.dataset.layoutPalette !== layout.palette;
    document.body.dataset.layout = layout.id;
    document.body.dataset.layoutPalette = layout.palette;
    const aperture = layout.id === "aperture";
    if (aperture && intro.parentElement !== stage) stage.append(intro);
    if (!aperture && intro.parentElement !== opening) opening.prepend(intro);
    stage.querySelector(".projector-aim").hidden = !aperture;
    navContact.textContent = aperture ? "Links" : "Get in touch";
    footerContact.textContent = aperture ? "Links" : "Get in touch.";
    for (const light of apertureLights) light.tabIndex = aperture ? 0 : -1;
    document.title = `Tristan Lassiter · ${layout.name}`;
    summary.textContent = `Layouts / ${layout.name}`;
    for (const [id, link] of links) {
      if (id === layout.id) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    if (nextPalette) window.applyRadiancePalette?.(layout.palette);
    window.dispatchEvent(new Event("radiance-layout-change"));
  }

  for (const layout of layouts) {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.href = `?layout=${layout.id}`;
    const title = document.createElement("strong");
    title.textContent = layout.name;
    const description = document.createElement("span");
    description.textContent = layout.palette === "prism" ? `${layout.detail} · Light prism` : layout.detail;
    link.append(title, description);
    link.addEventListener("click", event => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (layout.id !== document.body.dataset.layout) {
        history.pushState(null, "", link.href);
        showLayout(layout);
        window.scrollTo({ top: 0, behavior: "instant" });
      }
      picker.open = false;
      summary.focus({ preventScroll: true });
    });
    links.set(layout.id, link);
    item.append(link);
    list.append(item);
  }
  picker.hidden = false;
  showLayout(layoutFromURL());
  window.addEventListener("popstate", () => {
    const layout = layoutFromURL();
    if (layout.id !== document.body.dataset.layout) showLayout(layout);
  });
  picker.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !picker.open) return;
    picker.open = false;
    summary.focus();
  });
})();
