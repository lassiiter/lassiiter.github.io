"use strict";

(() => {
  for (const galleryScroll of document.querySelectorAll(".gallery-scrollbar input[aria-controls]")) {
    const galleryStrip = document.getElementById(galleryScroll.getAttribute("aria-controls"));
    if (!galleryStrip) continue;
    const galleryScrollbar = galleryScroll.parentElement;

    const updateGalleryScrollbar = () => {
      const { clientWidth, scrollWidth, scrollLeft } = galleryStrip;
      const overflow = scrollWidth - clientWidth;
      const active = clientWidth > 0 && overflow > 0;
      galleryScrollbar.hidden = !active;
      galleryStrip.classList.toggle("has-gallery-scrollbar", active);
      if (!active) return;

      const fraction = Math.min(1, Math.max(0, scrollLeft / overflow));
      const thumbWidth = Math.min(clientWidth, Math.max(24, clientWidth * clientWidth / scrollWidth));
      galleryScrollbar.style.setProperty("--gallery-thumb-width", `${thumbWidth}px`);
      galleryScrollbar.style.setProperty("--gallery-thumb-left", `${(clientWidth - thumbWidth) * fraction}px`);
      galleryScroll.value = String(Math.round(fraction * 100));
    };

    galleryScroll.addEventListener("input", () => {
      const overflow = galleryStrip.scrollWidth - galleryStrip.clientWidth;
      galleryStrip.scrollLeft = galleryScroll.valueAsNumber * overflow / 100;
      updateGalleryScrollbar();
    });
    galleryStrip.addEventListener("scroll", updateGalleryScrollbar, { passive: true });
    new ResizeObserver(updateGalleryScrollbar).observe(galleryStrip);
    updateGalleryScrollbar();
  }

  const projectImageReference = document.querySelector("[data-project-image-reference]");
  const projectList = projectImageReference.closest(".project-list");
  const updateProjectImageSize = () => {
    projectList.style.setProperty("--project-image-height", `${projectImageReference.getBoundingClientRect().height}px`);
  };
  new ResizeObserver(updateProjectImageSize).observe(projectImageReference);
  updateProjectImageSize();
})();
