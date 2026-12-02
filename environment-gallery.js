"use strict";

(() => {
  const galleries = {
    oceanarium: [
      "Reef Terrace and Spiral Staircase",
      "Curved Sofa Overlooking the Reef",
      "Glowing Coral Cavern",
      "Reading Nook Overlooking Sea Turtles",
      "Wood Canopy and Open Staircase",
    ],
    loft: [
      "Curved Sofa and Stone Wall",
      "Carved Stone Feature Wall",
      "Console and Garden Window",
      "Horizon Central - Plaza View",
      "Open-Air Lounge",
    ],
    "loft-valley": [
      "Valley - Terrace View",
      "Valley - Landscape",
    ],
    "loft-midnight": [
      "Midnight - Terrace View",
      "Midnight - Landscape",
    ],
    "loft-ocean": [
      "Oceanarium - Terrace View",
      "Oceanarium - Landscape",
    ],
    cascadia: [
      "Terrace Overlooking the Cascades",
      "Garden Arch and Lounge Nook",
      "Skylit Hall and Recessed Shelves",
    ],
    futurescape: [
      "Open Skylight and Blue-Lit Walkway",
      "Circular Skylight and Sculptural Columns",
      "Curved Bookshelf and Mountain View",
      "Lounge Beneath the Skylight",
    ],
    abstraction: [
      "Mint Loops Beneath a Dark Orb",
      "Mint Ribbons and White Sky Trail",
      "Orange Ribbons and Black Swirls",
      "Peach Loops and Mint Peaks",
      "Ribbon Arches on the Boardwalk",
    ],
    "blue-hill-gold-mine": [
      "Main Street and Clock Tower",
      "Blacksmith Shop at Night",
      "General Store at Night",
      "Gold Mine Entrance",
    ],
    "lakeside-peak": [
      "Granite Peak Above the Lake",
      "Mountain Valley from the Trail",
      "Pine Forest Along the Lakeshore",
      "Waterfall and Boulder Pool",
      "Yellow Tent and Red Hammock",
    ],
    storybook: [
      "Courtyard Beneath the Great Tree",
      "Arched Gateway to the Hills",
      "Garden Courtyard from Above",
      "Sunlit Courtyard and Red Doorway",
      "Treehouse Rope Bridge",
    ],
    "great-sand-sea": [
      "Horned Colossus Above the Camp",
      "Canyon Tents at Sunset",
    ],
    "vr-hardware": [
      "Headset and Controllers Overhead",
      "Headset and Controllers Front View",
      "Headset Three-Quarter View",
      "Front Sensor Detail",
      "Headset and Top Strap",
      "Side Hinge and Face Cushion Detail",
    ],
  };

  const matteImageWidth = 1440;
  // Source height and the top and bottom matte, measured at the full image width.
  const terraceMattes = {
    "valley-terrace-view": [677, 57, 18],
    "midnight-terrace-view": [692, 57, 34],
    "oceanarium-terrace-view": [658, 25, 32],
  };

  const professional = document.querySelector(".professional-list");
  const gallery = professional.querySelector(".quest-gallery");
  const dialog = document.querySelector("#environment-dialog");
  const title = dialog.querySelector("#environment-title");
  const image = dialog.querySelector(".environment-view-image");
  const video = dialog.querySelector(".environment-view-video");
  const caption = dialog.querySelector(".environment-view-caption");
  const navigation = dialog.querySelector(".environment-navigation");
  const count = dialog.querySelector(".environment-count");
  const thumbnails = dialog.querySelector(".environment-thumbnails");
  const close = dialog.querySelector("[data-gallery-close]");
  const previous = dialog.querySelector("[data-gallery-previous]");
  const next = dialog.querySelector("[data-gallery-next]");

  let opener;
  let photos = [];
  let current = 0;

  const previewVideos = document.querySelectorAll(".project-preview-video");
  const visiblePreviews = new Set();
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  function updatePreviewPlayback() {
    for (const preview of previewVideos) {
      if (reducedMotion.matches || document.hidden || dialog.open || !visiblePreviews.has(preview)) {
        preview.pause();
        continue;
      }
      if (!preview.hasAttribute("src")) preview.src = preview.dataset.previewSrc;
      if (preview.paused) preview.play().catch(() => {});
    }
  }

  const previewObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.intersectionRatio >= .25) visiblePreviews.add(entry.target);
      else visiblePreviews.delete(entry.target);
    }
    updatePreviewPlayback();
  }, { threshold: .25 });
  for (const preview of previewVideos) {
    preview.addEventListener("playing", () => preview.classList.add("is-playing"));
    preview.addEventListener("error", () => preview.classList.remove("is-playing"));
    previewObserver.observe(preview);
  }
  reducedMotion.addEventListener("change", updatePreviewPlayback);
  document.addEventListener("visibilitychange", updatePreviewPlayback);

  function cropThumbnail(frame, [height, top, bottom]) {
    const visibleHeight = height - top - bottom;
    const scale = (matteImageWidth * 9 / 16) / visibleHeight;
    frame.style.setProperty("--crop-width", `${scale * 100}%`);
    frame.style.setProperty("--crop-left", `${(1 - scale) * 50}%`);
    frame.style.setProperty("--crop-top", `${-top / visibleHeight * 100}%`);
  }

  for (const frame of gallery.querySelectorAll("[data-matte]")) cropThumbnail(frame, terraceMattes[frame.dataset.matte]);

  function clearVideo() {
    if (!video.hasAttribute("src")) return;
    video.pause();
    video.loop = false;
    video.removeAttribute("src");
    video.load();
  }

  function showPhoto(index) {
    current = (index + photos.length) % photos.length;
    const photo = photos[current];
    clearVideo();
    video.hidden = !photo.video;
    image.hidden = Boolean(photo.video);
    if (photo.video) {
      video.setAttribute("aria-label", photo.caption);
      video.loop = Boolean(photo.loop);
      if (photo.thumbnail) video.poster = photo.thumbnail;
      else video.removeAttribute("poster");
      video.src = photo.src;
      // Native controls stay available if the browser declines playback.
      video.play().catch(() => {});
    } else {
      image.alt = photo.caption;
      image.src = photo.src;
      if (photo.matte) {
        const [height, top, bottom] = photo.matte;
        image.style.clipPath = `inset(${top * 100 / height}% 0 ${bottom * 100 / height}%)`;
      } else {
        image.style.clipPath = "";
      }
    }
    caption.textContent = photo.caption;
    count.value = `${current + 1} / ${photos.length}`;
    for (const [i, button] of [...thumbnails.children].entries()) {
      button.setAttribute("aria-pressed", String(i === current));
    }
  }

  function openGallery(trigger, heading, items, start = 0) {
    opener = trigger;
    title.textContent = heading;
    photos = items;
    const single = photos.length === 1;
    navigation.hidden = single;
    thumbnails.hidden = single;
    thumbnails.replaceChildren(...(single ? [] : photos.map((photo, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("aria-label", photo.video ? `Show video ${photo.caption}` : photo.caption);
      button.classList.toggle("environment-video-thumbnail", Boolean(photo.video && photo.thumbnail));
      if (!photo.thumbnail) {
        button.textContent = "Video";
      } else {
        const thumbnail = document.createElement("img");
        thumbnail.src = photo.thumbnail;
        thumbnail.alt = "";
        thumbnail.loading = "lazy";
        thumbnail.decoding = "async";
        if (photo.matte) {
          const frame = document.createElement("span");
          frame.className = "environment-image-crop";
          cropThumbnail(frame, photo.matte);
          frame.append(thumbnail);
          button.append(frame);
        } else {
          button.append(thumbnail);
        }
      }
      button.addEventListener("click", () => {
        if (index !== current) showPhoto(index);
      });
      return button;
    })));
    dialog.showModal();
    updatePreviewPlayback();
    showPhoto(start);
  }

  document.querySelector("#main").addEventListener("click", event => {
    const trigger = event.target.closest(".environment-open");
    if (!trigger) return;
    const figure = trigger.closest("figure");
    const label = figure.querySelector("figcaption").textContent.trim();
    if (trigger.hasAttribute("data-project-gallery")) {
      const coverSrc = trigger.querySelector("img").getAttribute("src");
      const hasPreviewVideo = Boolean(trigger.querySelector(".project-preview-video"));
      const items = [];
      if (!hasPreviewVideo && coverSrc) {
        items.push({
          src: coverSrc,
          video: false,
          thumbnail: coverSrc,
          caption: label,
        });
      }
      const extras = figure.querySelector("template[data-project-media]");
      for (const media of extras?.content.querySelectorAll("img[src], video[src]") ?? []) {
        const src = media.getAttribute("src");
        if (src === coverSrc) continue;
        const isVideo = media.localName === "video";
        const thumbnail = isVideo ? media.getAttribute("poster") : src;
        items.push({
          src, video: isVideo,
          loop: isVideo && media.hasAttribute("loop"),
          thumbnail,
          caption: media.getAttribute("aria-label") ?? media.getAttribute("alt") ?? label,
        });
      }
      if (items.length) openGallery(trigger, figure.closest("article").querySelector("h3").textContent.trim(), items);
      return;
    }

    const key = trigger.dataset.gallery ?? trigger.dataset.environment;
    const views = galleries[key];
    if (!views?.length) return;
    const isHardware = key === "vr-hardware";
    const loftVariant = key.startsWith("loft-");
    const assetFolder = isHardware ? "radiance/hardware" : `radiance/environments/${loftVariant ? "loft" : key}`;
    const items = views.map(description => {
      const slug = description.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      return {
        slug,
        caption: loftVariant ? description.split(" - ").at(-1) : description.replaceAll(" - ", " · "),
        src: `${assetFolder}/${slug}.webp`,
        thumbnail: `${assetFolder}/${slug}-thumb.webp`,
        matte: terraceMattes[slug],
      };
    });
    const start = items.findIndex(photo => photo.slug === trigger.dataset.galleryPhoto);
    openGallery(trigger, isHardware ? "VR headset & controllers" : label, items, Math.max(0, start));
  });

  previous.addEventListener("click", () => showPhoto(current - 1));
  next.addEventListener("click", () => showPhoto(current + 1));
  close.addEventListener("click", () => dialog.close());

  dialog.addEventListener("keydown", event => {
    if (photos.length < 2 || event.target === video || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    event.preventDefault();
    showPhoto(current + (event.key === "ArrowLeft" ? -1 : 1));
  });

  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close();
  });

  dialog.addEventListener("close", () => {
    clearVideo();
    updatePreviewPlayback();
    opener?.focus({ preventScroll: true });
  });

  const glassesStage = document.querySelector("#glasses-stage");
  const glassesViewer = document.querySelector("#glasses-viewer");
  const glassesModel = document.querySelector("#glasses-model");
  const glassesStatus = document.querySelector("#glasses-status");

  function selectGlassesModel() {
    const { value, selectedOptions } = glassesModel;
    const option = selectedOptions[0];
    glassesStage?.classList.add("is-loading");
    glassesStage?.classList.remove("is-loaded", "is-error");
    glassesStatus.textContent = "Loading 3D model…";
    glassesViewer.setAttribute("alt", `Wayfarer glasses, ${option.textContent}`);
    glassesViewer.setAttribute("camera-orbit", option.dataset.orbit);
    glassesViewer.setAttribute("environment-image", option.dataset.environment);
    glassesViewer.setAttribute("src", value);
  }

  async function startGlassesViewer() {
    glassesStage?.classList.add("is-loading");
    glassesStatus.textContent = "Loading 3D viewer…";
    try {
      await import("./radiance/hardware/glasses/vendor/model-viewer-4.4.0.min.js");
      glassesModel.disabled = false;
      selectGlassesModel();
    } catch {
      glassesStage?.classList.remove("is-loading");
      glassesStage?.classList.add("is-error");
      glassesStatus.textContent = "The 3D viewer could not start.";
    }
  }

  const glassesObserver = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    glassesObserver.disconnect();
    startGlassesViewer();
  }, { rootMargin: "240px" });
  glassesObserver.observe(glassesViewer);

  glassesModel.addEventListener("change", selectGlassesModel);
  glassesViewer.addEventListener("load", () => queueMicrotask(() => {
    const model = glassesViewer.model;
    const lens = model?.getMaterialByName("Lens_6439I_GLTF");
    if (lens) {
      // Keep the clear lenses from picking up an opaque white transmission pass.
      lens.setTransmissionFactor(0);
      lens.setAlphaMode("BLEND");
      lens.pbrMetallicRoughness.setBaseColorFactor([.72, .76, .8, .07]);
    }
    const clearFrame = model?.getMaterialByName("S31_GLTF");
    if (clearFrame) {
      clearFrame.setClearcoatFactor(.35);
      clearFrame.setTransmissionFactor(.72);
      clearFrame.pbrMetallicRoughness.setBaseColorFactor([.76, .79, .82, 1]);
      clearFrame.pbrMetallicRoughness.setRoughnessFactor(.1);
    }
    const blackFrame = model?.getMaterialByName("N501_GLTF");
    if (blackFrame) {
      blackFrame.pbrMetallicRoughness.setBaseColorFactor([.018, .019, .021, 1]);
      blackFrame.pbrMetallicRoughness.setRoughnessFactor(.19);
    }
    glassesViewer.jumpCameraToGoal();
    glassesStage?.classList.remove("is-loading", "is-error");
    glassesStage?.classList.add("is-loaded");
    glassesStatus.textContent = "3D · Drag to rotate";
  }));
  glassesViewer.addEventListener("error", () => {
    glassesStage?.classList.remove("is-loading");
    glassesStage?.classList.add("is-error");
    glassesStatus.textContent = "This 3D model could not be loaded.";
  });

  const featured = gallery.querySelector(".featured-keynote");
  const frame = featured.querySelector(".featured-keynote-frame");
  const keynote = frame.querySelector(".featured-keynote-play");
  const cover = keynote.querySelector("img");
  const playLabel = keynote.querySelector(".featured-keynote-service");
  const speakerLabel = featured.querySelector(".featured-keynote-speaker");
  const switchClip = featured.querySelector(".featured-keynote-switch");
  const watchLink = featured.querySelector(".featured-keynote-watch");
  const clips = [
    {
      speaker: "Mark Zuckerberg",
      video: keynote.dataset.videoSrc,
      poster: cover.getAttribute("src"),
      dimensions: [cover.getAttribute("width"), cover.getAttribute("height")],
      watch: keynote.href,
    },
    {
      speaker: "Andrew Bosworth",
      video: "radiance/keynotes/andrew-bosworth.mp4",
      poster: "radiance/keynotes/andrew-bosworth-poster.webp",
      dimensions: [1953, 1022],
      watch: "https://www.youtube.com/watch?v=KWdUxc24dIw&t=2592s",
    },
  ];
  let currentClip = 0;
  let stopPlayback;

  switchClip.hidden = false;
  switchClip.addEventListener("click", () => {
    currentClip = 1 - currentClip;
    const clip = clips[currentClip];
    const next = clips[1 - currentClip];

    frame.replaceChildren(keynote);
    stopPlayback?.();
    keynote.href = clip.watch;
    keynote.dataset.videoSrc = clip.video;
    keynote.setAttribute("aria-label", `Play ${clip.speaker}’s Immersive Home clip`);
    playLabel.textContent = "Play keynote";
    cover.src = clip.poster;
    [cover.width, cover.height] = clip.dimensions;
    speakerLabel.textContent = `${clip.speaker} · Connect 2025`;
    watchLink.href = clip.watch;
    switchClip.classList.toggle("is-previous", currentClip === 1);
    switchClip.setAttribute("aria-label", `Switch to ${next.speaker}’s keynote clip`);
    switchClip.title = `Switch to ${next.speaker}`;
  });

  keynote.addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey ||
        event.shiftKey || event.altKey || !keynote.dataset.videoSrc) return;
    event.preventDefault();

    const player = document.createElement("video");
    const { speaker } = clips[currentClip];
    player.controls = true;
    player.playsInline = true;
    player.poster = cover.src;
    player.tabIndex = 0;
    player.setAttribute("aria-label", `${speaker} presents Immersive Home at Meta Connect 2025`);

    stopPlayback = () => {
      player.removeEventListener("error", showFallback);
      player.pause();
      player.removeAttribute("src");
      player.load();
      stopPlayback = undefined;
    };

    function showFallback() {
      if (!player.isConnected) return;
      const restoreFocus = document.activeElement === player;
      delete keynote.dataset.videoSrc;
      keynote.setAttribute("aria-label", `Watch ${speaker}’s keynote on YouTube`);
      playLabel.textContent = "Watch on YouTube";
      player.replaceWith(keynote);
      stopPlayback();
      if (restoreFocus) keynote.focus({ preventScroll: true });
    }

    player.addEventListener("error", showFallback);
    player.src = keynote.dataset.videoSrc;
    keynote.replaceWith(player);
    player.focus({ preventScroll: true });
    player.play().catch(() => {});
  });
})();
