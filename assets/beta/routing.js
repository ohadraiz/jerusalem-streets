/* תכנון מסלול הליכה על רשת הרחובות: גרף מקטעים + דייקסטרה עם מחיר גובה.
   מודול טהור (אין DOM/אחסון): מקבל את גיאומטריית הרחובות והגבהים, ובונה גרף שבו
   צמתים הם נקודות הגיאומטריה בתוספת נקודות חיתוך/היטל בצמתי־T ובחציית מקטעים.
   הגרף נבנה על גיאומטריית היומן בלבד: רחובות בודדים שהגיאומטריה שלהם אינה
   פוגשת רחוב אחר עלולים להישאר מנותקים, ו-route יחזיר null עבורם. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.JLMRouting = factory();
})(globalThis, function () {
  "use strict";

  var M_PER_DEG = 111320;
  var LAT0 = 31.78, LNG0 = 35.21;
  var KX = Math.cos(LAT0 * Math.PI / 180) * M_PER_DEG;
  var SNAP_M = 15;      // מרחק מרבי לחיבור נקודת־קצה למקטע סמוך
  var CELL_M = 60;      // גודל תא ברשת המרחבית
  var MAX_SNAP_M = 250; // מרחק מרבי מנקודת בחירה לרשת הרחובות
  var ASCENT_WEIGHT = 12;  // במצב "פחות עליות": מטר עלייה ≈ 12 מטר שטוח
  var DESCENT_WEIGHT = 2;  // ומטר ירידה ≈ 2 מטר שטוח
  var WALK_KMH = 4.5;

  function project(lat, lng) { return [(lng - LNG0) * KX, (lat - LAT0) * M_PER_DEG]; }
  function invert(x, y) { return [LAT0 + y / M_PER_DEG, LNG0 + x / KX]; }

  function pointSeg(px, py, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay;
    var len2 = dx * dx + dy * dy;
    var t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    var qx = ax + t * dx, qy = ay + t * dy;
    return { t: t, x: qx, y: qy, dist: Math.hypot(px - qx, py - qy) };
  }

  function elevAt(elevById, streetId, lineIdx, ptIdx) {
    if (!elevById) return null;
    var lines = elevById[streetId];
    if (!lines || !lines[lineIdx]) return null;
    var v = lines[lineIdx][ptIdx];
    return typeof v === "number" && isFinite(v) ? v : null;
  }

  function mixElev(a, b, t) {
    if (a === null || b === null) return a === null ? b : a;
    return a + (b - a) * t;
  }

  /**
   * geoStreets: [{ id, paths }]   elevById: { id: [[גובה לכל נקודה], ...] } או null
   * מחזיר גרף { nodes, edges, adj, segs (מקטעים סופיים לאיתור הקרוב), stats }
   */
  function buildGraph(geoStreets, elevById) {
    var nodes = []; // {lat,lng,x,y,elev}
    var segs = [];  // מקטעים מקוריים {a,b,streetId}
    var originalNodes = []; // לכל מקטע: [nodeA, nodeB] (כבר ב-nodes)

    function pushNode(lat, lng, elev) {
      var p = project(lat, lng);
      nodes.push({ lat: lat, lng: lng, x: p[0], y: p[1], elev: elev });
      return nodes.length - 1;
    }

    var lineEndpoints = new Set(); // קצוות קווים בלבד מותרים בהצמדת־T
    (geoStreets || []).forEach(function (street) {
      (street.paths || []).forEach(function (line, li) {
        var prev = -1;
        var first = -1;
        line.forEach(function (pt, pi) {
          var id = pushNode(pt[0], pt[1], elevAt(elevById, street.id, li, pi));
          if (first < 0) first = id;
          if (prev >= 0) segs.push({ a: prev, b: id, streetId: street.id });
          prev = id;
        });
        if (first >= 0) { lineEndpoints.add(first); lineEndpoints.add(prev); }
        void originalNodes;
      });
    });

    /* נקודות־הכנסה לכל מקטע מקורי, לפי פרמטר t לאורכו */
    var inserts = segs.map(function () { return []; });
    function insertOnSegment(segIdx, t) {
      var seg = segs[segIdx];
      var a = nodes[seg.a], b = nodes[seg.b];
      var segLen = Math.hypot(b.x - a.x, b.y - a.y);
      for (var i = 0; i < inserts[segIdx].length; i++) {
        if (Math.abs(inserts[segIdx][i].t - t) * segLen < 0.1) return inserts[segIdx][i].node;
      }
      var x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
      var ll = invert(x, y);
      var node = nodes.length;
      nodes.push({ lat: ll[0], lng: ll[1], x: x, y: y, elev: mixElev(a.elev, b.elev, t) });
      inserts[segIdx].push({ t: t, node: node });
      return node;
    }

    /* רשת מרחבית על המקטעים המקוריים */
    var grid = new Map();
    function cellKey(cx, cy) { return cx + ":" + cy; }
    segs.forEach(function (seg, idx) {
      var a = nodes[seg.a], b = nodes[seg.b];
      var minx = Math.floor((Math.min(a.x, b.x) - SNAP_M) / CELL_M), maxx = Math.floor((Math.max(a.x, b.x) + SNAP_M) / CELL_M);
      var miny = Math.floor((Math.min(a.y, b.y) - SNAP_M) / CELL_M), maxy = Math.floor((Math.max(a.y, b.y) + SNAP_M) / CELL_M);
      for (var cx = minx; cx <= maxx; cx++) for (var cy = miny; cy <= maxy; cy++) {
        var k = cellKey(cx, cy);
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(idx);
      }
    });

    var snapEdges = []; // {a,b,streetId} — חיבורי קצה־למקטע שאינם חלק מאף קו
    var snapSeen = new Set();
    function addSnapEdge(a, b, streetId) {
      if (a === b) return;
      var key = Math.min(a, b) + ":" + Math.max(a, b);
      if (snapSeen.has(key)) return;
      snapSeen.add(key);
      snapEdges.push({ a: a, b: b, streetId: streetId, snap: true });
    }
    function connectEndpointToSeg(endpointNode, segIdx) {
      var seg = segs[segIdx];
      var p = nodes[endpointNode], a = nodes[seg.a], b = nodes[seg.b];
      var hit = pointSeg(p.x, p.y, a.x, a.y, b.x, b.y);
      if (hit.dist > SNAP_M) return;
      var target = hit.t <= 0 ? seg.a : hit.t >= 1 ? seg.b : insertOnSegment(segIdx, hit.t);
      addSnapEdge(endpointNode, target, seg.streetId);
    }

    var seenStamp = new Int32Array(segs.length).fill(-1);
    segs.forEach(function (s1, i) {
      var a = nodes[s1.a], b = nodes[s1.b];
      var minx = Math.floor((Math.min(a.x, b.x) - SNAP_M) / CELL_M), maxx = Math.floor((Math.max(a.x, b.x) + SNAP_M) / CELL_M);
      var miny = Math.floor((Math.min(a.y, b.y) - SNAP_M) / CELL_M), maxy = Math.floor((Math.max(a.y, b.y) + SNAP_M) / CELL_M);
      for (var cx = minx; cx <= maxx; cx++) for (var cy = miny; cy <= maxy; cy++) {
        var bucket = grid.get(cellKey(cx, cy));
        if (!bucket) continue;
        for (var bi = 0; bi < bucket.length; bi++) {
          var j = bucket[bi];
          if (j <= i || seenStamp[j] === i) continue;
          seenStamp[j] = i;
          var s2 = segs[j];
          if (s1.a === s2.a || s1.a === s2.b || s1.b === s2.a || s1.b === s2.b) continue;
          var c = nodes[s2.a], d = nodes[s2.b];
          /* חיתוך אמיתי בין מקטעים */
          var rX = b.x - a.x, rY = b.y - a.y, sX = d.x - c.x, sY = d.y - c.y;
          var denom = rX * sY - rY * sX;
          if (Math.abs(denom) > 1e-12) {
            var t = ((c.x - a.x) * sY - (c.y - a.y) * sX) / denom;
            var u = ((c.x - a.x) * rY - (c.y - a.y) * rX) / denom;
            if (t > 0.0001 && t < 0.9999 && u > 0.0001 && u < 0.9999) {
              insertOnSegment(i, t);
              insertOnSegment(j, u);
              continue;
            }
          }
          /* צמתי־T: רק קצה־קו של כל מקטע אל המקטע האחר.
             הצמדת נקודות פנימיות הייתה מחברת גם רחובות מקבילים סמוכים בקיצורי דרך שקריים. */
          if (lineEndpoints.has(s1.a)) connectEndpointToSeg(s1.a, j);
          if (lineEndpoints.has(s1.b)) connectEndpointToSeg(s1.b, j);
          if (lineEndpoints.has(s2.a)) connectEndpointToSeg(s2.a, i);
          if (lineEndpoints.has(s2.b)) connectEndpointToSeg(s2.b, i);
        }
      }
    });

    /* מקטעים סופיים: פיצול המקוריים בנקודות־ההכנסה */
    var edges = [];   // {a,b,len,streetId,snap}
    var finalSegs = []; // {a,b,streetId} לאיתור הקרוב
    function addEdge(a, b, streetId, snap) {
      if (a === b) return;
      var na = nodes[a], nb = nodes[b];
      edges.push({ a: a, b: b, len: Math.hypot(nb.x - na.x, nb.y - na.y), streetId: streetId, snap: !!snap });
    }
    segs.forEach(function (seg, idx) {
      var chain = [{ t: 0, node: seg.a }]
        .concat(inserts[idx].slice().sort(function (p, q) { return p.t - q.t; }))
        .concat([{ t: 1, node: seg.b }]);
      for (var k = 1; k < chain.length; k++) {
        addEdge(chain[k - 1].node, chain[k].node, seg.streetId, false);
        finalSegs.push({ a: chain[k - 1].node, b: chain[k].node, streetId: seg.streetId });
      }
    });
    snapEdges.forEach(function (e) {
      var before = edges.length;
      addEdge(e.a, e.b, e.streetId, true);
      if (edges.length > before) finalSegs.push({ a: e.a, b: e.b, streetId: e.streetId });
    });

    var adj = nodes.map(function () { return []; });
    edges.forEach(function (e, idx) {
      adj[e.a].push({ to: e.b, edge: idx });
      adj[e.b].push({ to: e.a, edge: idx });
    });

    /* רשת מרחבית על המקטעים הסופיים, לאיתור נקודת בחירה */
    var snapGrid = new Map();
    finalSegs.forEach(function (seg, idx) {
      var a = nodes[seg.a], b = nodes[seg.b];
      var minx = Math.floor(Math.min(a.x, b.x) / CELL_M), maxx = Math.floor(Math.max(a.x, b.x) / CELL_M);
      var miny = Math.floor(Math.min(a.y, b.y) / CELL_M), maxy = Math.floor(Math.max(a.y, b.y) / CELL_M);
      for (var cx = minx; cx <= maxx; cx++) for (var cy = miny; cy <= maxy; cy++) {
        var k = cx + ":" + cy;
        if (!snapGrid.has(k)) snapGrid.set(k, []);
        snapGrid.get(k).push(idx);
      }
    });

    return {
      nodes: nodes, edges: edges, adj: adj, segs: finalSegs, snapGrid: snapGrid,
      stats: { nodes: nodes.length, edges: edges.length, streets: (geoStreets || []).length, snapEdges: snapEdges.length }
    };
  }

  function nearestSeg(graph, lat, lng) {
    var p = project(lat, lng);
    var reach = Math.ceil(MAX_SNAP_M / CELL_M) + 1;
    var cx = Math.floor(p[0] / CELL_M), cy = Math.floor(p[1] / CELL_M);
    var best = null;
    for (var ix = cx - reach; ix <= cx + reach; ix++) for (var iy = cy - reach; iy <= cy + reach; iy++) {
      var bucket = graph.snapGrid.get(ix + ":" + iy);
      if (!bucket) continue;
      for (var bi = 0; bi < bucket.length; bi++) {
        var seg = graph.segs[bucket[bi]];
        var a = graph.nodes[seg.a], b = graph.nodes[seg.b];
        var hit = pointSeg(p[0], p[1], a.x, a.y, b.x, b.y);
        if (!best || hit.dist < best.dist) {
          var ll = invert(hit.x, hit.y);
          best = {
            seg: seg, t: hit.t, dist: hit.dist, lat: ll[0], lng: ll[1],
            elev: mixElev(a.elev, b.elev, hit.t),
            lenA: Math.hypot(hit.x - a.x, hit.y - a.y),
            lenB: Math.hypot(hit.x - b.x, hit.y - b.y)
          };
        }
      }
    }
    return best;
  }

  function edgeCost(len, elevFrom, elevTo, mode) {
    if (mode !== "gentle" || elevFrom === null || elevTo === null) return len;
    var d = elevTo - elevFrom;
    return len + (d > 0 ? ASCENT_WEIGHT * d : -DESCENT_WEIGHT * d);
  }

  function gainLossOf(elevFrom, elevTo, acc) {
    if (elevFrom === null || elevTo === null) { acc.elevKnown = false; return; }
    var d = elevTo - elevFrom;
    if (d > 0) acc.gain += d; else acc.loss -= d;
  }

  /* ערימת מינימום פשוטה לדייקסטרה */
  function makeHeap() {
    var cost = [], node = [];
    return {
      push: function (c, n) {
        cost.push(c); node.push(n);
        var i = cost.length - 1;
        while (i > 0) {
          var parent = (i - 1) >> 1;
          if (cost[parent] <= cost[i]) break;
          var tc = cost[parent]; cost[parent] = cost[i]; cost[i] = tc;
          var tn = node[parent]; node[parent] = node[i]; node[i] = tn;
          i = parent;
        }
      },
      pop: function () {
        var topC = cost[0], topN = node[0];
        var lastC = cost.pop(), lastN = node.pop();
        if (cost.length) {
          cost[0] = lastC; node[0] = lastN;
          var i = 0;
          for (;;) {
            var l = 2 * i + 1, r = l + 1, m = i;
            if (l < cost.length && cost[l] < cost[m]) m = l;
            if (r < cost.length && cost[r] < cost[m]) m = r;
            if (m === i) break;
            var tc = cost[m]; cost[m] = cost[i]; cost[i] = tc;
            var tn = node[m]; node[m] = node[i]; node[i] = tn;
            i = m;
          }
        }
        return { cost: topC, node: topN };
      },
      size: function () { return cost.length; }
    };
  }

  /**
   * מסלול בין שתי נקודות. mode: "short" (ברירת מחדל) או "gentle".
   * מחזיר null כשאחת הנקודות רחוקה מהרשת או שאין חיבור ביניהן.
   */
  function route(graph, from, to, mode) {
    if (!graph || !from || !to) return null;
    var fromSnap = nearestSeg(graph, from.lat, from.lng);
    var toSnap = nearestSeg(graph, to.lat, to.lng);
    if (!fromSnap || !toSnap || fromSnap.dist > MAX_SNAP_M || toSnap.dist > MAX_SNAP_M) return null;
    var nodes = graph.nodes;

    /* שני הקצוות על אותו מקטע סופי: גם ההליכה הישירה לאורך המקטע היא מועמדת */
    var direct = null;
    if (fromSnap.seg === toSnap.seg) {
      var a = nodes[fromSnap.seg.a], b = nodes[toSnap.seg.b];
      var along = Math.abs(fromSnap.lenA - toSnap.lenA);
      var acc = { gain: 0, loss: 0, elevKnown: true };
      gainLossOf(fromSnap.elev, toSnap.elev, acc);
      direct = {
        cost: edgeCost(along, fromSnap.elev, toSnap.elev, mode),
        meters: along, gain: acc.gain, loss: acc.loss, elevKnown: acc.elevKnown,
        points: [[from.lat, from.lng], [fromSnap.lat, fromSnap.lng], [toSnap.lat, toSnap.lng], [to.lat, to.lng]],
        streets: [fromSnap.seg.streetId]
      };
      if (fromSnap.seg.a === toSnap.seg.a && fromSnap.lenA === 0 && toSnap.lenA === 0) return finish(direct);
    }

    var N = nodes.length;
    var dist = new Float64Array(N).fill(Infinity);
    var prevNode = new Int32Array(N).fill(-1);
    var prevEdge = new Int32Array(N).fill(-1);
    var rootInfo = new Map(); // node -> {len,elevFrom} של ההתחלה הווירטואלית
    var heap = makeHeap();
    [fromSnap.seg.a, fromSnap.seg.b].forEach(function (nodeIdx, which) {
      var isA = which === 0;
      var partialLen = isA ? fromSnap.lenA : fromSnap.lenB;
      var c = edgeCost(partialLen, fromSnap.elev, nodes[nodeIdx].elev, mode);
      if (c < dist[nodeIdx]) {
        dist[nodeIdx] = c;
        rootInfo.set(nodeIdx, { len: partialLen, elevFrom: fromSnap.elev });
        heap.push(c, nodeIdx);
      }
    });

    var settled = new Set();
    while (heap.size()) {
      var cur = heap.pop();
      var u = cur.node;
      if (settled.has(u)) continue;
      settled.add(u);
      var nbrs = graph.adj[u];
      for (var i = 0; i < nbrs.length; i++) {
        var e = graph.edges[nbrs[i].edge];
        var v = nbrs[i].to;
        var w = edgeCost(e.len, nodes[u].elev, nodes[v].elev, mode);
        if (cur.cost + w < dist[v]) {
          dist[v] = cur.cost + w;
          prevNode[v] = u;
          prevEdge[v] = nbrs[i].edge;
          heap.push(dist[v], v);
        }
      }
    }

    /* בחירת קצה היעד הזול ביותר */
    var best = null;
    [toSnap.seg.a, toSnap.seg.b].forEach(function (nodeIdx, which) {
      var partialLen = which === 0 ? toSnap.lenA : toSnap.lenB;
      var c = edgeCost(partialLen, nodes[nodeIdx].elev, toSnap.elev, mode);
      var total = dist[nodeIdx] + c;
      if (!isFinite(total)) return;
      if (!best || total < best.cost) best = { cost: total, endNode: nodeIdx, partialLen: partialLen };
    });
    if (!best) return direct ? finish(direct) : null;

    /* שחזור מהיעד עד קצה ההתחלה */
    var chainNodes = [], chainEdges = [];
    var cursor = best.endNode;
    while (cursor >= 0 && prevNode[cursor] >= 0) {
      chainNodes.push(cursor);
      chainEdges.push(prevEdge[cursor]);
      cursor = prevNode[cursor];
    }
    if (cursor < 0 || !rootInfo.has(cursor)) return direct ? finish(direct) : null;
    chainNodes.push(cursor);
    chainNodes.reverse();
    chainEdges.reverse();

    var acc2 = { gain: 0, loss: 0, elevKnown: true };
    var rootPart = rootInfo.get(chainNodes[0]);
    var meters = rootPart.len + best.partialLen;
    gainLossOf(rootPart.elevFrom, nodes[chainNodes[0]].elev, acc2);
    var streets = [fromSnap.seg.streetId];
    var points = [[from.lat, from.lng], [fromSnap.lat, fromSnap.lng]];
    chainEdges.forEach(function (edgeIdx, i) {
      var e = graph.edges[edgeIdx];
      meters += e.len;
      var uNode = chainNodes[i], vNode = chainNodes[i + 1];
      if (e.a === uNode) gainLossOf(nodes[uNode].elev, nodes[vNode].elev, acc2);
      else gainLossOf(nodes[vNode].elev, nodes[uNode].elev, acc2);
      if (!e.snap && streets[streets.length - 1] !== e.streetId) streets.push(e.streetId);
      points.push([nodes[vNode].lat, nodes[vNode].lng]);
    });
    gainLossOf(nodes[best.endNode].elev, toSnap.elev, acc2);
    if (streets[streets.length - 1] !== toSnap.seg.streetId) streets.push(toSnap.seg.streetId);
    /* הסרת כפילויות לא־עוקבות תוך שמירת סדר ההליכה */
    var seen = new Set(), orderedStreets = [];
    streets.forEach(function (id) { if (!seen.has(id)) { seen.add(id); orderedStreets.push(id); } });
    points.push([toSnap.lat, toSnap.lng], [to.lat, to.lng]);

    var viaGraph = {
      cost: best.cost, meters: meters, gain: acc2.gain, loss: acc2.loss, elevKnown: acc2.elevKnown,
      points: points, streets: orderedStreets
    };
    if (direct && direct.cost <= best.cost) return finish(direct);
    return finish(viaGraph);

    function finish(r) {
      r.points = r.points.filter(function (p, i, all) {
        return i === 0 || p[0] !== all[i - 1][0] || p[1] !== all[i - 1][1];
      });
      r.minutes = Math.round((r.meters / 1000 / WALK_KMH) * 60);
      r.gain = Math.round(r.gain);
      r.loss = Math.round(r.loss);
      r.meters = Math.round(r.meters);
      r.snappedFromM = Math.round(fromSnap.dist);
      r.snappedToM = Math.round(toSnap.dist);
      return r;
    }
  }

  return {
    buildGraph: buildGraph,
    route: route,
    nearestSeg: nearestSeg,
    SNAP_M: SNAP_M,
    MAX_SNAP_M: MAX_SNAP_M,
    ASCENT_WEIGHT: ASCENT_WEIGHT,
    DESCENT_WEIGHT: DESCENT_WEIGHT
  };
});
