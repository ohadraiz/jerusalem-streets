/* תכנון הליכה על רשת הרחובות. מודול טהור: בלי DOM ובלי אחסון.
   buildGraph בונה גרף מהקווים של הרחובות והגבהים, route מוצא דרך בין שתי נקודות,
   ו-plan מרכיב סיבוב או מסלול באורך מבוקש שעובר כמה שיותר רחובות מתחילתם ועד סופם.
   הרשת כוללת רק את הרחובות של היומן. שבילים ומדרגות בלי שם חסרים בה, ולכן לפעמים אין דרך (null). */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.JLMRouting = factory();
})(globalThis, function () {
  "use strict";

  var M_PER_DEG = 111320;
  var LAT0 = 31.78, LNG0 = 35.21;
  var KX = Math.cos(LAT0 * Math.PI / 180) * M_PER_DEG;
  var SNAP_M = 15;         // קצה רחוב שקרוב כל כך לרחוב אחר נחשב מחובר אליו
  var GAP_M = 45;          // אזור שלם שמנותק מהרשת מחובר גם ממרחק כזה (כביש רחב, כיכר)
  var CELL_M = 60;         // גודל תא ברשת המרחבית
  var MAX_SNAP_M = 250;    // מרחק מרבי מנקודת בחירה לרחוב
  var JOIN_M = 0.5;        // נקודות קרובות מזה הן אותה נקודה
  var SMOOTH_M = 40;       // החלקת הגובה לאורך רחוב: המודל מודד גם גגות
  var CLIMB_STEP_M = 2;    // שינוי גובה קטן מזה הוא רעש ולא עלייה
  var ASCENT_WEIGHT = 12;  // "פחות עליות": מטר עלייה שקול ל-12 מטר במישור
  var DESCENT_WEIGHT = 2;
  var REUSE = 2.5;         // כמה "מתארך" קטע שכבר הלכו בו, כדי לא לחזור על אותה דרך
  var WHOLE = 0.92;        // מאיזה חלק מהרחוב אומרים שהלכו את כולו
  var SPINE_SHARE = 0.75;  // רחוב מסועף שדרכו הארוכה קצרה מזה לא נספר כרחוב שלם
  var MIN_STREET_M = 40;   // קצר מזה לא מצדיק סטייה
  var TINY_M = 20;         // קטע קצר מזה הוא חציית צומת, לא רחוב במסלול
  var WALK_KMH = 4.5;
  var CLIMB_M_PER_MIN = 10;

  function project(lat, lng) { return [(lng - LNG0) * KX, (lat - LAT0) * M_PER_DEG]; }
  function invert(x, y) { return [LAT0 + y / M_PER_DEG, LNG0 + x / KX]; }
  function cellOf(value) { return Math.floor(value / CELL_M); }
  function cellKey(cx, cy) { return (cx + 5000) * 10000 + cy + 5000; }

  function pointSeg(px, py, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay;
    var len2 = dx * dx + dy * dy;
    var t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    var x = ax + t * dx, y = ay + t * dy;
    return { t: t, x: x, y: y, dist: Math.hypot(px - x, py - y) };
  }

  function mix(a, b, t) {
    if (a === null || b === null) return a === null ? b : a;
    return a + (b - a) * t;
  }

  /** ממוצע משוקלל של הגובה סביב כל נקודה בקו */
  function smoothLine(line, heights) {
    if (!heights || heights.length !== line.length) return line.map(function () { return null; });
    var at = [0];
    for (var i = 1; i < line.length; i += 1) {
      var a = project(line[i - 1][0], line[i - 1][1]), b = project(line[i][0], line[i][1]);
      at.push(at[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    return line.map(function (point, i) {
      var sum = 0, weight = 0;
      function add(j) {
        var w = 1 - Math.abs(at[j] - at[i]) / SMOOTH_M;
        if (w <= 0) return false;
        if (typeof heights[j] === "number" && isFinite(heights[j])) { sum += w * heights[j]; weight += w; }
        return true;
      }
      add(i);
      for (var j = i - 1; j >= 0 && add(j); j -= 1);
      for (j = i + 1; j < line.length && add(j); j += 1);
      return weight ? sum / weight : null;
    });
  }

  /* ---------- בניית הגרף ---------- */

  /**
   * geoStreets: [{ id, paths }], elevById: { id: [[גובה לכל נקודה]] } או null.
   * edges: { a, b, len, street }. street הוא null בחיבור קצר שאינו חלק מרחוב.
   */
  function buildGraph(geoStreets, elevById) {
    var nodes = [], byPlace = new Map();
    var segs = [], ends = [], linesAt = [], lineCount = 0;

    function nodeAt(point, height) {
      var key = point[0].toFixed(5) + "," + point[1].toFixed(5);
      var id = byPlace.get(key);
      if (id === undefined) {
        var p = project(point[0], point[1]);
        id = nodes.length;
        nodes.push({ lat: point[0], lng: point[1], x: p[0], y: p[1], elev: height });
        linesAt.push([]);
        byPlace.set(key, id);
      } else if (height !== null) {
        nodes[id].elev = nodes[id].elev === null ? height : (nodes[id].elev + height) / 2;
      }
      return id;
    }

    (geoStreets || []).forEach(function (street) {
      (street.paths || []).forEach(function (line, li) {
        var heights = smoothLine(line, elevById && elevById[street.id] && elevById[street.id][li]);
        var index = lineCount;
        var first = -1, last = -1;
        lineCount += 1;
        line.forEach(function (point, pi) {
          var id = nodeAt(point, heights[pi]);
          if (linesAt[id].indexOf(index) === -1) linesAt[id].push(index);
          if (last >= 0 && last !== id) segs.push({ a: last, b: id, street: street.id, line: index, cuts: [] });
          if (first < 0) first = id;
          last = id;
        });
        if (first >= 0) ends.push(first, last);
      });
    });

    var grid = new Map();
    segs.forEach(function (seg, i) {
      var a = nodes[seg.a], b = nodes[seg.b];
      for (var cx = cellOf(Math.min(a.x, b.x)); cx <= cellOf(Math.max(a.x, b.x)); cx += 1) {
        for (var cy = cellOf(Math.min(a.y, b.y)); cy <= cellOf(Math.max(a.y, b.y)); cy += 1) {
          var key = cellKey(cx, cy);
          if (!grid.has(key)) grid.set(key, []);
          grid.get(key).push(i);
        }
      }
    });

    /** צומת על מקטע, במקום t לאורכו. known: צומת קיים שיושב באותו מקום */
    function cut(seg, t, known) {
      var a = nodes[seg.a], b = nodes[seg.b];
      var size = Math.hypot(b.x - a.x, b.y - a.y);
      if (t * size < JOIN_M) return seg.a;
      if ((1 - t) * size < JOIN_M) return seg.b;
      for (var i = 0; i < seg.cuts.length; i += 1) if (Math.abs(seg.cuts[i].t - t) * size < JOIN_M) return seg.cuts[i].node;
      var id = known;
      if (id === undefined) {
        var x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t, place = invert(x, y);
        id = nodes.length;
        nodes.push({ lat: place[0], lng: place[1], x: x, y: y, elev: mix(a.elev, b.elev, t) });
      }
      seg.cuts.push({ t: t, node: id });
      return id;
    }

    var links = [];
    /* שני רחובות שחוצים זה את זה בלי נקודה משותפת (היא נעלמה כשהקווים צומצמו) */
    var checked = new Set();
    grid.forEach(function (bucket) {
      for (var i = 0; i < bucket.length; i += 1) for (var j = i + 1; j < bucket.length; j += 1) {
        var one = segs[bucket[i]], two = segs[bucket[j]];
        if (one.line === two.line || one.a === two.a || one.a === two.b || one.b === two.a || one.b === two.b) continue;
        var pair = bucket[i] * segs.length + bucket[j];
        if (checked.has(pair)) continue;
        checked.add(pair);
        var a = nodes[one.a], b = nodes[one.b], c = nodes[two.a], d = nodes[two.b];
        var rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y;
        var cross = rx * sy - ry * sx;
        if (Math.abs(cross) < 1e-9) continue;
        var t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / cross;
        var u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / cross;
        if (t < 0 || t > 1 || u < 0 || u > 1) continue;
        var here = cut(one, t);
        var there = cut(two, u, here);
        if (here !== there) links.push([here, there]);
      }
    });

    /** המקום הקרוב ביותר לצומת בכל קו אחר, עד המרחק הנתון */
    function around(id, within, skip) {
      var p = nodes[id], closest = new Map();
      for (var cx = cellOf(p.x - within); cx <= cellOf(p.x + within); cx += 1) {
        for (var cy = cellOf(p.y - within); cy <= cellOf(p.y + within); cy += 1) {
          (grid.get(cellKey(cx, cy)) || []).forEach(function (index) {
            var seg = segs[index];
            if (skip(seg)) return;
            var a = nodes[seg.a], b = nodes[seg.b];
            var hit = pointSeg(p.x, p.y, a.x, a.y, b.x, b.y), old = closest.get(seg.line);
            if (hit.dist <= within && (!old || hit.dist < old.dist)) closest.set(seg.line, { id: id, dist: hit.dist, seg: seg, t: hit.t });
          });
        }
      }
      return Array.from(closest.values());
    }

    /* קצה רחוב שנעצר מעט לפני רחוב אחר. רק קצוות: חיבור של כל נקודה היה מחבר גם רחובות מקבילים */
    var tips = Array.from(new Set(ends));
    tips.forEach(function (id) {
      around(id, SNAP_M, function (seg) { return linesAt[id].indexOf(seg.line) !== -1; }).forEach(function (hit) {
        var there = cut(hit.seg, hit.t);
        if (there !== id) links.push([id, there]);
      });
    });

    /* אזור שנשאר מנותק: מחברים אותו במקום הקרוב ביותר, מהפער הקטן לגדול */
    var parent = nodes.map(function (node, i) { return i; });
    function group(id) {
      while (parent[id] !== id) { parent[id] = parent[parent[id]]; id = parent[id]; }
      return id;
    }
    function join(a, b) { parent[group(a)] = group(b); }
    segs.forEach(function (seg) {
      join(seg.a, seg.b);
      seg.cuts.forEach(function (item) { join(item.node, seg.a); });
    });
    links.forEach(function (pair) { join(pair[0], pair[1]); });
    var gaps = [];
    tips.forEach(function (id) {
      gaps = gaps.concat(around(id, GAP_M, function (seg) { return group(seg.a) === group(id); }));
    });
    gaps.sort(function (one, two) { return one.dist - two.dist; }).forEach(function (hit) {
      if (group(hit.id) === group(hit.seg.a)) return;
      var there = cut(hit.seg, hit.t);
      if (parent[there] === undefined) parent[there] = group(hit.seg.a);
      links.push([hit.id, there]);
      join(hit.id, there);
    });

    var graph = { nodes: nodes, edges: [], adj: nodes.map(function () { return []; }), grid: new Map(), spines: null, stats: null };
    segs.forEach(function (seg) {
      var chain = seg.cuts.sort(function (p, q) { return p.t - q.t; }).map(function (item) { return item.node; }).concat(seg.b);
      var from = seg.a;
      chain.forEach(function (to) {
        if (to !== from) addToGrid(graph, addEdge(graph, from, to, seg.street));
        from = to;
      });
    });
    var linked = new Set();
    links.forEach(function (pair) {
      var key = Math.min(pair[0], pair[1]) * nodes.length + Math.max(pair[0], pair[1]);
      if (linked.has(key)) return;
      linked.add(key);
      addEdge(graph, pair[0], pair[1], null);
    });
    graph.stats = { nodes: nodes.length, edges: graph.edges.length, streets: (geoStreets || []).length, links: linked.size };
    return graph;
  }

  function addEdge(graph, a, b, street) {
    var from = graph.nodes[a], to = graph.nodes[b];
    var index = graph.edges.length;
    graph.edges.push({ a: a, b: b, len: Math.hypot(to.x - from.x, to.y - from.y), street: street });
    graph.adj[a].push({ to: b, edge: index });
    graph.adj[b].push({ to: a, edge: index });
    return index;
  }

  function addToGrid(graph, index) {
    var edge = graph.edges[index], a = graph.nodes[edge.a], b = graph.nodes[edge.b];
    for (var cx = cellOf(Math.min(a.x, b.x)); cx <= cellOf(Math.max(a.x, b.x)); cx += 1) {
      for (var cy = cellOf(Math.min(a.y, b.y)); cy <= cellOf(Math.max(a.y, b.y)); cy += 1) {
        var key = cellKey(cx, cy);
        if (!graph.grid.has(key)) graph.grid.set(key, []);
        graph.grid.get(key).push(index);
      }
    }
  }

  /** המקום הקרוב ביותר לנקודה על רחוב כלשהו, או null כשהוא רחוק מ-MAX_SNAP_M */
  function nearest(graph, point) {
    var p = project(point.lat, point.lng);
    var best = null;
    for (var cx = cellOf(p[0] - MAX_SNAP_M); cx <= cellOf(p[0] + MAX_SNAP_M); cx += 1) {
      for (var cy = cellOf(p[1] - MAX_SNAP_M); cy <= cellOf(p[1] + MAX_SNAP_M); cy += 1) {
        (graph.grid.get(cellKey(cx, cy)) || []).forEach(function (index) {
          var edge = graph.edges[index], a = graph.nodes[edge.a], b = graph.nodes[edge.b];
          var hit = pointSeg(p[0], p[1], a.x, a.y, b.x, b.y);
          if (hit.dist <= MAX_SNAP_M && (!best || hit.dist < best.dist)) best = { edge: index, t: hit.t, x: hit.x, y: hit.y, dist: hit.dist };
        });
      }
    }
    return best;
  }

  /** צומת במקום הקרוב ביותר לנקודה. נשאר בגרף: הוא לא משנה אף מסלול אחר */
  function enter(graph, point) {
    var hit = nearest(graph, point);
    if (!hit) return -1;
    var edge = graph.edges[hit.edge];
    if (hit.t * edge.len < JOIN_M) return edge.a;
    if ((1 - hit.t) * edge.len < JOIN_M) return edge.b;
    var place = invert(hit.x, hit.y);
    var id = graph.nodes.length;
    graph.nodes.push({ lat: place[0], lng: place[1], x: hit.x, y: hit.y, elev: mix(graph.nodes[edge.a].elev, graph.nodes[edge.b].elev, hit.t) });
    graph.adj.push([]);
    [edge.a, edge.b].forEach(function (end) { addToGrid(graph, addEdge(graph, id, end, edge.street)); });
    /* חלקי הקטע נספרים לרחוב כאילו הלכו בקטע עצמו */
    graph.edges[graph.edges.length - 2].part = graph.edges[graph.edges.length - 1].part = edge.part === undefined ? hit.edge : edge.part;
    return id;
  }

  /* ---------- חיפוש דרך ---------- */

  function costOf(graph, index, from, gentle) {
    var edge = graph.edges[index];
    if (!gentle) return edge.len;
    var h1 = graph.nodes[from].elev, h2 = graph.nodes[from === edge.a ? edge.b : edge.a].elev;
    if (h1 === null || h2 === null) return edge.len;
    return edge.len + (h2 > h1 ? ASCENT_WEIGHT * (h2 - h1) : DESCENT_WEIGHT * (h1 - h2));
  }

  function makeHeap() {
    var cost = [], node = [];
    function swap(i, j) {
      var c = cost[i]; cost[i] = cost[j]; cost[j] = c;
      var n = node[i]; node[i] = node[j]; node[j] = n;
    }
    return {
      size: function () { return cost.length; },
      push: function (c, n) {
        var i = cost.push(c) - 1;
        node.push(n);
        while (i > 0 && cost[(i - 1) >> 1] > cost[i]) { swap(i, (i - 1) >> 1); i = (i - 1) >> 1; }
      },
      pop: function () {
        var top = { cost: cost[0], node: node[0] };
        swap(0, cost.length - 1);
        cost.pop(); node.pop();
        for (var i = 0, least; ; i = least) {
          var left = 2 * i + 1;
          least = i;
          if (left < cost.length && cost[left] < cost[least]) least = left;
          if (left + 1 < cost.length && cost[left + 1] < cost[least]) least = left + 1;
          if (least === i) return top;
          swap(i, least);
        }
      }
    };
  }

  /**
   * דייקסטרה מצומת אחד. options: gentle, used (קטעים שכבר הלכו בהם), limit (עלות מרבית), target, street (רק בתוך רחוב אחד).
   * meters הוא האורך האמיתי של הדרך הזולה ביותר.
   */
  function search(graph, source, options) {
    var o = options || {};
    var cost = new Map([[source, 0]]), meters = new Map([[source, 0]]), via = new Map(), done = new Set();
    var heap = makeHeap();
    heap.push(0, source);
    while (heap.size()) {
      var top = heap.pop();
      if (done.has(top.node)) continue;
      if (o.limit && top.cost > o.limit) break;
      done.add(top.node);
      if (top.node === o.target) break;
      var next = graph.adj[top.node];
      for (var i = 0; i < next.length; i += 1) {
        var index = next[i].edge, edge = graph.edges[index];
        if (o.street && !o.street.has(index)) continue;
        var step = costOf(graph, index, top.node, o.gentle);
        if (o.used && o.used.has(edge.part === undefined ? index : edge.part)) step *= REUSE;
        var total = top.cost + step;
        var old = cost.get(next[i].to);
        if (old !== undefined && old <= total) continue;
        cost.set(next[i].to, total);
        meters.set(next[i].to, meters.get(top.node) + edge.len);
        via.set(next[i].to, { node: top.node, edge: index });
        heap.push(total, next[i].to);
      }
    }
    return { cost: cost, meters: meters, via: via, done: done };
  }

  /** רשימת הצעדים [{ from, to, edge }] עד הצומת, לפי תוצאת search */
  function trace(found, node) {
    var steps = [];
    for (var at = found.via.get(node); at; at = found.via.get(at.node)) {
      steps.push({ from: at.node, to: node, edge: at.edge });
      node = at.node;
    }
    return steps.reverse();
  }

  /* ---------- "הרחוב כולו" ---------- */

  /**
   * לכל רחוב: הדרך הארוכה ביותר לאורכו, מקצה לקצה. בשדרה עם שני מסלולים היא עוברת באחד מהם.
   * whole: האם היא מייצגת את כל הרחוב. רחוב שנקטע או מסועף מאוד אי אפשר ללכת ברצף מתחילתו ועד סופו.
   */
  function spines(graph) {
    if (graph.spines) return graph.spines;
    var edgesOf = new Map(), nodesOf = new Map();
    graph.edges.forEach(function (edge, index) {
      if (!edge.street || edge.part !== undefined) return;
      if (!edgesOf.has(edge.street)) { edgesOf.set(edge.street, new Set()); nodesOf.set(edge.street, new Set()); }
      edgesOf.get(edge.street).add(index);
      nodesOf.get(edge.street).add(edge.a).add(edge.b);
    });
    /* חיבור קצר בין שני חלקים של אותו רחוב הוא חלק ממנו */
    graph.edges.forEach(function (edge, index) {
      if (edge.street) return;
      graph.adj[edge.a].forEach(function (next) {
        var street = graph.edges[next.edge].street;
        if (street && nodesOf.has(street) && nodesOf.get(street).has(edge.a) && nodesOf.get(street).has(edge.b)) edgesOf.get(street).add(index);
      });
    });
    graph.spines = new Map();
    edgesOf.forEach(function (own, street) {
      var left = new Set(nodesOf.get(street));
      var best = null, total = 0;
      function farthest(found) {
        var far = null;
        found.cost.forEach(function (cost, node) { if (!far || cost > far.cost) far = { node: node, cost: cost }; });
        return far;
      }
      own.forEach(function (index) { total += graph.edges[index].len; });
      while (left.size) {
        var start = left.values().next().value;
        var first = search(graph, start, { street: own });
        first.cost.forEach(function (cost, node) { left.delete(node); });
        var a = farthest(first).node;
        var found = search(graph, a, { street: own });
        var end = farthest(found);
        if (!best || end.cost > best.len) best = { len: end.cost, a: a, b: end.node, steps: trace(found, end.node) };
      }
      best.id = street;
      best.length = Math.max(best.len, single(graph, own, total));
      best.whole = best.len >= SPINE_SHARE * best.length;
      graph.spines.set(street, best);
    });
    return graph.spines;
  }

  /** אורך הרחוב כשמסלולים מקבילים נספרים פעם אחת */
  function single(graph, own, total) {
    var list = Array.from(own).map(function (index) {
      var edge = graph.edges[index], a = graph.nodes[edge.a], b = graph.nodes[edge.b];
      return { a: edge.a, b: edge.b, x: a.x, y: a.y, len: edge.len, ux: (b.x - a.x) / (edge.len || 1), uy: (b.y - a.y) / (edge.len || 1) };
    });
    return list.reduce(function (sum, one) {
      var mx = one.x + one.ux * one.len / 2, my = one.y + one.uy * one.len / 2;
      var twin = list.some(function (other) {
        if (other === one || other.a === one.a || other.a === one.b || other.b === one.a || other.b === one.b) return false;
        if (Math.abs(one.ux * other.ux + one.uy * other.uy) < 0.9) return false;
        var dx = mx - other.x, dy = my - other.y, along = dx * other.ux + dy * other.uy;
        return along > 0 && along < other.len && Math.abs(dx * other.uy - dy * other.ux) < 30;
      });
      return sum - (twin ? one.len / 2 : 0);
    }, total);
  }

  /* ---------- תיאור המסלול ---------- */

  /** עלייה וירידה לאורך רשימת גבהים, בלי תנודות קטנות */
  function climb(profile) {
    var gain = 0, loss = 0, level = null;
    profile.forEach(function (point) {
      if (level === null) level = point[1];
      var change = point[1] - level;
      if (Math.abs(change) < CLIMB_STEP_M) return;
      if (change > 0) gain += change; else loss -= change;
      level = point[1];
    });
    return { gain: gain, loss: loss };
  }

  /**
   * points: הקו לציור. profile: [[מטרים מההתחלה, גובה]]. streets: לפי סדר ההליכה,
   * ולכל אחד meters (כמה הולכים בו), length (כמה הוא נמשך), whole ו-at (אמצע ההליכה בו).
   */
  function describe(graph, start, steps, extra) {
    var all = spines(graph);
    var first = graph.nodes[start];
    var points = [[first.lat, first.lng]];
    var profile = first.elev === null ? [] : [[0, first.elev]];
    var known = first.elev !== null;
    var meters = 0, repeated = 0;
    var walked = new Set(), streets = new Map();
    steps.forEach(function (step) {
      var edge = graph.edges[step.edge], to = graph.nodes[step.to];
      var index = edge.part === undefined ? step.edge : edge.part;
      meters += edge.len;
      points.push([to.lat, to.lng]);
      if (to.elev === null) known = false; else profile.push([meters, to.elev]);
      if (!edge.street) return;
      if (!streets.has(edge.street)) streets.set(edge.street, { id: edge.street, covered: 0, path: [] });
      var row = streets.get(edge.street);
      row.path.push([to.lat, to.lng]);
      if (walked.has(index) && edge.part === undefined) repeated += edge.len;
      else row.covered += edge.len;
      walked.add(index);
    });
    var rows = Array.from(streets.values()).map(function (row) {
      var spine = all.get(row.id);
      return { id: row.id, at: row.path[row.path.length >> 1], meters: Math.round(row.covered), length: Math.round(spine.whole ? spine.len : spine.length), whole: spine.whole && row.covered >= WHOLE * spine.len };
    });
    var list = rows.filter(function (row) { return row.whole || row.meters >= TINY_M; });
    var wholeMeters = list.reduce(function (sum, row) { return sum + (row.whole ? row.meters : 0); }, 0);
    var hills = climb(profile);
    return Object.assign({
      points: points, profile: profile, streets: list.length ? list : rows, meters: Math.round(meters),
      gain: Math.round(hills.gain), loss: Math.round(hills.loss), elevKnown: known,
      minutes: Math.max(1, Math.round(meters / 1000 / WALK_KMH * 60 + hills.gain / CLIMB_M_PER_MIN)),
      wholeMeters: Math.round(wholeMeters), repeated: Math.round(repeated)
    }, extra);
  }

  /** הדרך הקצרה ביותר בין שתי נקודות { lat, lng }, או הנוחה ביותר כש-mode הוא "gentle" */
  function route(graph, from, to, mode) {
    if (!graph || !from || !to) return null;
    var a = enter(graph, from), b = enter(graph, to);
    if (a < 0 || b < 0) return null;
    var found = search(graph, a, { gentle: mode === "gentle", target: b });
    return found.cost.has(b) ? describe(graph, a, trace(found, b)) : null;
  }

  /* ---------- סיבוב או מסלול באורך מבוקש ---------- */

  /**
   * options: from, to (בלעדיו זה סיבוב שחוזר להתחלה), meters (האורך המבוקש, תקרה), gentle,
   * seen(id) (רחוב שכבר ביקרו בו שווה פחות), avoid(id) (רחוב שלא להציע),
   * first (רחוב שפותחים בו ועוברים אותו מקצה לקצה; ההתחלה היא הקצה שלו שקרוב ל-from),
   * budget (כמה מילישניות לחפש; אחריהן מסתפקים בטוב ביותר שנמצא).
   *
   * בונים בצעדים: מכל מקום הולכים לרחוב השלם שנותן הכי הרבה ביחס לדרך אליו, כל עוד נשאר
   * מספיק אורך כדי להגיע ליעד. מנסים כמה איזונים ובוחרים את הטוב ביותר.
   */
  function plan(graph, options) {
    var o = options;
    var lead = o.first ? opening(graph, o.first, o.from) : null;
    if (o.first && !lead) return null;
    var start = lead ? lead[0].from : enter(graph, o.from), end = o.to ? enter(graph, o.to) : start;
    if (start < 0 || end < 0) return null;
    var home = search(graph, end, { limit: o.meters * 1.05 });
    if (!home.cost.has(start)) return null;
    var pool = [];
    spines(graph).forEach(function (spine) {
      if (spine.id === o.first || !spine.whole || spine.len < MIN_STREET_M || spine.len > o.meters * 0.8 || (o.avoid && o.avoid(spine.id))) return;
      if (home.cost.has(spine.a) && home.cost.has(spine.b)) pool.push(spine);
    });
    var best = null, began = Date.now();
    [[1.3, 1], [2, 1], [0.8, 1], [1.3, 0.6], [2.6, 1.4], [1, 1.5]].forEach(function (balance) {
      if (best && o.budget && Date.now() - began > o.budget) return;
      var steps = build(graph, start, end, home, pool, o, balance, lead);
      if (!steps) return;
      var trip = describe(graph, start, steps);
      var size = Math.max(trip.meters, 1);
      var fresh = trip.streets.reduce(function (sum, row) { return sum + (row.whole && !(o.seen && o.seen(row.id)) ? row.meters : 0); }, 0);
      trip.score = trip.wholeMeters / size + 0.5 * fresh / size - trip.repeated / size -
        (o.to ? 0 : 1.2 * Math.abs(o.meters - size) / o.meters) - (o.gentle ? 6 : 1) * trip.gain / size;
      if (!best || trip.score > best.score) best = trip;
    });
    return best;
  }

  function flip(steps) { return steps.slice().reverse().map(function (step) { return { from: step.to, to: step.from, edge: step.edge }; }); }

  /** הרחוב כולו, מהקצה שקרוב לנקודה ועד הקצה השני */
  function opening(graph, id, point) {
    var spine = spines(graph).get(id);
    if (!spine || !spine.steps.length) return null;
    var at = project(point.lat, point.lng);
    function away(index) {
      var place = project(graph.nodes[index].lat, graph.nodes[index].lng);
      return Math.hypot(place[0] - at[0], place[1] - at[1]);
    }
    return away(spine.a) <= away(spine.b) ? spine.steps : flip(spine.steps);
  }

  function build(graph, start, end, home, pool, o, balance, lead) {
    var here = start, total = 0, steps = [], used = new Set(), taken = new Set();
    function walk(list) {
      list.forEach(function (step) {
        var edge = graph.edges[step.edge];
        steps.push(step);
        used.add(edge.part === undefined ? step.edge : edge.part);
        total += edge.len;
        here = step.to;
      });
    }
    if (lead) {
      walk(lead);
      if (!home.cost.has(here) || total + home.meters.get(here) > o.meters) return null;
    }
    for (;;) {
      var found = search(graph, here, { gentle: o.gentle, used: used, limit: Math.max(400, o.meters * 0.2) * (o.gentle ? 2 : 1) });
      var best = null;
      pool.forEach(function (spine) {
        if (taken.has(spine.id)) return;
        [[spine.a, spine.b], [spine.b, spine.a]].forEach(function (way, turn) {
          if (!found.done.has(way[0])) return;
          var reach = found.meters.get(way[0]);
          if (total + reach + spine.len + home.meters.get(way[1]) > o.meters) return;
          var again = 0, cost = 0;
          spine.steps.forEach(function (step) {
            if (used.has(step.edge)) again += graph.edges[step.edge].len;
            cost += costOf(graph, step.edge, turn ? step.to : step.from, o.gentle);
          });
          var value = (spine.len - 2 * again) * (o.seen && o.seen(spine.id) ? 0.35 : 1);
          var score = value / (balance[0] * found.cost.get(way[0]) + balance[1] * cost + 60);
          if (value > 0 && (!best || score > best.score)) best = { spine: spine, turn: turn, entry: way[0], score: score };
        });
      });
      if (!best) break;
      taken.add(best.spine.id);
      walk(trace(found, best.entry));
      walk(best.turn ? flip(best.spine.steps) : best.spine.steps);
    }
    if (here !== end) {
      var back = search(graph, here, { gentle: o.gentle, used: used, target: end });
      if (!back.cost.has(end)) return null;
      var path = trace(back, end);
      /* הדרך הנוחה חזרה עלולה להיות ארוכה בהרבה. אם היא חורגת, חוזרים בקצרה */
      var size = path.reduce(function (sum, step) { return sum + graph.edges[step.edge].len; }, 0);
      if (total + size > o.meters * 1.1) path = trace(search(graph, here, { target: end }), end);
      walk(path);
    }
    return steps.length ? steps : null;
  }

  return { buildGraph: buildGraph, route: route, plan: plan, spines: spines, nearest: nearest, SNAP_M: SNAP_M, MAX_SNAP_M: MAX_SNAP_M };
});
