// `lakar_support.dart` (spec-flutter-codegen): small helpers closing the CSS ↔ Flutter semantic gaps. The file is built
// per section and holds only the sections the export uses. Matrices are built by hand (without the deprecated
// `Matrix4.translate/scale`).
// - gradient: CSS linear angle (gradient line length |w·sinθ| + |h·cosθ|), elliptical radial `r% r% at cx cy`, conic `from`.
// - pinned: `LakarPinned`, v14 resize constraints (start/end/center/stretch/scale) relative to the parent size in the design.
// - scroll: `LakarScroll`, scrolling frame (`scrollY`) = SingleChildScrollView with the same initial offset as the canvas.
// - grid: `LakarGrid`, v4 grid layout (px/fr/auto/minmax tracks, gap, start/end/span placement + row auto-placement,
//   align-items, justify-content) following the CSS track algorithm order: base size → maximize → fr → stretch auto.

export const SUPPORT_FILE = 'lakar_support.dart';

export type SupportSection = 'gradient' | 'oval' | 'pinned' | 'scroll' | 'grid';
const ORDER: readonly SupportSection[] = ['gradient', 'oval', 'pinned', 'scroll', 'grid'];

const GRADIENT = `Matrix4 _affine(double a, double b, double c, double d, double tx, double ty) =>
    Matrix4(a, b, 0, 0, c, d, 0, 0, 0, 0, 1, 0, tx, ty, 0, 1);

/// CSS \`linear-gradient(<deg>)\`: use with begin: Alignment.bottomCenter, end: Alignment.topCenter.
class LakarLinearAngle extends GradientTransform {
  const LakarLinearAngle(this.degrees);

  final double degrees;

  @override
  Matrix4? transform(Rect bounds, {TextDirection? textDirection}) {
    if (bounds.height == 0) return null;
    final r = degrees * math.pi / 180;
    final s = math.sin(r), c = math.cos(r);
    final k = ((bounds.width * s).abs() + (bounds.height * c).abs()) / bounds.height;
    final a = c, b = s, cc = -s * k, d = c * k;
    final o = bounds.center;
    return _affine(a, b, cc, d, o.dx - (a * o.dx + cc * o.dy), o.dy - (b * o.dx + d * o.dy));
  }
}

/// CSS \`radial-gradient(r% r% at cx cy)\`: use with center: Alignment.center, radius: 0.5.
class LakarRadialEllipse extends GradientTransform {
  const LakarRadialEllipse(this.cx, this.cy, this.r);

  final double cx, cy, r;

  @override
  Matrix4? transform(Rect bounds, {TextDirection? textDirection}) {
    final base = 0.5 * bounds.shortestSide;
    if (base == 0) return null;
    final sx = r * bounds.width / base, sy = r * bounds.height / base;
    final o = bounds.center;
    final px = bounds.left + cx * bounds.width, py = bounds.top + cy * bounds.height;
    return _affine(sx, 0, 0, sy, px - sx * o.dx, py - sy * o.dy);
  }
}

/// CSS \`conic-gradient(from <deg> at cx cy)\`: use with SweepGradient(center: Alignment.center).
class LakarConicFrom extends GradientTransform {
  const LakarConicFrom(this.degrees, this.cx, this.cy);

  final double degrees, cx, cy;

  @override
  Matrix4? transform(Rect bounds, {TextDirection? textDirection}) {
    final r = (degrees - 90) * math.pi / 180;
    final s = math.sin(r), c = math.cos(r);
    final o = bounds.center;
    final px = bounds.left + cx * bounds.width, py = bounds.top + cy * bounds.height;
    return _affine(c, s, -s, c, px - (c * o.dx - s * o.dy), py - (s * o.dx + c * o.dy));
  }
}
`;

