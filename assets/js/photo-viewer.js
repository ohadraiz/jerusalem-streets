/**
 * תצוגת תמונות, משותפת ליומן ולגלריה: התמונות הקטנות בכרטיס הרחוב, והתמונה המוגדלת.
 * האחסון עצמו ב-album.js.
 */
(function () {
  "use strict";

  var Album = window.JLMAlbum;
  if (!Album || typeof HTMLDialogElement === "undefined") return;

  var CARD_THUMBS = 3;
  var SWIPE_PX = 50;
  var GALLERY = window.JLM_BETA ? "beta-gallery.html?beta=1" : "gallery.html";
  var dayFormat = null;
  var ICON_ADD = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l1.6-2.5h6.8L17 8h3v11H4z"/><path d="M12 10.5v5.4M9.3 13.2h5.4"/></svg>';

  function node(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function button(className, text, onClick) {
    var element = node("button", className, text);
    element.type = "button";
    element.addEventListener("click", onClick);
    return element;
  }

  function dayText(date) {
    if (!dayFormat) dayFormat = new Intl.DateTimeFormat("he-IL", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
    return dayFormat.format(new Date(date + "T00:00:00Z"));
  }

  function countText(count) { return count === 1 ? "תמונה אחת" : count + " תמונות"; }

  function albumUrl(kind, id) { return GALLERY + "#" + kind + "=" + encodeURIComponent(id); }

  /** <img> של התמונה הקטנה. הכתובת הזמנית משתחררת מיד אחרי הטעינה */
  function thumbImage(photo, alt) {
    var image = node("img");
    var url = URL.createObjectURL(Album.thumb(photo));
    image.alt = alt || "";
    image.decoding = "async";
    image.onload = image.onerror = function () { URL.revokeObjectURL(url); };
    image.src = url;
    return image;
  }

  /* ---------- הוספה ---------- */

  function resultText(result) {
    var parts = [];
    if (result.saved.length) parts.push(result.saved.length === 1 ? "התמונה נשמרה" : countText(result.saved.length) + " נשמרו");
    if (result.failed.indexOf("full") !== -1) parts.push("אין מספיק מקום פנוי במכשיר");
    else if (result.failed.indexOf("storage") !== -1) parts.push("הדפדפן לא מאפשר לשמור תמונות (אולי זה חלון פרטי)");
    else if (result.failed.length) parts.push((result.failed.length === 1 ? "קובץ אחד לא נפתח" : result.failed.length + " קבצים לא נפתחו") + ". אפשר להוסיף תמונות JPG או PNG");
    return parts.join(". ") + ".";
  }

  /** כפתור שבוחר תמונות ושומר אותן. about() מחזיר את הרחוב ואת יום הביקור ברגע הבחירה */
  function addButton(className, label, about, status) {
    var input = node("input");
    input.type = "file";
    input.accept = "image/*";
    input.multiple = true;
    input.hidden = true;
    var add = button(className, "", function () { input.click(); });
    add.innerHTML = ICON_ADD;
    add.append(node("span", "", label));
    input.addEventListener("change", function () {
      if (!input.files.length) return;
      var files = Array.from(input.files);
      input.value = "";
      add.disabled = true;
      status.textContent = files.length === 1 ? "שומרים את התמונה…" : "שומרים " + files.length + " תמונות…";
      Album.addPhotos(files, about()).then(function (result) {
        add.disabled = false;
        status.textContent = resultText(result);
        add.focus({ preventScroll: true });
      });
    });
    add.append(input);
    /* הלחיצה התכנותית על השדה מבעבעת לכפתור, ובלי זה הוא היה נפתח שוב ושוב */
    input.addEventListener("click", function (event) { event.stopPropagation(); });
    return add;
  }

  /* ---------- התמונות בכרטיס הרחוב ---------- */

  /** נקרא מ-map.js לכל כרטיס. sync(visited) מעדכן אחרי שינוי הסימון */
  function card(street) {
    var root = node("div", "photo-card");
    var list = node("ul", "photo-card__list");
    var foot = node("div", "photo-card__foot");
    var status = node("p", "photo-card__status");
    status.setAttribute("role", "status");
    var visited = false;
    var turn = 0;
    var drawn = "";
    var add = addButton("btn btn--small photo-card__add", "הוספת תמונה", function () {
      var visit = window.JLMAPI && window.JLMAPI.getVisit(street.id);
      return { street: street.id, name: street.name, date: visit && visit.date };
    }, status);
    var album = node("a", "photo-card__album");
    album.href = albumUrl("street", street.id);
    foot.append(add, album);
    root.append(list, foot, status);
    root.hidden = true;

    function refresh() {
      var mine = turn += 1;
      Album.photos(street.id).catch(function () { return []; }).then(function (photos) {
        if (mine !== turn) return;
        var key = [visited].concat(photos.map(function (photo) { return photo.id + photo.date; })).join();
        if (key === drawn) return;
        drawn = key;
        list.replaceChildren();
        photos.slice(0, CARD_THUMBS).forEach(function (photo, i) {
          var open = button("photo-card__thumb", "", function () { view(photos, i, { opener: open, album: true, fallback: function () { return list.querySelector("button") || add; } }); });
          open.setAttribute("aria-label", "הגדלת תמונה " + (i + 1) + " מתוך " + photos.length + " של " + street.name + ", " + dayText(photo.date));
          open.append(thumbImage(photo));
          if (i === CARD_THUMBS - 1 && photos.length > CARD_THUMBS) open.append(node("span", "photo-card__more", "+" + (photos.length - CARD_THUMBS)));
          var item = node("li");
          item.append(open);
          list.append(item);
        });
        list.hidden = !photos.length;
        album.hidden = !photos.length;
        album.textContent = "לאלבום הרחוב (" + photos.length + ")";
        add.hidden = !visited;
        root.hidden = !visited && !photos.length;
        root.dispatchEvent(new Event("toggle")); // הכרטיס במפה מתאים את הגובה שלו לתוכן (map.js)
      });
    }
    root.refreshPhotos = refresh;
    return { root: root, sync: function (isVisited) { visited = isVisited; refresh(); } };
  }

  Album.onChange(function () {
    document.querySelectorAll(".photo-card").forEach(function (root) { root.refreshPhotos(); });
  });

  /* ---------- תמונה מוגדלת ---------- */

  var current = null;

  /** options: opener, album (להציג קישור לאלבום), title(photo) (שם הרחוב, כשהוא לא השם השמור) */
  function view(photos, index, options) {
    if (current) current.dialog.close();
    var dialog = node("dialog", "photo-view");
    dialog.dir = "rtl";
    dialog.setAttribute("aria-labelledby", "photo-view-title");
    var head = node("header", "photo-view__head");
    var title = node("h2", "photo-view__title");
    title.id = "photo-view-title";
    var close = button("photo-view__icon", "×", function () { dialog.close(); });
    close.setAttribute("aria-label", "סגירת התמונה");
    head.append(title, close);

    var stage = node("div", "photo-view__stage");
    var image = node("img", "photo-view__image");
    var previous = button("photo-view__icon photo-view__turn", "›", function () { go(-1); });
    previous.setAttribute("aria-label", "התמונה הקודמת");
    var next = button("photo-view__icon photo-view__turn", "‹", function () { go(1); });
    next.setAttribute("aria-label", "התמונה הבאה");
    stage.append(previous, image, next);

    var note = node("p", "photo-view__note");
    note.setAttribute("role", "status");
    var bar = node("div", "photo-view__bar");
    var album = node("a", "photo-view__action", "לאלבום הרחוב");
    var save = button("photo-view__action", "הורדה", download);
    var editor = button("photo-view__action", "תאריך ומסלול", function () { form.hidden ? edit() : hideForm(); });
    editor.setAttribute("aria-expanded", "false");
    var remove = button("photo-view__action", "מחיקה", askRemove);
    bar.append(album, editor, save, remove);
    var form = node("div", "photo-view__form");
    form.hidden = true;
    dialog.append(head, stage, note, bar, form);

    var url = null;
    var shown = 0;
    current = { dialog: dialog };

    function photo() { return photos[index]; }
    function name() { return (options.title && options.title(photo())) || photo().name || "רחוב"; }

    function show() {
      var mine = shown += 1;
      hideForm();
      title.textContent = name() + " · " + dayText(photo().date);
      note.textContent = photos.length > 1 ? "תמונה " + (index + 1) + " מתוך " + photos.length : "";
      image.alt = "תמונה של " + name() + " מ־" + dayText(photo().date);
      album.href = albumUrl("street", photo().street);
      album.hidden = !options.album;
      previous.hidden = next.hidden = photos.length < 2;
      Album.file(photo().id).then(function (blob) {
        if (mine !== shown) return;
        free();
        url = URL.createObjectURL(blob);
        image.src = url;
      }).catch(function () { if (mine === shown) { image.removeAttribute("src"); note.textContent = "התמונה לא נפתחה. אולי היא נמחקה בלשונית אחרת."; } });
    }

    function free() {
      if (url) URL.revokeObjectURL(url);
      url = null;
    }

    function go(step) {
      if (photos.length < 2) return;
      index = (index + step + photos.length) % photos.length;
      show();
    }

    function download() {
      Album.file(photo().id).then(function (blob) {
        var link = node("a");
        link.href = URL.createObjectURL(blob);
        link.download = name() + " " + photo().date + ".jpg";
        link.click();
        window.setTimeout(function () { URL.revokeObjectURL(link.href); }, 10000);
      }).catch(function () { note.textContent = "ההורדה נכשלה."; });
    }

    function hideForm() {
      form.hidden = true;
      form.replaceChildren();
      editor.setAttribute("aria-expanded", "false");
    }

    function edit() {
      var target = photo();
      Album.trips().catch(function () { return []; }).then(function (trips) {
        if (target !== photo()) return;
        var day = node("label", "photo-view__field", "יום הצילום");
        var date = node("input");
        date.type = "date";
        date.value = target.date;
        day.append(date);
        var which = node("label", "photo-view__field", "סיבוב או מסלול");
        var select = node("select");
        select.append(new Option("ללא", ""));
        trips.forEach(function (trip) { select.append(new Option(trip.name, trip.id, false, trip.id === target.trip)); });
        which.append(select);
        var done = button("photo-view__action", "שמירה", function () {
          var change = { date: date.value || target.date, trip: select.value || null };
          Album.updatePhoto(target.id, change).then(function () {
            Object.assign(target, change);
            show();
            note.textContent = "השינוי נשמר.";
            editor.focus();
          }, function () { note.textContent = "השינוי לא נשמר."; });
        });
        form.replaceChildren(day, which, done);
        form.hidden = false;
        editor.setAttribute("aria-expanded", "true");
        date.focus();
      });
    }

    function askRemove() {
      var sure = button("photo-view__action photo-view__action--danger", "כן, למחוק", function () {
        Album.removePhoto(photo().id).then(function () {
          photos = photos.filter(function (item) { return item !== photo(); });
          if (!photos.length) return dialog.close();
          index = Math.min(index, photos.length - 1);
          show();
          note.textContent = "התמונה נמחקה.";
          close.focus();
        }, function () { note.textContent = "המחיקה נכשלה."; });
      });
      var no = button("photo-view__action", "ביטול", function () { hideForm(); remove.focus(); });
      hideForm();
      form.append(node("p", "photo-view__ask", "למחוק את התמונה? אי אפשר לשחזר אותה בלי גיבוי."), sure, no);
      form.hidden = false;
      no.focus();
    }

    dialog.addEventListener("keydown", function (event) {
      event.stopPropagation(); // קיצורי המקלדת של היומן לא פועלים מתחת לתמונה
      if (/^(INPUT|SELECT)$/.test(event.target.tagName)) return;
      if (event.key === "ArrowLeft") go(1);
      else if (event.key === "ArrowRight") go(-1);
    });
    dialog.addEventListener("click", function (event) { if (event.target === dialog || event.target === stage) dialog.close(); });
    var from = null;
    stage.addEventListener("touchstart", function (event) { from = event.touches.length === 1 ? event.touches[0].clientX : null; }, { passive: true });
    stage.addEventListener("touchend", function (event) {
      var moved = from === null ? 0 : event.changedTouches[0].clientX - from;
      from = null;
      if (Math.abs(moved) > SWIPE_PX) go(moved > 0 ? 1 : -1);
    }, { passive: true });
    dialog.addEventListener("close", function () {
      free();
      dialog.remove();
      current = null;
      var back = options.opener && options.opener.isConnected ? options.opener : options.fallback && options.fallback();
      if (back) back.focus({ preventScroll: true });
    });

    document.body.append(dialog);
    show();
    dialog.showModal();
    close.focus();
  }

  window.JLMPhotos = {
    card: card, view: view, addButton: addButton, thumbImage: thumbImage,
    dayText: dayText, countText: countText, albumUrl: albumUrl, GALLERY: GALLERY
  };
})();
