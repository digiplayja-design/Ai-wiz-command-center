import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:korlix_social_core/sounds/korlix_sound_actions.dart';
import '../korlix_action_button.dart';
import '../korlix_button_colors.dart';
import '../korlix_theme.dart';
import 'look.dart';

/// Only home tiles opt in. Other app surfaces, including Messenger, retain
/// the original KorlixActionButton and its danger/disabled treatments.
class HubActionButton extends KorlixActionButton {
  const HubActionButton({
    super.key,
    required super.label,
    required super.onPressed,
    super.icon,
    super.subtitle,
    super.tile = true,
    super.leading,
    super.locked,
    super.colorIdentity,
    super.selected,
    super.focusNode,
    super.size,
    super.accent,
    super.busy,
  });
  @override
  Widget build(BuildContext context) {
    final look = HubLookScope.maybeOf(context);
    final skin = korlixSkinOf(context);
    final colors = korlixButtonColorsFor(
      colorIdentity ?? label,
      icon: icon,
      destructive: accent == skin.danger,
    );
    if (!tile ||
        look == null ||
        busy ||
        onPressed == null ||
        colors.id == 'danger' ||
        MediaQuery.highContrastOf(context)) {
      return super.build(context);
    }
    final still =
        !look.motion ||
        MediaQuery.disableAnimationsOf(context) ||
        MediaQuery.accessibleNavigationOf(context);
    final finish = look.keys;
    final circle = finish == KeyFinish.orbit;
    final ink = switch (finish) {
      KeyFinish.crystal => colors.foreground,
      KeyFinish.neon => Colors.white,
      KeyFinish.orbit => skin.text,
      KeyFinish.porcelain => const Color(0xff101b34),
    };
    final tint = keyLight(colors);
    final symbol = switch (finish) {
      KeyFinish.crystal => ink,
      KeyFinish.neon => tint,
      KeyFinish.orbit => Colors.white,
      KeyFinish.porcelain =>
        colors.id == 'amber' ? const Color(0xffcd6900) : colors.start,
    };
    final duration = Duration(milliseconds: still ? 0 : 125);
    final showDetail = subtitle != null && (look.subtitles || selected == true);
    return Semantics(
      selected: selected,
      button: true,
      label: label,
      hint: [if (locked) 'Opens access options', ?subtitle].join('. '),
      child: TextButton(
        focusNode: focusNode,
        onPressed: korlixSoundAction(onPressed),
        style:
            TextButton.styleFrom(
              padding: EdgeInsets.zero,
              minimumSize: const Size(48, 48),
              foregroundColor: ink,
              backgroundColor: Colors.transparent,
              enableFeedback: false,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(22),
              ),
            ).copyWith(
              animationDuration: duration,
              splashFactory: NoSplash.splashFactory,
              overlayColor: const WidgetStatePropertyAll(Colors.transparent),
              backgroundBuilder: (ctx, states, child) {
                final down = states.contains(WidgetState.pressed);
                final focus = states.contains(WidgetState.focused);
                final active =
                    selected == true || states.contains(WidgetState.hovered);
                return AnimatedContainer(
                  duration: duration,
                  curve: Curves.easeOutCubic,
                  transform: Matrix4.translationValues(
                    0,
                    still
                        ? 0
                        : down
                        ? 3
                        : active
                        ? -1
                        : 0,
                    0,
                  ),
                  foregroundDecoration: focus
                      ? BoxDecoration(
                          border: Border.all(width: 3, color: skin.text),
                          borderRadius: BorderRadius.circular(20),
                        )
                      : null,
                  child: AnimatedScale(
                    scale: down && !still ? 0.965 : 1,
                    duration: duration,
                    child: CustomPaint(
                      painter: circle
                          ? null
                          : KeyPainter(
                              finish,
                              colors,
                              down: down,
                              active: active,
                            ),
                      child: _Press(down || active, child: child!),
                    ),
                  ),
                );
              },
            ),
        child: ExcludeSemantics(
          child: LayoutBuilder(
            builder: (context, box) {
              final width = box.hasBoundedWidth ? box.maxWidth : 160.0;
              final height = box.hasBoundedHeight ? box.maxHeight : 136.0;
              final tiny = height < 102 || width < 130;
              final font = tiny
                  ? 12.0
                  : label.length > 15
                  ? 14.0
                  : 16.0;
              final scale = MediaQuery.textScalerOf(context).scale(font) / font;
              final maxIcon = math.min(
                width * .72,
                (circle ? (showDetail ? 76 : 95) : 48).toDouble(),
              );
              final iconSize = math.max(
                18.0,
                math.min(maxIcon, height * (circle ? 0.71 : .42)),
              );
              final glyph = Builder(
                builder: (ctx) {
                  final hot = _Press.of(ctx);
                  final face =
                      leading ??
                      Icon(
                        switch (label) {
                          'Upload' => Icons.file_upload_outlined,
                          'Camera Ask' => Icons.camera_alt_rounded,
                          'More tools' => Icons.grid_view_rounded,
                          _ => icon ?? korlixToolIcon(label),
                        },
                        color: symbol,
                        size: iconSize * (circle ? 0.50 : 1),
                        shadows: [
                          Shadow(
                            color: Colors.black.withValues(alpha: .34),
                            offset: const Offset(0, 2),
                            blurRadius: 3,
                          ),
                          if (finish == KeyFinish.neon)
                            Shadow(
                              color: tint.withValues(alpha: hot ? 0.95 : .44),
                              blurRadius: hot ? 17 : 8,
                            ),
                        ],
                      );
                  return SizedBox.square(
                    dimension: iconSize,
                    child: CustomPaint(
                      painter: circle
                          ? KeyPainter(finish, colors, active: hot, down: hot)
                          : null,
                      child: Center(
                        child: FittedBox(fit: BoxFit.scaleDown, child: face),
                      ),
                    ),
                  );
                },
              );
              return SizedBox(
                width: width,
                height: height,
                child: Stack(
                  alignment: Alignment.center,
                  children: [
                    Positioned.fill(
                      child: Padding(
                        padding: EdgeInsets.symmetric(
                          horizontal: tiny ? 7 : 12,
                          vertical: circle ? 4 : 10,
                        ),
                        child: Column(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            Flexible(child: glyph),
                            SizedBox(height: tiny ? 3 : 6),
                            Text(
                              label,
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                fontSize: font,
                                height: 1.16,
                                fontWeight: FontWeight.w700,
                                color: ink,
                              ),
                            ),
                            if (showDetail) ...[
                              const SizedBox(height: 3),
                              Text(
                                subtitle!,
                                textAlign: TextAlign.center,
                                style: TextStyle(
                                  fontSize: tiny ? 10 : 11,
                                  height: 1.2,
                                  color: ink,
                                  fontWeight: FontWeight.w500,
                                ),
                              ),
                            ],
                          ],
                        ),
                      ),
                    ),
                    if (locked || selected == true)
                      Positioned(
                        right: tiny ? 6 : 13,
                        top: tiny ? 5 : 11,
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            if (locked)
                              Icon(
                                Icons.lock_rounded,
                                size: scale > 1.3 ? 18 : 15,
                                color: ink,
                              ),
                            if (selected == true)
                              Icon(
                                Icons.check_circle_rounded,
                                size: 16,
                                color: ink,
                              ),
                          ],
                        ),
                      ),
                  ],
                ),
              );
            },
          ),
        ),
      ),
    );
  }
}