const PINNED = `/// Resize constraint of one axis (Lakar v14).
enum LakarPin { start, end, center, stretch, scale }

/// Absolute child that follows its parent like the Lakar canvas does when the parent is resized.
/// [design] is the child box and [parent] the parent size at design time.
class LakarPinned extends StatelessWidget {
  const LakarPinned({
    super.key,
    required this.design,
    required this.parent,
    this.h = LakarPin.start,
    this.v = LakarPin.start,
    required this.child,
  });

  final Rect design;
  final Size parent;
  final LakarPin h, v;
  final Widget child;

  static (double, double) _axis(LakarPin pin, double at, double size, double from, double to) {
    final delta = to - from;
    switch (pin) {
      case LakarPin.start:
        return (at, size);
      case LakarPin.end:
        return (at + delta, size);
      case LakarPin.center:
        return (at + delta / 2, size);
      case LakarPin.stretch:
        return (at, math.max(0, size + delta));
      case LakarPin.scale:
        final k = from == 0 ? 1.0 : to / from;
        return (at * k, size * k);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Positioned.fill(
      child: LayoutBuilder(
        builder: (context, box) {
          final (x, w) = _axis(h, design.left, design.width, parent.width, box.maxWidth);
          final (y, hh) = _axis(v, design.top, design.height, parent.height, box.maxHeight);
          return Stack(
            clipBehavior: Clip.none,
            children: [Positioned(left: x, top: y, width: w, height: hh, child: child)],
          );
        },
      ),
    );
  }
}
`;

const SCROLL = `/// Scrollable frame that opens at the same offset as the Lakar canvas (\`scrollY\`).
class LakarScroll extends StatefulWidget {
  const LakarScroll({super.key, required this.offset, required this.child});

  final double offset;
  final Widget child;

  @override
  State<LakarScroll> createState() => _LakarScrollState();
}

class _LakarScrollState extends State<LakarScroll> {
  late final ScrollController _controller = ScrollController(initialScrollOffset: widget.offset);

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => SingleChildScrollView(controller: _controller, child: widget.child);
}
`;

