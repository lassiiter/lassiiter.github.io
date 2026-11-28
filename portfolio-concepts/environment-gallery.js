"use strict";

(() => {
  const environments = {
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
  };

  const matteImageWidth = 1440;
  // Source height and the top and bottom matte, measured at the full image width.
  const terraceMattes = {
    "valley-terrace-view": [677, 57, 18],
    "midnight-terrace-view": [692, 57, 34],
    "oceanarium-terrace-view": [658, 25, 32],
  };

  const gallery = document.querySelector(".quest-gallery");
  const dialog = document.querySelector("#environment-dialog");
  const title = dialog.querySelector("#environment-title");
  const image = dialog.querySelector(".environment-view-image");
  const caption = dialog.querySelector(".environment-view-caption");
  const count = dialog.querySelector(".environment-count");
  const thumbnails = dialog.querySelector(".environment-thumbnails");
  const close = dialog.querySelector("[data-gallery-close]");
  const previous = dialog.querySelector("[data-gallery-previous]");
  const next = dialog.querySelector("[data-gallery-next]");

  let opener;
  let photos = [];
  let current = 0;

  function cropThumbnail(frame, [height, top, bottom]) {
    const visibleHeight = height - top - bottom;
    const scale = (matteImageWidth * 9 / 16) / visibleHeight;
    frame.style.setProperty("--crop-width", `${scale * 100}%`);
    frame.style.setProperty("--crop-left", `${(1 - scale) * 50}%`);
    frame.style.setProperty("--crop-top", `${-top / visibleHeight * 100}%`);
  }

  for (const frame of gallery.querySelectorAll("[data-matte]")) cropThumbnail(frame, terraceMattes[frame.dataset.matte]);

  function showPhoto(index) {
    current = (index + photos.length) % photos.length;
    const photo = photos[current];
    image.alt = photo.caption;
    image.src = photo.path + ".webp";
    image.style.marginBlockStart = photo.matte ? `${-photo.matte[1] * 100 / matteImageWidth}%` : "";
    image.style.marginBlockEnd = photo.matte ? `${-photo.matte[2] * 100 / matteImageWidth}%` : "";
    caption.textContent = photo.caption;
    count.value = `${current + 1} / ${photos.length}`;
    for (const [i, button] of [...thumbnails.children].entries()) {
      button.setAttribute("aria-pressed", String(i === current));
    }
    if (dialog.open) {
      const strip = thumbnails.getBoundingClientRect();
      const active = thumbnails.children[current].getBoundingClientRect();
      if (active.left < strip.left) thumbnails.scrollLeft += active.left - strip.left;
      else if (active.right > strip.right) thumbnails.scrollLeft += active.right - strip.right;
    }
  }

  gallery.addEventListener("click", event => {
    const trigger = event.target.closest(".environment-open");
    if (!trigger) return;
    const environment = trigger.dataset.environment;
    const loftVariant = environment.startsWith("loft-");
    const assetFolder = loftVariant ? "loft" : environment;
    const views = environments[environment];
    if (!views?.length) return;

    opener = trigger;
    title.textContent = trigger.closest("figure").querySelector("figcaption").textContent.trim();
    photos = views.map(description => {
      const slug = description.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      return {
        caption: loftVariant ? description.split(" - ").at(-1) : description.replaceAll(" - ", " · "),
        path: `radiance/environments/${assetFolder}/${slug}`,
        matte: terraceMattes[slug],
      };
    });

    thumbnails.replaceChildren(...photos.map((photo, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("aria-label", photo.caption);
      const thumbnail = document.createElement("img");
      thumbnail.src = photo.path + "-thumb.webp";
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
      button.addEventListener("click", () => showPhoto(index));
      return button;
    }));
    showPhoto(0);
    dialog.showModal();
    dialog.scrollTop = 0;
    thumbnails.scrollLeft = 0;
  });

  previous.addEventListener("click", () => showPhoto(current - 1));
  next.addEventListener("click", () => showPhoto(current + 1));
  close.addEventListener("click", () => dialog.close());

  dialog.addEventListener("keydown", event => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    showPhoto(current + (event.key === "ArrowLeft" ? -1 : 1));
  });

  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close();
  });

  dialog.addEventListener("close", () => {
    opener?.focus({ preventScroll: true });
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