class _Press extends InheritedWidget {
  const _Press(this.active, {required super.child});
  final bool active;
  static bool of(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<_Press>()?.active ?? false;
  @override
  bool updateShouldNotify(_Press oldWidget) => active != oldWidget.active;
}

Color keyLight(KorlixButtonColors p) => switch (p.id) {
  'blue' => const Color(0xff37baff),
  'teal' => const Color(0xff31f3dc),
  'violet' => const Color(0xffd98fff),
  'amber' => const Color(0xffffc02e),
  'indigo' => const Color(0xffaeb4ff),
  'rose' => const Color(0xffff92c3),
  'coral' => const Color(0xffff9781),
  'emerald' => const Color(0xff5aefb0),
  _ => const Color(0xff6cdffe),
};

class KeyPainter extends CustomPainter {
  const KeyPainter(
    this.finish,
    this.colors, {
    this.down = false,
    this.active = false,
  });
  final KeyFinish finish;
  final KorlixButtonColors colors;
  final bool down, active;
  @override
  void paint(Canvas canvas, Size size) {
    if (size.isEmpty) return;
    final r = (Offset.zero & size).deflate(1.5);
    final h = math.min(r.width, r.height);
    if (h <= 5) return;
    final glow = keyLight(colors);
    final dark = Color.lerp(colors.end, Colors.black, .33)!;
    final bright = down || active;
    final depth = down ? 1.0 : 3.5;
    void fill(Path path, Gradient g) =>
        canvas.drawPath(path, Paint()..shader = g.createShader(r));
    void outline(Path path, Color color, double stroke) => canvas.drawPath(
      path,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = stroke
        ..color = color,
    );
    void light(Path path, Color color, double amount) => canvas.drawPath(
      path,
      Paint()
        ..color = color
        ..maskFilter = MaskFilter.blur(BlurStyle.normal, amount),
    );
    Path rounded(double radius, [double inset = 0]) => Path()
      ..addRRect(
        RRect.fromRectAndRadius(r.deflate(inset), Radius.circular(radius)),
      );
    const metal = SweepGradient(
      colors: [
        Color(0xffeff8ff),
        Color(0xff697996),
        Colors.white,
        Color(0xff52627b),
        Color(0xfff0fbff),
        Color(0xff7d8999),
        Color(0xffeff8ff),
      ],
    );
    if (finish == KeyFinish.orbit) {
      final path = Path()..addOval(r);
      light(path, glow.withValues(alpha: bright ? 0.91 : .47), bright ? 11 : 6);
      canvas.drawShadow(path, Colors.black, depth, false);
      fill(path, metal);
      final inner = Path()..addOval(r.deflate(h * .055));
      fill(
        inner,
        RadialGradient(
          center: const Alignment(-.17, -.19),
          radius: .62,
          colors: [
            colors.start,
            colors.end,
            dark,
            glow,
            Colors.white,
            colors.start,
          ],
          stops: const [0, .49, .64, .79, .82, 1],
        ),
      );
      outline(inner, const Color(0xff132137), 1.4);
      fill(
        inner,
        const RadialGradient(
          center: Alignment(-.37, -.58),
          radius: .33,
          colors: [Color(0xafffffff), Color(0x00ffffff)],
        ),
      );
      if (bright) outline(path, glow, 2.4);
      return;
    }
    if (finish == KeyFinish.neon) {
      Path cut(Rect q) {
        final d = h * .145;
        return Path()
          ..moveTo(q.left + d, q.top)
          ..lineTo(q.right - d, q.top)
          ..lineTo(q.right, q.top + d)
          ..lineTo(q.right, q.bottom - d)
          ..lineTo(q.right - d, q.bottom)
          ..lineTo(q.left + d, q.bottom)
          ..lineTo(q.left, q.bottom - d)
          ..lineTo(q.left, q.top + d)
          ..close();
      }

      final path = cut(r);
      light(path, glow.withValues(alpha: bright ? 0.9 : .44), bright ? 11 : 5);
      canvas.drawShadow(path, Colors.black, depth, false);
      fill(
        path,
        LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [Colors.white, glow, colors.start, glow, Colors.white],
        ),
      );
      final inner = cut(r.deflate(bright ? 4 : 2.3));
      fill(
        inner,
        LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [
            const Color(0xff374456),
            const Color(0xff111724),
            Color.lerp(const Color(0xff0a1625), glow, bright ? 0.21 : .09)!,
          ],
        ),
      );
      outline(
        cut(r.deflate(4.4)),
        glow.withValues(alpha: bright ? 0.75 : .32),
        1,
      );
      return;
    }
    final crystal = finish == KeyFinish.crystal;
    final path = rounded(h * .19);
    final side = crystal ? dark : const Color(0xff96a1b2);
    canvas.drawShadow(
      path,
      crystal ? colors.start : const Color(0xff253247),
      depth + 2,
      false,
    );
    canvas.drawPath(path.shift(Offset(0, depth)), Paint()..color = side);
    if (crystal) {
      fill(
        path,
        LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [glow, colors.start, colors.end, colors.start, glow],
          stops: const [0, .22, .6, .84, 1],
        ),
      );
      outline(path, colors.start, 1.2);
      outline(rounded(h * .185, 1.5), const Color(0xabffffff), 1.2);
      outline(rounded(h * .17, 3.7), dark.withValues(alpha: .65), 2.5);
      outline(rounded(h * .16, 5.3), glow.withValues(alpha: .8), 1.5);
      fill(
        path,
        const RadialGradient(
          center: Alignment(-.63, -1),
          radius: .22,
          colors: [Colors.white, Color(0x00ffffff)],
        ),
      );
    } else {
      fill(
        path,
        const LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [Colors.white, Color(0xfffafcff), Color(0xffe6ebf3)],
        ),
      );
      outline(path, side.withValues(alpha: .76), 1.1);
      outline(rounded(h * .18, 2), Colors.white, 2);
      outline(rounded(h * .175, 3.5), const Color(0x20778899), 1);
    }
    if (bright) outline(path, crystal ? Colors.white : colors.start, 2.5);
  }

  @override
  bool shouldRepaint(KeyPainter old) =>
      old.finish != finish ||
      old.colors.id != colors.id ||
      old.down != down ||
      old.active != active;
}