const GRID = `enum _TrackKind { px, fr, auto, minmax }

/// One CSS grid track: px, fr, auto or minmax(min, max).
class LakarTrack {
  const LakarTrack.px(double this.value) : kind = _TrackKind.px, min = null, max = null;
  const LakarTrack.fr(double this.value) : kind = _TrackKind.fr, min = null, max = null;
  const LakarTrack.auto() : kind = _TrackKind.auto, value = null, min = null, max = null;
  const LakarTrack.minmax(LakarTrack this.min, LakarTrack this.max) : kind = _TrackKind.minmax, value = null;

  final _TrackKind kind;
  final double? value;
  final LakarTrack? min, max;

  LakarTrack get _lo => kind == _TrackKind.minmax ? min! : (kind == _TrackKind.fr ? const LakarTrack.auto() : this);
  LakarTrack get _hi => kind == _TrackKind.minmax ? max! : this;
}

/// Grid line placement \`{start, end, span}\` (1-based lines; negative lines count from the end of the explicit grid).
class LakarGridLine {
  const LakarGridLine({this.start, this.end, this.span});

  final int? start, end, span;
}

/// CSS justify-content of the column tracks.
enum LakarGridJustify { normal, start, center, end, spaceBetween }

class _GridData extends ContainerBoxParentData<RenderBox> {
  LakarGridLine? column, row;
  bool stretchWidth = true, stretchHeight = true;
  double alignY = -1;
}

/// Placement and alignment of one grid child (CSS grid-column / grid-row, justify-self / align-self).
class LakarGridItem extends ParentDataWidget<_GridData> {
  const LakarGridItem({
    super.key,
    this.column,
    this.row,
    this.stretchWidth = true,
    this.stretchHeight = true,
    this.alignY = -1,
    required super.child,
  });

  final LakarGridLine? column, row;
  final bool stretchWidth, stretchHeight;

  /// -1 start, 0 center, 1 end (ignored when [stretchHeight]).
  final double alignY;

  @override
  void applyParentData(RenderObject renderObject) {
    final d = renderObject.parentData! as _GridData;
    d
      ..column = column
      ..row = row
      ..stretchWidth = stretchWidth
      ..stretchHeight = stretchHeight
      ..alignY = alignY;
    renderObject.parent?.markNeedsLayout();
  }

  @override
  Type get debugTypicalAncestorWidgetClass => LakarGrid;
}

/// CSS grid container (Lakar \`layout: 'grid'\`).
class LakarGrid extends MultiChildRenderObjectWidget {
  const LakarGrid({
    super.key,
    required this.columns,
    this.rows = const <LakarTrack>[],
    this.columnGap = 0,
    this.rowGap = 0,
    this.justify = LakarGridJustify.normal,
    super.children,
  });

  final List<LakarTrack> columns, rows;
  final double columnGap, rowGap;
  final LakarGridJustify justify;

  @override
  RenderObject createRenderObject(BuildContext context) => _RenderLakarGrid(this);

  @override
  void updateRenderObject(BuildContext context, covariant _RenderLakarGrid renderObject) {
    renderObject.config = this;
  }
}

class _Cell {
  _Cell(this.box, this.col, this.colSpan, this.row, this.rowSpan);
  final RenderBox box;
  final int col, colSpan, row, rowSpan;
}

class _RenderLakarGrid extends RenderBox
    with ContainerRenderObjectMixin<RenderBox, _GridData>, RenderBoxContainerDefaultsMixin<RenderBox, _GridData> {
  _RenderLakarGrid(this._config);

  LakarGrid _config;
  set config(LakarGrid value) {
    _config = value;
    markNeedsLayout();
  }

  @override
  void setupParentData(RenderBox child) {
    if (child.parentData is! _GridData) child.parentData = _GridData();
  }

  static (int, int)? _resolve(LakarGridLine? l, int explicit) {
    if (l == null) return null;
    int idx(int line) => line > 0 ? line - 1 : explicit + 1 + line - 1;
    final s = l.start, e = l.end, span = l.span;
    if (s != null && e != null) {
      final a = idx(s), b = idx(e);
      return a < b ? (a, b - a) : (b, a > b ? a - b : 1);
    }
    if (s != null) return (idx(s), span ?? 1);
    if (e != null) return (math.max(0, idx(e) - (span ?? 1)), span ?? 1);
    return null;
  }

  List<_Cell> _place() {
    final explicitCols = math.max(1, _config.columns.length);
    final explicitRows = _config.rows.length;
    final taken = <int>{};
    var cols = explicitCols;
    bool free(int r, int c, int rs, int cs) {
      for (var i = r; i < r + rs; i++) {
        for (var j = c; j < c + cs; j++) {
          if (taken.contains(i * 1000 + j)) return false;
        }
      }
      return true;
    }

    void take(int r, int c, int rs, int cs) {
      for (var i = r; i < r + rs; i++) {
        for (var j = c; j < c + cs; j++) {
          taken.add(i * 1000 + j);
        }
      }
    }

    final out = <_Cell>[];
    final pending = <(RenderBox, (int, int)?, (int, int)?, int, int)>[];
    var child = firstChild;
    while (child != null) {
      final d = child.parentData! as _GridData;
      final c = _resolve(d.column, explicitCols);
      final r = _resolve(d.row, explicitRows);
      final cs = c?.$2 ?? d.column?.span ?? 1;
      final rs = r?.$2 ?? d.row?.span ?? 1;
      if (c != null && r != null) {
        take(r.$1, c.$1, rs, cs);
        cols = math.max(cols, c.$1 + cs);
        out.add(_Cell(child, c.$1, cs, r.$1, rs));
      } else {
        pending.add((child, c, r, cs, rs));
      }
      child = d.nextSibling;
    }
    var cursorR = 0, cursorC = 0;
    for (final (box, c, r, cs, rs) in pending) {
      cols = math.max(cols, cs);
      if (r != null) {
        var col = 0;
        while (!free(r.$1, col, rs, cs)) {
          col++;
        }
        take(r.$1, col, rs, cs);
        cols = math.max(cols, col + cs);
        out.add(_Cell(box, col, cs, r.$1, rs));
      } else if (c != null) {
        var row = 0;
        while (!free(row, c.$1, rs, cs)) {
          row++;
        }
        take(row, c.$1, rs, cs);
        cols = math.max(cols, c.$1 + cs);
        out.add(_Cell(box, c.$1, cs, row, rs));
      } else {
        while (true) {
          if (cursorC + cs > cols) {
            cursorC = 0;
            cursorR++;
          }
          if (free(cursorR, cursorC, rs, cs)) break;
          cursorC++;
        }
        take(cursorR, cursorC, rs, cs);
        out.add(_Cell(box, cursorC, cs, cursorR, rs));
        cursorC += cs;
      }
    }
    _cols = cols;
    return out;
  }

  int _cols = 1;

  /// CSS track sizing for one axis. [content] gives (min-content, max-content) of a single-span item.
  static List<double> _size(
    List<LakarTrack> tracks,
    double? available,
    double gap,
    List<(int, int, double, double)> items,
    bool stretchAuto,
  ) {
    final n = tracks.length;
    final base = List<double>.filled(n, 0);
    final limit = List<double>.filled(n, 0);
    final flex = List<double>.filled(n, 0);
    for (var i = 0; i < n; i++) {
      final t = tracks[i];
      final lo = t._lo, hi = t._hi;
      var minC = 0.0, maxC = 0.0;
      for (final (start, span, mn, mx) in items) {
        if (span == 1 && start == i) {
          minC = math.max(minC, mn);
          maxC = math.max(maxC, mx);
        }
      }
      base[i] = lo.kind == _TrackKind.px ? lo.value! : minC;
      if (hi.kind == _TrackKind.fr) {
        flex[i] = hi.value!;
        limit[i] = base[i];
      } else {
        limit[i] = math.max(base[i], hi.kind == _TrackKind.px ? hi.value! : maxC);
      }
    }
    final gaps = gap * math.max(0, n - 1);
    final sum = () => base.fold<double>(0, (a, b) => a + b) + gaps;
    // Maximize: grow non-fr tracks towards their limit with the free space (no limit → up to max-content).
    var freeSpace = available == null ? double.infinity : available - sum();
    while (freeSpace > 1e-6) {
      final grow = [for (var i = 0; i < n; i++) if (flex[i] == 0 && limit[i] - base[i] > 1e-6) i];
      if (grow.isEmpty) break;
      final share = freeSpace / grow.length;
      var used = 0.0;
      for (final i in grow) {
        final d = math.min(share, limit[i] - base[i]);
        base[i] += d;
        used += d;
      }
      freeSpace -= used;
      if (freeSpace.isInfinite) break;
    }
    // fr: split the remaining space by factor; a track whose base is larger than its share stays at the base.
    final totalFr = flex.fold<double>(0, (a, b) => a + b);
    if (totalFr > 0 && available != null) {
      final fixed = [for (var i = 0; i < n; i++) if (flex[i] == 0) i];
      var frozen = <int>{};
      for (var pass = 0; pass < n; pass++) {
        final rest = available - gaps - fixed.fold<double>(0, (a, i) => a + base[i]) - frozen.fold<double>(0, (a, i) => a + base[i]);
        final frSum = [for (var i = 0; i < n; i++) if (flex[i] > 0 && !frozen.contains(i)) flex[i]].fold<double>(0, (a, b) => a + b);
        if (frSum == 0) break;
        final unit = math.max(0, rest) / frSum;
        var changed = false;
        for (var i = 0; i < n; i++) {
          if (flex[i] > 0 && !frozen.contains(i)) {
            if (base[i] > unit * flex[i] + 1e-6) {
              frozen = {...frozen, i};
              changed = true;
            }
          }
        }
        if (!changed) {
          for (var i = 0; i < n; i++) {
            if (flex[i] > 0 && !frozen.contains(i)) base[i] = unit * flex[i];
          }
          break;
        }
      }
    } else if (stretchAuto && available != null) {
      // normal justify/align-content: auto-max tracks stretch to share the remaining space.
      final autos = [for (var i = 0; i < n; i++) if (tracks[i]._hi.kind == _TrackKind.auto) i];
      final rest = available - sum();
      if (autos.isNotEmpty && rest > 0) {
        for (final i in autos) {
          base[i] += rest / autos.length;
        }
      }
    }
    return base;
  }

  Size _solve(BoxConstraints constraints, {required bool dry}) {
    final cells = _place();
    final columns = [..._config.columns, for (var i = _config.columns.length; i < _cols; i++) const LakarTrack.auto()];
    if (columns.isEmpty) columns.add(const LakarTrack.auto());
    var rowCount = _config.rows.length;
    for (final c in cells) {
      rowCount = math.max(rowCount, c.row + c.rowSpan);
    }
    final rows = [..._config.rows, for (var i = _config.rows.length; i < rowCount; i++) const LakarTrack.auto()];
    final width = constraints.hasTightWidth ? constraints.maxWidth : null;
    final height = constraints.hasTightHeight ? constraints.maxHeight : null;
    final colItems = [
      for (final c in cells) (c.col, c.colSpan, c.box.getMinIntrinsicWidth(double.infinity), c.box.getMaxIntrinsicWidth(double.infinity)),
    ];
    final colSizes = _size(columns, width, _config.columnGap, colItems, _config.justify == LakarGridJustify.normal);
    final colX = <double>[];
    var x = 0.0;
    for (var i = 0; i < colSizes.length; i++) {
      colX.add(x);
      x += colSizes[i] + _config.columnGap;
    }
    final usedW = colSizes.fold<double>(0, (a, b) => a + b) + _config.columnGap * math.max(0, colSizes.length - 1);
    double cellW(_Cell c) => colX[c.col + c.colSpan - 1] + colSizes[c.col + c.colSpan - 1] - colX[c.col];
    BoxConstraints itemConstraints(_Cell c, double? h) {
      final d = c.box.parentData! as _GridData;
      final w = cellW(c);
      return BoxConstraints(
        minWidth: d.stretchWidth ? w : 0,
        maxWidth: w,
        minHeight: h != null && d.stretchHeight ? h : 0,
        maxHeight: h != null && d.stretchHeight ? h : double.infinity,
      );
    }

    final heights = <_Cell, double>{};
    for (final c in cells) {
      final cs = itemConstraints(c, null);
      heights[c] = dry ? c.box.getDryLayout(cs).height : (c.box..layout(cs, parentUsesSize: true)).size.height;
    }
    final rowItems = [for (final c in cells) (c.row, c.rowSpan, heights[c]!, heights[c]!)];
    final rowSizes = _size(rows, height, _config.rowGap, rowItems, true);
    final rowY = <double>[];
    var y = 0.0;
    for (var i = 0; i < rowSizes.length; i++) {
      rowY.add(y);
      y += rowSizes[i] + _config.rowGap;
    }
    final usedH = rowSizes.fold<double>(0, (a, b) => a + b) + _config.rowGap * math.max(0, rowSizes.length - 1);
    final size = constraints.constrain(Size(width ?? usedW, height ?? usedH));
    if (dry) return size;
    final free = math.max(0.0, size.width - usedW);
    final n = colSizes.length;
    final (offset, extra) = switch (_config.justify) {
      LakarGridJustify.center => (free / 2, 0.0),
      LakarGridJustify.end => (free, 0.0),
      LakarGridJustify.spaceBetween => (0.0, n > 1 ? free / (n - 1) : 0.0),
      _ => (0.0, 0.0),
    };
    for (final c in cells) {
      final d = c.box.parentData! as _GridData;
      final h = rowY[c.row + c.rowSpan - 1] + rowSizes[c.row + c.rowSpan - 1] - rowY[c.row];
      c.box.layout(itemConstraints(c, h), parentUsesSize: true);
      final dy = d.stretchHeight ? 0.0 : (h - c.box.size.height) * (d.alignY + 1) / 2;
      d.offset = Offset(offset + colX[c.col] + extra * c.col, rowY[c.row] + dy);
    }
    return size;
  }

  @override
  void performLayout() {
    size = _solve(constraints, dry: false);
  }

  @override
  Size computeDryLayout(covariant BoxConstraints constraints) => _solve(constraints, dry: true);

  double _intrinsicWidth(bool max) {
    final cells = _place();
    final widths = List<double>.filled(math.max(_cols, _config.columns.length), 0);
    for (var i = 0; i < _config.columns.length; i++) {
      final t = _config.columns[i]._lo;
      if (t.kind == _TrackKind.px) widths[i] = t.value!;
    }
    for (final c in cells) {
      if (c.colSpan != 1) continue;
      final w = max ? c.box.getMaxIntrinsicWidth(double.infinity) : c.box.getMinIntrinsicWidth(double.infinity);
      widths[c.col] = math.max(widths[c.col], w);
    }
    return widths.fold<double>(0, (a, b) => a + b) + _config.columnGap * math.max(0, widths.length - 1);
  }

  @override
  double computeMinIntrinsicWidth(double height) => _intrinsicWidth(false);

  @override
  double computeMaxIntrinsicWidth(double height) => _intrinsicWidth(true);

  @override
  double computeMinIntrinsicHeight(double width) => _solve(BoxConstraints.tightFor(width: width), dry: true).height;

  @override
  double computeMaxIntrinsicHeight(double width) => computeMinIntrinsicHeight(width);

  @override
  void paint(PaintingContext context, Offset offset) => defaultPaint(context, offset);

  @override
  bool hitTestChildren(BoxHitTestResult result, {required Offset position}) => defaultHitTestChildren(result, position: position);
}
`;

