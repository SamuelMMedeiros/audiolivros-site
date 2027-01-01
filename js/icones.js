/* Audiolivros — ícones SVG próprios, sem fonte de ligatura.
   A fonte Material Symbols era ponto único de falha no POCO:
   sem ela, ou vazava texto cortado ou o botão ficava vazio.
   Aqui cada .msr vira SVG inline desenhado neste arquivo. */
(function () {
  "use strict";
  var P = {
    add:"M12 5v14M5 12h14", arrow_back:"M20 12H5m6-7-7 7 7 7",
    auto_stories:"M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 19a2 2 0 0 1 2-2h13",
    backup:"M12 16V5m0 0-4 4m4-4 4 4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2",
    bar_chart:"M5 20V10m7 10V4m7 16v-7",
    bedtime:"M20 14A8 8 0 1 1 10 4a6.5 6.5 0 0 0 10 10z",
    bookmark:"M7 4h10v16l-5-4-5 4z", bookmark_add:"M7 4h10v16l-5-4-5 4zM12 8v6M9 11h6",
    bookmarks:"M7 4h10v16l-5-4-5 4zM4 7v13",
    cake:"M4 21h16M5 21v-6h14v6M5 15c2 2 4-2 7 0s5-2 7 0M12 11V8m0-3a1.5 1.5 0 1 0 .01 0",
    check:"m5 12 5 5L20 7", chevron_left:"m15 5-7 7 7 7", chevron_right:"m9 5 7 7-7 7",
    close:"M6 6l12 12M18 6 6 18",
    cloud_done:"M7 18a4 4 0 1 1 .6-7.96A5.5 5.5 0 0 1 18.3 12 3.5 3.5 0 0 1 17.5 18zM9.5 14l2 2 3.5-4",
    cloud_off:"M4 4l16 16M7 18a4 4 0 0 1-.6-7.9M10 6.2A5.5 5.5 0 0 1 18.3 12",
    cloud_upload:"M12 16V8m0 0-3 3m3-3 3 3M7 20a4 4 0 0 1-.6-7.96A5.5 5.5 0 0 1 18.3 14 3.5 3.5 0 0 1 17.5 20z",
    collections_bookmark:"M8 4h11v16l-5-4-5 4zM4 7v13",
    contrast:"M12 3a9 9 0 1 0 0 18zM12 3v18",
    dark_mode:"M20 14A8 8 0 1 1 10 4a6.5 6.5 0 0 0 10 10z",
    delete:"M5 7h14M10 7V4h4v3m-7 0 1 14h8l1-14M10 11v6m4-6v6",
    directions_car:"M5 16 6.5 8h11L19 16M4 16h16v4h-2.5v-2h-11v2H4zM7.5 13h.01M16.5 13h.01",
    download:"M12 4v11m0 0 4-4m-4 4-4-4M4 19h16",
    edit:"M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17zM14.5 6.5l3 3",
    expand_more:"m6 9 6 6 6-6", filter_list:"M4 6h16M7 12h10m-7 6h4",
    folder_open:"M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v1H5zM3 11h18l-2 9H5z",
    format_size:"M4 19 10 5l6 14M6.5 14h7M17 19l3-7 3 7m-4.5-2h3",
    graphic_eq:"M5 10v4M9.5 6v12M14 9v6M18.5 4v16",
    headphones:"M4 15v-2a8 8 0 0 1 16 0v2M4 15h3v5H5a1 1 0 0 1-1-1zM20 15h-3v5h2a1 1 0 0 0 1-1z",
    image:"M4 5h16v14H4zM4 16l5-5 3 3 3-3 5 5M9 9h.01",
    info:"M12 11v6m0-10h.01M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18z",
    key:"M14 10a4 4 0 1 0 4 4l3-3v-3h-3l-2-2-2 2zM11 13l-7 7",
    library_books:"M5 4h4v16H5zM11 4h4v16h-4zM17 5l3-1 3 15-3 1z",
    light_mode:"M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 2v3m0 14v3M2 12h3m14 0h3M4.5 4.5l2 2m11 11 2 2m0-15-2 2m-11 11-2 2",
    location_on:"M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
    lock:"M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5zM12 15v3",
    logout:"M10 5H5v14h5M14 8l4 4-4 4m4-4H9",
    mail:"M4 6h16v12H4zM4 7l8 6 8-6",
    menu_book:"M12 6c-2-1.5-5-2-8-2v14c3 0 6 .5 8 2 2-1.5 5-2 8-2V4c-3 0-6 .5-8 2zM12 6v14",
    mic:"M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3zM5 11a7 7 0 0 0 14 0M12 18v3",
    more_vert:"M12 5h.01M12 12h.01M12 19h.01",
    motion_photos_off:"M4 4l16 16M12 8a4 4 0 1 0 4 4",
    pause:"M8 5v14M16 5v14", person:"M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c1-4 4-6 8-6s7 2 8 6",
    person_add:"M10 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM3 21c1-4 3.5-6 7-6 1.8 0 3.4.5 4.7 1.6M18 15v6m-3-3h6",
    photo_camera:"M4 8h3l2-3h6l2 3h3v11H4zM12 16a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z",
    play_arrow:"M8 5v14l11-7z", playlist_play:"M4 6h13M4 11h13M4 16h7M16 14l6 3.5-6 3.5z",
    queue_music:"M4 6h12M4 11h12M4 16h7M17 13v8m0 0a2.5 2.5 0 1 1-2.5-2.5",
    record_voice_over:"M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c1-4 4-6 8-6M17 8a5 5 0 0 1 0 7m2.5-10a9 9 0 0 1 0 13",
    replay:"M5 12a7 7 0 1 0 2-4.9M5 4v5h5",
    restart_alt:"M19 12a7 7 0 1 1-2-4.9M19 4v5h-5",
    restore:"M5 12a7 7 0 1 0 2-4.9M5 4v5h5M12 8v5l3 2",
    rotate_right:"M19 12a7 7 0 1 1-2-4.9M19 4v5h-5",
    schedule:"M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM12 7v5l3 2",
    search:"M11 19a8 8 0 1 1 0-16 8 8 0 0 1 0 16zM16 16l5 5",
    settings:"M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 2v3m0 14v3M2 12h3m14 0h3M4.5 4.5l2 2m11 11 2 2m0-15-2 2m-11 11-2 2",
    shield:"M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6zM9 12l2 2 4-4",
    skip_next:"M6 6l8 6-8 6zM17 6v12", skip_previous:"M18 6l-8 6 8 6zM7 6v12",
    smartphone:"M8 3h8v18H8zM11 18h2", sort:"M5 6h14M8 12h8m-5 6h2",
    speed:"M4 15a8 8 0 1 1 16 0M12 15l4-5M4 19h16",
    star:"m12 3 2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 16.8l-5.4 2.9 1.1-6.1L3.2 9.4l6.1-.8z",
    storage:"M4 5a8 3 0 0 1 16 0v14a8 3 0 0 1-16 0zM4 5c0 1.7 3.6 3 8 3s8-1.3 8-3M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
    touch_app:"M9 11V5a2 2 0 1 1 4 0v6l4 1c1 .3 1.6 1.3 1.3 2.3L17 20a4 4 0 0 1-4 3h-1a5 5 0 0 1-4-2L4.6 16a1.8 1.8 0 0 1 2.7-2.2L9 15z",
    tune:"M5 7h9m4 0h1M5 17h3m4 0h7M16 4v6M10 14v6",
    upload:"M12 15V4m0 0L8 8m4-4 4 4M4 19h16",
    upload_file:"M7 3h7l4 4v14H7zM14 3v4h4M12 17v-6m0 0-2 2m2-2 2 2",
    visibility:"M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    volume_up:"M4 10v4h4l5 4V6l-5 4zM16 9a4 4 0 0 1 0 6m2.5-9a8 8 0 0 1 0 12",
    warning:"M12 4 2.5 20h19zM12 10v4m0 3h.01",
    zoom_in:"M11 19a8 8 0 1 1 0-16 8 8 0 0 1 0 16zM16 16l5 5M11 8v6M8 11h6"
  };
  var PREENCHIDOS = { play_arrow:1, pause:1, skip_next:1, skip_previous:1,
    graphic_eq:1, star:1, bookmark:1 };
  function svg(nome, preencher) {
    var d = P[nome] || P.info;
    var fill = preencher || PREENCHIDOS[nome] ? "currentColor" : "none";
    return '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="' + fill +
      '" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" ' +
      'stroke-linejoin="round" aria-hidden="true" focusable="false">' +
      '<path d="' + d + '"/></svg>';
  }
  function converter(el) {
    if (!el || el.dataset.iconeSvg) return;
    var nome = (el.textContent || "").trim();
    if (!P[nome]) nome = "info";
    el.dataset.iconeSvg = nome;
    el.innerHTML = svg(nome, el.classList.contains("fill"));
  }
  function varrer(raiz) {
    if (!raiz || !raiz.querySelectorAll) return;
    if (raiz.classList && raiz.classList.contains("msr")) converter(raiz);
    raiz.querySelectorAll(".msr").forEach(converter);
  }
  function iniciar() {
    varrer(document);
    new MutationObserver(function (muts) {
      muts.forEach(function (m) {
        if (m.type === "characterData") {
          var el = m.target.parentElement;
          if (el && el.classList.contains("msr")) {
            delete el.dataset.iconeSvg; converter(el);
          }
        } else m.addedNodes.forEach(function (n) {
          if (n.nodeType === 1) varrer(n);
        });
      });
    }).observe(document.documentElement,
      { childList:true, subtree:true, characterData:true });
  }
  window.AudiolivrosIcones = { svg:svg, nomes:Object.keys(P) };
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", iniciar);
  else iniciar();
})();