/** v26: radial gradient with its own horizontal and vertical radius. */
const OVAL = `/// CSS \`radial-gradient(rx% ry% at cx cy)\`: use with center: Alignment.center, radius: 0.5.
class LakarRadialOval extends GradientTransform {
  const LakarRadialOval(this.cx, this.cy, this.rx, this.ry);

  final double cx, cy, rx, ry;

  @override
  Matrix4? transform(Rect bounds, {TextDirection? textDirection}) {
    final base = 0.5 * bounds.shortestSide;
    if (base == 0) return null;
    final sx = rx * bounds.width / base, sy = ry * bounds.height / base;
    final o = bounds.center;
    final px = bounds.left + cx * bounds.width, py = bounds.top + cy * bounds.height;
    return Matrix4(sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, 1, 0, px - sx * o.dx, py - sy * o.dy, 0, 1);
  }
}
`;

const SECTIONS: Readonly<Record<SupportSection, string>> = { gradient: GRADIENT, oval: OVAL, pinned: PINNED, scroll: SCROLL, grid: GRID };

/** Content of `lakar_support.dart` with only the `used` sections (fixed order). */
export function supportDart(used: ReadonlySet<SupportSection>): string {
  const parts = ORDER.filter((s) => used.has(s));
  const math = parts.some((s) => s !== 'scroll' && s !== 'oval');
  const head = [
    '// Generated by Lakar. Helpers that keep Flutter output equal to the Lakar canvas (CSS semantics).',
    '',
    ...(math ? ["import 'dart:math' as math;", ''] : []),
    ...(used.has('grid') ? ["import 'package:flutter/rendering.dart';"] : []),
    "import 'package:flutter/widgets.dart';",
    '',
  ].join('\n');
  return `${head}\n${parts.map((s) => SECTIONS[s]).join('\n')}`;
}
